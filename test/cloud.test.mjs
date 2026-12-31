import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { configuration } from '../cloud.mjs';
import { app } from '../server.mjs';
import { fixture, secret, day, previous, tomorrow, batch } from '../checks/fixture.mjs';

const path='/api/comments/'+day;
const note={anchor:'R003',start:0,end:2,quote:'纸盒',body:'请确认尺寸'};
const login='/api/login', register='/api/register', invite='/api/invite', me='/api/me';

async function setup(t,init=true) {
  const f=fixture();
  t.after(()=>f.close());
  const admin={name:'admin',password:secret()};
  if (init) await f.initialize(admin.password);
  let base=await f.start();
  function client() {
    let cookie='';
    return (route,method='GET',data,extra={})=>new Promise((resolve,reject)=>{
      const headers={
        Host:new URL(f.origin).host,'X-Forwarded-Proto':'https','X-Forwarded-For':'192.0.2.8',
        'Content-Type':'application/json','X-RFQ-Request':'1','X-RFQ-Batch':batch(day),
        ...(method==='GET'?{}:{Origin:f.origin}),Cookie:cookie,...extra
      };
      if (data!==undefined) headers['Content-Length']=Buffer.byteLength(JSON.stringify(data));
      const req=request(base+route,{method,headers,agent:false},res=>{
        let body='';
        res.setEncoding('utf8').on('data',chunk=>{body+=chunk;});
        res.on('end',()=>{
          const set=res.headers['set-cookie']?.[0];
          if (set) cookie=set.split(';')[0];
          resolve({status:res.statusCode,headers:res.headers,body,
            data:res.headers['content-type']?.startsWith('application/json')?JSON.parse(body):null});
        });
      });
      req.on('error',reject);
      req.end(data===undefined?undefined:JSON.stringify(data));
    });
  }
  const owner=client();
  if (init) assert.equal((await owner(login,'POST',admin)).status,200);
  return {...f,admin,owner,client,restart:async()=>{base=await f.start();}};
}

test('云端配置拒绝缺失、冲突和非规范源，支持含空格的中文绝对路径',async t=>{
  const f=fixture();
  t.after(()=>f.close());
  const env={RFQ_REPORT_DIR:f.reports,RFQ_STATE_DIR:f.state,RFQ_PORT:'18787',RFQ_PUBLIC_ORIGIN:f.origin};
  const config=overrides=>configuration(['--cloud'],{...env,...overrides});
  assert.equal(config().reports,f.reports);
  assert.equal(config().state,f.state);
  for(const key of Object.keys(env)) assert.throws(()=>config({[key]:undefined}));
  for(const origin of ['http://rfq.example.com','https://a.example.com/','https://a.example.com?x',
    'https://a.example.com#','https://x@a.example.com','https://a.example.com:0','https://a.example.com/test'])
    assert.throws(()=>config({RFQ_PUBLIC_ORIGIN:origin}));
  for(const port of ['0','-1','65536','x','1e3']) assert.throws(()=>config({RFQ_PORT:port}));
  for(const args of [[],['--lan'],['--cloud','--lan'],['--cluod'],['--init-admin']])
    assert.throws(()=>configuration(args,env));
  for(const opts of [{RFQ_LAN_IP:'192.0.2.1'},{RFQ_REPORT_DIR:'foo'},{RFQ_STATE_DIR:f.reports}])
    assert.throws(()=>config(opts));
  assert.throws(()=>app({...config(),lan:true}));
  const init=spawnSync(process.execPath,['server.mjs','--cloud','--init-admin'],
    {env:{...process.env,...env},encoding:'utf8',cwd:new URL('../',import.meta.url)});
  assert.equal(init.status,1);
  assert.match(init.stderr,/交互式/);
});

test('未初始化不可注册，未登录无业务内容，初始化只能执行一次，拒绝匿名降级',async t=>{
  const f=await setup(t,false), guest=f.client();
  assert.equal((await guest(register,'POST',{})).status,503);
  assert.equal((await guest(login,'POST',f.admin)).status,503);
  assert.throws(()=>app({state:f.state,reports:f.reports}));
  for (const route of ['/','/?day='+previous,'/?day=invalid']) {
    const res=await guest(route);
    assert.equal(res.status,303);
    assert.doesNotMatch(res.body,/纸盒|20\d\d-|评论/);
  }
  assert.equal((await guest('/?day='+previous)).headers.location,'/login?day='+previous);
  assert.equal((await guest('/?next=https://other.example.com')).headers.location,'/login');
  const pending=await guest('/login');
  assert.equal(pending.status,503);
  assert.doesNotMatch(pending.body,/纸盒|20\d\d-|首次使用/);
  for (const route of ['/api/today',path,me,invite,'/comments.js','/comments.css','/waiting.html','/api/logout']) {
    for (const method of ['GET','POST','DELETE','PATCH']) {
      const res=await guest(route,method);
      assert.equal(res.status,401);
      assert.doesNotMatch(res.body,/纸盒|20\d\d-|评论/);
    }
  }
  await f.initialize(f.admin.password);
  assert.match((await guest('/login')).body,/首次使用/);
  await assert.rejects(f.initialize(secret()),{status:409});
  assert.equal((await guest(login,'POST',{...f.admin,day:'//other.example.com'})).data.day,undefined);
  assert.equal((await guest(me)).data.role,'admin');
});

