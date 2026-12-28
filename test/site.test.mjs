import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { app, privateIPv4 } from '../server.mjs';
import { officeAddress } from '../office.mjs';

const day = '2026-12-25', previous = '2026-12-24';
const label = date => 'inc-'+date.replaceAll('-','')+'-073000';
const note = {anchor:'R003',start:0,end:2,quote:'包装',body:'请先问箱规'};
const path = '/api/comments/'+day;
function client(base) {
  return (route,method='GET',data,batch=label(day),overrides={})=>fetch(base+route,{
    method,headers:{
      'X-RFQ-Batch':batch,'Content-Type':'application/json','X-RFQ-Request':'1',
      ...(method==='GET'?{}:{Origin:base}),...overrides
    },body:data===undefined?undefined:JSON.stringify(data)
  });
}
async function setup(t,lan=false,options={}) {
  const reports=mkdtempSync(join(tmpdir(),'rfq-test-'));
  const state=join(reports,'test-state');
  function addDay(date, batch=label(date)){
    writeFileSync(join(reports,date+'.html'),'<!doctype html><html><head><meta name="rfq-batch" content="'+batch+'">'+
      '<title>RFQ 推荐日报 · '+date+'</title></head><body><div class="date">日期</div>'+
      '<table><tbody><tr id="R003"><td>包装需求样例</td></tr></tbody></table><script>void 0</script></body></html>');
  }
  addDay(day);addDay(previous);
  let service,clock=Date.parse('2026-12-25T04:00:00Z');
  const setTime=value=>{clock=Date.parse(value)};
  const partial=date=>writeFileSync(join(reports,date+'.html'),'<html>文件仍在写入');
  async function start(){
    if(service)await service.stop();
    service=app({reports,state,port:0,lan,now:()=>clock,...options});
    return service.start();
  }
  t.after(async()=>{await service.stop();rmSync(reports,{recursive:true,force:true})});
  return {...await start(),start,addDay,setTime,partial,refreshNetwork:()=>service.refreshNetwork()};
}

