/**
 * 深度高度溯源探针：从 <main> 向上遍历 DOM 链，采集每级 rect + 计算样式，
 * 并捕获 console / 异常，定位图谱画布 0 高的真实成因。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const CDP_HTTP = 'http://127.0.0.1:9401';
const SHOTS = path.join(ROOT, 'test-artifacts');
const PORT = 3800;
const RDP = 9401;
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
  const guard = setTimeout(() => { console.error('[trace] MASTER TIMEOUT'); process.exit(1); }, 120000);
  const child = spawn(ELECTRON, [MAIN, `--remote-debugging-port=${RDP}`, '--headless=new', '--window-size=1280,820', '--no-sandbox', '--disable-gpu'], { cwd: ROOT, env: { ...process.env, KB_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (d) => process.stdout.write('[e!] ' + d));
  let target = null;
  for (let i = 0; i < 150; i++) { const list = await httpGet(CDP_HTTP + '/json/list'); if (list) { try { const arr = JSON.parse(list); target = arr.find((t) => /index\.html/.test(t.url) && t.type === 'page') || arr.find((t) => t.type === 'page' && !/devtools|about:blank/.test(t.url)); if (target && target.webSocketDebuggerUrl) break; } catch (e) {} } await sleep(400); }
  if (!target) { console.error('未找到页面目标'); clearTimeout(guard); cleanup(child); process.exit(1); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', () => res()); ws.addEventListener('error', () => rej(new Error('ws err'))); setTimeout(() => rej(new Error('ws timeout')), 8000); });
  const cdp = new CDP(ws); ws.addEventListener('message', (ev) => { cdp.onMessage(ev.data); try { const m = JSON.parse(ev.data); if (m.method === 'Runtime.consoleAPICalled') { console.log('[console]', (m.params.args || []).map((a) => a.value !== undefined ? a.value : a.description || a.type).join(' ')); } if (m.method === 'Runtime.exceptionThrown') { console.log('[EXCEPTION]', (m.params.exceptionDetails && (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text)) || JSON.stringify(m.params.exceptionDetails)); } } catch (e) {} });
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false }); console.log('[trace] device metrics set'); } catch (e) { console.log('[trace] metrics err', e.message); }
  const shot = async (n) => { const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); console.log('[shot]', n); };

  await sleep(2500);
  await cdp.eval(`(function(){var lis=[].slice.call(document.querySelectorAll('li'));var li=lis.find(function(l){return (l.textContent||'').indexOf('冻土样方')>=0});if(!li)return'NO_LI';var b=li.querySelector('button');if(!b)return'NO_BTN';b.click();return'OK'})()`);
  await sleep(1500);
  await cdp.eval(`(function(){var els=[].slice.call(document.querySelectorAll('[title="工作台"]'));if(els[0])els[0].click();return'OK'})()`);
  await sleep(3000);
  await cdp.eval(`(function(){var els=[].slice.call(document.querySelectorAll('[title="图谱"]'));if(els[0])els[0].click();return'OK'})()`);
  await sleep(6000);

  const trace = await cdp.eval(`(function(){
    function styleOf(el){
      var cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        cls: (el.className && el.className.toString().slice(0,60)) || '',
        h: Math.round(el.getBoundingClientRect().height),
        w: Math.round(el.getBoundingClientRect().width),
        display: cs.display,
        position: cs.position,
        flexDir: cs.flexDirection,
        flex: cs.flex,
        flexGrow: cs.flexGrow,
        flexShrink: cs.flexShrink,
        flexBasis: cs.flexBasis,
        align: cs.alignItems,
        overflow: cs.overflow
      };
    }
    var main = document.querySelector('main');
    if(!main) return JSON.stringify({err:'no main'});
    var chain = [];
    var el = main;
    for (var i=0;i<6 && el;i++){ chain.push(styleOf(el)); el = el.parentElement; }
    // 列容器（main.parentElement.parentElement）的所有直接子节点高度
    var col = main.parentElement ? main.parentElement.parentElement : null;
    var colChildren = [];
    if (col){ for (var j=0;j<col.children.length;j++){ colChildren.push(styleOf(col.children[j])); } }
    // main 内部直接子节点（图谱页面根）
    var mainKids = [];
    for (var k=0;k<main.children.length;k++){ mainKids.push(styleOf(main.children[k])); }
    return JSON.stringify({ chain: chain, colChildren: colChildren, mainKids: mainKids, winH: window.innerHeight, rootH: Math.round(document.getElementById('root').getBoundingClientRect().height) });
  })()`);
  console.log('[trace] HEIGHT CHAIN =', trace);
  await shot('trace-graph');

  clearTimeout(guard);
  cleanup(child);
  setTimeout(() => process.exit(0), 400);
}
function cleanup(child) { try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) {} try { spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' }); } catch (e) {} }
main().catch((e) => { console.error('[trace] FATAL', e); process.exit(1); });
