(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const dates = $('reportDay');
  const day = dates.value;
  const followToday = !new URLSearchParams(location.search).get('day');
  dates.onchange = () => location.assign(dates.selectedIndex===0?'/':'/?day=' + dates.value);
  const batch = document.currentScript.dataset.batch;
  let stopped=false, poll;
  window.addEventListener('rfq-stop',()=>{ stopped=true; clearInterval(poll); });
  function checkSession(response) {
    if (response.status===401) window.dispatchEvent(new Event('rfq-expired'));
    if (stopped) throw new Error('请重新登录。');
  }
  if (!batch) {
    const text = $('pendingText');
    const hint = dates.options.length>1 ? text.textContent : '日报发布后会自动显示。';
    text.textContent=hint;
    async function checkPublication(){
      if(stopped||document.hidden)return;
      try{
        const res=await fetch('/api/today',{cache:'no-store',signal:AbortSignal.timeout(10000)});
        checkSession(res);
        if(!res.ok)throw new Error();
        const state=await res.json();
        if(state.ready || state.today!==day)location.replace('/');
        else text.textContent=hint;
      }catch{ text.textContent='暂时连不上日报主机，正在自动重试。'; }
    }
    poll=setInterval(checkPublication,30000);
    document.addEventListener('visibilitychange',checkPublication);
    return;
  }
  const api = '/api/comments/' + day;
  const tray = $('rfqFeedback'), list = $('commentList'), form = $('commentForm');
  const offer = $('commentOffer'), remove = $('trashNote'), save = $('saveNote');
  const input = form.querySelector('textarea'), error = form.querySelector('[role=alert]');
  const icon = () => $('noteIcon').content.firstElementChild.cloneNode(true);
  offer.prepend(icon());
  $('showNotes').prepend(icon());
  tray.hidden = false;

  let tipTimer;
  function tip(message, length = 3200) {
    const toast = $('noteStatus');
    clearTimeout(tipTimer);
    toast.textContent = message;
    toast.hidden = false;
    tipTimer = setTimeout(() => toast.hidden = true, length);
  }

  async function request(url, method = 'GET', payload) {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 10000);
    try {
      const response = await fetch(url, {
        method, signal: ac.signal, cache: 'no-store',
        headers: { 'X-RFQ-Request':'1', 'X-RFQ-Batch':batch, 'Content-Type':'application/json' },
        body: payload && JSON.stringify(payload)
      });
      checkSession(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '请求失败，请重试。');
      return result;
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError) throw new Error('连接中断，请检查网络后重试。');
      throw e;
    } finally { clearTimeout(timer); }
  }

  // Standalone reports may add their own copy controls before this script runs.
  document.querySelectorAll('.order .copy-link').forEach(button=>button.remove());
  document.querySelectorAll('.order .with-copy').forEach(el=>el.classList.remove('with-copy'));
  document.querySelectorAll('.order .copy-pair').forEach(pair=>pair.replaceWith(...pair.childNodes));

  // Measure offsets within one RFQ, excluding interactive controls.
  const blocks = new Map();
  function addBlock(key, el) {
    if (!el) return;
    el.dataset.noteBlock = key;
    blocks.set(key,el);
  }
  for (const row of document.querySelectorAll('tbody tr[id]')) addBlock(row.id,row);
  addBlock('title',document.querySelector('main h1'));
  addBlock('overview',document.querySelector('main .sub'));
  addBlock('period',document.querySelector('main .time'));
  addBlock('footer',document.querySelector('footer'));
  document.querySelectorAll('thead').forEach((head,i) => addBlock('table'+i,head));

  const ignored = 'button,svg,script,style,input,select,textarea';
  function plain(fragment) {
    fragment.querySelectorAll(ignored).forEach(el=>el.remove());
    return fragment.textContent;
  }
  function selection() {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return;
    const r = s.getRangeAt(0);
    const parent = r.commonAncestorContainer;
    const block = (parent.nodeType === 1 ? parent : parent.parentElement).closest('[data-note-block]');
    if (!block) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(block);
    prefix.setEnd(r.startContainer,r.startOffset);
    const raw = plain(r.cloneContents()), quote = raw.trim();
    if (!quote) return;
    const start = plain(prefix.cloneContents()).length + raw.length - raw.trimStart().length;
    return {anchor:block.dataset.noteBlock, start, end:start+quote.length, quote};
  }
  const sameSpan = (a,b) => a && b && a.anchor===b.anchor && a.end===b.end;
  const ref = a => a.anchor + '-' + a.end;
  const pinFor = a => a && document.querySelector('.rf-pin[data-at="'+ref(a)+'"]');
  let comments=[], active=null, mode='', confirms=false, composing=false, dragging=false, busy=false;
  let painted = new Set(), orphan = new Set(), fetching=false, offline=false, epoch=0;
  function pin(group,fresh) {
    const btn = document.createElement('button'), q = group[0];
    btn.type='button';
    btn.className='rf-pin'+(group.some(n=>n.id===fresh)?' rf-new':'');
    btn.dataset.at=ref(q);
    btn.setAttribute('aria-label','编辑评论 · '+q.quote.slice(0,70));
    btn.setAttribute('aria-expanded',String(mode==='edit' && sameSpan(q,active)));
    if (group.length>1) btn.dataset.more=group.length;
    btn.append(icon());
    btn.onclick = e => {
      e.preventDefault(); e.stopPropagation();
      if (busy) return;
      if (sameSpan(active,q) && (mode==='edit'||mode==='group')) { close(); return; }
      if (group.length===1) edit(q); else showList(q);
    };
    return btn;
  }

  // Only replace text nodes. Retain the original links, event handlers and open details.
  function paint(fresh) {
    const groups = new Map();
    for (const c of comments) {
      if (!groups.has(c.anchor)) groups.set(c.anchor,[]);
      groups.get(c.anchor).push(c);
    }
    if (mode==='edit' && active && !active.id) {
      if (!groups.has(active.anchor)) groups.set(active.anchor,[]);
      groups.get(active.anchor).push(active);
    }
    orphan.clear();
    for (const key of new Set([...painted,...groups.keys()])) {
      const root=blocks.get(key), entries=groups.get(key)||[];
      if(!root) { entries.forEach(c=>orphan.add(c.id)); continue; }
      root.querySelectorAll('.rf-pin').forEach(b=>b.remove());
      root.querySelectorAll('.rf-keep,mark.rf-mark').forEach(el=>el.replaceWith(...el.childNodes));
      root.normalize();
      if (!entries.length) continue;
      const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      const runs=[];
      let source='',node;
      while((node=walker.nextNode())) {
        if (node.parentElement.closest(ignored)) continue;
        runs.push({node,start:source.length});
        source+=node.data;
      }
      const live=entries.filter(q=>{
        if(source.slice(q.start,q.end)===q.quote)return true;
        orphan.add(q.id);return false;
      });
      for(const {node,start} of runs) {
        const stop=start+node.length;
        const ranges=live.filter(q=>q.start<stop && q.end>start);
        if (!ranges.length) continue;
        const cuts=new Set([start,stop]);
        ranges.forEach(q=>{cuts.add(Math.max(start,q.start));cuts.add(Math.min(stop,q.end))});
        const offsets=[...cuts].sort((a,b)=>a-b),pack=document.createDocumentFragment();
        for(let i=1;i<offsets.length;i++){
          const a=offsets[i-1],b=offsets[i],str=source.slice(a,b);
          const selected=ranges.filter(q=>q.start<=a&&q.end>=b);
          if(!selected.length){pack.append(str);continue}
          const mark = text => {
            const m=document.createElement('mark');
            m.className='rf-mark';
            if(selected.some(q=>q===active || (mode==='edit'&&active?.id && q.id===active.id)))m.classList.add('rf-active');
            m.textContent=text;return m;
          };
          const ending=selected.filter(q=>q.id && q.end===b);
          if(!ending.length){pack.append(mark(str));continue}
          const btn=pin(ending,fresh);
          const link=node.parentElement.closest('a,summary');
          if(link){
            pack.append(mark(str));
            if(link.matches('summary'))link.closest('details').before(btn);else link.after(btn);
          }else{
            const tail=Array.from(str).at(-1),init=str.slice(0,-tail.length);
            if(init)pack.append(mark(init));
            const hold=document.createElement('span');hold.className='rf-keep';
            hold.append(mark(tail),btn);pack.append(hold);
          }
        }
        node.replaceWith(pack);
      }
    }
    painted=new Set(groups.keys());
    $('noteCount').textContent=comments.length;
  }

  function close() {
    if(busy)return;
    const redraw=mode==='edit';
    mode='';active=null;composing=false;confirms=false;
    list.hidden=form.hidden=offer.hidden=true;
    $('showNotes').setAttribute('aria-expanded','false');
    if(redraw)paint();
  }
  function locate(){
    if(!mode)return;
    const box=mode==='offer'?offer:mode==='edit'?form:list;
    let rects=[];
    if(mode==='offer'){
      const s=window.getSelection();
      if(s?.rangeCount)rects=Array.from(s.getRangeAt(0).getClientRects()).filter(r=>r.width&&r.height);
    }else if(mode==='edit'&&!active.id){
      rects=Array.from(document.querySelectorAll('.rf-active')).flatMap(m=>Array.from(m.getClientRects()));
    }else{
      const target=mode==='all'?$('showNotes'):pinFor(active);
      if(target)rects=[target.getBoundingClientRect()];
    }
    const visible=rects.filter(r=>r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth);
    const fallback={top:innerHeight/2-15,bottom:innerHeight/2+15,left:innerWidth/2,right:innerWidth/2};
    if(!visible.length&&mode==='offer'){close();return}
    const first=visible[0]||fallback,last=visible.at(-1)||fallback;
    const w=box.offsetWidth,h=box.offsetHeight,above=first.top-h-9,below=last.bottom+9;
    const topSide=above>=8 && (mode==='offer'||below+h>innerHeight-8);
    const basis=topSide?first:last;
    const x=mode==='all'?basis.right-w:(basis.left+basis.right-w)/2;
    box.style.left=Math.max(8,Math.min(x,document.documentElement.clientWidth-w-8))+'px';
    box.style.top=Math.max(8,Math.min(topSide?above:below,innerHeight-h-8))+'px';
  }
  function offerSelection(){
    if(dragging||busy||(mode&&mode!=='offer'))return;
    const q=selection();
    if(!q){if(mode==='offer')close();return}
    mode='offer';active=q;offer.hidden=false;locate();
  }
  function resizeInput(){
    input.style.height='auto';
    input.style.height=Math.min(218,input.scrollHeight+3)+'px';
    save.disabled=busy || (!confirms&&!input.value.trim());
    locate();
  }
  function confirmDelete(on){
    confirms=on;
    $('deleteQuestion').hidden=!on;
    input.hidden=on;remove.hidden=on||!active.id;
    save.classList.toggle('rf-danger',on);
    save.textContent=on?'确认删除':'保存';
    resizeInput();
  }
  function edit(q){
    if(busy)return;
    close();window.getSelection()?.removeAllRanges();
    mode='edit';active=q;
    input.value=q.body||'';
    error.hidden=true;
    paint();
    form.hidden=false;
    confirmDelete(false);
    input.focus({preventScroll:true});
    input.setSelectionRange(input.value.length,input.value.length);
  }
  function unlock(flag){
    busy=flag;
    input.readOnly=flag;
    remove.disabled=$('cancelNote').disabled=save.disabled=flag;
    if(!flag&&mode==='edit')resizeInput();
  }
  async function commit(){
    if(mode!=='edit'||busy||composing||(!confirms&&!input.value.trim()))return;
    const q=active, del=confirms, creating=!q.id;
    const data=creating?{...q,body:input.value.trim()}:{revision:q.revision};
    if(!creating&&!del)data.body=input.value.trim();
    unlock(true);error.hidden=true;epoch++;
    try {
      const next=await request(creating?api:api+'/'+q.id,creating?'POST':del?'DELETE':'PATCH',data);
      comments=next.comments;
      unlock(false);mode='';active=null;form.hidden=true;confirms=false;
      paint(del?null:comments.find(c=>sameSpan(c,q))?.id);
      if(del)tip('评论已删除',1800);
    }catch(e){
      if(stopped)return;
      unlock(false);
      error.textContent=e.message;error.hidden=false;locate();
    }
  }
  function jump(c){
    const root=blocks.get(c.anchor);
    if(!root || orphan.has(c.id)){tip('这段原文已经变化，请核对评论引用。');edit(c);return}
    if(root.matches('tr') && !root.getClientRects().length){
      const exclude=root.closest('#excluded');
      const tabs=Array.from(document.querySelectorAll('.group button[data-p]'));
      (exclude?tabs.find(b=>b.dataset.p==='已排除'):tabs[0])?.click();
      $('reset')?.click();
    }
    const target=pinFor(c);
    if(target){
      target.closest('details')?.setAttribute('open','');
      target.scrollIntoView({block:'center',behavior:'instant'});
    }
    edit(c);
  }
  function showList(q=null){
    close();window.getSelection()?.removeAllRanges();
    active=q;mode=q?'group':'all';
    $('showNotes').setAttribute('aria-expanded',String(!q));
    const items=list.querySelector('.rf-items');
    items.replaceChildren();
    list.querySelector('strong').textContent=q?'此处的评论':'本期评论 · '+comments.length;
    const records=q?comments.filter(c=>sameSpan(q,c)):comments;
    if(!records.length){
      const p=document.createElement('p');
      p.textContent='还没有评论。选中日报里的一段文字，点击「评论」。';
      items.append(p);
    }
    for(const c of records){
      const entry=document.createElement('button');
      entry.className='rf-entry';entry.type='button';
      const label=document.createElement('strong'),quote=document.createElement('span'),body=document.createElement('span');
      label.textContent=(c.anchor.startsWith('R')?c.anchor:'日报')+(orphan.has(c.id)?' · 原文有变动':'');
      quote.className='rf-quote';quote.textContent=c.quote;
      body.className='rf-body';body.textContent=c.body;
      entry.append(label,quote,body);entry.onclick=()=>jump(c);items.append(entry);
    }
    list.hidden=false;list.scrollTop=0;locate();
  }

  async function sync(){
    if(stopped||busy||fetching||dragging||document.hidden||(mode&&mode!=='all'))return;
    const current=epoch;
    fetching=true;
    try{
      const next=await request(api);
      if(current!==epoch||busy||dragging||(mode&&mode!=='all'))return;
      if(followToday && next.today!==day){ location.replace('/');return; }
      if(offline)tip('已重新连接');
      offline=false;
      if(JSON.stringify(next.comments)===JSON.stringify(comments))return;
      comments=next.comments;paint();
      if(mode==='all')showList();
    }catch(e){
      if(stopped)return;
      if(!offline)tip(e.message,5500);
      offline=true;
    }finally{fetching=false}
  }
  offer.onmousedown=e=>e.preventDefault();
  offer.onclick=()=>{if(mode==='offer')edit(active)};
  remove.onclick=()=>{confirmDelete(true);$('cancelNote').focus({preventScroll:true})};
  $('cancelNote').onclick=()=>{if(confirms){confirmDelete(false);input.focus()}else{close();sync()}};
  save.onclick=commit;
  $('showNotes').onclick=()=>mode==='all'?close():showList();
  list.querySelector('button').onclick=close;
  input.oninput=resizeInput;
  input.oncompositionstart=()=>{composing=true};
  input.oncompositionend=()=>{composing=false};
  input.onkeydown=e=>{
    if(!e.isComposing&&!composing&&e.keyCode!==229&&e.key==='Enter'&&!e.shiftKey){
      e.preventDefault();commit();
    }
  };
  document.addEventListener('keydown',e=>{
    if(composing||e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'&&mode){
      e.preventDefault();
      if(confirms)confirmDelete(false);
      else {close();window.getSelection()?.removeAllRanges();sync()}
    }else if(mode==='offer'&&e.key==='Enter'){e.preventDefault();edit(active)}
  });
  document.addEventListener('pointerdown',e=>{
    if(e.target.closest('#rfqFeedback,.rf-pin,#showNotes'))return;
    if(mode)close();
    dragging=!!e.target.closest('[data-note-block]');
  },true);
  document.addEventListener('pointerup',()=>{dragging=false;requestAnimationFrame(offerSelection)});
  document.addEventListener('pointercancel',()=>{dragging=false});
  document.addEventListener('selectionchange',()=>{if(!dragging)requestAnimationFrame(offerSelection)});
  window.addEventListener('scroll',locate,{passive:true});
  window.addEventListener('resize',locate);
  document.addEventListener('visibilitychange',sync);
  window.addEventListener('focus',sync);
  sync();
  poll=setInterval(sync,6000);
})();