test('查看当日与历史日报。可以新增、修改、删除，重启后仍然保留',async t=>{
  const s=await setup(t);
  const host=client(s.local);
  const res=await host('/');
  assert.match(res.headers.get('content-security-policy'),/nonce-/);
  const doc=await res.text();
  assert.match(doc,/selected>2026-12-25 · 今天/);
  assert.equal(res.headers.has('set-cookie'),false);
  assert.match(doc,/src="\/comments.js"/);
  assert.doesNotMatch(doc,/id="invite"/);
  assert.match(await (await host('/?day='+previous)).text(),/selected>2026-12-24/);
  const created=await (await host(path,'POST',{...note,author:'anonymous'})).json();
  assert.equal(created.comments.length,1);
  const [item]=created.comments;
  assert.deepEqual(Object.keys(item).sort(),['anchor','body','end','id','quote','revision','start','updated']);
  const row=path+'/'+item.id;
  const edit=await (await host(row,'PATCH',{body:'已确认',revision:1})).json();
  assert.equal(edit.comments[0].revision,2);
  const after=client((await s.start()).local);
  assert.equal((await (await after(path)).json()).comments[0].body,'已确认');
  assert.equal((await after(row,'DELETE',{revision:1})).status,409);
  assert.equal((await after(row,'PATCH',{revision:1,body:'过期的修改'})).status,409);
  assert.deepEqual((await (await after(row,'DELETE',{revision:2})).json()).comments,[]);
  assert.deepEqual((await (await after(path)).json()).comments,[]);
  s.addDay('2026-12-26');
  assert.doesNotMatch(await (await after('/')).text(),/2026-12-26/);
  assert.equal((await after('/?day=2026-12-26')).status,404);
  s.setTime('2026-12-25T16:00:00Z');
  assert.match(await (await after('/')).text(),/selected>2026-12-26 · 今天/);
});
test('隔离不同日期与批次，拒绝跨站、空评论和无效选区',async t=>{
  const s=await setup(t);
  const host=client(s.local);
  assert.equal((await host(path,'POST',note,label(day),{Origin:'https://example.org'})).status,403);
  assert.equal((await host(path,'POST',{...note,body:'   '})).status,400);
  assert.equal((await host(path,'POST',{...note,anchor:'R929'})).status,400);
  assert.equal((await host(path,'POST',{...note,end:70})).status,400);
  assert.equal((await host(path,'POST',note)).status,200);
  assert.equal((await host('/?day=2020-01-02')).status,404);
  assert.equal((await host('/.state/comments.sqlite')).status,404);
  assert.deepEqual((await (await host('/api/comments/'+previous,'GET',undefined,label(previous))).json()).comments,[]);
  const newBatch='inc-20261225-083000';
  s.addDay(day,newBatch);
  assert.equal((await host(path,'POST',note)).status,409);
  assert.deepEqual((await (await host(path,'GET',undefined,newBatch)).json()).comments,[]);
});
test('北京零点切换。日报尚未产出或仍在写入时不冒用昨天结果，发布后可加载',async t=>{
  const s=await setup(t);
  const read=client(s.local);
  const tomorrow='2026-12-26';
  const status=async()=> (await read('/api/today')).json();
  s.setTime('2026-12-25T15:59:59.999Z');
  assert.deepEqual(await status(),{today:day,ready:true});
  s.setTime('2026-12-25T16:00:00Z');
  assert.equal((await (await read(path)).json()).today,tomorrow);
  assert.deepEqual(await status(),{today:tomorrow,ready:false});
  const waiting=await (await read('/')).text();
  assert.match(waiting,/今日日报尚未发布/);
  assert.match(waiting,/selected>2026-12-26 · 今天/);
  assert.doesNotMatch(waiting,/包装需求样例|data-batch=/);
  assert.match(await (await read('/?day='+day)).text(),/包装需求样例/);
  s.partial(tomorrow);
  assert.deepEqual(await status(),{today:tomorrow,ready:false});
  assert.match(await (await read('/')).text(),/今日日报尚未发布/);
  s.addDay(tomorrow);
  assert.deepEqual(await status(),{today:tomorrow,ready:true});
  assert.match(await (await read('/')).text(),/inc-20261226-073000/);
});

test('跨网段的私网 IPv4 可以访问，公网与隧道地址无效',()=>{
  for(const ip of ['192.168.88.10','192.168.1.22','10.25.0.1','172.16.2.1','172.31.255.1'])assert.equal(privateIPv4(ip),true);
  for(const ip of ['203.0.113.4','198.18.0.1','172.15.0.1','172.32.4.1','192.169.1.1','0.0.0.0','10.x','::1'])assert.equal(privateIPv4(ip),false);
});

test('同一办公网换 IP 后跟随更新，换网络、掉线或标识不全时不使用旧地址',()=>{
  const sig='0x'+'a'.repeat(40);
  const profile={nic:'en0',service:'wifi',signature:sig};
  const read=(ip,signature=sig,nic='en0')=>officeAddress(profile,()=>
    '  Addresses : <array> {\n    0 : '+ip+'\n  }\n  InterfaceName : '+nic+
    '\n  NetworkSignatureHash : <data> '+signature+'\n');
  assert.equal(read('192.168.88.10'),'192.168.88.10');
  assert.equal(read('192.168.88.11'),'192.168.88.11');
  assert.equal(read('192.168.88.11','0x'+'b'.repeat(40)),null);
  assert.equal(read('192.168.88.11',sig,'en1'),null);
  assert.equal(read('192.168.88.11',''),null);
  assert.equal(read('203.0.113.17'),null);
  assert.equal(officeAddress(profile,()=>''),null);
});