test('同机代理要求外部 Host、HTTPS 协议和同源写入，保留 CSP 和旧批次刷新',async t=>{
  const {owner,origin,publish}=await setup(t);
  const page=await owner('/');
  assert.match(page.headers['content-security-policy'],/nonce-/);
  assert.match(page.headers['cache-control'],/no-store/);
  assert.match(page.body,/纸盒包装|orders.example.com/);
  for(const headers of [{Host:'127.0.0.1'},{Host:'rfq.example.com.evil.test'},{'X-Forwarded-Proto':'http'},
      {Origin:'http://rfq.example.com'},{Origin:'null'},{Origin:'https://other.example.com'}])
    assert.equal((await owner('/','GET',undefined,headers)).status,403);
  for (const headers of [{Origin:''},{Origin:origin+'.evil.test'},{'X-RFQ-Request':'0'},{'Content-Type':'text/plain'}]) {
    for (const route of [path,invite,login,register,me])
      assert.equal((await owner(route,'POST',note,headers)).status,403);
  }
  assert.equal((await owner(path,'POST',note)).status,200);
  publish(day,'inc-20261225-083000');
  for (const res of [await owner(path),await owner(path,'POST',note)]) {
    assert.equal(res.status,409);
    assert.match(res.data.error,/刷新/);
  }
});

test('多人邀请、越权、并发抢最后名额、重复用户名、作废和到期',async t=>{
  const f=await setup(t), {owner,client}=f;
  const a=client(),b=client(),c=client();
  const {code,invite:info}=(await owner(invite,'POST',{})).data;
  assert.deepEqual(info,{remaining:10,expires:f.now()+48*3600000});
  assert.equal((await owner(invite)).data.code,undefined);
  const one={code,name:'测试甲',password:secret()},two={code,name:'测试乙',password:secret()};
  for (const bad of [{role:'admin'},{id:1},{name:'ＡＤＭＩＮ'},{password:''},{code:secret()}])
    assert.ok((await a(register,'POST',{...one,...bad})).status>=400);
  assert.equal((await owner(invite)).data.invite.remaining,10);
  assert.equal((await a(register,'POST',one)).status,200);
  assert.equal((await b(register,'POST',one)).status,409);
  assert.equal((await b(register,'POST',two)).status,200);
  assert.equal((await owner(invite)).data.invite.remaining,8);
  assert.equal((await b(me,'PATCH',{current:two.password,name:one.name})).status,409);
  assert.equal((await owner(me,'PATCH',{current:f.admin.password,name:'管理员甲'})).status,200);
  assert.equal((await owner(me)).data.role,'admin');
  assert.equal((await c(register,'POST',{...one,name:'Admin'})).status,409);
  for (const employee of [a,b]) {
    assert.equal((await employee(me)).data.role,'employee');
    for(const method of ['GET','POST','DELETE'])
      assert.equal((await employee(invite,method,method==='GET'?undefined:{})).status,403);
    assert.equal((await employee(me,'PATCH',{current:one.password,id:1,name:'改名'})).status,400);
  }
  const single=(await owner(invite,'POST',{limit:1,hours:1})).data.code;
  assert.equal((await c(register,'POST',{...one,name:'旧码',code})).status,400);
  const claims=await Promise.all(['甲','乙','丙'].map(name=>client()(register,'POST',{...one,name,code:single})));
  assert.equal(claims.filter(r=>r.status===200).length,1);
  assert.equal((await owner(invite)).data.invite.remaining,0);
  assert.equal((await c(register,'POST',{...one,name:'超额',code:single})).status,400);
  const newer=(await owner(invite,'POST',{})).data.code;
  await owner(invite,'DELETE',{});
  assert.equal((await c(register,'POST',{...one,name:'作废',code:newer})).status,400);
  const short=(await owner(invite,'POST',{hours:1})).data.code;
  f.advance(3600000);
  assert.equal((await c(register,'POST',{...one,name:'过期',code:short})).status,400);
  for (const {name,password} of [one,two]) {
    const other=client();
    assert.equal((await other(login,'POST',{name,password})).status,200);
    assert.equal((await other(me)).data.name,name);
  }
});

