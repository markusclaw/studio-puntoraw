/* A read-only renderer shared by the console preview and OBS Browser Source. */
(function(){
 const p=new URLSearchParams(location.search),room=p.get('room')||'master_sessions_raw',monitor=p.has('monitor');
 // 3.1: join as a viewer carrying the viewerToken from the scene/OBS URL. A valid token authorizes
 // this viewer, so the worker sends it the streamIDs + the roomPassword (captured on client.roomPassword);
 // without it we join but receive no streamIDs and no key, so only the branded standby screen renders.
 const client=new RawRoomClient(room,{id:crypto.randomUUID(),token:crypto.randomUUID(),viewer:true,vtoken:p.get('vtoken')||''});
 const container=document.getElementById('program'),standby=document.getElementById('standby'),message=document.getElementById('standby-message');
 { const sb=document.getElementById('standby-sub'); if(sb) sb.textContent='Connecting to studio'; }   // self-diagnosing hold: markup says STANDING BY until this script runs; this says the script is alive but no state has arrived yet (2026-12-05: program.html's loader was dead for days and the hold looked identical)
 const tiles=new Map();let snapshot=null,offline=true,solo=null,interrupted=false,fatalMsg='',offlineTimer=null;
 // Watchdog thresholds. A viewer that never produces a first frame, or whose decoded-frame
 // counter stalls, is silently reconnected by rebuilding its iframe — VDO keeps the same
 // streamID across publisher blips, so nothing else would ever recover a frozen tile.
 // DROP_GRACE_MS (audit 1.2): keep a live tile through a control-channel blip ~= PRESENCE_MS,
 // so a reconnecting host doesn't black out on air. OFFLINE_CARD_MS (audit 1.1): the console
 // monitor waits this long before showing an interruption card; OBS never shows one.
 const FIRST_FRAME_MS=12000, STALL_MS=12000, REMOUNT_COOLDOWN_MS=15000, DROP_GRACE_MS=25000, OFFLINE_CARD_MS=20000;   // audit 2.6: STALL_MS 7s→12s so a brief network stutter no longer triggers a reconnect
 function volume(tile){
   if(!tile.frame||!snapshot)return;
   const mix=snapshot.program.mix[String(tile.slot)]||{gain:100,muted:false};
   const muted=monitor || snapshot.program.standby || snapshot.program.masterMuted || mix.muted;   // audit 1.1: a control-channel blip must NOT mute the OBS output — the VDO P2P media is unaffected
   const gain=muted?0:(mix.gain/100)*(snapshot.program.master/100);
   // audit 2.6: idempotent — only postMessage when the level actually changed, with a 10s
   // keepalive so a reloaded VDO iframe still gets its levels. mountView resets this cache so a
   // freshly-mounted iframe is always addressed.
   const now=Date.now();
   if(tile.lastGain===gain && tile.lastMuted===muted && tile.volAt && now-tile.volAt<10000) return;
   tile.lastGain=gain;tile.lastMuted=muted;tile.volAt=now;
   // LIVE-RUN #1 root cause (found 2026-12-02): VDO's iframe `volume` command is a PERCENTAGE
   // (0–200, 100 = unity; see vdo.ninja iframe-examples.js), not a 0–1 fraction. We sent {volume:1}
   // → every tile in OBS sat at 1 %, so only Greg's mic (reaching OBS through the Revelator, not
   // through a tile) made it to YouTube. Send 0–100.
   tile.frame.contentWindow?.postMessage({volume:Math.round(gain*100)},'https://vdo.ninja');
   tile.frame.contentWindow?.postMessage({mute:muted},'https://vdo.ninja');
 }
 // Standby tone: REMOVED (2026-12-03). Live run #1 had a 1 kHz tone that kept ringing in the hosts'
 // headphones after standby ("stayed ringing until we all refreshed"); it was then made opt-in, and is
 // now gone entirely — no oscillator, no AudioContext, nothing in this page can make a sound. The
 // ON STANDBY ribbon is the signal. standbyTone() stays as a no-op so older call sites are harmless.
 function standbyTone(){}
 // Build (or rebuild) the VDO view iframe for a tile. The combo that works is
 // `room` + `view=ID` + `solo=1`: a bare view=ID renders black (stream IDs are salted by the
 // room), and `room`+`view` WITHOUT a join mode makes VDO.Ninja show its "Join Room" chooser
 // (hidden by cleanoutput → black). solo=1 (VDO's own "solo link" form) views that one stream
 // cleanly. `scene` (even as an empty `scene=`) also works — both were verified live side by
 // side on 2026-09-24; the chooser seen with `scene=` came from a stale cached program.js that
 // had neither flag. solo=1 is kept because it is the documented single-guest form.
 // Rebuilding is also how a frozen/stale connection is recovered, since the streamID never changes.
 function mountView(tile,box,streamID){
   tile.frame?.remove();tile.el.classList.remove('has-frame');   // waiting layer visible again until the new iframe has loaded
   tile.streamID=streamID;tile.connected=false;tile.mountAt=Date.now();
   tile.frames=-1;tile.framesAt=Date.now();tile.remountAt=Date.now();
   tile.volAt=0;tile.lastGain=null;tile.lastMuted=null;   // audit 2.6: reset the volume cache so the new iframe is (re)addressed on load
   // speakermute (= &mutespeaker, "auto mutes the speaker") only on the console monitor, which is
   // force-muted anyway. The OBS output must NOT start muted: that relied on a later {mute:false}
   // landing, and if it ever misses (iframe not ready yet) the tile stays silent on air.
   const q=new URLSearchParams({room,view:streamID,solo:'1',cleanoutput:'',autostart:'',transparent:'',cover:box.cover===false?'0':'1'});
   if(monitor)q.set('speakermute','');
   if(client.roomPassword)q.set('password',client.roomPassword);   // 3.1: the room key comes from the server (on join), never from the URL
   // The console's own preview pane is a monitor, not the OBS output: ask the publisher for a
   // lighter stream so each host's upload (VDO is peer-to-peer) isn't multiplied at full rate.
   // audit 2.7: 1200→500 kbps and drop audio entirely (the monitor is force-muted anyway, and
   // the desk VU reads loudness from the director iframe, not these tiles). OBS (monitor=false)
   // keeps full bitrate and audio.
   if(monitor){q.set('videobitrate','500');q.set('noaudio','');}
   const f=document.createElement('iframe');f.title=tile.name.textContent;f.allow='autoplay';f.src='https://vdo.ninja/?'+q;
   tile.frame=f;f.addEventListener('load',()=>{volume(tile);if(tile.frame===f)tile.el.classList.add('has-frame');});   // once loaded, VDO owns the tile (its own camera-off poster etc.): hide the snow/chip underneath
   tile.el.insertBefore(f,tile.name);
 }
 function memberPresent(streamID){
   return !!snapshot?.members.find(m=>m.streamID===streamID&&(m.role==='crew'&&m.ready||m.role==='guest'&&m.admitted));
 }
 // Deep-scan a getStats payload for a decoded/received frame counter, whatever its exact
 // shape (VDO currently reports it as `_decodeFrames` under inbound.<streamID>.<trackId>). Returns -1 when none is found, so an unrecognised stats format can never trigger
 // a reconnect (fail-safe: the watchdog only acts on positive evidence of a stall).
 function frameCount(stats){
   let n=-1;const scan=o=>{if(!o||typeof o!=='object')return;
     for(const k in o){const v=o[k];
       if(typeof v==='number'&&/(frames?_?(decoded|received)|decoded?_?frames)/i.test(k))n=Math.max(n,v);
       else if(v&&typeof v==='object')scan(v);}};
   scan(stats);return n;
 }
 // Logo bug (2026-12-03): the animated .RAW> pixel overlay. Loaded only when LOGO is on (so a fresh
 // decode scramble plays every time it is switched on), unloaded when off. Scaled from 1920×1080.
 function logoBug(on){
   const f=document.getElementById('logo'); if(!f)return;
   if(on){ if(f.hidden){ f.src='rawoverlay.html?pos=br&w=130&margin=40&onload=1'; f.hidden=false; } logoScale(); }
   else if(!f.hidden){ f.hidden=true; f.src='about:blank'; }
 }
 function logoScale(){ const f=document.getElementById('logo'); if(!f||f.hidden)return; const r=container.getBoundingClientRect(); const k=Math.min(r.width/1920,r.height/1080)||1; f.style.transform='scale('+k+')'; f.style.left=((r.width-1920*k)/2)+'px'; f.style.top=((r.height-1080*k)/2)+'px'; }
 window.addEventListener('resize',logoScale);
 // Broadcast snow for empty tiles (2026-12-03). Ten random-grain frames are rendered ONCE at 240×135,
 // then blitted at ~20 fps with a small horizontal jitter — a drawImage per empty tile, no per-frame
 // Math.random (the old 57k-random/66ms grain was a documented perf cost). The loop runs only while
 // at least one tile has no feed and stops by itself; reduced-motion gets a single still frame.
 const NOISE={W:480,H:270,frames:[],timer:null,still:matchMedia('(prefers-reduced-motion: reduce)').matches};
 function snowFrames(){ if(NOISE.frames.length)return NOISE.frames;
   for(let f=0;f<24;f++){const c=document.createElement('canvas');c.width=NOISE.W;c.height=NOISE.H;const x=c.getContext('2d');const img=x.createImageData(NOISE.W,NOISE.H),d=img.data;
     for(let i=0;i<d.length;i+=4){const v=Math.random();const g=v<0.62?v*45:v<0.9?45+(v-0.62)*250:120+(v-0.9)*900;d[i]=d[i+1]=d[i+2]=g|0;d[i+3]=255;}   // darker: ~60% near-black, a dim grey crawl, sparse bright specks
     x.putImageData(img,0,0);NOISE.frames.push(c);} return NOISE.frames; }
 function snowTick(){ NOISE.timer=null; const fr=snowFrames(); let any=false;
   // standby texture: one more blit per tick while the hold screen is up
   const sbc=document.getElementById('standby-snow'); if(sbc&&!standby.hidden){ any=true; const ctx=sbc.getContext('2d'); let i=(Math.random()*fr.length)|0; if(i===sbc._last)i=(i+1)%fr.length; sbc._last=i;
     const sx=Math.random()<0.5?-1:1,sy=Math.random()<0.5?-1:1,dx=((Math.random()*41)|0)-20,dy=((Math.random()*21)|0)-10; ctx.setTransform(sx,0,0,sy,sx<0?NOISE.W:0,sy<0?NOISE.H:0);
     ctx.drawImage(fr[i],dx,dy); ctx.drawImage(fr[i],dx<=0?NOISE.W+dx:dx-NOISE.W,dy); ctx.drawImage(fr[i],dx,dy<=0?NOISE.H+dy:dy-NOISE.H); ctx.drawImage(fr[i],dx<=0?NOISE.W+dx:dx-NOISE.W,dy<=0?NOISE.H+dy:dy-NOISE.H); ctx.setTransform(1,0,0,1,0,0); }
   for(const t of tiles.values()){ if(t.frame||!t.noise||!t.el.isConnected)continue; any=true;
     // 24 frames × 4 orientations × random offset = no visible loop; never the same frame twice in a row.
     let i=(Math.random()*fr.length)|0; if(i===t.snowLast)i=(i+1)%fr.length; t.snowLast=i;
     const ctx=t.noise.getContext('2d');
     const blit=(f,alpha)=>{ const sx=Math.random()<0.5?-1:1,sy=Math.random()<0.5?-1:1,dx=((Math.random()*41)|0)-20,dy=((Math.random()*21)|0)-10;
       ctx.globalAlpha=alpha; ctx.setTransform(sx,0,0,sy,sx<0?NOISE.W:0,sy<0?NOISE.H:0);
       ctx.drawImage(f,dx,dy); ctx.drawImage(f,dx<=0?NOISE.W+dx:dx-NOISE.W,dy); ctx.drawImage(f,dx,dy<=0?NOISE.H+dy:dy-NOISE.H); ctx.drawImage(f,dx<=0?NOISE.W+dx:dx-NOISE.W,dy<=0?NOISE.H+dy:dy-NOISE.H); };
     blit(fr[i],1); blit(fr[(i+7+((Math.random()*9)|0))%fr.length],0.45);   // two frames cross-faded: continuous shimmer instead of stepped flips
     ctx.globalAlpha=1; ctx.setTransform(1,0,0,1,0,0);
     if(NOISE.still)t.snowDrawn=true; }
   if(any&&!NOISE.still){ NOISE.timer=true; requestAnimationFrame(snowFrame); } }
 // rAF-driven ticker with a time budget (~21 fps) — no setTimeout stutter, pauses in background tabs.
 function snowFrame(ts){ if(!NOISE.timer)return; if(ts-(NOISE.last||0)>=46){NOISE.last=ts;NOISE.timer=null;snowTick();return;} requestAnimationFrame(snowFrame); }
 function snowKick(){ if(NOISE.timer)return; if(NOISE.still){ for(const t of tiles.values())if(!t.frame&&t.noise&&!t.snowDrawn){snowTick();break;} return; } snowTick(); }
 // UX #1 (2026-12-03): the stage shows WHO IS HERE. A Duo/Triple preset decides how people are arranged
 // once enough of them are present; it never puts an empty "WAITING FOR…" seat on air while a live
 // host sits off-stage. One present host → full frame; two → duo; three → triple. The operator's box
 // order wins, then any other present host seat fills in. Spotlight (one box) and custom layouts
 // (grid/pip/manual) are left exactly as laid out. If nobody is present the seats show as placeholders.
 function edgeRects(n){ if(n<=1)return[{x:0,y:0,w:100,h:100}]; if(n===2)return[{x:0,y:0,w:50,h:100},{x:50,y:0,w:50,h:100}]; const t=100/3;return[{x:0,y:0,w:t,h:100},{x:t,y:0,w:t,h:100},{x:2*t,y:0,w:t,h:100}]; }
 function isModeLayout(layout){ if(!layout||layout.length<2||layout.length>3)return false; const R=edgeRects(layout.length); return layout.every((b,i)=>Math.abs(b.x-R[i].x)<1&&Math.abs(b.y-R[i].y)<1&&Math.abs(b.w-R[i].w)<1&&Math.abs(b.h-R[i].h)<1); }
 function slotPresent(slot){   // slot = 0-based box.slot; a tile still inside its drop grace counts as present so a blip never re-flows the stage
   if(snapshot.members.some(m=>m.slot===slot+1&&(m.role==='crew'&&m.ready||m.role==='guest'&&m.admitted)))return true;
   const t=tiles.get(slot); return !!(t&&t.frame&&t.dropTimer);
 }
 function effectiveLayout(scene){
   const layout=scene?.layout||[]; if(!isModeLayout(layout))return layout;
   // 2026-12-07: a Duo/Triple preset is filled by WHO IS LIVE, on or off air — hosts first (operator's box
   // order, then the other host seats), then admitted guests by slot. Three live hosts take all three
   // seats; a guest only gets a seat a host leaves empty. If nobody is live the preset shows as picked.
   const n=layout.length, seen=new Set(layout.map(b=>b.slot));
   const present=new Set(snapshot.members.filter(m=>m.slot&&(m.role==='crew'&&m.ready||m.role==='guest'&&m.admitted)).map(m=>m.slot-1));
   for(const t of tiles.values()) if(t.frame&&t.dropTimer&&t.slot) present.add(t.slot-1);   // inside drop grace = still here
   const hosts=[0,1,2].filter(s=>!seen.has(s)&&present.has(s)), guests=[...present].filter(s=>s>2).sort((a,b)=>a-b);
   const cands=layout.filter(b=>present.has(b.slot)).concat(hosts.concat(guests).map(s=>({id:'auto:'+s,slot:s,cover:true})));
   if(!cands.length)return layout;
   // The preset keeps its seat COUNT: live people fill the seats first; any seat left over shows the
   // preset's own empty host seat (static + NO CONNECTION) so Duo/Triple always look like Duo/Triple.
   const chosen=cands.slice(0,n); for(const b of layout){ if(chosen.length>=n)break; if(!chosen.some(c=>c.slot===b.slot))chosen.push(b); }
   const R=edgeRects(chosen.length);
   return chosen.map((b,i)=>({...b,x:R[i].x,y:R[i].y,w:R[i].w,h:R[i].h,z:i+1}));
 }
 function render(){
   if(!snapshot)return;
   const program=snapshot.program,scene=program.scenes.find(s=>s.id===program.activeSceneId),keep=new Set();
   document.body.style.background=program.brand.background;
   const seenSlots=new Set();
   for(const box of effectiveLayout(scene)){
     // N9: key by slot (stable across mode switches), but a SECOND box for the same slot (manual
     // add/drag) falls back to its box.id so it renders as its own tile instead of collapsing.
     const key=seenSlots.has(box.slot)?'box:'+box.id:box.slot;seenSlots.add(box.slot);keep.add(key);let tile=tiles.get(key);   // audit 1.5: key tiles by SLOT (stable) not box.id (regenerated on every layout switch) so mode changes restyle in place instead of remounting the VDO iframe
     if(!tile){const el=document.createElement('div');el.className='tile';const wait=document.createElement('div');wait.className='waiting';const noise=document.createElement('canvas');noise.className='snow';noise.width=NOISE.W;noise.height=NOISE.H;const wtxt=document.createElement('span');wtxt.className='wtxt';wait.append(noise,wtxt);const name=document.createElement('div');name.className='name';el.append(wait,name);container.appendChild(el);tile={el,wait,wtxt,noise,name,frame:null,streamID:null};tiles.set(key,tile);}
     tile.slot=box.slot+1;tile.box=box;
     Object.assign(tile.el.style,{left:box.x+'%',top:box.y+'%',width:box.w+'%',height:box.h+'%',zIndex:box.z,borderRadius:program.brand.radius+'px'});
     const member=snapshot.members.find(m=>m.slot===tile.slot&&(m.role==='crew'&&m.ready||m.role==='guest'&&m.admitted));
     tile.name.textContent=member?.name||(['RJ','Greg','Rafa'][box.slot])||box.label||'Guest';tile.name.hidden=!program.brand.labels;
     const streamID=member?.streamID||null;
     if(streamID){
       if(tile.dropTimer){clearTimeout(tile.dropTimer);tile.dropTimer=null;}
       if(tile.streamID!==streamID) mountView(tile,box,streamID);
       tile.wtxt.textContent='CONNECTING';   // audit 4.2: shared vocabulary
     } else {
       // presence blip: keep the live iframe through a short grace so a reconnecting host doesn't black out on air; same seat returns with the same streamID (seamless). Sustained absence tears it down.
       if(tile.frame && !tile.dropTimer){
         tile.dropTimer=setTimeout(()=>{tile.frame?.remove();tile.frame=null;tile.el.classList.remove('has-frame');tile.streamID=null;tile.dropTimer=null;tile.wtxt.textContent='NO CONNECTION';snowKick();},DROP_GRACE_MS);
       } else if(!tile.frame){ tile.streamID=null;tile.wtxt.textContent='NO CONNECTION'; }
     }
     volume(tile);
   }
   for(const [key,tile] of tiles)if(!keep.has(key)){if(tile.dropTimer)clearTimeout(tile.dropTimer);tile.el.remove();tiles.delete(key);}
   snowKick();
   const holdVisible=program.standby||!!fatalMsg||(interrupted&&monitor);   // audit 1.1: OBS (!monitor) shows the hold only for a real standby/fatal, never a transient control blip
   standby.hidden=!holdVisible; snowKick();
   { const sb=document.getElementById('standby-brand'); if(sb){ if(holdVisible&&!sb.dataset.on){ sb.dataset.on='1'; sb.src='rawoverlay.html?pos=tl&margin=0&w=150&tagline=SESSIONS&interval=16&onload=1'; } else if(!holdVisible&&sb.dataset.on){ delete sb.dataset.on; sb.src='about:blank'; } } }   /* standby wordmark = the animated .RAW> overlay, loaded only while standby is up */
   message.textContent=fatalMsg||(program.standby?'Be right back':'Studio connection interrupted');
   logoBug(program.logo);
   // feature: show the session/episode metadata on the standby screen ("S2 · E14 · Title")
   const subEl=document.getElementById('standby-sub');
   if(subEl){const ep=program.episode||{};const line=[ep.season&&('S'+ep.season),ep.number&&('E'+ep.number),ep.title].filter(Boolean).join(' · ');subEl.textContent=line||'Standing by';}
   standbyTone(program.standby);   // TV-style standby tone on the OBS output when standby is live
 }
 // Liveness watchdog: poll each live tile for stats, and rebuild any iframe that never
 // produced a first frame or whose frame counter has stalled while its member is still on
 // air. A cooldown prevents reload loops (and protects the OBS output from flicker).
 function watchdog(){
   const now=Date.now();
   for(const tile of tiles.values()){
     if(!tile.frame||!tile.streamID)continue;
     tile.frame.contentWindow?.postMessage({getStats:true},'https://vdo.ninja');
     // audit 2.6: exponential backoff 15→30→60s. A host who legitimately turned their camera off
     // stops advancing frames and would otherwise be remounted every 15s forever; the backoff caps
     // that at once a minute, and a frame advance (see the message handler) resets the count so a
     // genuinely recovered feed gets fast 15s recovery again.
     const cooldown=Math.min(60000, REMOUNT_COOLDOWN_MS*Math.pow(2, tile.remountCount||0));
     if(!memberPresent(tile.streamID) || now-tile.remountAt<cooldown)continue;
     const noFirstFrame = !tile.connected && now-tile.mountAt>FIRST_FRAME_MS;
     const stalled = tile.connected && tile.frames>0 && now-tile.framesAt>STALL_MS;
     if(noFirstFrame||stalled){
       const reason=stalled?'stalled':'no-first-frame';
       tile.remountCount=(tile.remountCount||0)+1;
       console.info('[program] remount',tile.streamID,reason,'#'+tile.remountCount);
       tile.wtxt.textContent=stalled?'RECONNECTING':'NO CAMERA';   // audit 4.2: shared vocabulary
       mountView(tile,tile.box,tile.streamID);
     }
   }
 }
 client.addEventListener('state',e=>{snapshot=e.detail;offline=false;interrupted=false;fatalMsg='';clearTimeout(offlineTimer);offlineTimer=null;render();});
 client.addEventListener('offline',()=>{offline=true;if(monitor&&!offlineTimer)offlineTimer=setTimeout(()=>{interrupted=true;render();},OFFLINE_CARD_MS);render();});   // audit 1.1: only the console monitor shows an interruption card, and only after a grace window; OBS keeps the last frame live
 client.addEventListener('fatal',e=>{offline=true;fatalMsg=e.detail;render();});
 // React to VDO readiness + stats messages: iframe load can precede media initialization.
 window.addEventListener('message',e=>{
   if(e.origin!=='https://vdo.ninja')return;
   for(const tile of tiles.values()){
     if(tile.frame?.contentWindow!==e.source)continue;
     if(['video-created','video-added','view-connection','loaded','joined-room'].includes(e.data?.action)){tile.connected=true;volume(tile);}
     if(e.data?.stats){const fc=frameCount(e.data.stats);if(fc>=0){tile.connected=true;if(fc!==tile.frames){tile.frames=fc;tile.framesAt=Date.now();tile.remountCount=0;}}}   // audit 2.6: a live, advancing feed resets the remount backoff
   }
 });
 const timer=setInterval(()=>{for(const tile of tiles.values())volume(tile);},2000);
 const guard=setInterval(watchdog,5000);   // audit 2.6: getStats every 5s (was 3s)
 const clockEl=document.getElementById('standby-clock');
 const clock=setInterval(()=>{if(!clockEl)return;const d=new Date(),p=n=>String(n).padStart(2,'0');clockEl.textContent=p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());},1000);
 window.addEventListener('pagehide',()=>{clearInterval(timer);clearInterval(guard);clearInterval(clock);standbyTone(false);client.close();});
 client.connect();
})();
