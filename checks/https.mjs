// Optional end-to-end check. Uses only ephemeral local listeners and synthetic data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app } from '../server.mjs';
import { fixture, secret, day, previous, tomorrow, batch } from './fixture.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const f=fixture();
const evidence=process.env.RFQ_EVIDENCE_DIR;
const shot=async(page,file)=>{
  if (!evidence) return;
  mkdirSync(evidence,{recursive:true});
  assert.equal(await page.locator('input[type=password]').evaluateAll(inputs=>inputs.some(i=>i.value)),false);
  assert.equal(await page.evaluate(()=>document.querySelector('#rfCode')?.textContent||''),'');
  await page.screenshot({path:join(evidence,file+'.png')});
};
let browser,proxy,base;
const errors=[];
async function device(mobile=false) {
  const context=await browser.newContext({ignoreHTTPSErrors:true,isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:390,height:844}:{width:1280,height:800}});
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if (url.origin===f.origin) return route.continue();
    if (url.href==='https://orders.example.com/demo') return route.fulfill({body:'模拟原单',contentType:'text/plain; charset=utf-8'});
    return route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',err=>errors.push(err.name));
  return page;
}
async function signIn(page,name,password,code) {
  if (code) {
    await page.click('.rf-switch');
    await page.fill('input[name=code]',code);
  }
  await page.fill('input[name=name]',name);
  await page.fill('input[name=password]',password);
  await page.check('input[name=remember]');
  await page.click('.rf-primary');
  await page.waitForSelector('#rfAccount');
}
const count=async(page,n)=>page.waitForFunction(n=>document.querySelector('#noteCount')?.textContent===String(n),n);
async function annotate(page,id,body) {
  await page.locator('#'+id+' td').first().evaluate(cell=>{
    const range=document.createRange();
    range.setStart(cell.firstChild,0);
    range.setEnd(cell.firstChild,3);
    const selection=getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.click('#commentOffer');
  await page.fill('#commentForm textarea',body);
  await page.click('#saveNote');
  await page.waitForSelector('#commentForm',{state:'hidden'});
}
try {
  const key=join(f.root,'test.key'),cert=join(f.root,'test.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=rfq.example.com','-keyout',key,'-out',cert],{stdio:'ignore'});
  proxy=createServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
    const upstream=request(base+req.url,{method:req.method,headers:{...req.headers,
      'x-forwarded-proto':'https','x-forwarded-for':'192.0.2.9'}},reply=>{
      res.writeHead(reply.statusCode,reply.headers);
      reply.pipe(res);
    });
    upstream.on('error',()=>res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve,reject)=>proxy.once('error',reject).listen(0,'127.0.0.1',resolve));
  f.origin='https://rfq.example.com:'+proxy.address().port;
  const initial=secret(),first=secret(),second=secret();
  // Populate the unmodified comments schema through the local, anonymous mode.
  const old=app({reports:f.reports,state:f.state,port:0,now:f.now});
  const {local}=await old.start();
  try {
    const res=await fetch(local+'/api/comments/'+previous,{method:'POST',
      headers:{Origin:local,'Content-Type':'application/json','X-RFQ-Request':'1','X-RFQ-Batch':batch(previous)},
      body:JSON.stringify({anchor:'R003',start:2,end:4,quote:'包装',body:'原有模拟评论'})});
    assert.equal(res.status,200);
  } finally { await old.stop(); }
  await f.initialize(initial);
  base=await f.start();
  browser=await chromium.launch({args:['--host-resolver-rules=MAP rfq.example.com 127.0.0.1','--no-proxy-server']});
  const admin=await device(), desktop=await device(), phone=await device(true);
  assert.equal((await admin.goto(f.origin)).status(),200);
  await shot(admin,'desktop-login');
  await signIn(admin,'admin',initial);
  await admin.click('#rfAccount');
  await admin.click('#rfAdmin summary');
  await admin.waitForSelector('#rfAdmin .rf-primary:enabled');
  await shot(admin,'desktop-invite');
  await admin.click('#rfAdmin .rf-primary');
  await admin.waitForSelector('#rfCode:not(:empty)');
  const code=await admin.textContent('#rfCode');
  await admin.click('.rf-close');
  await desktop.goto(f.origin+'/?day='+previous);
  await phone.goto(f.origin);
  await phone.click('.rf-switch');
  await shot(phone,'mobile-signup');
  await phone.click('.rf-switch');
  await signIn(desktop,'员工甲',first,code);
  assert.equal(await desktop.inputValue('#reportDay'),previous);
  await count(desktop,1);
  assert.equal(await desktop.locator('#R003 mark').allTextContents().then(parts=>parts.join('')),'包装');
  await desktop.click('#R003 .rf-pin');
  assert.equal(await desktop.inputValue('#commentForm textarea'),'原有模拟评论');
  await desktop.click('#cancelNote');
  console.log('通过 · 匿名模式写入的历史评论在云端位置和内容不变');
  await desktop.selectOption('#reportDay',day);
  await desktop.waitForURL(f.origin+'/');
  await signIn(phone,'员工乙',second,code);
  await phone.click('#rfAccount');
  assert.equal(await phone.isVisible('#rfAdmin'),false);
  await phone.waitForSelector('#rfLogout:enabled');
  await shot(phone,'mobile-account');
  await phone.click('.rf-close');
  console.log('通过 · 管理员发码、双端注册、历史返回和员工权限');
  const [order]=await Promise.all([desktop.waitForEvent('popup'),desktop.click('.order a')]);
  await order.waitForLoadState();
  assert.equal(order.url(),'https://orders.example.com/demo');
  await order.close();
  await annotate(desktop,'R003','请确认纸盒的展开尺寸。');
  await count(phone,1);
  await phone.click('#showNotes');
  await phone.click('.rf-entry');
  assert.equal(await phone.inputValue('#commentForm textarea'),'请确认纸盒的展开尺寸。');
  await phone.fill('#commentForm textarea','已补充尺寸要求。');
  await phone.click('#saveNote');
  await phone.waitForSelector('#commentForm',{state:'hidden'});
  await annotate(phone,'R004','展示架是否需要组装？');
  await count(desktop,2);
  await desktop.click('#showNotes');
  await desktop.getByText('已补充尺寸要求。').waitFor();
  await shot(desktop,'desktop-comments');
  await desktop.locator('.rf-entry').filter({hasText:'尺寸'}).click();
  await desktop.click('#trashNote');
  await desktop.click('#saveNote');
  await count(phone,1);
  await phone.click('#showNotes');
  await shot(phone,'mobile-comments');
  await phone.click('#showNotes');
  console.log('通过 · 模拟原单、两端划词、轮询同步、汇总定位、编辑和删除');
  f.advance(12*3600000);
  await desktop.locator('#pendingText').waitFor();
  assert.equal(await desktop.inputValue('#reportDay'),tomorrow);
  await desktop.selectOption('#reportDay',day);
  await desktop.waitForURL('**/?day='+day);
  await phone.locator('#pendingText').waitFor();
  f.publish(tomorrow);
  await phone.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await phone.locator('#showNotes').waitFor();
  assert.equal(await phone.inputValue('#reportDay'),tomorrow);
  assert.equal(await desktop.inputValue('#reportDay'),day);
  f.publish(day,'inc-20261225-083000');
  await desktop.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await desktop.getByText('日报已更新，请刷新页面。').waitFor();
  console.log('通过 · 北京跨日、待发布、自动载入、历史固定和批次提示');
  await desktop.click('#rfAccount');
  await desktop.click('#rfLogout');
  await desktop.waitForURL('**/login?day='+day);
  await desktop.goBack();
  await desktop.waitForSelector('.rf-login');
  assert.equal(await desktop.locator('#reportDay').count(),0);
  await signIn(desktop,'员工乙',second);
  await desktop.click('#rfAccount');
  await desktop.locator('summary').filter({hasText:'修改用户名'}).click();
  const change=desktop.locator('details[open]');
  await change.locator('[name=name]').fill('读者乙');
  await change.locator('[name=current]').fill(second);
  await change.locator('button').click();
  await desktop.getByText('用户名已修改。').waitFor();
  await desktop.locator('summary').filter({hasText:'修改密码'}).click();
  await change.locator('[name=current]').fill(second);
  await change.locator('[name=password]').fill(secret());
  await change.locator('button').click();
  await desktop.getByText('密码已修改，请重新登录。').waitFor();
  await phone.getByText('登录已失效，请重新登录。').waitFor({timeout:20000});
  f.advance(30*86400000);
  await admin.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await admin.getByText('登录已失效，请重新登录。').waitFor();
  assert.equal(await admin.locator('#reportDay').count(),0);
  assert.equal(await phone.locator('#reportDay').count(),0);
  assert.deepEqual(errors,[]);
  console.log('通过 · 退出后退、跨设备登录、改名、改密及另一端会话失效');
} finally {
  await browser?.close();
  proxy?.close();
  proxy?.closeAllConnections();
  await f.close();
}
