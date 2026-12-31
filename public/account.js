(() => {
  const $ = id=>document.getElementById(id);
  const dialog = $('rfSettings'), message = dialog.querySelector('[role=status]');
  const channel = typeof BroadcastChannel==='function' ? new BroadcastChannel('rfq-session') : null;
  const root = document.documentElement;
  let stopped=false, expiry, watchdog, identity, generation=0;
  function leave(reason='expired', broadcast=false) {
    if (stopped) return;
    stopped=true;
    clearTimeout(expiry);
    clearInterval(watchdog);
    window.dispatchEvent(new Event('rfq-stop'));
    if (broadcast) channel?.postMessage('logout');
    const day = new URLSearchParams(location.search).get('day');
    const params = new URLSearchParams();
    if (/^\d{4}-\d\d-\d\d$/.test(day)) params.set('day',day);
    if (reason) params.set(reason,'1');
    root.replaceChildren();
    location.replace('/login'+(params.size?'?'+params:''));
  }
  if (channel) channel.onmessage=()=>leave();
  window.addEventListener('rfq-expired',()=>leave());
  async function api(url,method='GET',data) {
    const res = await fetch(url,{
      method,cache:'no-store',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','X-RFQ-Request':'1'},
      body:data && JSON.stringify(data)
    });
    if (res.status===401) leave();
    const result=await res.json();
    if (!res.ok) throw new Error(result.error);
    return result;
  }
  function display(user) {
    identity=user;
    $('rfIdentity').textContent=user.name+' · '+(user.role==='admin'?'管理员':'员工');
    $('rfAdmin').hidden=user.role!=='admin';
  }
  async function check() {
    if (stopped || document.hidden) return;
    const round=++generation, started=Date.now();
    try {
      const user=await api('/api/me');
      if (stopped || generation!==round || document.hidden) return;
      if (identity && identity.id!==user.id) return location.reload();
      display(user);
      clearTimeout(expiry);
      const remaining=user.remainingMs-(Date.now()-started);
      if (remaining<=0) return leave();
      // A remembered session can exceed the maximum setTimeout delay.
      expiry=setTimeout(remaining>2e9?check:()=>leave(),Math.min(remaining,2e9));
      root.style.visibility='';
    } catch {
      if (generation===round && root.style.visibility==='hidden') leave();
    }
  }
  function conceal() {
    generation++;
    root.style.visibility='hidden';
  }
  window.addEventListener('pagehide',conceal);
  window.addEventListener('pageshow',e=>{ if (e.persisted) check(); });
  document.addEventListener('visibilitychange',()=>document.hidden?conceal():check());
  watchdog=setInterval(check,15000);
  conceal();
  check();

  function invitation({invite,code}) {
    const date=invite && new Date(invite.expires).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    $('rfQuota').textContent=invite?'剩余 '+invite.remaining+' 个名额 · 北京时间 '+date+' 到期':'暂无邀请码';
    $('rfRevoke').hidden=!invite;
    $('rfAdmin').querySelector('button').textContent=invite?'重新生成':'生成邀请码';
    $('rfCode').textContent=dialog.open && code ? code : '';
  }
  let busy=false;
  async function run(operation) {
    if (busy || stopped) return;
    busy=true;
    message.textContent='';
    const buttons=dialog.querySelectorAll('button:not(.rf-close)');
    buttons.forEach(b=>b.disabled=true);
    try { await operation(); }
    catch (e) { message.textContent=e.name==='Error'?e.message:'连接中断，请稍后重试。'; }
    finally { busy=false; buttons.forEach(b=>b.disabled=false); }
  }
  $('rfAccount').onclick=()=>{
    dialog.showModal();
    run(async()=>{
      await check();
      if (identity?.role==='admin') invitation(await api('/api/invite'));
    });
  };
  dialog.querySelector('.rf-close').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    dialog.querySelectorAll('details').forEach(item=>item.open=false);
    dialog.querySelectorAll('form').forEach(form=>form.reset());
    $('rfCode').textContent=message.textContent='';
  };
  for (const form of dialog.querySelectorAll('form')) {
    form.onsubmit=event=>{
      event.preventDefault();
      run(async()=>{
        const data=Object.fromEntries(new FormData(form));
        if (form.closest('#rfAdmin')) {
          invitation(await api('/api/invite','POST',{hours:Number(data.hours),limit:Number(data.limit)}));
          return;
        }
        const result=await api('/api/me','PATCH',data);
        form.reset();
        if (result.login) return leave('changed',true);
        display({...identity,name:result.name});
        form.parentElement.open=false;
        message.textContent='用户名已修改。';
      });
    };
  }
  $('rfRevoke').onclick=()=>run(async()=>invitation(await api('/api/invite','DELETE',{})));
  $('rfLogout').onclick=()=>run(async()=>{
    await api('/api/logout','POST',{});
    leave('',true);
  });
})();
