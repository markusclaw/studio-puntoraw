/* TOP BAR (2026-12-07). The right cluster said the same thing three ways (CONTROL · RAFA, YOU: RAFA ·
   CONTROL, My Station) and kept two show-breakers (Pass control, Leave) a bare click away. Now:
     Room chip ● (connection LED)   ● OFF AIR 00:00:00   [ RAFA · SLOT 3 · CONTROL ▾ ]
   The identity chip's menu holds the rare actions. Nothing is re-implemented: host.js still renders its
   badge + controls (hidden), and every menu item proxies the real control, so confirms and the RJ-only
   takeover rule stay exactly as they are. */
(function(){
 function ready(fn){document.readyState!=='loading'?fn():document.addEventListener('DOMContentLoaded',fn);}
 ready(function(){
  const bar=document.querySelector('.topbar__status'); if(!bar) return;
  // connection LED → into the room chip
  const pill=document.getElementById('connection-status'), room=document.getElementById('room-copy');
  if(pill&&room){ pill.classList.add('raw-connled'); room.after(pill); }
  // identity chip
  const chip=document.createElement('div'); chip.className='raw-id'; chip.dataset.self='other';
  chip.innerHTML='<button type="button" class="raw-id__btn" aria-haspopup="menu" aria-expanded="false">'
    +'<span class="raw-id__dot" aria-hidden="true"></span><b class="raw-id__name">—</b><span class="raw-id__seat"></span><span class="raw-id__ctl"></span><i class="las la-angle-down raw-id__caret"></i></button>'
    +'<div class="raw-id__menu" role="menu" hidden></div>';
  bar.appendChild(chip);
  const btn=chip.querySelector('.raw-id__btn'), menu=chip.querySelector('.raw-id__menu');
  const nameEl=chip.querySelector('.raw-id__name'), seatEl=chip.querySelector('.raw-id__seat'), ctlEl=chip.querySelector('.raw-id__ctl');
  function hostCtl(){ return document.querySelector('.raw-host-controls'); }
  function me(){ try{ const rs=window.RawHost?.state(), s=window.RawHost?.snapshot(); return rs&&s?s.members.find(m=>m.id===rs.clientId):null; }catch(e){ return null; } }
  function holderName(){ const b=document.querySelector('.raw-host-badge .rh-name'); return b?b.textContent.trim():''; }
  function sync(){
    const rs=window.RawHost?.state(), m=me(), joined=!!(rs&&rs.name);
    const can=!!window.rawCanControl?.(), holder=holderName(), offline=joined&&rs.connected===false;
    chip.dataset.self=can?'host':'other'; chip.dataset.offline=offline?'true':'false'; chip.hidden=!joined;
    nameEl.textContent=rs?.name||'—';
    seatEl.textContent=m&&m.slot?'· Slot '+m.slot:(rs?.role==='guest'?'· Guest':'');
    ctlEl.textContent=can?'· Control':(holder&&holder!=='—'&&holder!=='unclaimed'&&holder!=='connecting…'?'· '+holder+' has control':'· No controller');
    if(!menu.hidden) build();
  }
  function item(label,cls,onClick,disabled){ const b=document.createElement('button'); b.type='button'; b.className='raw-id__item'+(cls?' '+cls:''); b.setAttribute('role','menuitem'); b.textContent=label; b.disabled=!!disabled; b.addEventListener('click',()=>{close();onClick();}); menu.appendChild(b); return b; }
  function sep(){ const s=document.createElement('div'); s.className='raw-id__sep'; menu.appendChild(s); }
  function build(){
    menu.replaceChildren(); const hc=hostCtl(); if(!hc) return;
    const sel=hc.querySelector('select'); const take=hc.querySelector('.rh-primary'); const leave=hc.querySelector('.rh-leave'); const refresh=document.getElementById('refresh-state');
    if(sel){ const opts=[...sel.options].filter(o=>o.value); if(opts.length){ opts.forEach(o=>item('Pass control '+o.textContent.trim(),'',()=>{ sel.value=o.value; sel.dispatchEvent(new Event('change')); })); } else item('Pass control — no other host ready','',()=>{},true); }
    if(take) item(take.textContent.trim(),take.disabled?'':'raw-id__item--take',()=>take.click(),take.disabled);
    sep();
    if(refresh) item('Refresh roster','',()=>refresh.click());
    if(leave) item('Leave studio…','raw-id__item--danger',()=>leave.click());
  }
  function open(){ build(); menu.hidden=false; btn.setAttribute('aria-expanded','true'); }
  function close(){ menu.hidden=true; btn.setAttribute('aria-expanded','false'); }
  btn.addEventListener('click',e=>{ e.stopPropagation(); menu.hidden?open():close(); });
  document.addEventListener('click',e=>{ if(!chip.contains(e.target)) close(); });
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') close(); });
  window.addEventListener('raw-room-state',()=>setTimeout(sync,0));   // after host.js render() has updated its (hidden) badge
  new MutationObserver(()=>sync()).observe(document.body,{childList:true,subtree:false});
  setInterval(sync,1500); sync();
 });
})();
