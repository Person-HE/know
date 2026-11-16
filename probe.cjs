/**
 * 靶向探针：验证工作台树是否渲染、图谱 cytoscape 是否画出节点。
 * 复用原生 CDP 连 electron 页面目标。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const CDP_HTTP = 'http://127.0.0.1:9391';
const SHOTS = path.join(ROOT, 'test-artifacts');
const PORT = 3800;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); }
  onMessage(raw) { let m; try { m = JSON.parse(raw); } catch { return; } if (m.id !== undefined && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) rej(new Error(m.error.message)); else res(m.result); } }
  send(method, params = {}) { return new Promise((res, rej) => { const id = ++this.seq; this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text }; return r.result.value; }
}
async function httpGet(url) { return new Promise((resolve) => { const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve(d)); }); req.on('error', () => resolve(null)); req.setTimeout(1500, () => { req.destroy(); resolve(null); }); }); }

async function main() {
  const guard = setTimeout(() => { console.error('[probe] MASTER TIMEOUT'); process.exit(1); }, 120000);
  const child = spawn(ELECTRON, [MAIN, '--remote-debugging-port=9391', '--headless=new', '--window-size=1280,820', '--no-sandbox', '--disable-gpu'], { cwd: ROOT, env: { ...process.env, KB_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (d) => process.stdout.write('[e!] ' + d));
  let target = null;
  for (let i = 0; i < 150; i++) { const list = await httpGet(CDP_HTTP + '/json/list'); if (list) { try { const arr = JSON.parse(list); target = arr.find((t) => /index\.html/.test(t.url) && t.type === 'page') || arr.find((t) => t.type === 'page' && !/devtools|about:blank/.test(t.url)); if (target && target.webSocketDebuggerUrl) break; } catch (e) {} } await sleep(400); }
  if (!target) { console.error('未找到页面目标'); clearTimeout(guard); cleanup(child); process.exit(1); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', () => res()); ws.addEventListener('error', () => rej(new Error('ws err'))); setTimeout(() => rej(new Error('ws timeout')), 8000); });
  const cdp = new CDP(ws); ws.addEventListener('message', (ev) => { cdp.onMessage(ev.data); try { const m = JSON.parse(ev.data); if (m.method === 'Network.responseReceived') { const u = (m.params.response && m.params.response.url) || ''; if (/tree|graph/i.test(u)) console.log('[net] RESP', m.params.response.status, u); } if (m.method === 'Network.loadingFailed') { const u = (m.params && m.params.url) || ''; if (/tree|graph/i.test(u)) console.log('[net] FAILED', m.params.errorText, u); } } catch (e) {} });
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false }); console.log('[probe] device metrics set'); } catch (e) { console.log('[probe] metrics err', e.message); }
  const shot = async (n) => { const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); console.log('[shot]', n); };

  // 选 KB（若列表出现）
  await sleep(2500);
  await cdp.eval(`(function(){var lis=[].slice.call(document.querySelectorAll('li'));var li=lis.find(function(l){return (l.textContent||'').indexOf('冻土样方')>=0});if(!li)return'NO_LI';var b=li.querySelector('button');if(!b)return'NO_BTN';b.click();return'OK'})()`);
  await sleep(1500);

  // 工作台：读取真实 DOM 文本，看树是否渲染
  await cdp.eval(`(function(){var els=[].slice.call(document.querySelectorAll('[title=\"工作台\"]'));if(els[0])els[0].click();return'OK'})()`);
  await sleep(4000);
  const wsText = await cdp.eval('document.body.innerText');
  const wsHasFile = /architecture\.md|api-design\.md|notes/.test(wsText || '');
  const wsHasRoot = /root|知识库为空/.test(wsText || '');
  fs.writeFileSync(path.join(SHOTS, 'ws_text.txt'), String(wsText || ''));
  await shot('probe-workspace');
  console.log('[probe] WORKSPACE innerText length=', (wsText || '').length, 'hasTreeFile=', wsHasFile, 'hasRootOrEmpty=', wsHasRoot);

  // 图谱：等待更久，采集画布诊断
  await cdp.eval(`(function(){var els=[].slice.call(document.querySelectorAll('[title=\"图谱\"]'));if(els[0])els[0].click();return'OK'})()`);
  await sleep(5000);
  const diag = await cdp.eval(`(function(){
    var c = document.querySelector('[data-cy-container], .cy-container, #graph-canvas, [class*=\"graph\"]');
    var canvases = document.querySelectorAll('canvas');
    var info = { canvasCount: canvases.length, sizes: [] };
    for (var i=0;i<canvases.length;i++){ var r=canvases[i].getBoundingClientRect(); info.sizes.push(Math.round(r.width)+'x'+Math.round(r.height)); }
    // 画布容器实时尺寸
    var container = document.querySelector('[data-testid=\"kb-graph-canvas\"]');
    if (container){
      var cr=container.getBoundingClientRect(); info.containerSize = Math.round(cr.width)+'x'+Math.round(cr.height);
      var p1=container.parentElement; if(p1){ var r1=p1.getBoundingClientRect(); info.canvasArea = Math.round(r1.width)+'x'+Math.round(r1.height); var p2=p1.parentElement; if(p2){ var r2=p2.getBoundingClientRect(); info.graphRoot = Math.round(r2.width)+'x'+Math.round(r2.height); } }
      var m=document.querySelector('main'); if(m){ var rm=m.getBoundingClientRect(); info.mainH = Math.round(rm.width)+'x'+Math.round(rm.height); }
    }
    info.rootH = Math.round(document.getElementById('root').getBoundingClientRect().height);
    info.docClientH = document.documentElement.clientHeight;
    info.winInnerH = window.innerHeight;
    info.bodyH = Math.round(document.body.getBoundingClientRect().height);
    return JSON.stringify(info);
  })()`);
  const gText = await cdp.eval('document.body.innerText');
  await shot('probe-graph');
  console.log('[probe] GRAPH diag=', diag);
  console.log('[probe] GRAPH text(400)=', (gText || '').slice(0, 400));

  clearTimeout(guard);
  cleanup(child);
  setTimeout(() => process.exit(0), 400);
}
function cleanup(child) { try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) {} try { spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' }); } catch (e) {} }
main().catch((e) => { console.error('[probe] FATAL', e); process.exit(1); });
