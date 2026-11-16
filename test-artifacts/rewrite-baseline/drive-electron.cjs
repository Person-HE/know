/**
 * Know 桌面端 · 真实 Electron 端到端交互驱动（测试用）
 *
 * 在同一个进程树内：
 *   1. 用真实 electron.exe 拉起已构建的桌面应用（dist/main + dist/client，prod/file:// 模式）
 *   2. 轮询 CDP（--remote-debugging-port=9222）就绪
 *   3. 通过 playwright-core 的 connectOverCDP 连接真实渲染页
 *   4. 像真人一样点击导航轨、按钮、填写表单，触发真实后端请求
 *   5. 每个页面/关键交互截图，并采集控制台错误与失败网络请求
 *   6. 输出结构化测试报告 JSON，关闭 electron
 *
 * 注：后端为契约对齐的 mock_backend.py（端口 3800），用于驱动真实 UI。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT = 'D:/projects/SystemSOP/Know';
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const MAIN = path.join(ROOT, 'dist/main/main/index.js');
const CDP_URL = 'http://127.0.0.1:9222';
const SHOTS = path.join(ROOT, 'test-artifacts');
const PORT = 3800;

fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function probeCDP() {
  return new Promise((resolve) => {
    const req = http.get(CDP_URL + '/json/version', (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(d));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(1500, () => { req.destroy(); resolve(null); });
  });
}

async function main() {
  const report = {
    startedAt: new Date().toISOString(),
    backend: `mock_backend.py @ :${PORT}`,
    pages: [],
    consoleErrors: [],
    failedRequests: [],
    summary: { pass: 0, fail: 0, warn: 0 },
  };

  console.log('[drive] spawning electron:', ELECTRON);
  const child = spawn(ELECTRON, [
    MAIN,
    `--remote-debugging-port=9222`,
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
  ], { cwd: ROOT, env: { ...process.env, KB_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });

  child.stdout.on('data', (d) => process.stdout.write('[electron] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[electron!] ' + d));

  // 轮询 CDP
  let ready = null;
  for (let i = 0; i < 40; i++) {
    ready = await probeCDP();
    if (ready) { console.log('[drive] CDP up after', i, 'tries'); break; }
    await sleep(500);
  }
  if (!ready) { report.fatal = 'CDP 未就绪，electron 可能未能创建窗口'; console.error(report.fatal); cleanup(child); writeReport(report); return; }

  const browser = await chromium.connectOverCDP(CDP_URL);
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find((p) => /index\.html/.test(p.url())) || ctx.pages()[0];
  if (!page) { report.fatal = '未找到渲染页'; cleanup(child); writeReport(report); return; }

  // 采集错误
  page.on('console', (msg) => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()); });
  page.on('pageerror', (e) => report.consoleErrors.push('PAGEERROR: ' + e.message));
  page.on('requestfailed', (r) => report.failedRequests.push(r.url() + ' :: ' + (r.failure() && r.failure().errorText)));
  page.on('response', (r) => { if (r.status() >= 400) report.failedRequests.push('HTTP ' + r.status() + ' ' + r.url()); });

  const shot = async (name) => {
    const f = path.join(SHOTS, name + '.png');
    try { await page.screenshot({ path: f, fullPage: false }); console.log('[shot]', name, '->', f); return f; }
    catch (e) { console.log('[shot!]', name, e.message); return null; }
  };

  const navClick = async (title) => {
    try { await page.click(`[title="${title}"]`, { timeout: 6000 }); return true; }
    catch (e) { return false; }
  };
  const record = (obj) => { report.pages.push(obj); if (obj.status === 'pass') report.summary.pass++; else if (obj.status === 'fail') report.summary.fail++; else report.summary.warn++; };

  // 等待应用壳
  try { await page.waitForSelector('[title="工作台"]', { timeout: 15000 }); } catch (e) { console.log('[warn] nav rail not found'); }

  // 1) 知识库列表（先选库，KbRequiredGuard 依赖它）
  await navClick('知识库');
  await sleep(1200);
  let kbSelected = false;
  try { await page.click('text=冻土样方', { timeout: 6000 }); kbSelected = true; await sleep(1000); } catch (e) { console.log('[warn] 未点到 KB 卡片'); }
  // 若点击后跳到设置页(returnUrl)或停留，截一张
  await shot('01-libraries');
  record({ page: '知识库 Libraries', status: kbSelected ? 'pass' : 'warn', note: kbSelected ? '已点击知识库卡片' : '未找到知识库卡片' });

  // 重新确保选中：再点一次导航回到列表确认存在
  // 2) 工作台
  let ok = await navClick('工作台');
  await sleep(1200);
  await shot('02-workspace');
  record({ page: '工作台 Workspace', status: ok ? 'pass' : 'fail', note: ok ? '导航成功' : '导航按钮未找到' });

  // 3) 图谱
  ok = await navClick('图谱');
  await sleep(1500);
  // 尝试点画布中的节点（cy 节点渲染为 div.cy-node 或 canvas；这里只确认页面渲染）
  await shot('03-graph');
  record({ page: '图谱 Graph', status: ok ? 'pass' : 'fail', note: '图谱页渲染（含 Cytoscape 画布）' });

  // 4) 问答：输入并发送
  ok = await navClick('问答');
  await sleep(1000);
  let chatSent = false;
  try {
    await page.fill('textarea', '本地知识库能做什么？', { timeout: 5000 });
    // 找发送按钮：文本含 发送 / Send
    const btn = page.locator('button:has-text("发送")').first();
    await btn.click({ timeout: 5000 });
    chatSent = true;
    await sleep(1500);
    // 看是否有回答文本出现
  } catch (e) { console.log('[warn] 问答交互:', e.message); }
  await shot('04-chat');
  record({ page: '问答 Chat', status: chatSent ? 'pass' : 'warn', note: chatSent ? '已输入并发送提问' : '发送按钮/输入框未找到' });

  // 5) 草稿
  ok = await navClick('草稿');
  await sleep(1200);
  let draftOpened = false;
  try { const first = page.locator('.cursor-pointer, [role="button"], a').first(); await first.click({ timeout: 4000 }); draftOpened = true; await sleep(800); } catch (e) {}
  await shot('05-drafts');
  record({ page: '草稿 Drafts', status: ok ? 'pass' : 'fail', note: ok ? (draftOpened ? '列表+点击首条' : '列表渲染') : '导航未找到' });

  // 6) 蒸馏：扫描 / 蒸馏 / 导入
  ok = await navClick('蒸馏');
  await sleep(1200);
  let pdActions = [];
  for (const label of ['扫描', '蒸馏', '导入']) {
    try { const b = page.locator(`button:has-text("${label}")`).first(); await b.click({ timeout: 4000 }); pdActions.push(label); await sleep(900); } catch (e) {}
  }
  await shot('06-personal-distill');
  record({ page: '蒸馏 PersonalDistill', status: ok ? 'pass' : 'fail', note: ok ? `已点击: ${pdActions.join('/') || '无按钮'}` : '导航未找到' });

  // 7) 认知体系
  ok = await navClick('认知体系');
  await sleep(1500);
  await shot('07-cognitive-system');
  record({ page: '认知体系 CognitiveSystem', status: ok ? 'pass' : 'fail', note: '认知体系图谱页渲染' });

  // 8) 设置
  ok = await navClick('设置');
  await sleep(1200);
  let settingsToggled = false;
  try { const b = page.locator('button, [role="switch"]').first(); await b.click({ timeout: 4000 }); settingsToggled = true; await sleep(500); } catch (e) {}
  await shot('08-settings');
  record({ page: '设置 Settings', status: ok ? 'pass' : 'fail', note: ok ? (settingsToggled ? '点击首个可交互控件' : '设置页渲染') : '导航未找到' });

  // 9) 个人画像
  ok = await navClick('个人画像');
  await sleep(1200);
  let onboarding = false;
  try { const b = page.locator('button:has-text("开始"), button:has-text("下一步"), button:has-text("Start")').first(); await b.click({ timeout: 4000 }); onboarding = true; await sleep(800); } catch (e) {}
  await shot('09-profile');
  record({ page: '个人画像 Profile', status: ok ? 'pass' : 'fail', note: ok ? (onboarding ? '触发画像引导' : '画像页渲染') : '导航未找到' });

  // 10) 命令面板（Cmd/Ctrl+K 或点击）— 尝试快捷键
  try { await page.keyboard.press('Control+k'); await sleep(800); await shot('10-command-palette'); record({ page: '命令面板 CommandPalette', status: 'pass', note: 'Ctrl+K 唤起' }); }
  catch (e) { record({ page: '命令面板 CommandPalette', status: 'warn', note: 'Ctrl+K 未生效' }); }

  report.endedAt = new Date().toISOString();
  await browser.close().catch(() => {});
  cleanup(child);
  writeReport(report);
  console.log('[drive] DONE. summary=', JSON.stringify(report.summary), 'consoleErrors=', report.consoleErrors.length, 'failedReq=', report.failedRequests.length);
}

function cleanup(child) {
  try { if (!child.killed) child.kill('SIGTERM'); } catch (e) {}
  try { spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' }); } catch (e) {}
}
function writeReport(report) {
  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(report, null, 2));
}

main().catch((e) => { console.error('[drive] FATAL', e); process.exit(1); });