test('历史返回、记住登录、重启、改名、改密和退出撤销旧会话',async t=>{
  const f=await setup(t), {owner,client}=f;
  const code=(await owner(invite,'POST',{})).data.code;
  const self=client(), second=client(), credentials={name:'Reader',password:secret()};
  const signup=await self(register,'POST',{...credentials,code});
  const standard=signup.headers['set-cookie'][0];
  assert.ok(standard.includes('Secure') && standard.includes('HttpOnly') && standard.includes('SameSite=Lax'));
  assert.ok(!standard.includes('Max-Age'));
  const remembered=await second(login,'POST',{...credentials,remember:true,day:previous});
  assert.equal(remembered.data.day,previous);
  const persistent=remembered.headers['set-cookie'][0];
  assert.ok(persistent.includes('Max-Age=2592000'));
  await f.restart();
  const before=(await self(me)).data;
  assert.equal(before.id,(await second(me)).data.id);
  const current=credentials.password, name='新名字', password=secret();
  assert.equal((await self(me,'PATCH',{current:secret(),name})).status,403);
  assert.equal((await self(me,'PATCH',{current,name:'admin'})).status,409);
  assert.equal((await self(me,'PATCH',{current,name})).status,200);
  assert.deepEqual((await second(me)).data,{...before,name,remainingMs:30*86400000});
  assert.equal((await client()(login,'POST',credentials)).status,401);
  assert.equal((await self(me,'PATCH',{current,password})).status,200);
  for(const cookie of [standard,persistent])
    assert.equal((await self(me,'GET',undefined,{Cookie:cookie.split(';')[0]})).status,401);
  assert.equal((await second(login,'POST',{name,password:current})).status,401);
  const logged=await self(login,'POST',{name,password,day:'2020-01-01'});
  assert.equal(logged.data.day,undefined);
  assert.equal(logged.status,200);
  assert.equal((await self('/api/logout','POST',{})).status,200);
  const Cookie=logged.headers['set-cookie'][0].split(';')[0];
  assert.equal((await self(path,'GET',undefined,{Cookie})).status,401);
  await second(login,'POST',{name,password,remember:true});
  f.advance(12*3600000);
  assert.equal((await owner(me)).status,401);
  assert.equal((await second(me)).status,200);
  f.advance(30*86400000);
  assert.equal((await second(me)).status,401);
});

test('限制登录及邀请码失败频率，时间窗结束后恢复',async t=>{
  const f=await setup(t), guest=f.client();
  for (const [route,count] of [[login,8],[register,30]]) {
    const data={name:'匿名',password:''};
    for(let i=0;i<count;i++) assert.equal((await guest(route,'POST',data)).status,400);
    assert.equal((await guest(route,'POST',data)).status,429);
    f.advance(300000);
    assert.equal((await guest(route,'POST',data)).status,400);
  }
});

test('旧版评论库保留选区、匿名字段及版本，模拟北京跨日和待发布',async t=>{
  const f=fixture();
  t.after(()=>f.close());
  const old=app({reports:f.reports,state:f.state,port:0,now:f.now});
  const {local}=await old.start();
  let saved;
  try {
    const res=await fetch(local+path,{method:'POST',body:JSON.stringify(note),
      headers:{'X-RFQ-Batch':batch(day),'X-RFQ-Request':'1',Origin:local,'Content-Type':'application/json'}});
    saved=(await res.json()).comments;
    assert.equal(saved[0].quote,note.quote);
  } finally { await old.stop(); }
  await f.initialize(secret());
  await f.start();
  const db=new DatabaseSync(join(f.state,'comments.sqlite'),{readOnly:true});
  try {
    const rows=db.prepare('SELECT * FROM comments').all().map(({batch,...row})=>row);
    assert.deepEqual(rows,saved);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='users'").get().n,0);
  } finally { db.close(); }
  const demo=await setup(t);
  await demo.owner(login,'POST',{...demo.admin,remember:true});
  demo.advance(12*3600000);
  assert.deepEqual((await demo.owner('/api/today')).data,{today:tomorrow,ready:false});
  assert.match((await demo.owner('/')).body,/今日日报尚未发布/);
  assert.equal((await demo.client()('/')).status,303);
  assert.match((await demo.owner('/?day='+day)).body,/纸盒包装/);
  demo.publish(tomorrow);
  assert.deepEqual((await demo.owner('/api/today')).data,{today:tomorrow,ready:true});
});
