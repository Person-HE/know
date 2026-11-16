/**
 * 网络溯源探针：采集真实桌面端所有请求 URL 与失败 URL（含 ERR_CONNECTION_REFUSED 的真实目标）。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const RDP = 9421; const CDP_HTTP = 'http://127.0.0.1:' + RDP;
const PORT = 3800; const SHOTS = path.join(ROOT, 'test-artifacts');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class CDP { constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();}
  onMessage(raw){let m;try{m=JSON.parse(raw);}catch{return;}if(m.id!==undefined&&this.pending.has(m.id)){const{res,rej}=this.pending.get(m.id);this.pending.delete(m.id);if(m.error)rej(new Error(m.error.message));else res(m.result);}}
  send(method,params={}){return new Promise((res,rej)=>{const id=++this.seq;this.pending.set(id,{res,rej});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)return{error:(r.exceptionDetails.exception&&r.exceptionDetails.exception.description)||r.exceptionDetails.text};return r.result.value;}}
async function httpGet(url){return new Promise((resolve)=>{const req=http.get(url,(res)=>{let d='';res.on('data',(c)=>(d+=c));res.on('end',()=>resolve(d));});req.on('error',()=>resolve(null));req.setTimeout(1500,()=>{req.destroy();resolve(null);});});}
async function main(){
  const allReq = new Map(); const failed = [];
  const guard = setTimeout(()=>{console.error('TIMEOUT');process.exit(1);}, 90000);
  const child = spawn(ELECTRON,[MAIN,`--remote-debugging-port=${RDP}`,'--headless=new','--window-size=1280,820','--no-sandbox','--disable-gpu'],{cwd:ROOT,env:{...process.env,KB_PORT:String(PORT)},stdio:['ignore','pipe','pipe']});
  child.stderr.on('data',(d)=>process.stdout.write('[e!] '+d));
  let target=null;
  for(let i=0;i<150;i++){const list=await httpGet(CDP_HTTP+'/json/list');if(list){try{const arr=JSON.parse(list);target=arr.find((t)=>/index\.html/.test(t.url)&&t.type==='page')||arr.find((t)=>t.type==='page'&&!/devtools|about:blank/.test(t.url));if(target&&target.webSocketDebuggerUrl)break;}catch(e){}}await sleep(400);}
  if(!target){console.error('no target');process.exit(1);}
  const ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.addEventListener('open',()=>res());ws.addEventListener('error',()=>rej(new Error('ws err')));setTimeout(()=>rej(new Error('ws to')),8000);});
  const cdp=new CDP(ws);
  ws.addEventListener('message',(ev)=>{cdp.onMessage(ev.data);try{const m=JSON.parse(ev.data);
    if(m.method==='Network.requestWillBeSent'){const u=m.params.request.url;allReq.set(m.params.requestId,u);}
    if(m.method==='Network.loadingFailed'){const u=allReq.get(m.params.requestId)||'(unknown)';failed.push(m.params.errorText+' '+u);}
  }catch(e){}});
  await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Network.enable');
  await sleep(800);
  // 选 KB + 简单导航，触发更多请求
  await cdp.eval(`(function(){var lis=[].slice.call(document.querySelectorAll('li'));var li=lis.find(function(l){return (l.textContent||'').indexOf('冻土样方')>=0});if(li){var b=li.querySelector('button');if(b)b.click();}return'OK'}())`);
  await sleep(2000);
  for(const t of ['工作台','图谱','问答','草稿','蒸馏','认知体系','设置','个人画像']){await cdp.eval(`(function(){var e=document.querySelector('[title="${t}"]');if(e)e.click();})()`);await sleep(1200);}
  await sleep(2000);
  console.log('=== TOTAL REQUESTS:', allReq.size, '===');
  console.log('=== FAILED ('+failed.length+') ===');
  const byUrl={}; failed.forEach(f=>{const u=f.split(' ').slice(1).join(' ');byUrl[u]=(byUrl[u]||0)+1;});
  Object.keys(byUrl).forEach(u=>console.log('  x'+byUrl[u], u));
  console.log('=== UNIQUE REQUEST HOSTS ===');
  const hosts={}; allReq.forEach(u=>{try{const h=new URL(u).host;hosts[h]=(hosts[h]||0)+1;}catch(e){hosts['(non-url)']=(hosts['(non-url)']||0)+1;}});
  Object.keys(hosts).forEach(h=>console.log('  ',h,hosts[h]));
  clearTimeout(guard);
  try{child.kill('SIGTERM');}catch(e){} try{spawn('taskkill',['/F','/IM','electron.exe'],{stdio:'ignore'});}catch(e){}
  setTimeout(()=>process.exit(0),400);
}
main().catch((e)=>{console.error('FATAL',e);process.exit(1);});
