import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openAuth } from '../auth.mjs';
import { app } from '../server.mjs';

export const day='2026-12-25', previous='2026-12-24', tomorrow='2026-12-26';
export const batch=date=>'inc-'+date.replaceAll('-','')+'-073000';
export const secret=()=>randomBytes(18).toString('base64url');
export function fixture(origin='https://rfq.example.com') {
  const root=mkdtempSync(join(tmpdir(),'rfq demo '));
  const reports=join(root,'每日 报告'), state=join(root,'模拟 状态');
  mkdirSync(reports);
  mkdirSync(state);
  let clock=Date.parse('2026-12-25T04:00:00Z'), server;
  const now=()=>clock;
  function publish(date,label=batch(date)) {
    writeFileSync(join(reports,date+'.html'),`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="rfq-batch" content="${label}"><title>RFQ 推荐日报 · 模拟</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#102838;background:#f4f6f7;font:16px/1.6 system-ui;--teal:#006957}
header{background:white;border-bottom:1px solid #dbe3e5}.wrap{width:min(100% - 32px,1080px);margin:auto}
header .wrap{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;min-height:68px;gap:8px}
strong,a{color:#006957}h1{font-size:24px;margin:30px 0 8px}p{color:#50687a;font-size:14px}
table{width:100%;text-align:left;background:white;border-radius:12px;border-spacing:0}
td,th{padding:16px;border-bottom:1px solid #dbe3e5}th{color:#50687a;font-size:14px}
@media(max-width:600px){td,th{padding:12px 8px}body{font-size:14px}}
</style></head><body><header><div class="wrap"><strong>RFQ　/　采购商机</strong><div class="date">日期</div></div></header>
<main class="wrap"><h1>RFQ 推荐日报</h1><p>模拟日报 · ${date} · 仅用于功能验证</p>
<table><thead><tr><th>采购需求</th><th>数量</th><th>详情</th></tr></thead>
<tbody><tr id="R003"><td>纸盒包装样品</td><td>200 件</td><td class="order"><a href="https://orders.example.com/demo" target="_blank" rel="noopener">查看原单</a></td></tr>
<tr id="R004"><td>展示架样品</td><td>50 件</td><td>待确认</td></tr></tbody></table></main>
<script>void 0</script></body></html>`);
  }
  publish(previous);
  publish(day);
  return {
    root,reports,state,origin,now,publish,
    advance:ms=>{clock+=ms;},
    async initialize(password) {
      const auth=openAuth(state,now);
      try { await auth.initialize(password); } finally { auth.close(); }
    },
    async start() {
      if (server) await server.stop();
      server=app({reports,state,origin:this.origin,cloud:true,port:0,now});
      return (await server.start()).local;
    },
    async close() {
      await server?.stop();
      rmSync(root,{recursive:true,force:true});
    }
  };
}
