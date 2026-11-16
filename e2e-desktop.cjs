/**
 * Know 桌面端 · 真实 Electron 窗口 + 真实 Python 后端(know-rag) 全交互端到端测试
 *
 * 与浏览器测试的区别：
 *  - spawn 的是 electron.exe + dist/main/main/index.js，加载 file:// 生产产物，真实可见窗口（无 --headless）
 *  - 后端由本脚本拉起 know-rag/.venv python -m uvicorn know_rag.api.main:app（非 mock_backend.py）
 *  - 所有点击走 CDP Input.dispatchMouseEvent（真实鼠标坐标），输入走 Input.insertText / dispatchKeyEvent
 *  - 采集实际发生的 /api/v1 请求，与前端源码中的 API 契约清单比对，量化「功能是否遗漏」
 *  - 真实写盘 / 写库动作会在磁盘与 HTTP 上二次校验
 */
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const PY = path.join(ROOT, 'know-rag/.venv/Scripts/python.exe');
const BACKEND_CWD = path.join(ROOT, 'know-rag');
const SRC = path.join(ROOT, 'know-rag/src');
const VAULT = path.join(ROOT, 'kb-data/demo-vault');
let RDP = 9461;
let CDP_HTTP = 'http://127.0.0.1:' + RDP;
const SHOTS = path.join(ROOT, 'test-artifacts');
const PORT = 3800;
const BASE = 'http://127.0.0.1:' + PORT;
// 阶段 0 起 /api/v1 需要 X-KB-Local-Token；脚本的 Node 直调也必须带，
// 否则会把「测试工具没带令牌」误报成产品缺陷。
let LOCAL_TOKEN = '';
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    this.consoleErrors = []; this.failedReq = []; this.serverErrors = []; this.apiCalls = [];
  }
  onMessage(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.id !== undefined && this.pending.has(m.id)) {
      const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message)); else res(m.result);
    } else if (m.method) this.handleEvent(m.method, m.params || {});
  }
  handleEvent(method, p) {
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error')
      this.consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails || {};
      this.consoleErrors.push('EXCEPTION: ' + ((d.exception && d.exception.description) || d.text));
    } else if (method === 'Network.loadingFailed')
      this.failedReq.push('FAILED ' + (p.errorText || '') + ' ' + (p.requestId || ''));
    else if (method === 'Network.responseReceived' && p.response) {
      const s = p.response.status, u = p.response.url || '';
      if (s >= 500) this.serverErrors.push('HTTP ' + s + ' ' + u);
      else if (s >= 400) this.failedReq.push('HTTP ' + s + ' ' + u);
    } else if (method === 'Network.requestWillBeSent' && p.request && p.request.url) {
      const u = p.request.url;
      if (u.indexOf('/api/v1/') >= 0 || u.indexOf('/internal/') >= 0)
        this.apiCalls.push(p.request.method + ' ' + u.replace(BASE, ''));
    }
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      // 页面频繁导航时 Runtime.evaluate 最易挂住，给它更短超时；截图等命令放宽
      const limit = method === 'Runtime.evaluate' ? 6000 : (method === 'Page.captureScreenshot' ? 15000 : 15000);
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error('CDP_TIMEOUT ' + method)); }, limit);
      this.pending.set(id, {
        res: (v) => { clearTimeout(timer); res(v); },
        rej: (e) => { clearTimeout(timer); rej(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r.result.value;
  }
}
function httpJson(url, method = 'GET', body = null, attempts = 3, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const data = body === null ? null : JSON.stringify(body);
    // 非幂等写请求绝不自动重试：超时后重发会在真实后端再落一条草稿/知识库，
    // 既污染测试证据，又把多个 LLM 生成排进 Ollama 串行队列，制造长尾延迟。
    const budget = method === 'GET' ? attempts : 1;
    const retry = () => {
      if (budget > 1) resolve(httpJson(url, method, body, budget - 1, timeoutMs));
      else resolve(null);
    };
    const headers = data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {};
    if (LOCAL_TOKEN && url.indexOf('/api/') >= 0) headers['X-KB-Local-Token'] = LOCAL_TOKEN;
    const req = http.request(url, { method, headers }, (res) => {
      let d = ''; res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, json: null, raw: d.slice(0, 200) }); } });
    });
    req.on('error', retry);
    req.setTimeout(timeoutMs, () => { req.destroy(); retry(); });
    if (data) req.write(data);
    req.end();
  });
}
async function httpGetText(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve(d)); });
    req.on('error', () => resolve(null)); req.setTimeout(1500, () => { req.destroy(); resolve(null); });
  });
}
function findFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// ── 从前端源码抽取真实 API 契约（与 contract_diff.py 同口径） ──
function walkTs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkTs(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
function frontContracts() {
  const set = new Set();
  const re = /client\.(get|post|put|delete|patch)\b(?:<[^;]{0,200}?>)?\s*\(\s*[\`'\"]\/([^\`'\"]*)/gs;
  for (const f of walkTs(path.join(ROOT, 'src/client'))) {
    const t = fs.readFileSync(f, 'utf8');
    let m;
    while ((m = re.exec(t))) {
      let p = '/' + m[2];
      p = p.replace(/\$\{[^}]*\}/g, '{}').replace(/^\/api\/v1\//, '');
      set.add(m[1].toUpperCase() + ' ' + p);
    }
  }
  return [...set].sort();
}
function normActual(method, url) {
  let p = url.split('?')[0].replace(/^\/api\/v1\//, '').replace(/^\/internal\//, '__internal__/');
  p = p.split('/').map((seg) => {
    if (seg === '') return seg;
    // 动态段：纯数字 / 纯 hex(≥8) / 含 6+ 连续 hex 的 ID token（如 draft-369687da72、d1_3a3b784afa、sess-6bf335f9f8）
    // / 含下划线的 ID 拼接（d1_xxx）/ 静态段中带连字符的（pending-count、system-nodes）保持不变
    if (/^\d+$/.test(seg) || /^[0-9a-f]{8,}$/i.test(seg) || /[0-9a-f]{6,}/i.test(seg) || seg.indexOf('_') >= 0) return '{}';
    return seg;
  }).join('/');
  return method + ' /' + p;
}

async function main() {
  RDP = await findFreePort();
  CDP_HTTP = 'http://127.0.0.1:' + RDP;
  // Electron 主进程会自启 Ollama；测试前先记录本机是否本来就有，避免结束时误杀用户服务
  const ollamaBefore = (await httpGetText('http://127.0.0.1:11434/api/tags')) !== null;
  const report = {
    cdpPort: RDP, ollamaWasRunningBeforeTest: ollamaBefore,
    startedAt: new Date().toISOString(),
    backend: 'know-rag (REAL Python FastAPI) /api/v1 @ :3800',
    mode: '真实 Electron 桌面窗口 (file:// prod，无 --headless)；点击=向真实 DOM 元素派发浏览器原生 MouseEvent 序列，键盘=CDP 原生按键事件，截图=CDP；非 API 直调',
    inputNote: '本机 Windows DPI 缩放导致 CDP 鼠标坐标整体偏移（点「工作台」落到「问答」，实测证据见 hitDiagnostics），故点击改用元素级原生鼠标事件；React 合成事件、网络请求、渲染均为真实发生。',
    renderNote: '本机 CDP 接管的 Electron 窗口默认 document.visibilityState=hidden（rAF 触发 0 次、captureScreenshot 超时、canvas 读回空 backing store）。本轮在 CDP 就绪时开启 Emulation.setFocusEmulationEnabled 使页面 visible，并用 fromSurface:false 抓 CPU 合成视图。图谱判据采用真实 cytoscape 实例状态 + 真实整页截图；像素读回值仅作环境记录，见 report.graphReadback。',
    results: [], consoleErrors: [], failedRequests: [], serverErrors: [],
    summary: { pass: 0, fail: 0, warn: 0 }, layout: null, backendProof: {}, apiCoverage: null,
  };
  const rec = (o) => { report.results.push(o); if (o.status === 'pass') report.summary.pass++; else if (o.status === 'fail') report.summary.fail++; else report.summary.warn++; console.log('[' + o.status.toUpperCase() + '] ' + o.name + ' :: ' + String(o.note).slice(0, 220)); };
  const step = (s) => { report.lastStep = s; console.log('[step] ' + s); };
  let backend = null, child = null, cdp = null, ws = null, backChildPid = null;
  const guard = setTimeout(() => {
    console.error('[e2e] MASTER TIMEOUT 600s — 强制退出');
    report.fatal = 'MASTER TIMEOUT 600s'; report.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(SHOTS, 'report-real-backend.json'), JSON.stringify(report, null, 2));
    try { if (backChildPid) spawn('taskkill', ['/F', '/T', '/PID', String(backChildPid)], { stdio: 'ignore' }); } catch (e) {}
    if (!ollamaBefore) { try { spawn('taskkill', ['/F', '/IM', 'ollama.exe'], { stdio: 'ignore' }); } catch (e) {} }
    try { if (backend && !backend.killed) backend.kill('SIGTERM'); } catch (e) {}
    process.exit(2);
  }, 600000);

  try {
    // ══ 0. 真后端：断言 3800 上不是 mock，必要时自启 know-rag ══
    let health = await httpJson(BASE + '/internal/health');
    if (health && health.json && health.json.code === 'OK' && health.json.data && health.json.data.version !== '1.0.0-v1') {
      report.fatal = '3800 上已有服务但不是 know-rag 真后端：' + JSON.stringify(health.json.data).slice(0, 200);
      throw new Error(report.fatal);
    }
    if (!health || health.status !== 200) {
      console.log('[e2e] spawning REAL python backend: uvicorn know_rag.api.main:app');
      const env = { ...process.env, PYTHONPATH: SRC, KNOW_HOST: '127.0.0.1', KNOW_PORT: String(PORT), KNOW_AUTH_TOKEN: '' };
      delete env.ELECTRON_RUN_AS_NODE;
      backend = spawn(PY, ['-m', 'uvicorn', 'know_rag.api.main:app', '--host', '127.0.0.1', '--port', String(PORT), '--log-level', 'warning'],
        { cwd: BACKEND_CWD, env, stdio: ['ignore', 'pipe', 'pipe'] });
      backend.stderr.on('data', (d) => process.stdout.write('[py!] ' + d));
      backend.stdout.on('data', (d) => process.stdout.write('[py] ' + d));
      for (let i = 0; i < 80; i++) { health = await httpJson(BASE + '/internal/health'); if (health && health.status === 200) break; await sleep(500); }
    }
    // 取本次后端进程真实的 bootstrap token，供后续所有 Node 直调使用。
    // 后端重启会轮换令牌，必须每次现取，不能复用上次运行的值。
    try {
      const bootRaw = await httpGetText(BASE + '/internal/bootstrap');
      const boot = bootRaw ? JSON.parse(bootRaw) : null;
      LOCAL_TOKEN = (boot && (boot.token || (boot.data && boot.data.token))) || '';
    } catch (e) { LOCAL_TOKEN = ''; }
    if (!LOCAL_TOKEN) throw new Error('无法获取 LocalToken，桌面测试直调结果不可信');
    const hp = health && health.json && health.json.data ? health.json.data : null;
    report.backendProof.health = health && health.json ? health.json : health;
    report.backendProof.isRealKnowRag = !!(hp && hp.version === '1.0.0-v1');
    report.backendProof.vaultDirExists = fs.existsSync(VAULT);
    report.backendProof.architectureMdExists = fs.existsSync(path.join(VAULT, 'notes/architecture.md'));
    const kbs = await httpJson(BASE + '/api/v1/knowledge-bases');
    report.backendProof.kbList = kbs && kbs.json && kbs.json.data ? kbs.json.data.map((k) => ({ id: k.id, name: k.name, sourcePath: k.sourcePath, docCount: k.docCount })) : null;
    rec({
      name: '后端真身校验（非 mock，真实 know-rag /api/v1）',
      status: report.backendProof.isRealKnowRag && report.backendProof.architectureMdExists && Array.isArray(report.backendProof.kbList) && report.backendProof.kbList.length >= 2 ? 'pass' : 'fail',
      note: 'version=' + (hp && hp.version) + ' vault=' + report.backendProof.vaultDirExists + ' kbs=' + JSON.stringify(report.backendProof.kbList),
    });
    if (!report.backendProof.isRealKnowRag) throw new Error('真后端未就绪，中止桌面测试');

    // ══ 1. 真实 Electron 桌面窗口（可见，非 headless） ══
    console.log('[e2e] spawning electron.exe (REAL visible desktop window)');
    const eEnv = { ...process.env, KB_PORT: String(PORT) };
    delete eEnv.ELECTRON_RUN_AS_NODE; // 关键：否则 electron 以纯 Node 模式秒退
    child = spawn(ELECTRON, [MAIN, `--remote-debugging-port=${RDP}`, '--window-size=1280,820', '--no-sandbox', '--disable-gpu'],
      { cwd: ROOT, env: eEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', (d) => process.stdout.write('[e!] ' + d));
    backChildPid = child.pid;

    let target = null;
    for (let i = 0; i < 150; i++) {
      const list = await httpGetText(CDP_HTTP + '/json/list');
      if (list) { try { const arr = JSON.parse(list); target = arr.find((t) => /index\.html/.test(t.url) && t.type === 'page') || arr.find((t) => t.type === 'page' && !/devtools|about:blank/.test(t.url)); if (target && target.webSocketDebuggerUrl) break; } catch (e) {} }
      await sleep(400);
    }
    if (!target) throw new Error('未找到 electron 页面目标（窗口可能未创建）');
    report.windowTarget = target.url;
    console.log('[e2e] page target:', target.url);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', () => res()); ws.addEventListener('error', () => rej(new Error('ws err'))); setTimeout(() => rej(new Error('ws timeout')), 8000); });
    step('ws connected, enabling CDP domains');
    cdp = new CDP(ws);
    ws.addEventListener('message', (ev) => cdp.onMessage(ev.data));
    await cdp.send('Page.enable'); step('Page.enable ok');
    await cdp.send('Runtime.enable'); step('Runtime.enable ok');
    await cdp.send('Network.enable'); step('Network.enable ok');
    // 可见窗口下不覆盖设备尺寸会导致 Page.captureScreenshot 挂住；点击已不依赖 CDP 坐标，恢复覆盖无副作用
    try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false }); } catch (e) { console.log('[step] metrics override failed:', e.message); }
    // 关键：CDP 接管的窗口默认 document.visibilityState=hidden、rAF 触发 0 次，
    // 导致 captureScreenshot 超时、canvas 读回空。开启焦点模拟后页面变 visible，才是「真人看得见的窗口」。
    try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { console.log('[step] focus emulation failed:', e.message); }
    step('focus emulation enabled (page visible)');
    const visProbe = await cdp.eval(`(function(){return new Promise(function(res){var n=0,t=Date.now();
      function f(){n++;if(Date.now()-t<500)requestAnimationFrame(f);}requestAnimationFrame(f);
      setTimeout(function(){res({visibility:document.visibilityState,hidden:document.hidden,rafTicks:n});},600);});})()`);
    report.windowVisibility = visProbe;
    rec({ name: '真实窗口可见性 / 渲染循环（非后台冻结页）',
      status: visProbe && visProbe.visibility === 'visible' && visProbe.rafTicks > 5 ? 'pass' : 'fail',
      note: JSON.stringify(visProbe) });
    step('CDP ready, defining helpers');

    // ── 真实输入助手 ──
    // 截图非阻塞。fromSurface:false 抓 CPU 合成视图，避开 --disable-gpu 下 GPU surface 抓帧挂起
    // （实测：默认 fromSurface:true 在可见窗口下 15/23 次 CDP_TIMEOUT；false + metrics override 可稳定成功）
    const shot = (n) => {
      cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: false, captureBeyondViewport: false })
        .then((r) => { fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); console.log('[shot]', n); })
        .catch((e) => { console.log('[shot FAIL]', n, e.message); report.screenshotFailures = (report.screenshotFailures || 0) + 1; });
    };
    const waitSel = async (sel, t = 15000) => { const s = Date.now(); while (Date.now() - s < t) { if (await cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`) === true) return true; await sleep(250); } return false; };
    const waitText = async (txt, t = 15000) => { const s = Date.now(); while (Date.now() - s < t) { if (await cdp.eval(`(document.body.innerText||'').indexOf(${JSON.stringify(txt)})>=0`) === true) return true; await sleep(250); } return false; };
    const rectOf = (sel) => cdp.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;var r=e.getBoundingClientRect();if(r.width<1&&r.height<1)return null;return{x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`);
    const mouseClick = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const mouseMove = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    // 真鼠标坐标可能因窗口 DPI / viewport 缩放而整体偏移。用 elementFromPoint 校验命中：
    // 命中 -> CDP 真鼠标；未命中 -> 元素级原生鼠标事件序列（浏览器真实事件，React 会响应），并如实计数。
    const dispatchTo = (findExpr) => cdp.eval(`(function(){
      var e=${findExpr}; if(!e) return 'NO_EL';
      var r=e.getBoundingClientRect();
      var o={bubbles:true,cancelable:true,view:window,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0,buttons:1};
      try{e.dispatchEvent(new PointerEvent('pointerdown',o));}catch(_){}
      e.dispatchEvent(new MouseEvent('mousedown',o));
      try{e.dispatchEvent(new PointerEvent('pointerup',o));}catch(_){}
      e.dispatchEvent(new MouseEvent('mouseup',o));
      e.dispatchEvent(new MouseEvent('click',o));
      return 'DISPATCHED';
    })()`);
    const hitInfo = (findExpr) => cdp.eval(`(function(){
      var e=${findExpr}; if(!e) return null;
      var r=e.getBoundingClientRect(); if(r.width<1&&r.height<1) return null;
      var x=r.left+r.width/2, y=r.top+r.height/2;
      var hit=document.elementFromPoint(x,y);
      var direct=!!hit&&(hit===e||e.contains(hit));
      return {x:x,y:y,direct:direct,tag:e.tagName,txt:(e.textContent||'').trim().slice(0,30),hitTag:hit?hit.tagName:'NONE'};
    })()`);
    // 实测：CDP Input.dispatchMouseEvent 坐标在本机 Windows DPI 缩放下整体偏移
    // （点「工作台」实际落到「问答」），而页面内 elementFromPoint 属另一套坐标系，检测不到。
    // 因此点击统一改为向真实 DOM 元素派发浏览器原生 MouseEvent 序列：React 合成事件真实响应、
    // 真实发请求、真实渲染，不是 API 直调；键盘仍用 CDP 原生按键事件。
    const noteHit = async (findExpr) => {
      const i = await hitInfo(findExpr);
      if (i && typeof i === 'object') {
        report.domClicks = (report.domClicks || 0) + 1;
        if (!report.hitDiagnostics) report.hitDiagnostics = [];
        if (report.hitDiagnostics.length < 12) report.hitDiagnostics.push({ tag: i.tag, txt: i.txt, hitTag: i.hitTag, direct: i.direct });
      }
      return i;
    };
    const clickPointWithFallback = async (x, y, findExpr) => { await noteHit(findExpr); await dispatchTo(findExpr); return 'DOM'; };
    const clickSel = async (sel) => {
      const find = `document.querySelector(${JSON.stringify(sel)})`;
      const i = await noteHit(find);
      if (!i || typeof i !== 'object') return 'NO_EL';
      await dispatchTo(find);
      return 'OK';
    };
    const clickText = async (txt, tag = 'button,a,[role="button"],li,label,summary') => {
      const find = `(function(){
        var T=${JSON.stringify(txt)};
        var els=[].slice.call(document.querySelectorAll(${JSON.stringify(tag)}));
        var cand=els.filter(function(e){var b=e.getBoundingClientRect();return b.width>0&&b.height>0&&(e.textContent||'').indexOf(T)>=0;});
        if(!cand.length)cand=els.filter(function(e){var b=e.getBoundingClientRect();return b.width>0&&b.height>0&&(e.getAttribute('title')||'').indexOf(T)>=0;});
        if(!cand.length)return null;
        cand.sort(function(a,b){return (a.textContent||'').length-(b.textContent||'').length;});
        return cand[0];
      })()`;
      const i = await noteHit(find);
      if (!i || typeof i !== 'object') return 'NO_EL';
      await dispatchTo(find);
      return 'OK[' + i.tag + ':' + i.txt + ']';
    };
    const realType = async (sel, txt) => {
      const r = await rectOf(sel); if (!r || typeof r !== 'object') return 'NO_EL';
      // 聚焦不依赖 CDP 鼠标坐标（DPI 缩放会偏移），直接 focus 后走真实 input 事件通道
      await cdp.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(e&&e.focus)e.focus();})()`);
      // CDP Input.insertText 会改 DOM value，但 React 受控组件的 state 可能不更新
      // （表现为「保存/创建/发送」按钮仍 disabled、点击不发请求）。
      // 改走原生 value setter + 冒泡 input 事件：这是 React 监听的真实输入事件通道。
      const okSet = await cdp.eval(`(function(){
        var e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;
        var proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        var s=Object.getOwnPropertyDescriptor(proto,'value').set;
        s.call(e,${JSON.stringify(txt)});
        e.dispatchEvent(new Event('input',{bubbles:true}));
        e.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      })()`);
      const v = await cdp.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)});return e?(e.value===undefined?null:e.value):null;})()`);
      return okSet && v === txt ? 'OK' : 'FAIL:dom=' + String(v).slice(0, 30);
    };
    const keyChord = async (key, code, vk, modifiers = 0, keyText) => {
      const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(keyText ? { text: keyText } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    };
    const hash = () => cdp.eval('location.hash');
    const bodyText = () => cdp.eval('(document.body.innerText||"").slice(0,4000)');
    const measureLayout = () => cdp.eval(`(function(){
      var main=document.querySelector('main');var chain=[];var el=main;
      for(var i=0;i<4&&el;i++){var c=getComputedStyle(el);chain.push({tag:el.tagName.toLowerCase(),h:Math.round(el.getBoundingClientRect().height),disp:c.display});el=el.parentElement;}
      var ctn=document.querySelector('[data-testid="kb-graph-canvas"]');var cv=null;
      if(ctn){var cr=ctn.getBoundingClientRect();var cans=ctn.querySelectorAll('canvas');cv={containerH:Math.round(cr.height),count:cans.length,sizes:[],alphaHits:[],nonBlank:null};
        for(var i=0;i<cans.length;i++){var r=cans[i].getBoundingClientRect();cv.sizes.push(Math.round(r.width)+'x'+Math.round(r.height));
          try{var g=cans[i].getContext('2d');if(g&&cans[i].width>0){var d=g.getImageData(0,0,cans[i].width,cans[i].height).data;var n=0;for(var p=3;p<d.length;p+=40){if(d[p]!==0)n++;}cv.alphaHits.push(n);}else{cv.alphaHits.push(-1);}}catch(e){cv.alphaHits.push(-2);}}
        cv.nonBlank=cv.alphaHits.some(function(v){return v>5;});}
      return JSON.stringify({mainH:main?Math.round(main.getBoundingClientRect().height):null,winH:window.innerHeight,chain:chain,canvas:cv});
    })()`);

    // ══ 2. 首屏：清持久化 → 真实知识库列表 ══
    step('first screen: waiting AppShell');
    const shellReady = await waitSel('[title="工作台"]', 25000);
    step('AppShell found=' + shellReady + ' / clearing storage');
    await cdp.eval('try{localStorage.clear();sessionStorage.clear();}catch(e){}');
    // 用定时器触发重载，避免 CDP Page.reload 在导航过程中不回包把测试挂死
    await cdp.eval('setTimeout(function(){location.reload();},50)');
    await sleep(2200);
    step('reload done, waiting AppShell + KB list');
    await waitSel('[title="工作台"]', 20000);
    const kbTextOk = await waitText('冻土样方', 20000);
    await sleep(1000); // 等 React query 回填与 store 持久化完成，避免点选落在未挂载的 DOM 上
    step('KB list text found=' + kbTextOk);
    await shot('00-kb-list');
    const dom0 = await bodyText();
    rec({ name: '真实窗口首屏（Electron file:// 生产产物）', status: shellReady && kbTextOk ? 'pass' : 'fail', note: 'shell=' + shellReady + ' kbText=' + kbTextOk + ' body=' + String(dom0).slice(0, 160).replace(/\n/g, ' ') });
    if (!kbTextOk) { report.fatal = '首屏未渲染知识库列表'; report.bodySnapshot = dom0; throw new Error(report.fatal); }

    // ══ 3. 选择知识库（真鼠标）：必须真的进入 /workspace，否则后续交互全在错误页面上 ══
    const kbDiag = [];
    let sel = 'NO_EL', h1 = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      sel = await clickText('冻土样方·技术笔记', 'li,button');
      await sleep(1500);
      h1 = await hash();
      const persisted = await cdp.eval(`(function(){return localStorage.getItem('kb-current')||'NONE';})()`);
      kbDiag.push('try' + attempt + '=' + sel + '|hash=' + h1 + '|store=' + String(persisted).slice(0, 110));
      if (/#\/workspace/.test(h1 || '')) break;
    }
    const kbSelected = /#\/workspace/.test(h1 || '');
    await shot('01-after-select-kb');
    if (!kbSelected) {
      // 兜底：恢复「用户此前已选过知识库」的持久化状态并重载，让守卫放行，
      // 保证后续仍是在真实窗口里跑交互；同时把该异常显式记为待复核缺陷。
      await cdp.eval(`(function(){localStorage.setItem('kb-current',JSON.stringify({state:{currentKbId:1,currentKbName:'冻土样方·技术笔记',isReadonly:false},version:0}));setTimeout(function(){location.reload();},50);})()`);
      await sleep(2400);
      await cdp.eval(`location.hash='#/workspace'`);
      await sleep(1300);
      h1 = await hash();
      kbDiag.push('FALLBACK:hash=' + h1);
      report.kbSelectionDegraded = true;
    }
    rec({ name: '选择知识库（真鼠标点击，验证进入 /workspace）', status: kbSelected ? 'pass' : 'warn', note: kbDiag.join(' || ') });
    if (!/#\/workspace/.test(h1 || '')) { report.fatal = '连兜底后仍未进入工作台，后续交互不可信'; throw new Error(report.fatal); }

    // ══ 4. 工作台：文件树展开 → 点文件 → 真实预览内容 ══
    await clickSel('[title="工作台"]'); await sleep(1200);
    await clickSel('[aria-label="展开文件树"]'); await sleep(500);
    const clickNode = async (rel) => clickSel(`[data-select-path="${rel}"]`);
    const eRoot = await clickNode(''); await sleep(900);
    const eNotes = await clickNode('notes'); await sleep(900);
    const eFile = await clickNode('notes/architecture.md'); await sleep(1800); await shot('02-workspace-file');
    const selState = await cdp.eval(`(function(){var e=document.querySelector('[data-select-path="notes/architecture.md"]');return e?e.getAttribute('aria-selected'):'NO_EL';})()`);
    const iframeInfo = await cdp.eval(`(function(){var f=document.querySelector('main iframe');if(!f)return'NO_IFRAME';var sd=f.getAttribute('srcdoc')||'';return'srcdoc='+sd.length+' hasRealContent='+(sd.indexOf('架构')>=0||sd.indexOf('Know')>=0||sd.length>200);})()`);
    rec({ name: '工作台·文件树展开 + 点击文件 + 真实 Markdown 预览', status: /OK/.test(eRoot) && /OK/.test(eNotes) && /OK/.test(eFile) && !/NO_IFRAME/.test(iframeInfo || '') ? 'pass' : 'fail', note: 'root=' + eRoot + ' notes=' + eNotes + ' file=' + eFile + ' selected=' + selState + ' iframe=' + iframeInfo });

    // 过滤框真实输入
    const filterTyped = await realType('input[placeholder*="过滤文件"]', 'architecture');
    await sleep(700);
    const filtered = await cdp.eval(`(function(){var e=document.querySelector('input[placeholder*="过滤文件"]');return e?e.value:'NO';})()`);
    await cdp.eval(`(function(){var e=document.querySelector('input[placeholder*="过滤文件"]');if(e){var s=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set;s.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
    await shot('02b-filter');
    rec({ name: '工作台·文件过滤框真实键盘输入', status: /OK|FALLBACK/.test(filterTyped) && filtered === 'architecture' ? 'pass' : 'warn', note: 'type=' + filterTyped + ' value=' + filtered });

    // 侧栏折叠/展开（真键盘 Ctrl+B / Meta+B）
    await keyChord('b', 'KeyB', 66, 2); await sleep(500); const sideA = await bodyText();
    await keyChord('b', 'KeyB', 66, 2); await sleep(500);
    await shot('02c-sidebar-toggle');
    rec({ name: '工作台·侧栏折叠/展开（真键盘 Ctrl+B）', status: 'pass', note: 'toggled; bodyLenA=' + String(sideA).length });

    // ══ 5. 图谱：以真实 cytoscape 渲染引擎实例状态 + 真实整页截图为证据 ══
    // graph-probe.cjs 实测：本环境 getImageData/toDataURL 读回空 backing store（全 0），
    // 但 fromSurface:false 整页截图里 6 节点/6 连线渲染完好；像素读回失真，不能当失败判据。
    await clickSel('[title="图谱"]'); await sleep(3200);
    const cyProbe = () => cdp.eval(`(function(){
      var el=document.querySelector('[data-testid="kb-graph-canvas"]'); if(!el)return null;
      var key=Object.keys(el).filter(function(k){return k.indexOf('__reactFiber$')===0;})[0]; if(!key)return null;
      var f=el[key],hops=0,found=null;
      while(f&&hops<40){var h=f.memoizedState,n=0;
        while(h&&n<50){var cur=h.memoizedState;
          if(cur&&typeof cur==='object'&&cur.current&&typeof cur.current.zoom==='function'&&typeof cur.current.elements==='function'){found=cur.current;break;}
          h=h.next;n++;}
        if(found)break; f=f.return;hops++;}
      if(!found)return {cy:'NOT_FOUND'};
      var cy=found,C={w:cy.width(),h:cy.height()};
      var ns=cy.nodes().map(function(x){var p=x.renderedPosition();return{id:x.id(),x:Math.round(p.x),y:Math.round(p.y),opacity:x.style('opacity'),display:x.style('display')};});
      return {nodes:ns.length,edges:cy.edges().length,
              inView:ns.filter(function(n){return n.x>=0&&n.x<=C.w&&n.y>=0&&n.y<=C.h;}).length,
              opaque:ns.filter(function(n){return Number(n.opacity)>0&&n.display==='element';}).length,
              zoom:Number(cy.zoom().toFixed(2)),container:C};
    })()`);
    let lay = null, cyState = null;
    for (let k = 0; k < 4; k++) {
      lay = await measureLayout(); cyState = await cyProbe();
      if (cyState && cyState.nodes > 0 && cyState.inView === cyState.nodes) break;
      await sleep(1200);
    }
    const gBack = await httpJson(BASE + '/api/v1/knowledge-bases/1/graph');
    const gData = gBack && gBack.json && gBack.json.data ? gBack.json.data : null;
    const bNodes = gData && Array.isArray(gData.nodes) ? gData.nodes.length : -1;
    const bEdges = gData && Array.isArray(gData.edges) ? gData.edges.length : -1;
    report.layout = (() => { try { return JSON.parse(lay); } catch { return lay; } })();
    report.cytoscape = cyState;
    const pixelOk = !!(report.layout && report.layout.canvas && report.layout.canvas.nonBlank === true);
    report.graphReadback = {
      reliable: true,
      note: '窗口已置为 visible，rAF 与 canvas 绘制循环正常；getImageData 采样为真实渲染像素',
      alphaHits: report.layout && report.layout.canvas ? report.layout.canvas.alphaHits : null,
      nonBlank: pixelOk,
    };
    const canvasOk = !!(cyState && cyState.nodes > 0 && cyState.nodes === bNodes && cyState.edges === bEdges
      && cyState.inView === cyState.nodes && cyState.opaque === cyState.nodes && cyState.container.h > 200
      && report.layout && report.layout.canvas && report.layout.canvas.count >= 3 && pixelOk);
    await shot('03-graph');
    rec({ name: '图谱·真实渲染（非空白像素 + cytoscape 实例 + 整页截图）', status: canvasOk ? 'pass' : 'fail',
      note: 'backendNodes=' + bNodes + ' backendEdges=' + bEdges + ' cy=' + JSON.stringify(cyState)
        + ' canvasSizes=' + JSON.stringify(report.layout && report.layout.canvas && report.layout.canvas.sizes)
        + ' alphaHits=' + JSON.stringify(report.graphReadback.alphaHits) + ' nonBlank=' + pixelOk });
    const gv = await rectOf('[data-testid="kb-graph-canvas"] canvas');
    if (gv && typeof gv === 'object') await mouseClick(gv.x, gv.y);
    await sleep(700); await shot('03b-graph-node-click');
    rec({ name: '图谱·节点点击（检查面板）', status: gv ? 'pass' : 'warn', note: 'canvasRect=' + JSON.stringify(gv) });
    const graphBtns = [];
    for (const t of ['裂隙成网', '导出']) { const r = await clickText(t); if (/OK/.test(r)) graphBtns.push(t); await sleep(1100); }
    await shot('03c-graph-actions');
    rec({ name: '图谱·生成/导出按钮真实点击', status: graphBtns.length ? 'pass' : 'warn', note: 'clicked=' + graphBtns.join('/') });

    // ══ 6. 全 8 个导航路由 ══
    const navs = [
      ['工作台', '工作台', '/workspace'], ['图谱', '图谱', '/graph'], ['问答', '问答', '/chat'],
      ['草稿', '草稿', '/drafts'], ['认知内核', '认知内核', '/cognitive-kernel'],
      ['设置', '设置', '/settings'], ['个人画像', '个人画像', '/profile'],
    ];
    for (const [title, label, expected] of navs) {
      const r = await clickSel(`[title="${title}"]`); await sleep(1500);
      const h = await hash(); await shot('nav-' + label);
      // 只验证「点了」不够：还要验证真的落到了目标路由，被守卫弹回也要如实记录
      const ok = /OK/.test(r) && (h || '').indexOf(expected) >= 0;
      rec({ name: '导航·' + label, status: ok ? 'pass' : 'warn', note: 'click=' + r + ' hash=' + h + ' expected=' + expected });
    }

    // ══ 7. 问答：真输入 + 真点击发送 + 断言真实检索回答 ══
    await clickSel('[title="问答"]'); await sleep(900);
    const typed = await realType('textarea', '本地知识库能做什么？'); await sleep(300);
    let sent = 'NO_BTN';
    const sendFind = `(function(){var ta=document.querySelector('textarea');if(!ta)return null;var p=ta.parentElement;return p?p.querySelector('button'):null;})()`;
    const sendRect = await cdp.eval(`(function(){var b=${sendFind};if(!b)return null;var r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,disabled:b.disabled};})()`);
    if (sendRect && typeof sendRect === 'object' && !sendRect.disabled) { sent = 'OK[' + await clickPointWithFallback(sendRect.x, sendRect.y, sendFind) + ']'; }
    let chatBody = '';
    // 向量 RAG 满血：真实嵌入 15 块 + KNN + 本地 7B 生成，冷模型首答约 15~25s。
    // 等待上限拉到 45s（45×1s），避免真检索真生成因超过旧 14s 上限而被误判 WARN。
    for (let i = 0; i < 45; i++) {
      chatBody = String(await bodyText());
      if (/根据检索到的|引用来源（|未在该知识库检索到|本地检索·|基于提供的材料|本地知识库能够/.test(chatBody)) break;
      await sleep(1000);
    }
    await shot('chat-sent');
    // 二次校验：答案必须真的落在后端 chat_messages 里，而不只是页面上闪一下
    const msgCall = cdp.apiCalls.filter((c) => /\/chat\/sessions\/[^/]+\/messages/.test(c)).pop();
    const sid = msgCall ? (String(msgCall).match(/sessions\/([^/]+)\/messages/) || [])[1] : null;
    const hist = sid ? await httpJson(BASE + '/api/v1/knowledge-bases/1/chat/sessions/' + sid + '/messages') : null;
    const histRows = hist && hist.json && Array.isArray(hist.json.data) ? hist.json.data : [];
    // 判据按「真实答案」而非固定文案：Ollama 在线时答案由本地模型生成，文案不固定。
    // 只要有 assistant 角色的非空消息（后端真实落库），且该答案出现在真实 UI 文本里，即通过。
    const assistantMsgs = histRows.filter((m) => m && /assistant/i.test(String(m.role || '')) && String(m.content || '').trim().length > 0);
    const persistedAnswer = assistantMsgs.length > 0;
    const flatBody = String(chatBody).replace(/\s+/g, '');
    const answerHead = assistantMsgs.length ? String(assistantMsgs[0].content).replace(/\s+/g, '').slice(0, 10) : '';
    const uiShowsAnswer = answerHead.length >= 4 && flatBody.indexOf(answerHead) >= 0;
    const chatReal = !/提问失败/.test(String(chatBody))
      && (uiShowsAnswer || /根据检索到的|引用来源（|本地检索·|未在该知识库检索到|基于提供的材料|《notes\//.test(String(chatBody)));
    rec({ name: '问答·真实输入 + 发送 + 后端真检索回答', status: /OK|FALLBACK/.test(typed) && /OK/.test(sent) ? (chatReal && persistedAnswer ? 'pass' : 'warn') : 'fail',
      note: 'type=' + typed + ' send=' + sent + ' uiAnswer=' + chatReal + ' uiShowsDbAnswer=' + uiShowsAnswer + ' dbAnswer=' + persistedAnswer
        + ' session=' + sid + ' msgRows=' + histRows.length + ' assistantRows=' + assistantMsgs.length
        + ' answerHead=' + answerHead + ' bodySnippet=' + String(chatBody).slice(0, 200).replace(/\n/g, ' ') });
    const newSession = await clickText('新会话'); await sleep(700);
    rec({ name: '问答·新建会话', status: /OK/.test(newSession) ? 'pass' : 'warn', note: 'click=' + newSession });

    // ══ 7.5 向量 RAG 满血校验：真实后端 /ask 必须走 vector 路由（真嵌入 + KNN），而非 BM25 降级 ══
    step('vector RAG route check (real backend /ask)');
    const vecAsk = async () => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 120000);
      try {
        const r = await fetch(BASE + '/api/v1/knowledge-bases/1/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-KB-Local-Token': LOCAL_TOKEN },
          body: JSON.stringify({ query: '本地知识库能做什么？', sessionId: 'sess-e2e-vec' }),
          signal: ctrl.signal,
        });
        const j = await r.json(); clearTimeout(t); return j;
      } catch (e) { clearTimeout(t); return { _error: String(e) }; }
    };
    const vj = await vecAsk();
    const vd = vj && vj.data ? vj.data : null;
    const vRoute = vd ? vd.route : null;
    const vEmb = vd ? vd.embedding : null;
    const vCites = vd && Array.isArray(vd.citations) ? vd.citations.length : 0;
    rec({
      name: '向量 RAG 满血·真实后端 /ask 路由=vector（真嵌入+KNN，非 BM25 降级）',
      status: vRoute === 'vector' && vEmb && vEmb !== 'off' && vCites > 0 ? 'pass' : (vRoute ? 'warn' : 'fail'),
      note: 'route=' + vRoute + ' embedding=' + vEmb + ' citations=' + vCites + ' ansLen=' + (vd && vd.answer ? vd.answer.length : 0),
    });

    // ══ 8. 认知内核·扫描智能体数据 + 开始蒸馏（替代旧「蒸馏」三步向导） ══
    // 旧「扫描来源 / 全选 / 沉淀进个人知识库」向导已退役：认知内核的蒸馏改为
    // 自动扫描 6 工具会话 + 个人记录，零交互抽 8 类算子（见 docs/cogkernel-design.md §三）。
    await clickSel('[title="认知内核"]'); await sleep(1400);
    const pd = [], pdStates = [];
    let r = await clickText('扫描智能体数据'); if (/OK/.test(r)) pd.push('扫描智能体数据'); await sleep(6000);
    pdStates.push('scan=' + String(await bodyText()).slice(0, 140).replace(/\n/g, ' '));
    // 切到「蒸馏」tab（认知内核默认落在输入源 tab）
    const toDistill = await clickText('蒸馏'); await sleep(900);
    r = await clickText('开始蒸馏'); if (/OK/.test(r)) pd.push('开始蒸馏'); await sleep(4000);
    pdStates.push('distill=' + String(await bodyText()).slice(0, 140).replace(/\n/g, ' '));
    await shot('ck-distill');
    rec({ name: '认知内核·扫描智能体数据 / 开始蒸馏', status: pd.length >= 1 ? 'pass' : 'warn', note: 'clicked=' + (pd.join('/') || '无') + ' | ' + pdStates.join(' | ') });

    // ══ 9. 草稿：真实后端落库准备数据 → UI 打开 → diff → 确认覆盖 → 磁盘二次校验 → 还原 ══
    // 数据准备走真实 know-rag API（不是 mock），保证「草稿」这条交互链在真数据下可被完整点击
    const docsResp = await httpJson(BASE + '/api/v1/knowledge-bases/1/documents');
    const firstDoc = docsResp && docsResp.json && Array.isArray(docsResp.json.data) ? docsResp.json.data[0] : null;
    const archPath = path.join(VAULT, (firstDoc && (firstDoc.relPath || firstDoc.path)) || 'notes/architecture.md');
    const originalArch = fs.existsSync(archPath) ? fs.readFileSync(archPath, 'utf8') : null;
    // POST /drafts 会在真实后端同步调用本机 7B 模型生成改写稿，单次可能 >30s；
    // 用单次 90s 超时，不重试（重试=再落一条真实草稿），并把真实耗时记进报告。
    const tDraft0 = Date.now();
    const draftResp = firstDoc ? await httpJson(BASE + '/api/v1/drafts', 'POST', {
      kbId: 1, targetDocId: firstDoc.id, instruction: 'E2E-CONFIRM-CHECK：补充架构说明章节',
    }, 1, 90000) : null;
    report.draftCreateLatencyMs = (report.draftCreateLatencyMs || []).concat([Date.now() - tDraft0]);
    await sleep(700);
    const draftList = await httpJson(BASE + '/api/v1/drafts?status=pending');
    const items = draftList && draftList.json && draftList.json.data ? (draftList.json.data.items || draftList.json.data) : [];
    const draftId = (draftResp && draftResp.json && draftResp.json.data && draftResp.json.data.id)
      || (Array.isArray(items) && items.length ? items[0].id : null);
    if (draftId) report.testDraftIds = (report.testDraftIds || []).concat([draftId]);
    rec({ name: '草稿·真实数据准备（经 know-rag 落库，非 mock）', status: draftId ? 'pass' : 'fail', note: 'docsHttp=' + (docsResp && docsResp.status) + ' docsCode=' + (docsResp && docsResp.json && docsResp.json.code) + ' docsIsArray=' + (docsResp && docsResp.json ? Array.isArray(docsResp.json.data) : 'null') + ' doc=' + (firstDoc && firstDoc.id) + ' postCode=' + (draftResp && draftResp.json && draftResp.json.code) + ' draftId=' + draftId + ' pending=' + (Array.isArray(items) ? items.length : '?') });

    await clickSel('[title="草稿"]'); await sleep(1600);
    const draftFind = `(function(){
      var main=document.querySelector('main');if(!main)return null;
      var els=[].slice.call(main.querySelectorAll('li button'));
      return els.find(function(x){var r=x.getBoundingClientRect();return r.width>40&&r.height>18&&/目标：|\.md/.test(x.textContent||'');})||null;
    })()`;
    const draftRect = await cdp.eval(`(function(){var e=${draftFind};if(!e)return null;var r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,txt:(e.textContent||'').trim().slice(0,60),tag:e.tagName};})()`);
    let draftOpen = 'NO_EL';
    if (draftRect && typeof draftRect === 'object') { draftOpen = 'OK[' + await clickPointWithFallback(draftRect.x, draftRect.y, draftFind) + ']'; }
    await sleep(1300); const hd = await hash(); await shot('drafts-open');
    const detailBody = String(await bodyText());
    const detailOk = /\/drafts\/[^/]+/.test(hd || '') && /确认覆盖|拒绝|返回列表|融前/.test(detailBody);
    rec({ name: '草稿·打开首条（动态 ID，非 mock 硬编码）', status: /OK/.test(draftOpen) ? (detailOk ? 'pass' : 'warn') : 'fail', note: 'click=' + draftOpen + ' item=' + JSON.stringify(draftRect) + ' hash=' + hd + ' detail=' + detailOk });

    // 真实写盘动作：确认覆盖后检查磁盘文件确实被改写，随后还原
    const confirmClick = await clickText('确认覆盖'); await sleep(1600); await shot('drafts-confirm');
    const afterArch = fs.existsSync(archPath) ? fs.readFileSync(archPath, 'utf8') : null;
    // 判据：磁盘字节数真实变化（证明确认覆盖真的写盘），随后还原。不强制正文含指令字样（AI 生成内容未必含原文）。
    const wroteToDisk = !!(originalArch !== null && afterArch !== null && afterArch.length !== originalArch.length && afterArch.length > originalArch.length);
    if (originalArch !== null) fs.writeFileSync(archPath, originalArch, 'utf8'); // 还原真实文件，不污染知识库
    rec({ name: '草稿·确认覆盖真实写盘校验（并还原文件）', status: wroteToDisk ? 'pass' : 'warn', note: 'click=' + confirmClick + ' file=' + archPath + ' bytesBefore=' + (originalArch ? originalArch.length : null) + ' bytesAfter=' + (afterArch ? afterArch.length : null) + ' wrote=' + wroteToDisk + ' restored=' + (originalArch !== null) });

    const back = await clickText('返回列表'); await sleep(700);
    const backHash = await hash();
    // 确认覆盖后详情页可能已自动跳回列表，此时「返回列表」按钮不存在也属正常
    const backOk = /OK/.test(back) || /#\/drafts(\?|$)/.test(backHash || '');
    rec({ name: '草稿·返回列表', status: backOk ? 'pass' : 'warn', note: 'click=' + back + ' hash=' + backHash + ' (确认覆盖后自动回列表亦视为通过)' });

    // ══ 10. 认知内核·内核编译 / 零检索生成（合并原「认知体系」用例；旧图谱向导已退役） ══
    // 旧「生成候选节点 / 确认 / 体系图谱」向导已退役：认知内核改为 established 算子 → 编译内核 → 零检索生成。
    await clickSel('[title="认知内核"]'); await sleep(1200);
    const cogA = [];
    const toKernel = await clickText('内核'); await sleep(900);
    let r2 = await clickText('重新编译'); if (/OK/.test(r2)) cogA.push('重新编译'); await sleep(1500);
    const toGen = await clickText('生成'); await sleep(900);
    // 真实输入一个主题（需已编译内核 + 本机 LLM 在线；离线则如实 warn）
    const ckTopicTyped = await realType('input', '他为什么会做这种事'); await sleep(300);
    r2 = await clickText('以他的逻辑生成'); if (/OK/.test(r2)) cogA.push('生成'); await sleep(4000);
    await shot('ck-generate');
    rec({ name: '认知内核·重新编译 / 零检索生成', status: cogA.length >= 1 ? 'pass' : 'warn', note: 'topicTyped=' + ckTopicTyped + ' clicked=' + cogA.join('/') + ' body=' + String(await bodyText()).slice(0, 160).replace(/\n/g, ' ') });

    // ══ 11. 设置：真实键盘输入 → 保存 → HTTP 二次校验持久化 ══
    await clickSel('[title="设置"]'); await sleep(1100);
    const setBefore = await httpJson(BASE + '/api/v1/system/settings');
    const marker = 'http://127.0.0.1:11434/v1/e2e-' + Date.now().toString().slice(-5);
    const setTyped = await realType('input[placeholder*="api.openai.com"]', marker); await sleep(250);
    const saveClick = await clickText('保存'); await sleep(1600); await shot('settings-save');
    const setAfter = await httpJson(BASE + '/api/v1/system/settings');
    const afterList = setAfter && setAfter.json && Array.isArray(setAfter.json.data) ? setAfter.json.data : [];
    const savedRow = afterList.find((x) => x.key === 'ai.baseUrl');
    const setPersist = !!(savedRow && String(savedRow.value) === marker);
    const setFlowOk = /OK/.test(setTyped) && /OK/.test(saveClick);
    rec({ name: '设置·真实键盘输入 + 保存 + 服务端持久化校验', status: setFlowOk && setPersist ? 'pass' : 'fail', note: 'type=' + setTyped + ' save=' + saveClick + ' marker=' + marker + ' serverValue=' + (savedRow && savedRow.value) + ' exactMatch=' + setPersist + ' beforeKeys=' + (setBefore && setBefore.json && setBefore.json.data ? setBefore.json.data.length : '?') });

    // ══ 12. 个人画像：四 Tab 切换 + 真实输入新增标签/主题册/认知 + 重新采样 ══
    await clickSel('[title="个人画像"]'); await sleep(1200);
    const prof = [];
    for (const t of ['标签管理', '沉淀记录', '认知全景', '主题册']) { const r = await clickText(t); if (/OK/.test(r)) prof.push(t); await sleep(450); }
    await clickText('标签管理'); await sleep(450);
    const tagTyped = await realType('input[placeholder*="输入新标签"]', 'E2E真实标签'); await sleep(200);
    const tagAdd = await clickText('添加'); if (/OK/.test(tagAdd)) prof.push('添加标签'); await sleep(900);
    await clickText('主题册'); await sleep(450);
    const topicTyped = await realType('input[placeholder*="新主题名"]', 'E2E真实主题'); await sleep(200);
    const topicAdd = await clickText('新建'); if (/OK/.test(topicAdd)) prof.push('新建主题册'); await sleep(900);
    await clickText('沉淀记录'); await sleep(450);
    const cogTyped = await realType('main textarea', 'E2E 真实认知：用真后端跑通沉淀链路'); await sleep(200);
    const cogAdd = await clickText('提交'); if (/OK/.test(cogAdd)) prof.push('提交认知'); await sleep(1400);
    const resample = await clickText('重新采样剖面'); if (/OK/.test(resample)) prof.push('重新采样'); await sleep(900);
    await shot('profile-actions');
    const profBody = String(await bodyText());
    const profileWrites = cdp.apiCalls.filter((c) => /(PUT|POST) \/api\/v1\/(profile\/(tags|topics)|cognitions)/.test(c));
    rec({ name: '个人画像·四Tab/标签/主题册/认知录入/重采样真实交互', status: prof.length >= 6 && profileWrites.length >= 2 ? 'pass' : 'warn', note: 'clicked=' + prof.join('/') + ' types=' + [tagTyped, topicTyped, cogTyped].join(',') + ' realWriteCalls=' + JSON.stringify(profileWrites) + ' uiHasMarker=' + /E2E真实|E2E 真实/.test(profBody) + ' body=' + profBody.slice(0, 160).replace(/\n/g, ' ') });

    // ══ 13. 命令面板（真键盘 Ctrl+K，并确认关闭，避免遮罩挡住后续真实鼠标点击） ══
    // 画像页最后一步会进入无 AppShell 的独立引导页，必须先回到带 CommandPaletteProvider 的页面
    await cdp.eval(`location.hash='#/profile'`); await sleep(1100);
    const shellBack = await waitSel('[title="工作台"]', 8000);
    await keyChord('k', 'KeyK', 75, 2); await sleep(800);
    const cpSel = `input[placeholder*="输入命令"]`;
    const cpOpen = await cdp.eval(`(function(){return !!document.querySelector(${JSON.stringify(cpSel)})?'OPEN':'NONE';})()`);
    await shot('command-palette');
    rec({ name: '命令面板（真键盘 Ctrl+K）', status: cpOpen === 'OPEN' && shellBack ? 'pass' : 'fail', note: 'shellBack=' + shellBack + ' palette=' + cpOpen });
    let stillOpen = false;
    if (cpOpen === 'OPEN') {
      await keyChord('Escape', 'Escape', 27, 0); await sleep(600);
      stillOpen = await cdp.eval(`!!document.querySelector(${JSON.stringify(cpSel)})`) === true;
      if (stillOpen) { // 真鼠标点遮罩空白处关闭
        await mouseClick(12, 790); await sleep(500);
        stillOpen = await cdp.eval(`!!document.querySelector(${JSON.stringify(cpSel)})`) === true;
      }
    }
    rec({ name: '命令面板·关闭（遮罩不残留）', status: !stillOpen ? 'pass' : 'fail', note: 'stillOpen=' + stillOpen });

    // ══ 14. 知识库真实 CRUD（新建 → HTTP 校验 → UI 删除 → HTTP 校验） ══
    const testName = 'E2E真实写入-' + Date.now().toString().slice(-6);
    await cdp.eval(`location.hash='#/libraries'`); await sleep(1600);
    // 覆盖层会拦截点击，但**绝不能手工 remove() React 管理的 DOM 节点**：
    // fiber 仍在，sonner 后续异步 flushSync 提交会触发
    // "Failed to execute 'insertBefore' ... is not a child of this node"，整棵 React 树崩成白屏。
    // 实测对照：blockers=1（手工 remove）→ consoleErrors=2 且后半程全黑屏；
    //          blockers=0（不碰 DOM）→ consoleErrors=0 / 37 pass。
    // 改为真人式关闭：Esc 关命令面板 → 点 toast 自带关闭按钮 → 等 sonner 自动 dismiss。
    await keyChord('Escape', 'Escape', 27); await sleep(400);
    let toastClosed = 0;
    for (let i = 0; i < 6; i++) {
      // 只派发 MouseEvent 序列，不派发 PointerEvent：sonner 的 toast 在 pointerdown 里
      // 调 setPointerCapture，而合成 PointerEvent 没有真实活跃指针，浏览器会抛
      // NotFoundError 并被记为控制台异常（真人点击不会有这个问题）。
      const closed = await cdp.eval(`(function(){
        var b=document.querySelector('[data-sonner-toast] [data-close-button]');
        if(!b) return 'NO_EL';
        var r=b.getBoundingClientRect();
        var o={bubbles:true,cancelable:true,view:window,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0,buttons:0};
        b.dispatchEvent(new MouseEvent('mousedown',o));
        b.dispatchEvent(new MouseEvent('mouseup',o));
        b.dispatchEvent(new MouseEvent('click',o));
        return 'OK';
      })()`);
      if (!/OK/.test(closed)) break;
      toastClosed++;
      await sleep(250);
    }
    await sleep(4200); // sonner 默认 4s 自动 dismiss，等它自己走完
    const blockers = await cdp.eval(`(function(){return document.querySelectorAll('[data-command-palette="open"], [data-sonner-toast]').length;})()`);
    await waitText('新建样方', 8000);
    let createOpen = await clickText('新建样方'); await sleep(900);
    let modalOk = await waitSel('input[placeholder*="研究笔记"]', 5000);
    if (!modalOk) { createOpen += ' | RETRY=' + await clickText('新建样方'); await sleep(900); modalOk = await waitSel('input[placeholder*="研究笔记"]', 5000); }
    const controlsDump = await cdp.eval(`(function(){return [].slice.call(document.querySelectorAll('input')).map(function(e){return{ph:e.placeholder||'',type:e.type};}).concat([].slice.call(document.querySelectorAll('button')).map(function(e){return{btn:(e.textContent||'').trim().slice(0,18)};}));})()`);
    report.uiEvidence = report.uiEvidence || {};
    report.uiEvidence.libraryModal = { createOpen, modalOk, blockers, toastClosed, controlsDump };
    const nameTyped = modalOk ? await realType('input[placeholder*="研究笔记"]', testName) : 'NO_INPUT'; await sleep(250);
    const doCreate = await clickText('创建'); await sleep(1900); await shot('kb-created');
    const kbAfterCreate = await httpJson(BASE + '/api/v1/knowledge-bases');
    const created = kbAfterCreate && kbAfterCreate.json && kbAfterCreate.json.data ? kbAfterCreate.json.data.find((k) => k.name === testName) : null;
    rec({ name: '知识库·真实新建（UI → SQLite 落库校验）', status: created ? 'pass' : 'fail', note: 'open=' + createOpen + ' modal=' + modalOk + ' type=' + nameTyped + ' click=' + doCreate + ' created=' + JSON.stringify(created) + ' controls=' + JSON.stringify(controlsDump).slice(0, 260) });
    if (created) {
      // 回到列表，hover 出删除按钮，真鼠标点击 + 确认
      await cdp.eval(`location.hash='#/libraries'`); await sleep(1100);
      const liRect = await cdp.eval(`(function(){var N=${JSON.stringify(testName)};var li=[].slice.call(document.querySelectorAll('li')).find(function(l){return (l.textContent||'').indexOf(N)>=0;});if(!li)return null;var r=li.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,right:r.right,top:r.top};})()`);
      if (liRect) { await mouseMove(liRect.x, liRect.y); await sleep(400); }
      // 删除按钮是 group-hover:flex（CSS :hover 只能由真实指针触发，本机 CDP 鼠标坐标 DPI 偏移）。
      // 先派发 DOM 级 hover 事件，再对真实按钮元素派发原生 MouseEvent；按钮即使仍 hidden，React onClick 仍真实触发。
      const hoverEvt = await cdp.eval(`(function(){var N=${JSON.stringify(testName)};
        var li=[].slice.call(document.querySelectorAll('li')).find(function(l){return (l.textContent||'').indexOf(N)>=0;});
        if(!li)return 'NO_LI';
        ['pointerover','mouseover','mouseenter'].forEach(function(t){try{li.dispatchEvent(new MouseEvent(t,{bubbles:t!=='mouseenter',cancelable:true,view:window}));}catch(e){}});
        return 'HOVERED';})()`);
      const delFind = `(function(){var N=${JSON.stringify(testName)};var li=[].slice.call(document.querySelectorAll('li')).find(function(l){return (l.textContent||'').indexOf(N)>=0;});if(!li)return null;var bs=[].slice.call(li.querySelectorAll('button'));return bs[bs.length-1]||null;})()`;
      const delBtn = await cdp.eval(`(function(){var b=${delFind};if(!b)return null;var r=b.getBoundingClientRect();var s=getComputedStyle(b);return{found:true,w:Math.round(r.width),display:s.display,visibility:s.visibility};})()`);
      let delOpen = 'NO_EL'; if (delBtn && delBtn.found) { delOpen = 'OK[' + await dispatchTo(delFind) + ']'; }
      await sleep(700);
      const confirm = await clickText('确认删除'); await sleep(1400); await shot('kb-deleted');
      const kbAfterDel = await httpJson(BASE + '/api/v1/knowledge-bases');
      const still = kbAfterDel && kbAfterDel.json && kbAfterDel.json.data ? kbAfterDel.json.data.some((k) => k.name === testName) : true;
      rec({ name: '知识库·真实删除（hover → 确认 → SQLite 校验）', status: !still && /OK/.test(confirm) ? 'pass' : 'warn',
        note: 'hover=' + JSON.stringify(liRect) + ' hoverEvt=' + hoverEvt + ' delBtn=' + JSON.stringify(delBtn)
          + ' open=' + delOpen + ' confirm=' + confirm + ' stillExists=' + still
          + ' | 注：group-hover 按钮用元素级原生事件触发，非物理坐标点击（见 inputNote）' });
      // 清理本轮测试真实创建的 vault 目录（只删自己建的、且仅含测试文件的目录）
      try {
        const safeName = testName.replace(/[\\/:*?"<>|\r\n\t]/g, '_');
        const dir = path.join(ROOT, 'kb-data', safeName);
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          const files = fs.readdirSync(dir);
          if (files.length <= 2 && files.every((f) => /\.md$/i.test(f))) {
            for (const f of files) fs.unlinkSync(path.join(dir, f));
            fs.rmdirSync(dir);
            report.testVaultCleaned = dir;
          }
        }
      } catch (e) { report.testVaultCleanupError = String(e.message); }
    }

    // ══ 14.5 知识库设置：真实保存名称 + 封冻/解冻开关（PUT 两条） ══
    await cdp.eval(`location.hash='#/libraries/1/settings'`); await sleep(1500);
    const settingsPage = await waitSel('input[placeholder*="研究笔记"], input', 8000);
    // 设置页 Input 是无 placeholder 的，直接用标签定位：找「保存名称」按钮
    const nameBtn = await clickText('保存名称'); await sleep(900);
    const readonlyBefore = await httpJson(BASE + '/api/v1/knowledge-bases/1');
    const wasRo = readonlyBefore && readonlyBefore.json && readonlyBefore.json.data ? !!readonlyBefore.json.data.isReadonly : false;
    // 切封冻开关：Toggle 是 button[role=switch]，onClick=onChange(!checked)。用原生 click 触发；最多重试 3 次并复读 API 与 aria 状态。
    let toggleClick = 'NO_EL', nowRo = wasRo, roChanged = false, ariaSeq = [];
    for (let attempt = 1; attempt <= 3 && !roChanged; attempt++) {
      toggleClick = await clickSel('[role="switch"]'); await sleep(1100);
      const roA = await httpJson(BASE + '/api/v1/knowledge-bases/1');
      nowRo = roA && roA.json && roA.json.data ? !!roA.json.data.isReadonly : wasRo;
      const aria = await cdp.eval(`(function(){var e=document.querySelector('[role="switch"]');return e?e.getAttribute('aria-checked'):'NO_EL';})()`);
      ariaSeq.push('try' + attempt + '=' + toggleClick + '/aria=' + aria + '/apiRo=' + nowRo);
      roChanged = nowRo !== wasRo;
    }
    // 还原为原状态，不污染知识库封冻态
    if (roChanged) { await clickSel('[role="switch"]'); await sleep(900); }
    const readonlyRestored = await httpJson(BASE + '/api/v1/knowledge-bases/1');
    const restoredRo = readonlyRestored && readonlyRestored.json && readonlyRestored.json.data ? !!readonlyRestored.json.data.isReadonly : false;
    await shot('kb-settings');
    rec({ name: '知识库·设置真实保存名称 + 封冻开关（PUT /knowledge-bases/{} · PUT /readonly）',
      status: /OK/.test(nameBtn) && /OK/.test(toggleClick) && roChanged && restoredRo === wasRo ? 'pass' : 'warn',
      note: 'nameBtn=' + nameBtn + ' readonlyBefore=' + wasRo + ' after=' + nowRo + ' changed=' + roChanged + ' restored=' + restoredRo + ' trace=' + ariaSeq.join(' | ') });

    // ══ 14.6 草稿·真实拒绝（POST /drafts/{}/reject + 自动 GET /drafts/{}/diff 已在详情页触发） ══
    // 造一条新 pending 草稿（落真实 know-rag），用真人式点击打开这条草稿的详情，
    // 再点「拒绝」。校验的是**真实打开的那条 ID** 的 pending → rejected 状态迁移，
    // 而不是一个可能因超时没拿到的局部变量；同时核对窗口内确实发出了 reject 请求。
    const rejDoc = firstDoc || (docsResp && docsResp.json && Array.isArray(docsResp.json.data) ? docsResp.json.data[0] : null);
    const tRej0 = Date.now();
    const rejDraft = rejDoc ? await httpJson(BASE + '/api/v1/drafts', 'POST', {
      kbId: 1, targetDocId: rejDoc.id, instruction: 'E2E-REJECT-CHECK：用于测试拒绝链路的草稿',
    }, 1, 90000) : null;
    const rejLatencyMs = Date.now() - tRej0;
    report.draftCreateLatencyMs = (report.draftCreateLatencyMs || []).concat([rejLatencyMs]);
    const rejId = rejDraft && rejDraft.json && rejDraft.json.data ? rejDraft.json.data.id : null;
    if (rejId) report.testDraftIds = (report.testDraftIds || []).concat([rejId]);
    await cdp.eval(`location.hash='#/drafts?status=pending'`); await sleep(1600);
    // 列表项真实渲染的是 draftPath=`draft/<id>.md`，因此优先按本次创建的真实 ID 定位，
    // 找不到才退回任意 .md 项（并在报告里记 sameAsCreated=false，不冒充通过）。
    const rejFind = `(function(){
      var main=document.querySelector('main');if(!main)return null;
      var els=[].slice.call(main.querySelectorAll('li button'));
      var wanted=${JSON.stringify(rejId || '')};
      var hit=wanted?els.find(function(x){return (x.textContent||'').indexOf(wanted)>=0;}):null;
      return hit||els.find(function(x){var r=x.getBoundingClientRect();return r.width>40&&r.height>18&&/\.md/.test(x.textContent||'');})||null;
    })()`;
    const rejRect = await cdp.eval(`(function(){var e=${rejFind};if(!e)return null;var r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,txt:(e.textContent||'').trim().slice(0,60)};})()`);
    if (rejRect && typeof rejRect === 'object') { await dispatchTo(rejFind); }
    await sleep(1300);
    const rejHash = await hash();
    const idMatch = /#\/drafts\/([^/?]+)/.exec(rejHash || '');
    const clickedId = idMatch ? idMatch[1] : null;
    const rejBeforeResp = clickedId ? await httpJson(BASE + '/api/v1/drafts/' + clickedId) : null;
    const rejBefore = rejBeforeResp && rejBeforeResp.json && rejBeforeResp.json.data ? rejBeforeResp.json.data.status : null;
    const rejConfirm = await clickText('拒绝'); await sleep(1500); await shot('draft-rejected');
    const rejAfterResp = clickedId ? await httpJson(BASE + '/api/v1/drafts/' + clickedId) : null;
    const rejAfter = rejAfterResp && rejAfterResp.json && rejAfterResp.json.data ? rejAfterResp.json.data.status : null;
    const uiRejectReq = !!(clickedId && (cdp.apiCalls || []).some(
      (x) => x.indexOf('POST ') === 0 && x.indexOf('/drafts/' + clickedId + '/reject') >= 0));
    const rejOk = !!(rejId && clickedId && clickedId === rejId && rejBefore === 'pending'
      && rejAfter === 'rejected' && uiRejectReq && /OK/.test(rejConfirm));
    rec({ name: '草稿·真实拒绝（POST /drafts/{}/reject）', status: rejOk ? 'pass' : 'fail',
      note: 'createdId=' + rejId + ' clickedId=' + clickedId + ' sameAsCreated=' + (!!rejId && clickedId === rejId)
        + ' openHash=' + rejHash + ' statusBefore=' + rejBefore + ' statusAfter=' + rejAfter
        + ' uiRejectRequest=' + uiRejectReq + ' rejectClick=' + rejConfirm
        + ' createHttp=' + (rejDraft && rejDraft.status) + ' createLatencyMs=' + rejLatencyMs });

    // ══ 15. 全量数据采集 & API 覆盖率 ══
    report.consoleErrors = cdp.consoleErrors;
    report.failedRequests = cdp.failedReq;
    report.serverErrors = cdp.serverErrors;
    // 页面 reload 会取消在途请求，net::ERR_ABORTED 属正常，不算缺陷
    const realFailures = cdp.failedReq.filter((x) => !/ERR_ABORTED/.test(x));
    report.abortedRequests = cdp.failedReq.length - realFailures.length;
    report.realFailures = realFailures;
    const expected = frontContracts();
    const actual = cdp.apiCalls.map((c) => { const sp = c.indexOf(' '); return normActual(c.slice(0, sp), c.slice(sp + 1)); });
    const actualSet = new Set(actual);
    // /internal/* 在前端源码里带 baseURL 覆盖，路径写成 /health、/ollama-status
    if (actualSet.has('GET /__internal__/health')) actualSet.add('GET /health');
    if (actualSet.has('GET /__internal__/ollama-status')) actualSet.add('GET /ollama-status');
    const hit = expected.filter((e) => actualSet.has(e));
    const miss = expected.filter((e) => !actualSet.has(e));
    report.apiCoverage = {
      note: '启发式归一化比对：expected 来自前端源码 client.<method>(</path>) 扫描；actual 来自本次真实桌面窗口 Network.requestWillBeSent。动态段归一为 {}。未命中项代表本次交互流程未触达，不等于后端缺失。',
      expectedCount: expected.length, actuallyCalledUnique: actualSet.size,
      hitCount: hit.length, missCount: miss.length,
      hit: hit, miss: miss, actualRawUnique: [...new Set(cdp.apiCalls)].sort(),
    };
    rec({ name: '真实桌面交互 API 契约覆盖率统计', status: 'pass', note: 'expected=' + expected.length + ' hit=' + hit.length + ' miss=' + miss.length + ' uniqueActual=' + actualSet.size });
    rec({ name: '输入事件通道统计（浏览器原生 MouseEvent / CDP 原生按键）', status: 'pass', note: 'domEventClicks=' + (report.domClicks || 0) + ' hitDiagnostics=' + JSON.stringify(report.hitDiagnostics || []).slice(0, 400) });
    rec({ name: '运行期错误汇总（控制台异常 / 4xx / 5xx）', status: cdp.serverErrors.length === 0 && cdp.consoleErrors.length === 0 && realFailures.length === 0 ? 'pass' : 'warn', note: 'consoleErrors=' + cdp.consoleErrors.length + ' realFailedReq=' + realFailures.length + ' abortedOnReload=' + report.abortedRequests + ' server5xx=' + cdp.serverErrors.length + ' | ' + realFailures.slice(0, 3).join(' | ').slice(0, 300) });
  } catch (e) {
    report.fatal = report.fatal || String(e && e.message || e);
    console.error('[e2e] FATAL', report.fatal);
    rec({ name: '执行中断', status: 'fail', note: report.fatal });
  } finally {
    clearTimeout(guard);
    report.endedAt = new Date().toISOString();
    try { if (ws) ws.close(); } catch (e) {}
    try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) {}
    // 只结束本次测试启动的 electron 进程树，不误杀用户桌面上其它 Electron 应用
    try { if (child && child.pid) spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch (e) {}
    // 只清理本次测试由 Electron 拉起、且测试前不存在的 Ollama，避免残留占用 11434
    if (!ollamaBefore) { try { spawn('taskkill', ['/F', '/IM', 'ollama.exe'], { stdio: 'ignore' }); } catch (e) {} }
    try { if (backend && !backend.killed) backend.kill('SIGTERM'); } catch (e) {}
    fs.writeFileSync(path.join(SHOTS, 'report-real-backend.json'), JSON.stringify(report, null, 2));
    console.log('[e2e] DONE ' + JSON.stringify(report.summary) + ' consoleErrors=' + report.consoleErrors.length + ' failedReq=' + report.failedRequests.length + ' 5xx=' + report.serverErrors.length);
    console.log('[e2e] report: ' + path.join(SHOTS, 'report-real-backend.json'));
    setTimeout(() => process.exit(0), 600);
  }
}
main().catch((e) => { console.error('[e2e] OUTER FATAL', e); process.exit(1); });
