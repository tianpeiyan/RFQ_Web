// Serve the local daily reports without changing the generator or the files.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localName, privateIPv4, officeAddress, rememberOffice } from './office.mjs';
import { openAuth } from './auth.mjs';
import { configuration, initializeAdmin, publicOrigin } from './cloud.mjs';
export { privateIPv4 } from './office.mjs';

const appDir = dirname(fileURLToPath(import.meta.url));
const beijing = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai'});
const isDay = /^\d{4}-\d{2}-\d{2}$/;
const maxChars = 2000;
const asset = name => readFileSync(join(appDir, 'public', name), 'utf8');
const bad = (status, message) => { throw Object.assign(new Error(message), { status }); };

function listReports(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.html') && isDay.test(e.name.slice(0, -5)))
    .map(e => e.name.slice(0, -5)).sort().reverse();
}

function readReport(dir, day) {
  if (!isDay.test(day)) bad(400, '日期格式有误');
  const file = join(dir, day + '.html');
  if (statSync(file).size > 12 * 1024 * 1024) bad(413, '日报文件过大');
  const html = readFileSync(file, 'utf8');
  const batch = html.match(/<meta name="rfq-batch" content="(inc-\d{8}-\d{6})">/)?.[1];
  const digest = html.match(/<meta name="rfq-source-sha256" content="([a-f0-9]{64})">/)?.[1];
  if (!batch || !batch.startsWith('inc-' + day.replaceAll('-', '')) ||
      !html.trimEnd().endsWith('</html>') || !html.includes('RFQ 推荐日报') ||
      (html.match(/<script\b/gi) || []).length !== 1 || !html.includes('<script>')) {
    bad(409, '日报尚未生成完毕，或格式不匹配，请稍后刷新。');
  }
  return { html, batch: batch + (digest ? '-' + digest : '') };
}

function currentReport(dir, days, today) {
  if (!days.includes(today)) return null;
  try { return readReport(dir, today); }
  catch (e) {
    // The daily writer may still be saving the HTML.
    if (e.status===409 || e.code==='ENOENT') return null;
    throw e;
  }
}

// Keep the first option tied to the current business day, including before publication.
function webReport(report, day, days, today, nonce, cloud) {
  const account = cloud ? '<button type="button" id="rfAccount">账号</button>' : '';
  const panel = cloud ? asset('account.html')+'<script nonce="'+nonce+'">'+asset('account.js')+'</script>' : '';
  const styles = cloud ? '<link rel="stylesheet" href="/auth.css">'+
    '<script nonce="'+nonce+'">document.documentElement.style.visibility="hidden"</script>' : '';
  const choices = [today,...days.filter(d=>d<today)].map(d=>
    '<option value="'+d+'"'+(d===day?' selected':'')+'>'+d+(d===today?' · 今天':'')+'</option>').join('');
  const nav = '<div class="date" id="reportNav"><select id="reportDay" aria-label="日报日期">'+choices+'</select>'+
    (report?'<button id="showNotes" type="button" aria-expanded="false">评论 <b id="noteCount">0</b></button>':'')+account+'</div>';
  if (!report) return asset('waiting.html').replace('<!--NAV-->',nav).replace('NONCE',nonce)
    .replace('  <script',()=>panel+'  <script').replace('</head>',styles+'</head>');
  const end = panel + asset('controls.html') + '<script nonce="' + nonce +
    '" src="/comments.js" data-batch="' + report.batch + '"></script>';
  return report.html
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '')
    .replace('<script>', '<script nonce="' + nonce + '">')
    .replace('</head>', '<link rel="stylesheet" href="/comments.css">'+styles+'</head>')
    .replace(/<div class="date">[^<]*<\/div>/, nav)
    .replace('</body>', () => end + '</body>');
}

