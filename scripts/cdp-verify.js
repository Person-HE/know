// scripts/cdp-verify.js — 通过 Electron CDP 验证打包版知识库选择与工作台加载链路
// 用法：node scripts/cdp-verify.js
const listRes = await fetch('http://127.0.0.1:9222/json');
const targets = await listRes.json();
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');

const ws = new WebSocket(page.webSocketDebuggerUrl);
let msgId = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
};

await new Promise((r) => (ws.onopen = r));

// 1) 模拟用户选择 DemoKB：写入 kb-current 后整页重载
await send('Runtime.evaluate', {
  expression: `localStorage.setItem('kb-current', JSON.stringify({state:{currentKbId:2},version:0})); 'kb set ok'`,
  returnByValue: true,
});
console.log('SET KB:', (await send('Runtime.evaluate', { expression: `location.reload(); 'reloading'`, returnByValue: true })).result.value);

// 2) 等待重载 + 页面初始化
await new Promise((r) => setTimeout(r, 5000));

const body = await send('Runtime.evaluate', {
  expression: `document.body.innerText`,
  returnByValue: true,
});
const text = body.result.value || '';
console.log('=== PAGE TEXT (first 900) ===');
console.log(text.slice(0, 900));
console.log('=== CHECKS ===');
console.log('has DemoKB:', text.includes('DemoKB'));
console.log('has 欢迎.md:', text.includes('欢迎.md'));
console.log('has 工作台:', text.includes('工作台'));
console.log('has 磁盘剩余:', text.includes('磁盘剩余'));
console.log('has 文件树加载失败:', text.includes('文件树加载失败'));

// 3) 点击导航「问答」验证路由跳转
const navRes = await send('Runtime.evaluate', {
  expression: `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.title==='问答'); if(!b) return 'no btn'; b.click(); return 'ok'; })()`,
  returnByValue: true,
});
console.log('NAV 问答:', navRes.result.value);
await new Promise((r) => setTimeout(r, 2500));
const body2 = await send('Runtime.evaluate', { expression: `location.hash`, returnByValue: true });
console.log('HASH:', body2.result.value);

ws.close();
