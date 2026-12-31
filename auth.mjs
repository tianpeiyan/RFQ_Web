import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const random = size => randomBytes(size).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const hour = 3600000;
const cookie = '__Host-rfq';
const flags = '; Path=/; Secure; HttpOnly; SameSite=Lax';
const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };

function username(value) {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  if (!/^[\p{L}\p{N}_.-]{1,32}$/u.test(name)) fail(400,'用户名限 1–32 位文字、数字、点、短横线或下划线。');
  return name;
}
function password(value) {
  if (typeof value !== 'string' || value.length < 10 || value.length > 128 || !value.trim())
    fail(400,'密码需为 10–128 个字符。');
  return value;
}
function fields(data, allowed) {
  if (Object.keys(data).some(key=>!allowed.includes(key))) fail(400,'请求字段有误。');
}

// Bound memory even if many independent clients arrive together.
let active = 0;
async function hash(value, salt=random(16)) {
  if (active >= 4) fail(503,'服务繁忙，请稍后重试。');
  active++;
  try {
    const key = await derive(password(value),salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
    return salt + '.' + key.toString('hex');
  } finally { active--; }
}
const dummy = random(16) + '.' + '0'.repeat(64);
async function verify(value, stored=dummy) {
  const candidate = await hash(value,stored.split('.')[0]);
  return timingSafeEqual(Buffer.from(candidate),Buffer.from(stored));
}

export function openAuth(state, now=Date.now) {
  const db = new DatabaseSync(join(state,'auth.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=4000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, canonical TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','employee')), password TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS single_admin ON users(role) WHERE role='admin';
    CREATE TABLE IF NOT EXISTS invitation (
      id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL, expires INTEGER NOT NULL,
      remaining INTEGER NOT NULL CHECK(remaining>=0)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
  `);
  const ready = () => !!db.prepare("SELECT 1 FROM users WHERE role='admin'").get();
  const lookup = name => db.prepare('SELECT * FROM users WHERE canonical=?').get(name.toLowerCase());
  const insert = db.prepare('INSERT INTO users(name,canonical,role,password) VALUES(?,?,?,?)');
  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  async function initialize(value) {
    const stored = await hash(value);
    transaction(()=>{
      if (ready()) fail(409,'管理员已经初始化，不能覆盖。');
      insert.run('admin','admin','admin',stored);
    });
  }

  // Count failed and in-flight attempts. A successful request releases its own slot.
  const limits = new Map();
  function reserve(key, max) {
    const time = now();
    for (const [k,b] of limits) if (b.until<=time) limits.delete(k);
    const bucket = limits.get(key) || {count:0,until:time+5*60000};
    if (bucket.count>=max || (!limits.has(key) && limits.size>=5000))
      fail(429,'尝试过于频繁，请 5 分钟后再试。');
    limits.set(key,bucket);
    bucket.count++;
    return ()=>{ bucket.count--; };
  }

  function session(req) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)__Host-rfq=([\w-]{43})(?:;|$)/)?.[1];
    if (!token) return;
    return db.prepare(`SELECT u.id,u.name,u.role,s.digest,s.expires FROM sessions s
      JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires>?`).get(digest(token),now());
  }
  function requireUser(req) {
    return session(req) || fail(401,'登录已失效，请重新登录。');
  }
  function issue(id,remember) {
    const token = random(32), ttl = (remember ? 30*24 : 12)*hour;
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),id,now()+ttl);
    return cookie+'='+token+flags+(remember ? '; Max-Age='+ttl/1000 : '');
  }
  function unique(name, self) {
    const other = lookup(name);
    if ((name.toLowerCase()==='admin' && self?.role!=='admin') || (other && other.id!==self?.id))
      fail(409,'用户名已被占用，请换一个。');
  }
  function invitation() {
    return db.prepare('SELECT expires,remaining FROM invitation').get() || null;
  }
  function checkCode(code) {
    const current = db.prepare('SELECT * FROM invitation').get();
    if (typeof code!=='string' || !current || digest(code.trim())!==current.digest ||
        current.expires<=now() || !current.remaining) fail(400,'邀请码无效、已过期或名额已用完，请联系管理员。');
  }
  async function enter(route, data, req, res) {
    if (!ready()) fail(503,'管理员尚未初始化。');
    const signup = route==='/api/register';
    const ip = req.headers['x-forwarded-for'];
    const release = reserve(route+':'+(isIP(ip)?ip:'local'),30);
    fields(data,['name','password','remember',...(signup?['code']:[])]);
    const name = username(data.name);
    const remember = data.remember===true;
    let result;
    if (signup) {
      checkCode(data.code);
      unique(name);
      const stored = await hash(data.password);
      result = transaction(()=>{
        // The code, quota and name may all have changed during scrypt.
        checkCode(data.code);
        unique(name);
        const row = insert.run(name,name.toLowerCase(),'employee',stored);
        db.exec('UPDATE invitation SET remaining=remaining-1 WHERE id=1');
        return issue(row.lastInsertRowid,remember);
      });
    } else {
      const releaseName = reserve('login:'+name.toLowerCase(),8);
      const user = lookup(name);
      const valid = await verify(data.password,user?.password);
      result = transaction(()=>{
        if (!valid || !user || lookup(name)?.password!==user.password) fail(401,'用户名或密码错误。');
        return issue(user.id,remember);
      });
      releaseName();
    }
    release();
    res.setHeader('Set-Cookie',result);
    return {ok:true};
  }
  async function account(path, method, data, req, res) {
    const user = requireUser(req);
    if (path==='/api/me' && method==='GET') {
      const {id,name,role,expires} = user;
      return {id,name,role,remainingMs:expires-now()};
    }
    if (path==='/api/logout' && method==='POST') {
      db.prepare('DELETE FROM sessions WHERE digest=?').run(user.digest);
      res.setHeader('Set-Cookie',cookie+'='+flags+'; Max-Age=0');
      return {ok:true};
    }
    if (path==='/api/invite') {
      if (user.role!=='admin') fail(403,'仅管理员可管理邀请码。');
      if (method==='GET') return {invite:invitation()};
      if (method==='DELETE') {
        db.exec('DELETE FROM invitation');
        return {invite:null};
      }
      if (method==='POST') {
        fields(data,['hours','limit']);
        const {hours=48,limit=10} = data;
        if (!Number.isInteger(hours) || hours<1 || hours>720 ||
            !Number.isInteger(limit) || limit<1 || limit>1000) fail(400,'请检查有效小时数和名额。');
        const code = random(18);
        db.prepare('INSERT OR REPLACE INTO invitation VALUES(1,?,?,?)').run(digest(code),now()+hours*hour,limit);
        return {code,invite:invitation()};
      }
    }
    if (path==='/api/me' && method==='PATCH') {
      fields(data,['current','name','password']);
      if (('name' in data)===('password' in data)) fail(400,'每次请修改一项。');
      const release = reserve('change:'+user.id,8);
      const stored = lookup(user.name).password;
      if (!await verify(data.current,stored)) fail(403,'当前密码错误。');
      release();
      const replacement = 'password' in data ? await hash(data.password) : null;
      return transaction(()=>{
        requireUser(req);
        if (replacement) {
          if (data.current===data.password) fail(400,'新密码应与当前密码不同。');
          db.prepare('UPDATE users SET password=? WHERE id=?').run(replacement,user.id);
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
          res.setHeader('Set-Cookie',cookie+'='+flags+'; Max-Age=0');
          return {login:true};
        }
        const name = username(data.name);
        unique(name,user);
        db.prepare('UPDATE users SET name=?,canonical=? WHERE id=?').run(name,name.toLowerCase(),user.id);
        return {name};
      });
    }
    fail(404,'找不到请求的内容');
  }
  return {initialize,ready,session,requireUser,enter,account,close:()=>db.close()};
}
