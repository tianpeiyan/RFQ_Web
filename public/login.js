(() => {
  const form = document.querySelector('form');
  const {code,password} = form.elements;
  const submit = form.querySelector('button');
  const toggle = document.querySelector('.rf-switch');
  const message = form.querySelector('[role=alert]');
  const params = new URLSearchParams(location.search);
  const day = params.get('day');
  if (params.has('expired')) message.textContent='登录已失效，请重新登录。';
  if (params.has('changed')) message.textContent='密码已修改，请重新登录。';
  let signup = false;
  toggle.onclick = ()=>{
    signup = !signup;
    form.reset();
    message.textContent='';
    code.parentElement.hidden = code.disabled = !signup;
    code.required = signup;
    password.autocomplete = signup?'new-password':'current-password';
    password.placeholder = signup?'设置 10–128 个字符的密码':'';
    document.querySelector('h1').textContent = signup?'创建个人账号':'登录推荐日报';
    toggle.textContent = signup?'已有账号，返回登录':'首次使用';
    submit.textContent = signup?'注册并登录':'登录';
    document.title = document.querySelector('h1').textContent+' · RFQ 推荐日报';
    (signup?code:form.elements.name).focus();
  };
  form.onsubmit = async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled=toggle.disabled=true;
    message.textContent='';
    const data = Object.fromEntries(new FormData(form));
    data.remember = form.elements.remember.checked;
    if (/^\d{4}-\d\d-\d\d$/.test(day)) data.day=day;
    try {
      const res = await fetch(signup?'/api/register':'/api/login',{
        method:'POST',headers:{'Content-Type':'application/json','X-RFQ-Request':'1'},
        body:JSON.stringify(data)
      });
      const result = await res.json();
      if (!res.ok) { message.textContent=result.error; return; }
      form.reset();
      location.replace(result.day?'/?day='+encodeURIComponent(result.day):'/');
    } catch { message.textContent='连接中断，请稍后再试。'; }
    finally { submit.disabled=toggle.disabled=false; }
  };
})();
