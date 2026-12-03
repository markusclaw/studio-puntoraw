import { DurableObject } from 'cloudflare:workers';
import { HOSTS, LEASE_MS, PRESENCE_MS, initialProgram, sanitizeProgram, controller, nextBadgeHolder, resolveJoinRole, makeSecrets, socketAuthed, resolveSeatClaim } from './model.js';

const ALARM_MS = 10000; // reconcile/presence cadence. Presence 30s, lease 20s tolerate this; 10s ~halves alarm-driven DO requests vs 5s.

// One room owns seats, media identities, program and controller authority.
export class RawStudioRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx,env); this.env=env; this.program=initialProgram(); this.badge={hostId:null,term:0,expiresAt:0};
    this.guests={}; this.seats={};
    this._saved={}; // JSON of last-written value per key, for change detection in persist()
    this.secrets={roomPassword:'',viewerToken:''};
    this.captions=[]; this.captionsDirty=false;   // live transcript lines; persisted from alarm(), not per message
    this.profiles={}; this.summary=null;   // profiles: name(lowercase) → {email}; summary: {session,text} of the last AI wrap-up
    ctx.blockConcurrencyWhile(async()=>{
      this.captions=await ctx.storage.get('captions-v1') || [];
      this.profiles=await ctx.storage.get('profiles-v1') || {}; this.summary=await ctx.storage.get('summary-v1') || null;
      this.program=await ctx.storage.get('program-v2') || initialProgram();
      if(!this.program.episode) this.program.episode={season:'',number:'',title:''};   // audit/feature: episode metadata added later; backfill for rooms persisted before it existed
      // 3.1: the room's media secrets. Generate once and write them DURABLY here (before the
      // change-cache is primed below), so a legacy room gets keys on first post-deploy connection
      // and — critically — an evicted-then-rewoken DO reloads the SAME keys instead of minting new
      // ones (which would silently re-key the room and break every live OBS/scene link).
      this.secrets=await ctx.storage.get('secrets-v1') || null;
      if(!this.secrets){ this.secrets=makeSecrets(); await ctx.storage.put('secrets-v1',this.secrets); }
      // Persisted badge/guests/seats carry only durable fields; rolling fields
      // (lease expiry, presence timestamps) are rebuilt here so they never drive writes.
      const b=await ctx.storage.get('badge-v2'); this.badge=b?{hostId:b.hostId,term:b.term||0,expiresAt:0}:this.badge;
      this.guests=await ctx.storage.get('guests-v2') || {}; for(const g of Object.values(this.guests)) g.seenAt=Date.now();
      this.seats=await ctx.storage.get('seats-v2') || {}; for(const s of Object.values(this.seats)) s.until=Date.now()+PRESENCE_MS;
      // Prime the change-cache from what we just loaded so the first persist after a
      // wake-up writes nothing unless state has actually diverged from storage.
      for(const [k,v] of Object.entries(this._normalized())) this._saved[k]=JSON.stringify(v);
    });
  }
  attachments(exclude) { return this.ctx.getWebSockets().filter(w=>w!==exclude).map(w=>({ws:w,...w.deserializeAttachment()})).filter(a=>a.id && !a.closed && Date.now()-a.lastSeen<PRESENCE_MS); }
  members(exclude,withEmail=false) {
    return this.attachments(exclude).filter(a=>a.role!=='viewer').map(({ws,token,email,...a})=>({...a, ...(withEmail?{email:email||this.profiles[(a.name||'').toLowerCase()]?.email||''}:{}), admitted:a.role==='crew'||!!this.guests[a.id]?.admitted, denied:!!this.guests[a.id]?.denied}));   // audit 4.6: denied is distinct from not-yet-admitted so the greenroom can say "not admitted"
  }
  // Durable projection of room state: only fields that must survive a restart. Roll-only
  // fields (badge.expiresAt, guest.seenAt, seat.until) are omitted so they never drive writes.
  _normalized() {
    return {
      'program-v2':this.program,
      'profiles-v1':this.profiles,
      'secrets-v1':this.secrets,
      'badge-v2':{hostId:this.badge.hostId,term:this.badge.term},
      'guests-v2':Object.fromEntries(Object.entries(this.guests).map(([k,g])=>[k,{token:g.token,slot:g.slot,streamID:g.streamID,admitted:!!g.admitted,denied:!!g.denied}])),
      'seats-v2':Object.fromEntries(Object.entries(this.seats).map(([k,s])=>[k,{id:s.id,token:s.token,streamID:s.streamID}]))
    };
  }
  async persist() {
    // Write only keys whose durable content changed, so a steady-state room's alarm writes
    // zero rows — the fix for the 126k SQL-row DO burn. _saved is updated ONLY after the put
    // succeeds, so a transient write error just leaves the key dirty for the next persist
    // (no silent data loss) and never throws up into a handler or the alarm.
    const norm=this._normalized(), put={}, dirty=[];
    for(const k in norm){ const s=JSON.stringify(norm[k]); if(this._saved[k]!==s){ put[k]=norm[k]; dirty.push([k,s]); } }
    if(!dirty.length) return;
    try { await this.ctx.storage.put(put); for(const [k,s] of dirty) this._saved[k]=s; }
    catch(e){ console.warn('persist failed, will retry next cycle',e); }
  }
  async reconcile(exclude) {
    const members=this.members(exclude);
    // Succession by lease (audit 1.4): if the holder's socket blipped (absent from members)
    // but their lease is still valid and they didn't send `leave`, KEEP the badge so a
    // refresh/reconnect returns to control instead of it jumping to RJ. Reassign only once
    // the lease lapses. An explicit `leave` vacates the badge (below) so succession is instant.
    const prevHost=this.badge.hostId;
    const holderPresent = !!this.badge.hostId && members.some(m=>m.id===this.badge.hostId);
    const next = nextBadgeHolder(members, this.badge, Date.now());   // audit 1.4 (extracted to model.js, unit-tested)
    if(next!==this.badge.hostId) this.badge={hostId:next,term:this.badge.term+1,expiresAt:next?Date.now()+LEASE_MS:0};
    else if(next && holderPresent) this.badge.expiresAt=Date.now()+LEASE_MS;   // refresh the lease only while the holder is actually present, so a blip counts down and eventually reassigns
    // audit 2.8: report whether reconcile changed anything observable (badge holder, or a socket
    // closed for presence expiry) so the alarm only broadcasts when there's something to send.
    let changed = this.badge.hostId!==prevHost;
    // Expired clients cannot retain a seat, authority, or program membership.
    for(const ws of this.ctx.getWebSockets()) {
      const a=ws.deserializeAttachment();
      if(a && !a.closed && Date.now()-a.lastSeen>=PRESENCE_MS) { ws.serializeAttachment({...a,closed:true}); try{ws.close(4000,'Presence expired');}catch{} changed=true; }
    }
    await this.ctx.storage.setAlarm(Date.now()+ALARM_MS);
    return changed;
  }
  // 3.1: the `state` payload is now built PER SOCKET, because different sockets are entitled to
  // different data. An authorized socket (crew / admitted guest / token-bearing viewer) gets the
  // full members list with streamIDs; everyone else gets the same list with streamID stripped, so
  // an unauthorized watcher never learns an ID to view with. The program itself carries no
  // streamIDs (sanitizeProgram forces layout streamID=''), so only the members list needs gating.
  stateFor(a) {
    const authed=socketAuthed(a,this.guests);
    const members=authed ? this.members(null,a.role==='crew') : this.members().map(({streamID,...rest})=>rest);   // emails ride only on crew sockets
    const caps=a.role==='crew'?{ai:!!this.env.AI,mail:!!this.env.RESEND_API_KEY}:undefined;   // what the wrap-up can offer
    return {type:'state',protocol:3,badge:this.badge,members,program:this.program,serverTime:Date.now(),...(caps?{caps,summary:this.summary}:{})};
  }
  send(ws,msg) { try{ws.send(JSON.stringify(msg));}catch{} }
  broadcast() { for(const ws of this.ctx.getWebSockets()){ const a=ws.deserializeAttachment(); if(a?.closed)continue; this.send(ws,this.stateFor(a)); } }
  error(ws,code,message) { this.send(ws,{type:'error',code,message}); }
  async fetch(request) {
    if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return new Response('Expected WebSocket',{status:426});
    const origin=request.headers.get('Origin')||'';
    if(origin && origin!=='https://studio.puntoraw.org' && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return new Response('Forbidden origin',{status:403});
    const pair=new WebSocketPair(), ws=pair[1]; this.ctx.acceptWebSocket(ws);
    // Authenticate in the first message: no codes/tokens in URLs or access logs.
    ws.serializeAttachment({pending:true,lastSeen:Date.now()});
    this.send(ws,{type:'hello',protocol:3});
    await this.ctx.storage.setAlarm(Date.now()+ALARM_MS);
    return new Response(null,{status:101,webSocket:pair[0]});
  }
  async join(ws,m) {
    if(!/^[a-zA-Z0-9_-]{8,80}$/.test(m.id||'') || !/^[a-zA-Z0-9_-]{16,100}$/.test(m.token||'')) return this.error(ws,'identity','Invalid session identity');
    const rr=resolveJoinRole(m,HOSTS);   // audit 1.8 (extracted to model.js, unit-tested)
    if(rr.error==='viewer-seat') return this.error(ws,'seat','Viewers cannot claim seats');
    if(rr.error==='unknown-seat') return this.error(ws,'seat','Unknown host seat');
    const host=rr.host, role=rr.role;
    if(role==='crew' && (!this.env.CREW_CODE || m.code!==this.env.CREW_CODE)) return this.error(ws,'auth','Enter the private host code to reserve this seat.');
    await this.reconcile();
    const existing=this.attachments(ws).find(a=>a.id===m.id);
    if(existing && (existing.token!==m.token || existing.seat!==(host?.seat||'') || existing.role!==role)) return this.error(ws,'identity','Session identity is already in use');
    const reservation=host && this.seats[host.seat];
    const reserved = !!(reservation && reservation.until>Date.now() && (reservation.id!==m.id || reservation.token!==m.token));
    const rivals = host ? this.attachments(ws).filter(a=>a.seat===host.seat && a.role==='crew' && a.id!==m.id) : [];
    // Seat takeover: a code-holder moving devices can claim their own seat here (decision in model.js,
    // unit-tested). Without takeover, an occupied seat still returns the guard so an accidental
    // double-join is prevented — but now the error invites taking over rather than only telling you to
    // leave the other device.
    const claim = resolveSeatClaim({ reserved, hasRivals: rivals.length>0, takeover: !!m.takeover });
    if(claim==='blocked') return this.error(ws,'occupied',host.name+' is active on another device.');
    if(claim==='evict') for(const r of rivals){ r.ws.serializeAttachment({...r.ws.deserializeAttachment(),closed:true}); this.send(r.ws,{type:'replaced'}); try{r.ws.close(4001,'Seat taken over on another device');}catch{} }   // disconnect the incumbent so this device takes the seat; the persisted reservation is overwritten below
    if(role==='guest' && !existing && this.members().filter(a=>a.role==='guest').length>=16) return this.error(ws,'full','The guest room is full.');
    let saved=role==='guest'?this.guests[m.id]:null;
    if(saved && saved.token!==m.token) return this.error(ws,'identity','Invalid guest session');
    const used=this.members().map(a=>a.slot).concat(Object.values(this.guests).map(a=>a.slot));
    let slot=host?.slot || saved?.slot || Array.from({length:16},(_,i)=>i+4).find(s=>!used.includes(s));
    if(role==='guest' && !slot) return this.error(ws,'full','No guest seats available');
    const streamID=existing?.streamID || (reservation?.id===m.id && reservation?.token===m.token ? reservation.streamID : null) || saved?.streamID || 'raw_'+crypto.randomUUID().replaceAll('-','');
    const email=/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(String(m.email||'').trim())?String(m.email).trim().toLowerCase():'';
    const a={id:m.id,token:m.token,email,name:host?.name||String(m.name||'Guest').trim().slice(0,60),role,seat:host?.seat||'',slot:slot||0,streamID,ready:role==='viewer'?false:!!m.ready,joinedAt:existing?.joinedAt||Date.now(),lastSeen:Date.now(),closed:false};
    // 3.1: a viewer (OBS scene output / console preview) proves authorization with the viewerToken
    // carried in its URL. A valid token marks the socket authed, so it receives streamIDs + the
    // roomPassword; a missing/wrong token still joins but stays unauthed (branded screen, no video).
    if(role==='viewer') a.viewerAuthed = !!(m.vtoken && m.vtoken===this.secrets.viewerToken);
    if(existing) { existing.ws.serializeAttachment({...existing.ws.deserializeAttachment(),closed:true}); this.send(existing.ws,{type:'replaced'}); try{existing.ws.close(4001,'Session replaced');}catch{} }
    ws.serializeAttachment(a);
    if(email && role!=='viewer') this.profiles[a.name.toLowerCase()]={email};   // profile: the address travels with the name across sessions (crew edits it from the wrap-up)
    if(host) this.seats[host.seat]={id:m.id,token:m.token,streamID,until:Date.now()+PRESENCE_MS};
    if(role==='guest') this.guests[m.id]={token:m.token,slot,streamID,admitted:!!saved?.admitted,seenAt:Date.now()};
    await this.reconcile(); await this.persist();
    // 3.1: hand each party exactly the secrets its role needs. Crew get both (they publish with the
    // roomPassword and mint scene links with the viewerToken). Guests get the roomPassword to publish
    // their cam into the encrypted room. An authed viewer gets the roomPassword to decode the feeds.
    // An unauthed viewer gets nothing. Publishers also read streamID from their own `joined` member,
    // so gating the members list never blocks a party from publishing itself.
    const grant = role==='crew' ? {roomPassword:this.secrets.roomPassword,viewerToken:this.secrets.viewerToken}
      : role==='guest' ? {roomPassword:this.secrets.roomPassword}
      : (a.viewerAuthed ? {roomPassword:this.secrets.roomPassword} : {});
    this.send(ws,{type:'joined',member:{...a,token:undefined},protocol:3,...grant}); this.broadcast();
    if(role!=='viewer') this.send(ws,{type:'captions',entries:this.captions.slice(-400)});   // live transcript backlog so a refreshed console keeps the show's text
  }
  async webSocketMessage(ws,raw) {
    if(typeof raw!=='string' || raw.length>100000) return;
    let m; try{m=JSON.parse(raw);}catch{return;}
    const a=ws.deserializeAttachment();
    if(a?.pending) { if(m.type==='join') await this.join(ws,m); return; }
    if(!a || a.closed) return;
    if(Date.now()-a.lastSeen>=PRESENCE_MS) { ws.serializeAttachment({...a,closed:true}); try{ws.close(4000,'Presence expired');}catch{} await this.reconcile(); await this.persist(); this.broadcast(); return; }
    if(m.type==='ping') {
      a.lastSeen=Date.now(); ws.serializeAttachment(a);
      if(a.seat && this.seats[a.seat]?.id===a.id)this.seats[a.seat].until=Date.now()+PRESENCE_MS;
      if(this.badge.hostId===a.id) this.badge.expiresAt=Date.now()+LEASE_MS;
      this.send(ws,{type:'pong',serverTime:Date.now(),expiresAt:this.badge.expiresAt});
      return;
    }
    const owns=a.role==='crew' && a.ready && this.badge.hostId===a.id && this.badge.term===m.term && this.badge.expiresAt>Date.now();
    if(m.type==='leave') { ws.serializeAttachment({...a,closed:true}); if(this.badge.hostId===a.id) this.badge={hostId:null,term:this.badge.term+1,expiresAt:0}; if(a.role==='guest'){ delete this.guests[a.id]; delete this.program.mix[String(a.slot)]; } if(a.seat) delete this.seats[a.seat]; await this.reconcile(); await this.persist(); this.broadcast(); try{ws.close(1000,'Left');}catch{} return; }
    if(m.type==='caption') {
      // Live transcript: any crew member or admitted guest may add a line of what THEY said (their own
      // console transcribes their own mic). Not badge-gated. Tagged server-side with their seat name so
      // a line can never claim to be someone else. Broadcast as a light event (not a full state).
      if(!(a.role==='crew' || (a.role==='guest' && this.guests[a.id]?.admitted))) return;
      const text=String(m.text||'').replace(/\s+/g,' ').trim().slice(0,600); if(!text) return;
      const entry={t:Date.now(),name:a.name,seat:a.seat||'',slot:a.slot,text,session:this.program.session.startedAt||0};
      this.captions.push(entry); if(this.captions.length>4000) this.captions.splice(0,this.captions.length-4000); this.captionsDirty=true;
      for(const w of this.ctx.getWebSockets()){ const b=w.deserializeAttachment(); if(b?.closed||b?.pending||b?.role==='viewer')continue; this.send(w,{type:'caption',entry}); }
      return;
    }
    if(m.type==='ready') { a.ready=true; ws.serializeAttachment(a); }
    else if(m.type==='claim') {
      if(a.role!=='crew'||!a.ready) return this.error(ws,'forbidden','Only a host in the studio can take control.');
      // RJ-gated: while a controller is live, only RJ may override it. A vacant
      // badge (expired, or the holder has left) anyone ready may fill; the
      // current holder may always refresh their own lease.
      // N2: the badge is live while its LEASE is valid — not only while the holder's socket is present.
      // Otherwise a 3 s blip on the holder let anyone claim, undoing the 1.4 lease-hold.
      const live=this.badge.hostId && this.badge.expiresAt>Date.now();
      if(live && this.badge.hostId!==a.id && a.seat!=='rj') return this.error(ws,'forbidden','RJ holds control — ask to have it passed.');
      this.badge={hostId:a.id,term:this.badge.term+1,expiresAt:Date.now()+LEASE_MS};
    } else if(m.type==='pass') {
      if(!owns || !this.members().some(x=>x.id===m.target && x.role==='crew' && x.ready)) return this.error(ws,'forbidden','Invalid control transfer');
      this.badge={hostId:m.target,term:this.badge.term+1,expiresAt:Date.now()+LEASE_MS};
    } else if(m.type==='admit'||m.type==='deny') {
      if(!owns || !Object.hasOwn(this.guests,m.target)) return this.error(ws,'forbidden','Only the controller can admit or remove a guest.');   // audit 3.3: own-property check so a target like "__proto__" can't resolve to an inherited value
      { const g=this.guests[m.target]; g.admitted=m.type==='admit'; g.denied=m.type==='deny'; }   // audit 4.6: track denied so a removed/denied guest shows "not admitted", not "waiting"
    } else if(m.type==='program') {
      if(!owns) return this.error(ws,'forbidden','Control changed. Your change was not applied.');
      if(m.revision!==this.program.revision) { this.send(ws,this.stateFor(a)); return this.error(ws,'conflict','The room changed. Retry your change.'); }
      try { this.program={...sanitizeProgram(m.program,this.program),revision:this.program.revision+1}; }
      catch(e){return this.error(ws,'invalid',e.message);}
    } else if(m.type==='mix') {
      if(!owns) return this.error(ws,'forbidden','Only the controller can change the mix.');
      const slots=[1,2,3,...this.members().filter(x=>x.admitted).map(x=>x.slot)];
      if(m.slot==='master') { if(typeof m.muted==='boolean') this.program.masterMuted=m.muted; if(typeof m.gain==='number' && m.gain>=0 && m.gain<=100) this.program.master=m.gain; }
      else if(slots.includes(m.slot)) { const key=String(m.slot), prev=this.program.mix[key]||{gain:100,muted:false}; this.program.mix[key]={gain:typeof m.gain==='number'&&m.gain>=0&&m.gain<=100?m.gain:prev.gain,muted:typeof m.muted==='boolean'?m.muted:prev.muted}; }
      else return this.error(ws,'invalid','Unknown mixer channel');
      this.program.revision++;
    } else if(m.type==='broadcast') {
      if(!owns) return this.error(ws,'forbidden','Only the controller can change the program.');
      if(typeof m.standby==='boolean') this.program.standby=m.standby;
      if(typeof m.logo==='boolean') this.program.logo=m.logo;
      if(typeof m.live==='boolean') this.program.session={live:m.live,startedAt:m.live?(this.program.session.live?this.program.session.startedAt:Date.now()):null};
      this.program.revision++;
    } else if(m.type==='reset') {
      // ROTATE ROOM: the controller wipes the room back to a fresh state — new media keys (room password +
      // viewer token, so every old invite / OBS link stops working), program back to defaults, guests, seats,
      // captions and the control badge cleared — and every connected socket (the controller included) is
      // closed with a `reset` so clients show "room was reset" rather than silently reconnecting into a
      // room they no longer hold keys for. Crew re-enter from the join card; the controller's console reloads.
      if(!owns) return this.error(ws,'forbidden','Only the controller can reset the room.');
      const next=/^[a-z0-9_-]{3,64}$/i.test(String(m.next||''))?String(m.next):'';   // the fresh room name the crew consoles move to (a new DO; this one stays wiped)
      this.secrets=makeSecrets(); this.program=initialProgram(); this.guests={}; this.seats={};
      this.captions=[]; this.captionsDirty=false; await this.ctx.storage.put('captions-v1',[]); this.summary=null; await this.ctx.storage.delete('summary-v1');   // the address book (profiles) survives a reset on purpose
      this.badge={hostId:null,term:this.badge.term+1,expiresAt:0};
      await this.persist();
      for(const w of this.ctx.getWebSockets()){ const b=w.deserializeAttachment(); if(b?.closed)continue; this.send(w,{type:'reset',by:a.name||'the controller',next}); w.serializeAttachment({...b,closed:true}); try{w.close(4003,'Room reset');}catch{} }
      return;
    } else if(m.type==='profile') {
      // crew keeps the address book: {name,email} — empty email forgets it
      if(a.role!=='crew') return this.error(ws,'forbidden','Only crew can edit profiles.');
      const name=String(m.name||'').trim().slice(0,60).toLowerCase(); if(!name) return;
      const email=String(m.email||'').trim().toLowerCase();
      if(email && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(email)) return this.error(ws,'invalid','That email address does not look right.');
      if(email) this.profiles[name]={email}; else delete this.profiles[name];
      for(const w of this.ctx.getWebSockets()){ const b=w.deserializeAttachment(); if(b&&!b.closed&&(b.name||'').toLowerCase()===name){ w.serializeAttachment({...b,email}); } }
    } else if(m.type==='summarize') {
      // AI wrap-up of the transcript (Workers AI). Crew only. Cached per session so every console (and a
      // refresh) gets the same text; `force` regenerates.
      if(a.role!=='crew') return this.error(ws,'forbidden','Only crew can summarize.');
      if(!this.env.AI) return this.send(ws,{type:'summary',ok:false,error:'Workers AI is not bound on this worker (add [ai] binding="AI" to wrangler.toml and deploy).'});
      const sess=Number(m.session)||0;
      const lines=this.captions.filter(x=>!sess||(x.session||0)===sess);
      if(!lines.length) return this.send(ws,{type:'summary',ok:false,error:'No transcript lines for this session.'});
      if(!m.force && this.summary && this.summary.session===sess && this.summary.text) return this.send(ws,{type:'summary',ok:true,text:this.summary.text,struct:this.summary.struct,cached:true});
      const ep=this.program.episode||{}; const epl=[ep.season&&('S'+ep.season),ep.number&&('E'+ep.number),ep.title].filter(Boolean).join(' · ');
      let text=lines.map(x=>x.name+': '+x.text).join('\n'); if(text.length>24000) text=text.slice(-24000);   // ~6k tokens; the end of the show matters most
      try{
        const r=await this.env.AI.run('@cf/meta/llama-3.1-8b-instruct',{max_tokens:1000,messages:[
          {role:'system',content:'You write post-show summaries for a podcast called .RAW Sessions. Answer in the SAME language the transcript is in (Spanish stays Spanish). Be concrete: name who said what. Reply with ONLY a JSON object, no prose around it, shaped exactly: {"overview":"2-3 sentences","topics":["4-8 short topic lines"],"quotes":[{"who":"name","text":"short memorable line"}],"followups":["only things explicitly left pending; may be empty"]}'},
          {role:'user',content:'Episode: '+(epl||'untitled')+'\n\nTranscript (auto-captioned, may contain recognition errors):\n'+text}]});
        const raw=String(r?.response||'').trim(); if(!raw) throw new Error('empty response');
        let data=null; try{ data=JSON.parse(raw.slice(raw.indexOf('{'),raw.lastIndexOf('}')+1)); }catch{}
        const es=/[áéíóñ¿¡]|\b(que|para|con|los|las|una)\b/i.test(text);
        const out=data&&data.overview ? [String(data.overview).trim(),'',(es?'TEMAS':'TOPICS'),...((data.topics||[]).map(t=>'• '+String(t))),''].concat(
            (data.quotes||[]).length?[(es?'FRASES':'QUOTES'),...data.quotes.map(q=>'"'+String(q.text||'')+'" — '+String(q.who||'')),'']:[],
            (data.followups||[]).length?[(es?'PENDIENTES':'FOLLOW-UPS'),...data.followups.map(t=>'• '+String(t))]:[]).join('\n').trim()
          : raw;   // model ignored the JSON ask: keep its prose
        const struct=data&&data.overview?{overview:String(data.overview).trim(),topics:(data.topics||[]).map(String).slice(0,12),quote:data.quotes&&data.quotes[0]?('"'+String(data.quotes[0].text||'')+'" — '+String(data.quotes[0].who||'')):'',followups:(data.followups||[]).map(String)}:{overview:raw.slice(0,600),topics:[],quote:'',followups:[]};
        this.summary={session:sess,text:out,struct,at:Date.now()}; await this.ctx.storage.put('summary-v1',this.summary);
        this.send(ws,{type:'summary',ok:true,text:out,struct});
      }catch(e){ this.send(ws,{type:'summary',ok:false,error:'Summary failed: '+(e?.message||e)}); }
      return;
    } else if(m.type==='email') {
      // Send the session report to the participants. Crew only. Needs RESEND_API_KEY (+ a verified sender
      // domain); without it the console falls back to a mailto: draft.
      if(a.role!=='crew') return this.error(ws,'forbidden','Only crew can email the session.');
      if(!this.env.RESEND_API_KEY) return this.send(ws,{type:'emailed',ok:false,error:'no-mailer'});
      const to=[...new Set((Array.isArray(m.to)?m.to:[]).map(x=>String(x||'').trim().toLowerCase()).filter(x=>/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(x)))].slice(0,30);
      if(!to.length) return this.send(ws,{type:'emailed',ok:false,error:'No valid recipients.'});
      const subject=String(m.subject||'.RAW Sessions — session report').slice(0,200), body=String(m.text||'').slice(0,200000);
      const files=[]; if(m.transcript) files.push({filename:String(m.filename||'transcript.txt').replace(/[^\w .()-]/g,'_').slice(0,80),content:btoa(unescape(encodeURIComponent(String(m.transcript).slice(0,400000))))});
      try{
        const res=await fetch('https://api.resend.com/emails',{method:'POST',headers:{'Authorization':'Bearer '+this.env.RESEND_API_KEY,'Content-Type':'application/json'},
          body:JSON.stringify({from:this.env.MAIL_FROM||'.RAW Sessions <studio@puntoraw.org>',to,subject,text:body,...(files.length?{attachments:files}:{})})});
        const j=await res.json().catch(()=>({}));
        if(!res.ok) throw new Error(j?.message||('HTTP '+res.status));
        this.send(ws,{type:'emailed',ok:true,sent:to});
      }catch(e){ this.send(ws,{type:'emailed',ok:false,error:'Email failed: '+(e?.message||e)}); }
      return;
    } else if(m.type==='publish') {
      // PUBLISH → puntoraw.org: POST the episode (title, S/E, AI summary, topics, quote, transcript,
      // duration) to the site's /api/episodes (Cloudflare Pages Function + D1). Draft by default so it
      // can be reviewed on the site before it shows in the list. Crew only.
      if(a.role!=='crew') return this.error(ws,'forbidden','Only crew can publish.');
      const ep=this.program.episode||{}; const season=parseInt(ep.season,10), se=parseInt(ep.number,10);
      if(!season||!se) return this.send(ws,{type:'published',ok:false,error:'Season and episode number are needed (session bar) before publishing.'});
      const sess=Number(m.session)||0; const lines=this.captions.filter(x=>!sess||(x.session||0)===sess);
      const st=(this.summary&&this.summary.session===sess&&this.summary.struct)||null;
      const summaryText=String(m.summary||this.summary?.text||'').trim();
      const transcript=lines.map(x=>new Date(x.t).toISOString().slice(11,19)+'  '+x.name+':  '+x.text).join('\n');
      const body={ title:String(ep.title||('Sesión S'+season+' E'+se)).slice(0,200), speaker:'Punto Raw', season, seasonEpisode:se,
        description:(st?.overview||summaryText.split('\n')[0]||'').slice(0,600), summary:summaryText||null, topics:st?.topics||[], quote:st?.quote||null,
        transcript:transcript||null, duration:String(m.duration||'')||null, date:new Date().toISOString().slice(0,10), status:m.status==='published'?'published':'draft' };
      try{
        const res=await fetch(this.env.PUNTORAW_API||'https://puntoraw.org/api/episodes',{method:'POST',headers:{'Content-Type':'application/json',...(this.env.PUNTORAW_PUBLISH_KEY?{'X-Publish-Key':this.env.PUNTORAW_PUBLISH_KEY}:{})},body:JSON.stringify(body)});
        const j=await res.json().catch(()=>({}));
        if(!res.ok||!j.ok) throw new Error(j?.error||('HTTP '+res.status));
        this.send(ws,{type:'published',ok:true,slug:j.slug,url:j.url||('https://puntoraw.org/episodes/'+j.slug),status:j.status||body.status,updated:!!j.updated});
      }catch(e){ this.send(ws,{type:'published',ok:false,error:'Publish failed: '+(e?.message||e)}); }
      return;
    } else if(m.type==='episode') {
      // feature: session/episode metadata (season, number, title), edited by the controller and
      // synced to every console + the OBS output. Strings only, length-capped.
      if(!owns) return this.error(ws,'forbidden','Only the controller can edit session info.');
      const e=m.episode||{};
      this.program.episode={season:String(e.season||'').slice(0,24),number:String(e.number||'').slice(0,24),title:String(e.title||'').slice(0,140)};
      this.program.revision++;
    } else return;
    await this.reconcile(); await this.persist(); this.broadcast();
  }
  async webSocketClose(ws) { const a=ws.deserializeAttachment(); if(a) ws.serializeAttachment({...a,closed:true}); await this.reconcile(); await this.persist(); this.broadcast(); }
  async webSocketError(ws) { await this.webSocketClose(ws); }
  async alarm() {
    try {
      for(const ws of this.ctx.getWebSockets()) {const a=ws.deserializeAttachment();if(a?.pending && Date.now()-a.lastSeen>10000){try{ws.close(4002,'Join timeout');}catch{}}}
      let changed=await this.reconcile();
      const present=new Set(this.members().map(a=>a.id));
      for(const [id,g] of Object.entries(this.guests)) { if(present.has(id)) g.seenAt=Date.now(); else if(Date.now()-g.seenAt>60000){ delete this.guests[id]; delete this.program.mix[String(g.slot)]; changed=true; } }
      await this.persist(); if(changed) this.broadcast();   // audit 2.8: a steady-state alarm cycle no longer broadcasts to every socket
      if(this.captionsDirty){ this.captionsDirty=false; try{ await this.ctx.storage.put('captions-v1',this.captions); }catch(e){ this.captionsDirty=true; } }   // transcript: one write per 10 s at most
    } catch(e){ console.warn('alarm error',e); }
    // Reschedule while ANY socket is still open — including not-yet-joined pending sockets, so
    // their join-timeout still fires. Runs even if the body threw, so a transient error can't
    // strand the room or trip Cloudflare's alarm-retry backoff (extra billed invocations).
    try {
      const live=this.ctx.getWebSockets().some(w=>!w.deserializeAttachment()?.closed);
      if(live) await this.ctx.storage.setAlarm(Date.now()+ALARM_MS); else await this.ctx.storage.deleteAlarm();
    } catch{}
  }
}
export default { async fetch(request,env) {
  const path=new URL(request.url).pathname;
  if(path==='/health') return Response.json({ok:true,protocol:3});
  const match=path.match(/^\/room\/([A-Za-z0-9_.-]{1,80})$/);
  if(!match) return new Response('Not found',{status:404});
  return env.RAW_ROOM.get(env.RAW_ROOM.idFromName(match[1])).fetch(request);
} };
