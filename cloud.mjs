import { emitKeypressEvents } from 'node:readline';
import { mkdirSync, statSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { openAuth } from './auth.mjs';

export function publicOrigin(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol!=='https:' || value!==url.origin || url.port==='0' ||
      !url.hostname.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw Error('RFQ_PUBLIC_ORIGIN 必须为规范的 HTTPS 源，例如 https://rfq.example.com（不含路径或尾斜线）。');
  return url.origin;
}

export function configuration(args, env) {
  const cloud = args.includes('--cloud');
  if (!cloud) {
    if (env.RFQ_PUBLIC_ORIGIN!==undefined || !(
        !args.length || (args.length===1 && args[0]==='--lan') ||
        (args.length===2 && args[0]==='--remember-office')))
      throw Error('启动参数冲突或不完整。云端必须使用 --cloud，不能与内网模式混用。');
    return null;
  }
  const init = args.includes('--init-admin');
  if (args.length!==(init?2:1) || env.RFQ_LAN_IP!==undefined)
    throw Error('云端模式不能混用内网参数或其他选项。');
  const origin = publicOrigin(env.RFQ_PUBLIC_ORIGIN);
  if (!/^[1-9]\d{0,4}$/.test(env.RFQ_PORT) || Number(env.RFQ_PORT)>65535)
    throw Error('RFQ_PORT 必须为 1–65535 的整数。');
  function directory(key) {
    const value = env[key];
    if (!value || !isAbsolute(value) || (process.platform==='win32' && !/^[a-z]:[\\/]/i.test(value)))
      throw Error(key+' 必须为本机绝对路径。');
    return resolve(value);
  }
  const reports = directory('RFQ_REPORT_DIR'), state = directory('RFQ_STATE_DIR');
  if (!statSync(reports,{throwIfNoEntry:false})?.isDirectory()) throw Error('RFQ_REPORT_DIR 目录不存在。');
  mkdirSync(state,{recursive:true,mode:0o700});
  if (realpathSync(state)===realpathSync(reports)) throw Error('请将 RFQ_STATE_DIR 和 RFQ_REPORT_DIR 分开。');
  return {reports,state,port:Number(env.RFQ_PORT),origin,cloud,init};
}

function secret(prompt) {
  const input = process.stdin;
  return new Promise((resolve,reject)=>{
    const chars = [];
    function press(text,key) {
      if (key?.name==='return' || key?.name==='enter' || key?.ctrl) {
        input.off('keypress',press);
        input.setRawMode(false);
        input.pause();
        process.stdout.write('\n');
        if (key.ctrl) reject(Error('初始化已取消。'));
        else resolve(chars.join(''));
      } else if (key?.name==='backspace') chars.pop();
      else if (text && !key?.meta && !/[\x00-\x1f\x7f]/.test(text)) chars.push(text);
    }
    input.setRawMode(true);
    input.on('keypress',press);
    input.resume();
    process.stdout.write(prompt);
  });
}

export async function initializeAdmin(state) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('请在本机交互式终端中初始化管理员。');
  const auth = openAuth(state);
  try {
    if (auth.ready()) throw Error('管理员已经初始化，不能覆盖。');
    emitKeypressEvents(process.stdin);
    const value = await secret('设置 admin 密码（10–128 个字符，输入不回显） ');
    if (value!==await secret('再次输入密码 ')) throw Error('两次密码不一致。');
    await auth.initialize(value);
    console.log('管理员已创建。');
  } finally { auth.close(); }
}