// Address the local socket directly so the test doesn't depend on the DNS of the test runner.
function namedPage(base,host,origin){
  const body=origin?JSON.stringify(note):null;
  return new Promise((ok,fail)=>{
    const req=request(base+(origin?path:'/'),{
      method:origin?'POST':'GET',agent:false,
      headers:{Host:host,...(origin?{Origin:origin,'Content-Type':'application/json',
        'X-RFQ-Batch':label(day),'X-RFQ-Request':'1'}:{})}
    },res=>{res.resume();res.once('end',()=>ok(res.statusCode))});
    req.once('error',fail);
    req.end(body);
  });
}
test('固定名称能看日报、写评论，只允许本站来源和指定主机端口',async t=>{
  const s=await setup(t,false,{hostName:'office.local'});
  const port=new URL(s.local).port;
  const host='office.local:'+port;
  assert.equal(await namedPage(s.local,host.toUpperCase()),200);
  for(const bad of ['office.local','other.local:'+port,'office.local.example:'+port,'office.local:1']){
    assert.equal(await namedPage(s.local,bad),403);
  }
  assert.equal(await namedPage(s.local,host,s.local),403);
  assert.equal(await namedPage(s.local,host,'http://other.local:'+port),403);
  assert.equal(await namedPage(s.local,host,'http://'+host),200);
  assert.equal((await (await client(s.local)(path)).json()).comments.length,1);
});

test('办公网断开时停止对外监听，重连后恢复同一网址及评论',{skip:!process.env.RFQ_TEST_LAN},async t=>{
  const { networkInterfaces }=await import('node:os');
  const ip=Object.entries(networkInterfaces()).find(([name,items])=>
    /^(en\d+|eth\d+|wlan\d+|Wi-Fi|Ethernet)$/.test(name) && items.some(x=>privateIPv4(x.address))
  )?.[1].find(x=>privateIPv4(x.address))?.address;
  assert.ok(ip);
  let online=null;
  const s=await setup(t,true,{hostName:'office.local',getOfficeAddress:()=>online});
  assert.equal(s.lan,null);
  online=ip;
  const base=await s.refreshNetwork();
  const host='office.local:'+new URL(s.local).port;
  assert.equal(await namedPage(base,host,'http://'+host),200);
  online=null;
  assert.equal(await s.refreshNetwork(),null);
  await assert.rejects(namedPage(base,host),{code:'ECONNREFUSED'});
  assert.equal(await namedPage(s.local,host),200);
  online=ip;
  assert.equal(await s.refreshNetwork(),base);
  assert.equal((await (await client(base)(path)).json()).comments[0].body,note.body);
});

test('所有人打开同一页，不需要凭据。两端新增、编辑、删除共享的匿名评论',{skip:!process.env.RFQ_TEST_LAN},async t=>{
  const s=await setup(t,true);
  assert.ok(s.lan,'无法打开本机办公网络接口');
  const host=client(s.local),office=client(s.lan);
  const normalized=async get=>{
    const res=await get('/');
    assert.equal(res.status,200);
    assert.equal(res.headers.has('set-cookie'),false);
    return (await res.text()).replaceAll(/nonce="[^"]*"/g,'');
  };
  const doc=await normalized(office);
  assert.match(doc,/包装需求样例/);
  assert.doesNotMatch(doc,/复制内网链接|id="invite"/);
  assert.equal(doc,await normalized(host));
  for (const api of ['/api/open','/api/invite'])assert.equal((await office(api,'POST',{})).status,404);
  assert.equal((await office(path,'POST',note)).status,200);
  const [item]=(await (await host(path)).json()).comments;
  assert.equal(item.body,note.body);
  const row=path+'/'+item.id;
  assert.equal((await host(row,'PATCH',{revision:1,body:'已反馈'})).status,200);
  assert.equal((await (await office(path)).json()).comments[0].body,'已反馈');
  assert.equal((await office(row,'DELETE',{revision:2})).status,200);
  assert.deepEqual((await (await host(path)).json()).comments,[]);
});
