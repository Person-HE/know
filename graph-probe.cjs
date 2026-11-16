/**
 * 图谱渲染专项诊断：真实 Electron 桌面窗口 + 真实 know-rag 后端。
 * 目的：判定 v11 报告里「Canvas 非空白像素采样 = 0」到底是渲染判据误判，还是图谱真的空白。
 * 手段：不依赖一直超时的 CDP 截图，直接在页面里把每层 canvas 用 toDataURL 导出真实像素；
 *       同时抓 /graph 网络响应体、canvas 属性、页面文案，形成可复核证据。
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
const OUT = path.join(ROOT, 'test-artifacts');
const PORT = 3800, BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.graphReqIds = []; this.errors = []; }
  onMessage(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.id !== undefined && this.pending.has(m.id)) {
      const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message)); else res(m.result);
    } else if (m.method) {
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(String((m.params.exceptionDetails || {}).text || ''));
      if (m.method === 'Network.requestWillBeSent' && /\/graph(\?|$)/.test((m.params.request || {}).url || ''))
        this.graphReqIds.push({ id: m.params.requestId, url: m.params.request.url });
    }
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error('CDP_TIMEOUT ' + method)); }, 12000);
      this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __error: String(r.exceptionDetails.text) };
    return r.result.value;
  }
}
function httpJson(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, raw: d.slice(0, 300) }); } }); });
    req.on('error', () => resolve(null)); req.setTimeout(3000, () => { req.destroy(); resolve(null); });
  });
}
function httpText(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve(d)); });
    req.on('error', () => resolve(null)); req.setTimeout(2000, () => { req.destroy(); resolve(null); });
  });
}
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

async function main() {
  const out = { startedAt: new Date().toISOString(), window: 'REAL electron.exe + file:// prod', backend: 'REAL know-rag :3800' };
  let backend = null, child = null, ws = null;
  const RDP = await freePort();
  out.cdpPort = RDP;
  try {
    let health = await httpJson(BASE + '/internal/health');
    if (!health || health.status !== 200) {
      const env = { ...process.env, PYTHONPATH: SRC, KNOW_HOST: '127.0.0.1', KNOW_PORT: String(PORT), KNOW_AUTH_TOKEN: '' };
      delete env.ELECTRON_RUN_AS_NODE;
      backend = spawn(PY, ['-m', 'uvicorn', 'know_rag.api.main:app', '--host', '127.0.0.1', '--port', String(PORT), '--log-level', 'warning'],
        { cwd: BACKEND_CWD, env, stdio: ['ignore', 'pipe', 'pipe'] });
      backend.stderr.on('data', (d) => process.stdout.write('[py!] ' + d));
      for (let i = 0; i < 80; i++) { health = await httpJson(BASE + '/internal/health'); if (health && health.status === 200) break; await sleep(500); }
    }
    out.health = health && health.json ? health.json.data : health;
    const g = await httpJson(BASE + '/api/v1/knowledge-bases/1/graph');
    out.backendGraph = g && g.json && g.json.data ? { nodes: (g.json.data.nodes || []).length, edges: (g.json.data.edges || []).length, sampleNode: (g.json.data.nodes || [])[0] } : g;

    const eEnv = { ...process.env, KB_PORT: String(PORT) };
    delete eEnv.ELECTRON_RUN_AS_NODE;
    child = spawn(ELECTRON, [MAIN, `--remote-debugging-port=${RDP}`, '--window-size=1280,820', '--no-sandbox', '--disable-gpu'],
      { cwd: ROOT, env: eEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', (d) => process.stdout.write('[e!] ' + d));

    let target = null;
    for (let i = 0; i < 120; i++) {
      const list = await httpText('http://127.0.0.1:' + RDP + '/json/list');
      if (list) { try { const a = JSON.parse(list); target = a.find((t) => /index\.html/.test(t.url) && t.type === 'page'); if (target) break; } catch (_) {} }
      await sleep(400);
    }
    if (!target) throw new Error('no electron page target');
    out.target = target.url;
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('ws err'))); setTimeout(() => rej(new Error('ws timeout')), 8000); });
    const cdp = new CDP(ws);
    ws.addEventListener('message', (ev) => cdp.onMessage(ev.data));
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { out.focusErr = e.message; }
    // 注入 Canvas 2D 绘制钩子：判定 cytoscape 到底有没有下发绘制指令、颜色赋值是否被 canvas 接受
    const installHook = function () {
      var log = { calls: 0, sample: [], styles: [], styleFails: [], byMethod: {} };
      window.__drawLog = log;
      var P = CanvasRenderingContext2D.prototype;
      var methods = ['clearRect','fillRect','strokeRect','beginPath','closePath','moveTo','lineTo','arc','rect','fill','stroke','fillText','strokeText','drawImage','save','restore','translate','scale','setTransform','clip'];
      methods.forEach(function (m) {
        var orig = P[m];
        if (!orig) return;
        P[m] = function () {
          log.calls++;
          log.byMethod[m] = (log.byMethod[m] || 0) + 1;
          if (log.sample.length < 60 && m !== 'save' && m !== 'restore' && m !== 'clearRect') {
            var args = [];
            for (var i = 0; i < Math.min(arguments.length, 4); i++) {
              var a = arguments[i];
              args.push(typeof a === 'number' ? a : (a && typeof a === 'object' ? '[obj]' : String(a).slice(0, 30)));
            }
            log.sample.push({ m: m, args: args, fill: String(this.fillStyle), stroke: String(this.strokeStyle), alpha: this.globalAlpha, id: this.canvas.getAttribute('data-id') });
          }
          return orig.apply(this, arguments);
        };
      });
      var d = Object.getOwnPropertyDescriptor(P, 'fillStyle');
      if (d && d.set && d.get) {
        Object.defineProperty(P, 'fillStyle', {
          configurable: true, enumerable: d.enumerable,
          get: function () { return d.get.call(this); },
          set: function (v) {
            d.set.call(this, v);
            var back = String(d.get.call(this));
            var s = String(v);
            if (log.styles.length < 200) log.styles.push({ set: s.slice(0, 80), got: back.slice(0, 80) });
            if (/^oklch/i.test(s) && (back === '#000000' || back === 'rgb(0, 0, 0)')) log.styleFails.push(s.slice(0, 80));
          }
        });
      }
    };
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installHook.toString() + ')();' });

    // 选中 KB 1 并直接进图谱页（等价于真人点击「冻土样方」→「图谱」）
    for (let i = 0; i < 40; i++) { if (await cdp.eval(`!!document.querySelector('[title="工作台"]')`) === true) break; await sleep(400); }
    await cdp.eval(`localStorage.setItem('kb-current', JSON.stringify({state:{currentKbId:1},version:0})); setTimeout(function(){location.hash='#/graph';location.reload();},60); 'SET'`);
    await sleep(2600);
    for (let i = 0; i < 40; i++) {
      if (await cdp.eval(`!!document.querySelector('[data-testid="kb-graph-canvas"] canvas')`) === true) break;
      await sleep(400);
    }
    await sleep(4500); // 等 fcose 布局动画收尾

    out.hash = await cdp.eval('location.hash');
    out.bodySnippet = String(await cdp.eval(`(document.body.innerText||'').slice(0,900)`)).slice(0, 900);
    out.canvasMeta = await cdp.eval(`(function(){
      var ctn=document.querySelector('[data-testid="kb-graph-canvas"]'); if(!ctn) return 'NO_CONTAINER';
      return [].slice.call(ctn.querySelectorAll('canvas')).map(function(c){
        var r=c.getBoundingClientRect();
        return {dataId:c.getAttribute('data-id'),cls:c.className,w:c.width,h:c.height,
                cssW:Math.round(r.width),cssH:Math.round(r.height),style:c.getAttribute('style')};
      });
    })()`);
    // 精确逐像素统计：不采样，遍历全部 alpha；同时统计 RGB 非零
    out.pixelStats = await cdp.eval(`(function(){
      var ctn=document.querySelector('[data-testid="kb-graph-canvas"]'); if(!ctn) return 'NO_CONTAINER';
      return [].slice.call(ctn.querySelectorAll('canvas')).map(function(c){
        try{var g=c.getContext('2d'); if(!g) return {err:'no2d'};
          var d=g.getImageData(0,0,c.width,c.height).data, a=0, rgb=0;
          for(var p=0;p<d.length;p+=4){ if(d[p+3]!==0)a++; if(d[p]||d[p+1]||d[p+2])rgb++; }
          return {alphaNonZero:a,rgbNonZero:rgb,total:c.width*c.height};
        }catch(e){return {err:String(e)};}
      });
    })()`);
    out.drawLog = await cdp.eval(`(function(){var l=window.__drawLog;if(!l)return 'NO_HOOK';return {calls:l.calls,byMethod:l.byMethod,styleFails:l.styleFails,sample:l.sample.slice(0,25),styles:l.styles.slice(0,12)};})()`);
    out.raf = await cdp.eval(`(function(){return new Promise(function(res){var n=0,t=Date.now();
      function f(){n++;if(Date.now()-t<900)requestAnimationFrame(f);} requestAnimationFrame(f);
      setTimeout(function(){res({ticks:n,visibility:document.visibilityState,hidden:document.hidden,focus:document.hasFocus()});},1100);});})()`);
    // 从 React fiber 里取出真实 cytoscape 实例，读取节点坐标 / 样式 / boundingBox
    out.cyState = await cdp.eval(`(function(){
      var el=document.querySelector('[data-testid="kb-graph-canvas"]'); if(!el)return 'NO_EL';
      var key=Object.keys(el).filter(function(k){return k.indexOf('__reactFiber$')===0;})[0]; if(!key)return 'NO_FIBER';
      var f=el[key],hops=0,found=null;
      while(f&&hops<40){var h=f.memoizedState,n=0;
        while(h&&n<50){var cur=h.memoizedState;
          if(cur&&typeof cur==='object'&&cur.current&&typeof cur.current.zoom==='function'&&typeof cur.current.elements==='function'){found=cur.current;break;}
          h=h.next;n++;}
        if(found)break; f=f.return;hops++;}
      if(!found)return {fiberHops:hops,cy:'NOT_FOUND'};
      var cy=found; window.__probeCy=cy;
      var ni=cy.nodes().map(function(x){return{id:x.id(),pos:x.position(),rpos:x.renderedPosition(),w:x.width(),h:x.height(),opacity:x.style('opacity'),bg:x.style('background-color'),display:x.style('display')};});
      return {fiberHops:hops,zoom:cy.zoom(),pan:cy.pan(),container:{w:cy.width(),h:cy.height()},
              nodeCount:ni.length,edgeCount:cy.edges().length,nodes:ni,bb:cy.elements().boundingBox()};
    })()`);
    // ── 对照实验：先确认绘制钩子本身有效，再逐个试探能触发 cytoscape 落笔的动作 ──
    const callsBefore = out.drawLog && typeof out.drawLog === 'object' ? out.drawLog.calls : -1;
    out.hookControl = await cdp.eval(`(function(){var c=document.createElement('canvas');c.width=20;c.height=20;var g=c.getContext('2d');g.fillStyle='#ff0000';g.fillRect(0,0,10,10);return window.__drawLog?window.__drawLog.calls:-1;})()`);
    const alphaExpr = `(function(){var c=document.querySelector('[data-testid="kb-graph-canvas"] canvas[data-id="layer2-node"]');if(!c)return -1;var g=c.getContext('2d');var d=g.getImageData(0,0,c.width,c.height).data,n=0;for(var p=3;p<d.length;p+=4){if(d[p]!==0)n++;}return n;})()`;
    const trials = [];
    for (const act of ['forceRender', 'resize', 'fit', 'styleRefresh']) {
      const r = await cdp.eval(`(function(){var cy=window.__probeCy;if(!cy)return 'NO_CY';try{
        var a=${JSON.stringify(act)};
        if(a==='forceRender')cy.forceRender();
        else if(a==='resize')cy.resize();
        else if(a==='fit')cy.fit(undefined,40);
        else {cy.elements().addClass('__probe_refresh');cy.elements().removeClass('__probe_refresh');}
        return 'OK';}catch(e){return String(e);}})()`);
      await sleep(800);
      trials.push({ act, result: r, alphaNonZero: await cdp.eval(alphaExpr), drawCalls: await cdp.eval('window.__drawLog?window.__drawLog.calls:-1') });
    }
    out.renderTrials = { callsBefore, hookCallsAfterControl: out.hookControl, trials };
    // 排除 Emulation.setDeviceMetricsOverride 造成 backing store 与显示层分离的可能
    try { await cdp.send('Emulation.clearDeviceMetricsOverride'); } catch (e) { out.clearOverrideErr = e.message; }
    await sleep(900);
    try { await cdp.eval('(function(){var cy=window.__probeCy;if(cy)cy.forceRender();return 1;})()'); } catch (e) {}
    await sleep(900);
    out.pixelAfterClearOverride = await cdp.eval(`(function(){
      var ctn=document.querySelector('[data-testid="kb-graph-canvas"]');if(!ctn)return 'NO_CTN';
      return [].slice.call(ctn.querySelectorAll('canvas')).map(function(c){try{var d=c.getContext('2d').getImageData(0,0,c.width,c.height).data,n=0;for(var p=3;p<d.length;p+=4)if(d[p]!==0)n++;return {id:c.getAttribute('data-id'),alphaNonZero:n,urlLen:c.toDataURL().length};}catch(e){return {err:String(e)};}});
    })()`);
    // 真实像素导出：每层 canvas 单独存 PNG，肉眼可复核
    const count = Array.isArray(out.canvasMeta) ? out.canvasMeta.length : 0;
    out.exported = [];
    for (let i = 0; i < count; i++) {
      const b64 = await cdp.eval(`(function(){var c=document.querySelectorAll('[data-testid="kb-graph-canvas"] canvas')[${i}];return c?c.toDataURL('image/png').split(',')[1]:null;})()`);
      if (typeof b64 === 'string' && b64.length > 100) {
        const f = path.join(OUT, 'graph-layer-' + i + '.png');
        fs.writeFileSync(f, Buffer.from(b64, 'base64'));
        out.exported.push({ file: f, bytes: Buffer.from(b64, 'base64').length });
      }
    }
    // 合成一张可视证据：把各层依次叠到白底（用页面内离屏 canvas，避免 CDP 截图超时）
    const merged = await cdp.eval(`(function(){
      var cs=document.querySelectorAll('[data-testid="kb-graph-canvas"] canvas'); if(!cs.length)return null;
      var o=document.createElement('canvas'); o.width=cs[0].width; o.height=cs[0].height;
      var g=o.getContext('2d'); g.fillStyle='#ffffff'; g.fillRect(0,0,o.width,o.height);
      for(var i=0;i<cs.length;i++){try{g.drawImage(cs[i],0,0);}catch(e){}}
      return o.toDataURL('image/png').split(',')[1];
    })()`);
    if (typeof merged === 'string' && merged.length > 100) {
      const f = path.join(OUT, 'graph-merged-real.png');
      fs.writeFileSync(f, Buffer.from(merged, 'base64'));
      out.mergedPng = { file: f, bytes: Buffer.from(merged, 'base64').length };
    }
    // 网络层证据：前端 fetch 到的 /graph 响应体
    out.networkGraph = [];
    for (const r of cdp.graphReqIds.slice(-3)) {
      try { const body = await cdp.send('Network.getResponseBody', { requestId: r.id }); out.networkGraph.push({ url: r.url, body: String(body.body || '').slice(0, 600) }); } catch (e) { out.networkGraph.push({ url: r.url, err: e.message }); }
    }
    // CDP 截图前置条件实验：页面在 CDP 控制下 hidden，逐一试探哪种条件能让抓帧回包
    out.shotTrials = [];
    const attempts = [
      { label: 'bringToFront', m: 'Page.bringToFront', p: {} },
      { label: 'focusEmulation', m: 'Emulation.setFocusEmulationEnabled', p: { enabled: true } },
      { label: 'lifecycleActive', m: 'Page.setWebLifecycleState', p: { state: 'active' } },
      { label: 'restoreMetricsOverride', m: 'Emulation.setDeviceMetricsOverride', p: { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false } },
    ];
    for (const a of attempts) {
      let preErr = null;
      try { await cdp.send(a.m, a.p); } catch (e) { preErr = e.message; }
      const vis = await cdp.eval('document.visibilityState');
      try {
        const s = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: false, captureBeyondViewport: false });
        const f = path.join(OUT, 'shot-trial-' + a.label + '.png');
        fs.writeFileSync(f, Buffer.from(s.data, 'base64'));
        out.shotTrials.push({ label: a.label, ok: true, bytes: Buffer.from(s.data, 'base64').length, visibility: vis, preErr });
      } catch (e) { out.shotTrials.push({ label: a.label, ok: false, err: e.message, visibility: vis, preErr }); }
    }
    out.cdpShot = out.shotTrials.find((t) => t.ok) || { err: 'all shot trials failed' };
    out.errors = cdp.errors;
  } catch (e) {
    out.fatal = String(e && e.message || e);
  } finally {
    try { if (ws) ws.close(); } catch (_) {}
    try { if (child && child.pid) spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch (_) {}
    try { if (backend && !backend.killed) backend.kill('SIGTERM'); } catch (_) {}
    out.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'graph-probe.json'), JSON.stringify(out, null, 2));
    console.log('GRAPH_PROBE ' + JSON.stringify({
      hash: out.hash, backendGraph: out.backendGraph, canvasMeta: out.canvasMeta,
      pixelStats: out.pixelStats, exported: out.exported, mergedPng: out.mergedPng,
      cdpShot: out.cdpShot, networkGraph: out.networkGraph, fatal: out.fatal,
      drawCalls: out.drawLog && out.drawLog.calls, drawByMethod: out.drawLog && out.drawLog.byMethod,
      styleFails: out.drawLog && out.drawLog.styleFails, drawSample: out.drawLog && out.drawLog.sample,
      cyState: out.cyState, raf: out.raf, renderTrials: out.renderTrials,
      pixelAfterClearOverride: out.pixelAfterClearOverride,
    }, null, 2));
    setTimeout(() => process.exit(0), 300);
  }
}
main();
