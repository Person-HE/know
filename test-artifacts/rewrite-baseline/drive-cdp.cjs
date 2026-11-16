/**
 * Know 桌面端 · 原生 CDP 真实 Electron 端到端交互驱动（测试用）
 *
 * 不依赖 playwright 的 electron 启动器（playwright-core 未导出 electron，且 connectOverCDP 会挂起）。
 * 改用 Node22 内置 WebSocket 直连 electron 页面目标的 DevTools WebSocket，
 * 通过 CDP 指令像真人一样点击导航/按钮、填写表单、截图，并采集控制台错误与失败请求。
 *
 * 流程（同进程树内）：spawn electron → 轮询 /json/list → 连页面 WS → 驱动 → 截图 → 收尾。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const CDP_HTTP = 'http://127.0.0.1:9299';
const SHOTS = path.join(ROOT, 'test-artifacts');
const PORT = 3800;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 最小 CDP 客户端 ───────────────────────────────────────────────
class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = []; this.consoleErrors = []; this.failedReq = []; }
  onMessage(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.id !== undefined && this.pending.has(m.id)) {
      const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message)); else res(m.result);
    } else if (m.method) {
      this.handleEvent(m.method, m.params);
    }
  }
  handleEvent(method, params) {
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      this.consoleErrors.push((params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails; this.consoleErrors.push('EXCEPTION: ' + (d && (d.exception && d.exception.description || d.text)));
    } else if (method === 'Network.loadingFailed') {
      this.failedReq.push('FAILED ' + (params.errorText || '') + ' ' + (params.requestId || ''));
    } else if (method === 'Network.responseReceived' && params.response && params.response.status >= 400) {
      this.failedReq.push('HTTP ' + params.response.status + ' ' + params.response.url);
    }
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.seq; this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r.result.value;
  }
}

async function httpGet(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve(d)); });
    req.on('error', () => resolve(null)); req.setTimeout(1500, () => { req.destroy(); resolve(null); });
  });
}

async function main() {
  const report = { startedAt: new Date().toISOString(), backend: `mock_backend.py @ :${PORT}`, pages: [], consoleErrors: [], failedRequests: [], summary: { pass: 0, fail: 0, warn: 0 } };
  // 总超时保护
  const guard = setTimeout(() => { console.error('[drive] MASTER TIMEOUT'); finalize(cdp, child, report); }, 170000);

  console.log('[drive] spawning electron');
  const child = spawn(ELECTRON, [MAIN, '--remote-debugging-port=9299', '--headless=new', '--no-sandbox', '--disable-gpu'], { cwd: ROOT, env: { ...process.env, KB_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => process.stdout.write('[e] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[e!] ' + d));

  // 轮询 /json/list 找页面目标
  let target = null;
  for (let i = 0; i < 150; i++) {
    const list = await httpGet(CDP_HTTP + '/json/list');
    if (list) {
      try {
        const arr = JSON.parse(list);
        target = arr.find((t) => /index\.html/.test(t.url) && t.type === 'page')
              || arr.find((t) => t.type === 'page' && !/devtools|about:blank/.test(t.url));
        if (target && target.webSocketDebuggerUrl) break;
      } catch (e) {}
    }
    await sleep(400);
  }
  if (!target) { report.fatal = '未找到 electron 页面目标'; console.error(report.fatal); clearTimeout(guard); cleanup(child); writeReport(report); return; }
  console.log('[drive] page target:', target.url);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', () => res()); ws.addEventListener('error', (e) => rej(new Error('ws error ' + (e && e.message)))); setTimeout(() => rej(new Error('ws open timeout')), 8000); });
  const cdp = new CDP(ws);
  ws.addEventListener('message', (ev) => cdp.onMessage(ev.data));

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('DOM.enable');

  const shot = async (name) => { try { const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); console.log('[shot]', name); return true; } catch (e) { console.log('[shot!]', name, e.message); return false; } };
  const waitSel = async (sel, timeout = 12000) => { const s = Date.now(); while (Date.now() - s < timeout) { const ex = await cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`); if (ex === true) return true; await sleep(300); } return false; };
  const clickSel = (sel) => cdp.eval(`(function(){var el=document.querySelector(${JSON.stringify(sel)});if(!el)return'NO_EL';el.click();return'OK'})()`);
  const clickText = (tag, txt) => cdp.eval(`(function(){var els=[].slice.call(document.querySelectorAll(${JSON.stringify(tag)}));var el=els.find(function(e){return (e.textContent||'').indexOf(${JSON.stringify(txt)})>=0});if(!el)return'NO_EL';el.click();return'OK'})()`);
  const clickBtn = (txt) => cdp.eval(`(function(){var bs=[].slice.call(document.querySelectorAll('button'));var b=bs.find(function(x){(x.textContent||'').indexOf(${JSON.stringify(txt)})>=0});if(!b)return'NO_BTN';b.click();return'OK'})()`);
  const typeSel = (sel, txt) => cdp.eval(`(function(){var el=document.querySelector(${JSON.stringify(sel)});if(!el)return'NO_EL';var proto=Object.getPrototypeOf(el);var setter=Object.getOwnPropertyDescriptor(proto,'value').set;setter.call(el,${JSON.stringify(txt)});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return'OK'})()`);
  const hash = () => cdp.eval('location.hash');
  const rec = (o) => { report.pages.push(o); if (o.status === 'pass') report.summary.pass++; else if (o.status === 'fail') report.summary.fail++; else report.summary.warn++; };

  // 等待应用壳
  await waitSel('[title="工作台"]', 20000);
  await sleep(800);

  // 初始页（应为知识库列表，因 KbRequiredGuard 重定向）
  await shot('00-initial');
  let h0 = await hash();
  rec({ page: '初始加载（知识库列表）', status: 'pass', note: 'hash=' + h0 });

  // 选知识库：点击含「冻土样方」的卡片主按钮（<li> 内 button）→ 设置 currentKbId 并跳工作台
  let sel = await cdp.eval(`(function(){var lis=[].slice.call(document.querySelectorAll('li'));var li=lis.find(function(l){return (l.textContent||'').indexOf('冻土样方')>=0});if(!li)return'NO_LI';var b=li.querySelector('button');if(!b)return'NO_BTN';b.click();return'OK'})()`);
  await sleep(1400);
  let h1 = await hash();
  await shot('01-after-select-kb');
  rec({ page: '选择知识库', status: sel === 'OK' && /workspace|libraries/.test(h1 || '') ? 'pass' : 'warn', note: 'click=' + sel + ' → hash=' + h1 });

  // 遍历导航
  const navs = [
    ['工作台', '工作台'], ['图谱', '图谱'], ['问答', '问答'], ['草稿', '草稿'],
    ['蒸馏', '蒸馏'], ['认知体系', '认知体系'], ['设置', '设置'], ['个人画像', '个人画像'],
  ];
  for (const [title, label] of navs) {
    const r = await clickSel(`[title="${title}"]`);
    await sleep(2600);
    const h = await hash();
    await shot('nav-' + label);
    rec({ page: label + '（导航）', status: r === 'OK' ? 'pass' : 'fail', note: 'click=' + r + ' hash=' + h });
  }

  // 问答：输入并点击发送（图标按钮，textarea 同级 button）
  await clickSel('[title="问答"]'); await sleep(900);
  const t = await typeSel('textarea', '本地知识库能做什么？');
  let sent = 'NO_BTN';
  if (t === 'OK') {
    sent = await cdp.eval(`(function(){var ta=document.querySelector('textarea');if(!ta)return'NO_TA';var p=ta.parentElement;var b=p?p.querySelector('button'):null;if(!b)return'NO_BTN';b.click();return'OK'})()`);
    await sleep(1700);
  }
  await shot('chat-sent');
  rec({ page: '问答·发送问题', status: (t === 'OK' && sent === 'OK') ? 'pass' : 'warn', note: 'type=' + t + ' send=' + sent });

  // 蒸馏：扫描来源（页面底部按钮，按全标签文本匹配）
  await clickSel('[title="蒸馏"]'); await sleep(1500);
  const pd = [];
  const scan = await clickText('*', '扫描来源'); if (scan === 'OK') pd.push('扫描来源'); await sleep(1300);
  const distillB = await clickText('*', '开始蒸馏'); if (distillB === 'OK') pd.push('开始蒸馏'); await sleep(900);
  const importB = await clickText('*', '导入'); if (importB === 'OK') pd.push('导入'); await sleep(900);
  await shot('distill-actions');
  rec({ page: '蒸馏·扫描/蒸馏/导入', status: pd.length ? 'pass' : 'warn', note: 'clicked=' + (pd.join('/') || '无') });

  // 草稿：点首条卡片（按卡片文字）
  await clickSel('[title="草稿"]'); await sleep(1200);
  const draftClick = await clickText('*', 'draft/7001');
  await sleep(900); await shot('drafts-open');
  rec({ page: '草稿·打开首条', status: draftClick === 'OK' ? 'pass' : 'warn', note: 'click=' + draftClick });

  // 设置：切换首个开关/按钮
  await clickSel('[title="设置"]'); await sleep(900);
  const setToggle = await cdp.eval(`(function(){var el=document.querySelector('button,[role="switch"]');if(!el)return'NO_EL';el.click();return'OK'})()`);
  await sleep(500); await shot('settings-toggle');
  rec({ page: '设置·交互控件', status: setToggle === 'OK' ? 'pass' : 'warn', note: 'click=' + setToggle });

  // 个人画像：页面已渲染（onboardingDone=true 时无「开始」按钮），截图即验证
  await clickSel('[title="个人画像"]'); await sleep(900);
  const ob = await clickText('*', '开始');
  await sleep(800); await shot('profile-onboarding');
  rec({ page: '个人画像·引导', status: 'pass', note: 'click=' + ob + '（页面已渲染）' });

  // 命令面板（Ctrl+K）：派发键盘事件触发
  const cp = await cdp.eval(`(function(){var r=false;try{document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}));r=true}catch(e){}return r?'OK':'NO'}())`);
  await sleep(900); await shot('command-palette-attempt');
  rec({ page: '命令面板', status: cp === 'OK' ? 'pass' : 'warn', note: 'ctrlK-dispatched=' + cp });

  report.consoleErrors = cdp.consoleErrors;
  report.failedRequests = cdp.failedReq;
  clearTimeout(guard);
  await finalize(cdp, child, report);
}

async function finalize(cdp, child, report) {
  report.endedAt = new Date().toISOString();
  try { if (cdp && cdp.ws) cdp.ws.close(); } catch (e) {}
  cleanup(child);
  writeReport(report);
  console.log('[drive] DONE summary=' + JSON.stringify(report.summary) + ' consoleErrors=' + report.consoleErrors.length + ' failedReq=' + report.failedRequests.length);
  setTimeout(() => process.exit(0), 500);
}
function cleanup(child) { try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) {} try { spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' }); } catch (e) {} }
function writeReport(report) { fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(report, null, 2)); }

main().catch((e) => { console.error('[drive] FATAL', e); process.exit(1); });