function openNotes(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 4000; PRAGMA secure_delete = ON;');
  db.exec('CREATE TABLE IF NOT EXISTS comments (' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL, anchor TEXT NOT NULL, ' +
    'start INTEGER NOT NULL, end INTEGER NOT NULL, quote TEXT NOT NULL, ' +
    'body TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS by_report ON comments(batch, updated)');
  const sql = {
    list: db.prepare('SELECT id,anchor,start,end,quote,body,revision,updated FROM comments WHERE batch=? ORDER BY updated DESC, id DESC'),
    add: db.prepare('INSERT INTO comments (batch,anchor,start,end,quote,body,updated) VALUES (?,?,?,?,?,?,?)'),
    update: db.prepare('UPDATE comments SET body=?,revision=revision+1,updated=? WHERE batch=? AND id=? AND revision=?'),
    del: db.prepare('DELETE FROM comments WHERE batch=? AND id=? AND revision=?')
  };
  function change(method, batch, id, data, html) {
    const body = typeof data.body === 'string' ? data.body.trim() : '';
    if (method !== 'DELETE' && (!body || body.length > maxChars))
      bad(400, '请填写评论，最多 2000 个字符。');
    if (method === 'POST') {
      const { anchor, start, end, quote } = data;
      if (typeof anchor !== 'string' || !/^(R\d{3,8}|title|overview|period|footer|table[01])$/.test(anchor) ||
          (anchor.startsWith('R') && !html.includes('id="' + anchor + '"')) ||
          !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
          end <= start || end > 500000 || typeof quote !== 'string' ||
          quote.length !== end - start || !quote.trim() || quote.length > 6000)
        bad(400, '选区无效，请重新选择一段原文。');
      sql.add.run(batch, anchor, start, end, quote, body, Date.now());
    } else {
      const args = [batch, id, data.revision];
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(data.revision)) bad(400, '评论编号或版本无效');
      const result = method === 'PATCH' ? sql.update.run(body,Date.now(),...args) : sql.del.run(...args);
      if (!result.changes) bad(409,'评论已被修改或删除，请关闭后查看最新内容。');
    }
  }
  return { change, list: batch => sql.list.all(batch), close: () => db.close() };
}

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json' ||
      req.headers['x-rfq-request'] !== '1') bad(403,'请在日报页面操作。');
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n > 48000) bad(413,'内容太长，请缩短后再试。');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { bad(400, '数据格式错误'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad(400, '缺少数据');
  return data;
}

// Requests may arrive through another routed office subnet. Never listen on a
// wildcard, a tunnel interface or a public address.
function localAdapter(address) {
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (!/^(en\d+|eth\d+|wlan\d+|Wi-Fi|Ethernet)$/.test(name)) continue;
    const nic=list.find(a=>!a.internal && privateIPv4(a.address) && (!address || address===a.address));
    if (nic) return nic.address;
  }
}

