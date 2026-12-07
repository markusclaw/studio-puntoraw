/* Exactly one strip per canonical host seat, plus admitted guests. */
(function(){
 function ready(){
   const panel=document.querySelector('.program-panel'),stage=panel?.querySelector('.stage-shell');if(!stage)return;
   const desk=document.createElement('section');desk.className='raw-desk';desk.innerHTML='<div class="raw-desk__head"><span class="raw-desk__title">CONTROL DESK</span><span class="raw-desk__hint">Program levels · OBS shared feed</span><button type="button" class="raw-desk__toggle" aria-label="Collapse the control desk">▾</button></div><div class="raw-desk__monitor"><span class="raw-desk__monlabel">MONITOR</span><button type="button" class="raw-monbtn">Hosts</button><div class="raw-knob" role="slider" tabindex="0" aria-label="Monitor level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" title="Headphone level for the host conversation — drag up/down, scroll, or arrow keys"><i></i></div><span class="raw-lcd raw-knob__lcd">0.0</span><span class="raw-desk__monhint">what you hear · not the program</span></div><div class="raw-desk__rack"></div><div class="raw-desk__enc"><span class="raw-desk__enclab">Encoder</span><span class="raw-lcd" data-enc="encoder">OBS · —</span><span class="raw-desk__enclab">Bitrate</span><span class="raw-lcd" data-enc="bitrate">—</span><span class="raw-desk__enclab">Dropped</span><span class="raw-lcd" data-enc="dropped">—</span><span class="raw-desk__enclab">Rec</span><span class="raw-lcd" data-enc="rec">—</span></div>';stage.after(desk);
   const rack=desk.querySelector('.raw-desk__rack');let sig='',snapshot=null;
   const dB=v=>v<=0?'-∞':((20*Math.log10(v/100)).toFixed(1).replace('-0.0','0.0'));   // 100 = unity (0.0 dB), 0 = -∞
   // desk v3: the MONITOR knob — the one continuous control the desk owns (headphone level of the hosts'
   // conversation, VDO {volume}). Drag up/down (1 px = 1 %), scroll, arrow keys. Not room state: local to you.
   (function(){
     const knob=desk.querySelector('.raw-knob'),lcd=desk.querySelector('.raw-knob__lcd');if(!knob)return;
     const get=()=>window.rawHostCam?.monitorLevel?.()??100, set=v=>{window.rawHostCam?.setMonitorLevel?.(v);draw();};
     function draw(){const v=get();knob.style.setProperty('--rot',(-135+v*2.7)+'deg');knob.setAttribute('aria-valuenow',String(v));lcd.textContent=dB(v);knob.classList.toggle('is-off',!window.rawHostCam?.isPublishing?.());}
     let drag=null;
     knob.addEventListener('pointerdown',e=>{drag={y:e.clientY,v:get()};knob.setPointerCapture(e.pointerId);e.preventDefault();});
     knob.addEventListener('pointermove',e=>{if(!drag)return;set(drag.v+(drag.y-e.clientY));});
     knob.addEventListener('pointerup',()=>{drag=null;});knob.addEventListener('pointercancel',()=>{drag=null;});
     knob.addEventListener('wheel',e=>{e.preventDefault();set(get()+(e.deltaY<0?3:-3));},{passive:false});
     knob.addEventListener('keydown',e=>{const k=e.key;if(k==='ArrowUp'||k==='ArrowRight'){set(get()+(e.shiftKey?10:1));e.preventDefault();}else if(k==='ArrowDown'||k==='ArrowLeft'){set(get()-(e.shiftKey?10:1));e.preventDefault();}else if(k==='Home'){set(100);e.preventDefault();}else if(k==='End'){set(0);e.preventDefault();}});
     knob.addEventListener('dblclick',()=>set(100));
     window.addEventListener('raw-hostcam-state',draw);draw();
   })();
   // Encoder readouts: filled by a future OBS bridge (raw-encoder-state event); until then they read "—".
   window.addEventListener('raw-encoder-state',e=>{const d=e.detail||{};for(const el of desk.querySelectorAll('[data-enc]')){const k=el.dataset.enc;if(d[k]!=null){el.textContent=d[k];el.classList.toggle('on',!!d[k+'On']);}}});
   // Collapsible desk: on compact/short laptops nest the mixer so the stage keeps the
   // height. Click the header to toggle; the choice is remembered per browser. Default
   // collapsed on compact screens unless the operator has set a preference.
   (function(){
     const head=desk.querySelector('.raw-desk__head'),tog=desk.querySelector('.raw-desk__toggle');
     const compact=window.matchMedia('(max-width:1440px), (max-height:860px)').matches;
     let saved=null; try{saved=localStorage.getItem('raw.ui.desk');}catch(e){}
     const set=c=>{desk.dataset.collapsed=c?'true':'false';tog.textContent=c?'▸':'▾';tog.setAttribute('aria-expanded',String(!c));};
     set(saved==null ? compact : saved==='1');
     head.style.cursor='pointer';
     head.addEventListener('click',()=>{const c=desk.dataset.collapsed!=='true';set(c);try{localStorage.setItem('raw.ui.desk',c?'1':'0');}catch(e){}});
   })();
   // fable §1: the MONITOR control — what YOU hear in your headphones (the hosts' conversation on the
   // hostcam iframe), separate from the PROGRAM mutes (what OBS sends). Not gated by who holds control;
   // it is a local, per-operator preference. Disabled until your camera/mic publisher is live, since
   // that iframe is the receive channel there is nothing to monitor without it.
   (function(){
     const mbtn=desk.querySelector('.raw-monbtn');if(!mbtn)return;
     function syncMon(){const hc=window.rawHostCam,pub=!!hc&&hc.isPublishing(),muted=!!hc&&hc.monitorMuted();
       mbtn.disabled=!pub;mbtn.textContent=muted?'Off':'Hosts';mbtn.dataset.state=muted?'off':'on';mbtn.setAttribute('aria-pressed',String(!muted));
       mbtn.title=pub?(muted?'You are NOT hearing the other hosts — click to listen':'You hear the other hosts — click to mute your monitor'):'Join your camera/mic first to monitor the other hosts';}
     mbtn.addEventListener('click',()=>{const hc=window.rawHostCam;if(!hc||!hc.isPublishing())return;hc.setMonitor(!hc.monitorMuted());});
     window.addEventListener('raw-hostcam-state',syncMon);
     syncMon();
   })();
   // Approx program VU: peak input level across unmuted contributing channels (not a measured output tap).
   function programLevel(){if(!snapshot||snapshot.program.masterMuted)return 0;let peak=0;for(const m of (snapshot.members||[])){if(m.role!=='crew'&&!m.admitted)continue;const mx=snapshot.program.mix[String(m.slot)];if(mx&&mx.muted)continue;const s=window.studioApp?.state.sources.get(m.streamID);if(s&&!s.disconnected)peak=Math.max(peak,s.loudness||0);}return Math.min(100,peak);}
   function channels(){return [{slot:1,name:'RJ'},{slot:2,name:'Greg'},{slot:3,name:'Rafa'},...(snapshot?.members||[]).filter(m=>m.role==='guest'&&m.admitted).map(m=>({slot:m.slot,name:m.name})),{slot:'master',name:'MASTER'}];}
   function send(slot,change){if(window.rawCanControl())window.RawHost.send({type:'mix',slot,...change});}
   function render(){
     const chs=channels(),next=JSON.stringify(chs);
     if(sig!==next){sig=next;rack.replaceChildren();for(const ch of chs){
       const strip=document.createElement('div');strip.className='raw-strip'+(ch.slot==='master'?' raw-strip--master':'');strip.dataset.slot=ch.slot;
       const name=document.createElement('div');name.className='raw-strip__name';const nm=document.createElement('span');nm.className='raw-strip__label';nm.textContent=ch.name;nm.title=ch.name;name.appendChild(nm);const led=document.createElement('i');led.className='raw-led';led.setAttribute('aria-hidden','true');name.appendChild(led);   // desk v3: seat-state LED on the scribble strip
       strip.innerHTML='<div class="raw-strip__body"><input type="range" class="raw-fader" min="0" max="100" value="100" orient="vertical"><div class="raw-vu"><span class="raw-vu__fill"></span></div><div class="raw-scale" aria-hidden="true"><span>+6</span><span>0</span><span>-12</span><span>-∞</span></div></div><span class="raw-lcd raw-strip__lcd" title="Program gain">0.0</span><div class="raw-strip__btns"><button type="button" class="raw-mbtn" title="Mutes this channel in the OBS/program feed — not what you hear">PROGRAM</button></div><div class="raw-strip__state"></div>';   // fable §1: relabelled MUTE→PROGRAM so it is never confused with the MONITOR (what you hear)
       strip.prepend(name);const f=strip.querySelector('input');f.setAttribute('aria-label',ch.name+' program level');
       // audit 2.5: 150ms debounce while dragging (was 80ms → ~12 sends/s) plus a guaranteed
       // final send on release, so the room never storms yet always lands the released value.
       let debounce;f.addEventListener('input',()=>{const l=strip.querySelector('.raw-strip__lcd');if(l)l.textContent=dB(+f.value);clearTimeout(debounce);debounce=setTimeout(()=>send(ch.slot,{gain:+f.value}),150);});   // LCD tracks the cap while dragging
       f.addEventListener('change',()=>{clearTimeout(debounce);send(ch.slot,{gain:+f.value});});
       strip.querySelector('button').addEventListener('click',()=>send(ch.slot,{muted:ch.slot==='master'?!snapshot.program.masterMuted:!snapshot.program.mix[ch.slot]?.muted}));rack.appendChild(strip);
     }}
     if(!snapshot)return;
     const can=window.rawCanControl();for(const strip of rack.children){const slot=strip.dataset.slot,master=slot==='master',mix=master?{gain:snapshot.program.master,muted:snapshot.program.masterMuted}:(snapshot.program.mix[slot]||{gain:100,muted:false});
       const f=strip.querySelector('input');if(document.activeElement!==f)f.value=mix.gain;f.disabled=!can;const b=strip.querySelector('button');b.disabled=!can;b.classList.toggle('on',mix.muted);b.setAttribute('aria-pressed',String(mix.muted));
       const member=snapshot.members.find(m=>m.slot===+slot),src=member&&window.studioApp?.state.sources.get(member.streamID);
       // audit 4.2: the strip shows the same canonical seat state as the card/tile/pill.
       let seat=window.RawSeat&&window.RawSeat.compute({present:!!member,reconnecting:src?.disconnected,cam:src?!src.videoMuted:false,live:!!(src&&!src.disconnected&&!src.videoMuted)});
       // UX #2: for MY seat the publisher is the truth (it knows whether the camera is up); the director's view of me lags it.
       const me=window.RawHost?.state?.().clientId, hc=window.RawHostCam;
       if(member&&me&&member.id===me&&hc&&window.RawSeat){ if(hc.state==='off')seat=window.RawSeat.states.nocam; else if(hc.state==='connecting')seat=window.RawSeat.states.connecting; else if(hc.camOff)seat=window.RawSeat.states.nocam; }
       strip.querySelector('.raw-strip__state').textContent=master?'Program':mix.muted?'Muted':(seat?seat.short:(src&&!src.disconnected?'LIVE':'ABSENT'));
       // desk v3: one LED per strip carries the seat state (green live · amber connecting/reconnecting · red muted · off absent); the strip dims when absent.
       const key=master?(snapshot.program.masterMuted?'muted':'live'):mix.muted?'muted':(seat?seat.key:'absent');
       strip.dataset.seat=key; strip.dataset.offline=String(!master&&key==='absent');
       strip.querySelector('.raw-vu__fill').style.height=(master?programLevel():Math.min(100,src?.loudness||0))+'%';
       const lcd=strip.querySelector('.raw-strip__lcd');if(lcd)lcd.textContent=mix.muted?'MUTE':dB(mix.gain);
     }
   }
   window.addEventListener('raw-room-state',e=>{snapshot=e.detail;render();});
   window.addEventListener('raw-hostcam-state',()=>{if(snapshot)render();});   // UX #2: my own feed state changed → redraw my strip. Direct listener: NEVER re-dispatch raw-room-state (hostcam auto-starts on it → infinite loop, found 2026-12-03)
   setInterval(render,1000);render();
   // Meters tick on their own clock (~12 fps) with a ballistic fall, independent of the 1 s state
   // render — before this the VU only moved once a second ("laggy", found live 2026-12-03). Only the
   // fill heights are touched here; everything else stays on render().
   const shown=new Map();
   function meterTick(){
     if(snapshot){
       const members=snapshot.members||[];
       for(const strip of desk.querySelectorAll('.raw-strip[data-slot]')){
         const slot=strip.dataset.slot, master=slot==='master';
         let target=0;
         if(master) target=programLevel();
         else { const m=members.find(x=>String(x.slot)===slot&&(x.role==='crew'||x.admitted)); const src=m&&window.studioApp?.state.sources.get(m.streamID); const mx=snapshot.program.mix[slot]; target=(src&&!src.disconnected&&!(mx&&mx.muted))?Math.min(100,src.loudness||0):0; }
         const prev=shown.get(slot)||0, next=target>prev?target:Math.max(target,prev-6);   // instant attack, ~0.5 s fall from full
         shown.set(slot,next);
         const fill=strip.querySelector('.raw-vu__fill'); if(fill) fill.style.height=next+'%';
       }
     }
     setTimeout(meterTick,80);
   }
   meterTick();
 }
 document.readyState==='loading'?document.addEventListener('DOMContentLoaded',ready):ready();
})();
