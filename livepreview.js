/* v4: LIVE CARD PREVIEWS. The crew-card thumbnail used to be a getVideoFrame snapshot pulled from
   the director iframe once a second (a slideshow). Now each present host gets a real, tiny VDO view
   (scaled + 250 kbps, no audio) rendered BEHIND the card: app.js rebuilds the card list on every
   poll, and moving an <iframe> in the DOM reloads it, so the iframes live in a layer under the list
   and are only positioned over each card's preview box. The card goes see-through where the video is,
   so its own name badge, state chip and VU strip stay on top. Snapshots remain the fallback until
   the room key is known. */
(function(){
 const LIST=document.getElementById('source-list'); if(!LIST) return;
 const host=LIST.parentElement; if(getComputedStyle(host).position==='static') host.style.position='relative';
 const layer=document.createElement('div'); layer.id='raw-live-layer'; host.insertBefore(layer,LIST);
 const frames=new Map();   // streamID -> wrapper element
 function viewUrl(room,sid,pw){
   const q=new URLSearchParams({room,view:sid,solo:'1',cleanoutput:'',autostart:'',transparent:'',cover:'1',noaudio:'',mutespeaker:'',nocontrolbar:'',hideheader:'',videobitrate:'250',scale:'35'});
   if(pw)q.set('password',pw);
   return 'https://vdo.ninja/?'+q;
 }
 function mount(sid,room,pw){
   const w=document.createElement('div'); w.className='raw-live'; w.dataset.sid=sid;
   const f=document.createElement('iframe'); f.allow='autoplay'; f.title='live preview'; f.src=viewUrl(room,sid,pw);
   w.appendChild(f); layer.appendChild(w); frames.set(sid,w); return w;
 }
 function tick(){
   const api=window.rawLive; if(!api) return;
   const room=api.room(), pw=api.password(), sources=api.sources(); const seen=new Set();
   const hr=host.getBoundingClientRect();
   LIST.querySelectorAll('.source-card[data-source-id]').forEach(card=>{
     const sid=card.dataset.sourceId, src=sources.get(sid), prev=card.querySelector('.source-card__preview');
     const live=!!(src&&prev&&pw&&room&&!src.disconnected&&!src.videoMuted&&!src.queued&&!src.placeholder&&!src.sample&&src.streamID);
     if(src) src.live=live;
     card.dataset.live=live?'true':'false';
     if(!live) return;
     seen.add(sid);
     let w=frames.get(sid); if(!w) w=mount(sid,room,pw);
     const r=prev.getBoundingClientRect();
     if(r.width<2||r.height<2){ w.style.display='none'; return; }
     w.style.display='';
     w.style.width=r.width+'px'; w.style.height=r.height+'px';
     w.style.transform='translate('+(r.left-hr.left+host.scrollLeft)+'px,'+(r.top-hr.top+host.scrollTop)+'px)';
   });
   for(const [sid,w] of frames) if(!seen.has(sid)){ w.remove(); frames.delete(sid); const s=sources.get(sid); if(s) s.live=false; }
 }
 new MutationObserver(()=>tick()).observe(LIST,{childList:true,subtree:true});
 window.addEventListener('resize',tick); host.addEventListener('scroll',tick,{passive:true});
 (function raf(){ tick(); requestAnimationFrame(raf); })();   // 2026-12-07: per-frame tracking — the 300 ms poll let the overlay drift off its card while the panel scrolled/reflowed
 window.rawLivePreview={tick,frames};
})();