export function app({ reports, state, port=8787, lan=false, address, now=Date.now,
                      hostName, getOfficeAddress, onBound, cloud=false, origin:external }){
  if (cloud && (lan || address || getOfficeAddress || hostName)) throw Error('云端仅允许回环监听。');
  if (cloud) publicOrigin(external);
  else if (external!==undefined || existsSync(join(state,'auth.sqlite')))
    throw Error('检测到云端配置或账号库，请使用 --cloud。');
  if (lan && hostName===undefined) hostName=localName();
  mkdirSync(state,{ recursive:true,mode:0o700 });
  const auth=cloud ? openAuth(state,now) : null;
  const notes=openNotes(join(state,'comments.sqlite'));
  let localServer,lanServer,timer,pending,checkedAt=0;
  function serve() {
    return createServer({requestTimeout:15000,headersTimeout:12000},async(req,res)=>{
      const nonce=randomBytes(18).toString('base64url');
      const send=(status,body,type='application/json')=>{
        res.writeHead(status,{
          'Content-Type':type+'; charset=utf-8','Cache-Control':'private, no-store',
          'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
          'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        });
        res.end(type==='application/json'?JSON.stringify(body):body);
      };
      try {
        const {localAddress,localPort,remoteAddress}=req.socket;
        if(remoteAddress!=='127.0.0.1' && !privateIPv4(remoteAddress))bad(403,'仅供内网使用');
        // Also recheck after sleep, before a delayed timer could run on another network.
        if(localAddress!=='127.0.0.1' && getOfficeAddress && Date.now()-checkedAt>15000){
          if(getOfficeAddress()!==localAddress)bad(403,'当前未连接办公网络');
          checkedAt=Date.now();
        }
        const host=(req.headers.host||'').toLowerCase();
        const origin=cloud ? external : 'http://'+host;
        if(cloud){
          if(remoteAddress!=='127.0.0.1' || host!==new URL(origin).host ||
              req.headersDistinct.host?.length!==1 || req.headers['x-forwarded-proto']!=='https')
            bad(403,'请通过指定的 HTTPS 地址访问。');
        }else if(host!==localAddress+':'+localPort && !(hostName && host===hostName+':'+localPort))
          bad(403,'访问地址不匹配');
        if(req.headers.origin!==undefined && req.headers.origin!==origin)bad(403,'访问地址不匹配');
        const url=new URL(req.url,origin);
        if(url.origin!==origin)bad(403,'请求地址有误');
        const path=url.pathname,method=req.method;
        const publicWrite=method==='POST' && ['/api/login','/api/register'].includes(path);
        if(method!=='GET' && req.headers.origin!==origin){
          if(auth && !publicWrite)auth.requireUser(req);
          bad(403,'仅支持本站提交');
        }
        if(auth){
          if(method==='GET' && path==='/auth.css')return send(200,asset('auth.css'),'text/css');
          if(method==='GET' && path==='/login.js')return send(200,asset('login.js'),'text/javascript');
          if(method==='GET' && path==='/login'){
            if(!auth.ready())return send(503,'管理员尚未初始化，请联系部署人员。','text/plain');
            return send(200,asset('login.html').replace('NONCE',nonce),'text/html');
          }
          if(publicWrite){
            const data=await jsonBody(req);
            const {day,...credentials}=data;
            const result=await auth.enter(path,credentials,req,res);
            if (typeof day==='string' && isDay.test(day) && day<=beijing.format(now())){
              try {
                if (listReports(reports).includes(day)) {
                  readReport(reports,day);
                  result.day=day;
                }
              } catch { /* A missing or incomplete report must not turn a successful signup into an error. */ }
            }
            return send(200,result);
          }
          if(method==='GET' && path==='/' && !auth.session(req)){
            const day=url.searchParams.get('day');
            res.setHeader('Location','/login'+(isDay.test(day)?'?day='+day:''));
            return send(303,{});
          }
          const user=auth.requireUser(req);
          if(path==='/api/invite' && user.role!=='admin')bad(403,'仅管理员可管理邀请码。');
          if(['/api/me','/api/logout','/api/invite'].includes(path)){
            const data=method==='GET'?null:await jsonBody(req);
            return send(200,await auth.account(path,method,data,req,res));
          }
        }
        if(method==='GET' && path==='/comments.js')return send(200,asset('comments.js'),'text/javascript');
        if(method==='GET' && path==='/comments.css')return send(200,asset('comments.css'),'text/css');
        const today=beijing.format(now());
        if(method==='GET' && path==='/api/today'){
          const report=currentReport(reports,listReports(reports),today);
          return send(200,{today,ready:!!report});
        }
        if(method==='GET' && path==='/'){
          const days=listReports(reports);
          const day=url.searchParams.get('day')||today;
          if(day>today || (day!==today && !days.includes(day)))bad(404,'这一天没有日报');
          const report=day===today?currentReport(reports,days,today):readReport(reports,day);
          return send(200,webReport(report,day,days,today,nonce,cloud),'text/html');
        }
        const match=path.match(/^\/api\/comments\/(\d{4}-\d\d-\d\d)(?:\/(\d+))?$/);
        if(!match || !['GET','POST','PATCH','DELETE'].includes(method) ||
           (['GET','POST'].includes(method)?!!match[2]:!match[2]))bad(404,'找不到请求的内容');
        const day=match[1];
        if(day>today || !listReports(reports).includes(day))bad(404,'这一天没有日报');
        const data=method==='GET'?null:await jsonBody(req);
        if(data)auth?.requireUser(req);
        const {batch,html}=readReport(reports,day);
        if(req.headers['x-rfq-batch']!==batch)bad(409,'日报已更新，请刷新页面。');
        if(data)notes.change(method,batch,Number(match[2]),data,html);
        return send(200,{today,comments:notes.list(batch)});
      }catch(e){
        if (!res.headersSent)send(e.status||500,{error:e.status?e.message:'无法读取日报或保存评论，请稍后重试。'});
      }
    });
  }
  function bind(server,ip,n){
    return new Promise((ok,reject)=>{
      server.once('error',reject);
      server.listen(n,ip,()=>{server.removeListener('error',reject);ok()});
    });
  }
  function close(s){
    if(s?.listening)return new Promise(ok=>{s.close(ok);s.closeAllConnections()});
  }
  async function updateLan(){
    const ip=getOfficeAddress?getOfficeAddress():localAdapter(address);
    checkedAt=Date.now();
    const actualPort=localServer.address().port;
    const url=ip?'http://'+ip+':'+actualPort:null;
    if(ip && lanServer?.address()?.address===ip)return url;
    await close(lanServer);
    lanServer=null;
    if(!privateIPv4(ip))return null;
    const next=serve();
    try { await bind(next,ip,actualPort); }
    catch(e){console.error('内网监听失败，仅本机可用。',e.code);return null}
    lanServer=next;
    onBound?.(ip);
    return url;
  }
  function refreshNetwork(){
    if(!lan)return null;
    return pending??=updateLan().finally(()=>{pending=null});
  }
  async function start(){
    localServer=serve();
    await bind(localServer,'127.0.0.1',port);
    const actualPort=localServer.address().port;
    const lanOrigin=await refreshNetwork();
    if(lan && getOfficeAddress)timer=setInterval(refreshNetwork,15000).unref();
    return {local:'http://127.0.0.1:'+actualPort,lan:lanOrigin};
  }
  async function stop(){
    clearInterval(timer);
    await pending;
    await Promise.all([close(localServer),close(lanServer)]);
    notes.close();
    auth?.close();
  }
  return {start,stop,refreshNetwork};
}

async function main(){
  process.umask(0o077);
  const config=configuration(process.argv.slice(2),process.env);
  if(config?.init)return initializeAdmin(config.state);
  if(config){
    const server=app(config);
    await server.start();
    console.log('云端模式，仅监听 127.0.0.1:'+config.port);
    return server;
  }
  const state=process.env.RFQ_STATE_DIR||join(appDir,'.state');
  const officeIP=join(state,'office-ip');
  const profileFile=join(state,'office-network.json');
  if(process.argv[2]==='--remember-office'){
    mkdirSync(state,{recursive:true,mode:0o700});
    rememberOffice(profileFile,process.argv[3]);
    console.log('已登记办公网络。');
    process.exit(0);
  }
  const lan=process.argv.includes('--lan');
  const profile=lan && existsSync(profileFile)?JSON.parse(readFileSync(profileFile,'utf8')):null;
  const server=app({
    reports:process.env.RFQ_REPORT_DIR||join(homedir(),'Desktop','成果','RFQ','筛-RFQ'),
    state,lan,port:Number(process.env.RFQ_PORT||8787),
    address:process.env.RFQ_LAN_IP || (existsSync(officeIP)?readFileSync(officeIP,'utf8').trim():undefined),
    getOfficeAddress:profile?()=>officeAddress(profile):undefined,
    onBound:profile?ip=>{
      try { writeFileSync(officeIP,ip+'\n',{mode:0o600}); }
      catch { console.error('未能记录当前办公地址。'); }
    }:undefined
  });
  const urls=await server.start();
  console.log('本机日报 '+urls.local+'/');
  if(urls.lan)console.log('办公内网 '+urls.lan+'/');
  else if(process.argv.includes('--lan'))console.log('没有找到对应的内网地址，当前仅本机可用。');
  return server;
}

if(import.meta.main ?? (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))){
  try {
    const server=await main();
    if (server) for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.stop().then(()=>process.exit(0)));
  } catch(error) {
    console.error('启动失败，'+error.message);
    process.exitCode=1;
  }
}
