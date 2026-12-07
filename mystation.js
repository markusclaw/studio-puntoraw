/* MY STATION (2026-12-07). One pinned module at the top of Crew & Guests that is YOURS no matter who
   holds room control: a live preview of your own camera (the publisher iframe itself — no extra
   connection), your Join/Mic/Camera strip (from hostcam.js), your headphone MONITOR row (moved here
   from the control desk — it is what YOU hear), and your own seat card (adopted from the roster, so
   its state line, VU and OPEN / SEAT LINK keys keep working). Everyone else is listed below it, in
   seat order; the Markus AI card drops below the human hosts. Nothing here goes through the
   director/control path. */
(function(){
 function ready(fn){document.readyState!=='loading'?fn():document.addEventListener('DOMContentLoaded',fn);}
 ready(function(){
  const panel=document.querySelector('.tab-panel[data-panel="sources"]'), list=document.getElementById('source-list');
  if(!panel||!list) return;
  const head=panel.querySelector('.panel-heading--section');
  const st=document.createElement('section'); st.id='raw-mystation'; st.className='raw-ms'; st.dataset.state='off';
  st.innerHTML='<div class="raw-ms__head"><span class="raw-ms__title">My station</span><span class="raw-ms__who">No seat</span><span class="raw-ms__ctrl" hidden>Control</span><span class="raw-ms__state" data-state="off">OFF</span></div>'
    +'<div class="raw-ms__preview" id="raw-mystation-preview"><div class="raw-ms__nocam"><i class="las la-video-slash"></i><span>Camera not joined</span></div><div class="raw-ms__camoff">CAMERA OFF</div></div>'
    +'<div class="raw-ms__card"></div>';
  if(head&&head.parentNode) head.parentNode.insertBefore(st,head.nextSibling); else panel.prepend(st);
  // Adopt the "Your feed" strip (hostcam.js builds it) and the MONITOR row (desk.js builds it).
  const strip=document.querySelector('.raw-selfcam'); if(strip){ strip.classList.add('raw-ms__strip'); st.insertBefore(strip, st.querySelector('.raw-ms__card')); }
  const mon=document.querySelector('.raw-desk__monitor'); if(mon){ mon.classList.add('raw-ms__monitor'); st.insertBefore(mon, st.querySelector('.raw-ms__card')); }
  // Markus (AI crew) sits below the human roster.
  const ai=panel.querySelector('.crew-card--ai'); if(ai) list.after(ai);
  // Greenroom tray (host.js's .raw-knock: waiting / in studio / denied) docks at the bottom of the panel
  // instead of floating over the roster. host.js builds it at init; if it is not there yet, catch it later.
  function dock(){ const k=document.querySelector('.raw-knock'); if(k&&k.parentElement!==panel){ k.classList.add('raw-ms__knock'); panel.appendChild(k); } }
  dock(); new MutationObserver(dock).observe(document.body,{childList:true});
  // Your own seat card: app.js rebuilds the roster on every poll; pull your card out each time.
  const slot=st.querySelector('.raw-ms__card');
  function me(){ try{ const rs=window.RawHost?.state(), s=window.RawHost?.snapshot(); return rs&&s?s.members.find(m=>m.id===rs.clientId):null; }catch(e){ return null; } }
  function adopt(){
    const m=me();
    const c=list.querySelector('.source-card[data-self="true"]') || (m&&m.slot ? list.querySelector('.source-card[data-slot="'+m.slot+'"]') : null);
    if(c){ c.dataset.self='true'; slot.replaceChildren(c); }
    else if(list.children.length) slot.replaceChildren();   // roster re-rendered without us (left the seat)
  }
  new MutationObserver(adopt).observe(list,{childList:true}); adopt();
  // Head: who you are + publish state.
  const who=st.querySelector('.raw-ms__who'), stateEl=st.querySelector('.raw-ms__state');
  function sync(){
    const hc=window.RawHostCam||{}, s=hc.state||'off', m=me();
    who.textContent=m?(m.name+' · Slot '+m.slot):'No seat'; st.querySelector('.raw-ms__ctrl').hidden=!window.rawCanControl?.();
    stateEl.dataset.state=s; stateEl.textContent=s==='live'?'LIVE':s==='connecting'?'CONNECTING':'OFF';
    st.dataset.state=s; st.dataset.camoff=hc.camOff?'true':'false'; st.dataset.mic=hc.micMuted?'muted':'on';
  }
  // Self preview: a tiny VDO *view* of your own stream (video only, no audio, 250 kbps), mounted while you
  // publish. Not the publisher iframe: that one also receives the other hosts/guests and paints their video in.
  const prev=st.querySelector('.raw-ms__preview'); let selfFrame=null, selfSid=null;
  function selfView(){
    const hc=window.rawHostCam, api=window.rawLive, sid=hc&&hc.isPublishing()&&hc.streamID(), room=api&&api.room(), pw=api&&api.password();
    if(sid&&room&&pw){
      if(selfFrame&&selfSid===sid) return;
      if(selfFrame) selfFrame.remove();
      const q=new URLSearchParams({room,view:sid,solo:'1',cleanoutput:'',autostart:'',cover:'1',noaudio:'',mutespeaker:'',nocontrolbar:'',hideheader:'',videobitrate:'250',scale:'35',password:pw});
      selfFrame=document.createElement('iframe'); selfFrame.className='raw-ms__self'; selfFrame.allow='autoplay'; selfFrame.title='Your camera'; selfFrame.src='https://vdo.ninja/?'+q;
      prev.appendChild(selfFrame); selfSid=sid;
    } else if(selfFrame){ selfFrame.remove(); selfFrame=null; selfSid=null; }
  }
  window.addEventListener('raw-hostcam-state',()=>{sync();selfView();}); window.addEventListener('raw-room-state',()=>{sync();adopt();selfView();}); window.addEventListener('raw-room-secrets',selfView); sync(); selfView();
 });
})();
