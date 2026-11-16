/**
 * Electron 主进程。
 * 职责：
 *   1. 等待唯一 Python FastAPI 后端（know_rag.api.main:app）的 /internal/health 就绪
 *   2. 按需拉起本地 Ollama 服务
 *   3. 创建渲染窗口（prod 加载 file:// 内建产物，dev 加载 Vite dev server）
 *   4. 通过 preload contextBridge 暴露 kbBridge（对话框 / 日志目录等原生能力）
 *   5. 退出时清理并维持单实例锁
 *
 * 后端只有一套：Python 进程由主进程自身拉起（打包后从 resources 内的自包含 Python 启动，
 * windowsHide 保证不弹任何命令行窗口），主进程既负责 spawn 也负责健康探活与退出回收。
 */
import path from 'node:path';
import fsSync from 'node:fs';
// 仅类型导入：编译后完全擦除，不影响运行时加载顺序（守卫必须先于 require('electron')）
import type { BrowserWindow as BrowserWindowInstance } from 'electron';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { KB_IPC } from '../shared/ipc';

/**
 * 运行时守卫：必须在 require('electron') 之前执行。
 *
 * 背景（实测）：electron npm 包在「非 Electron 运行时」或「ELECTRON_RUN_AS_NODE 模式」下，
 * require('electron') 返回的是 electron 可执行文件的**路径字符串**而非模块对象，
 * 于是 electron.app 为 undefined，主进程一启动就崩在 app.on(...)。
 * 该模式常被 shell 环境污染（ELECTRON_RUN_AS_NODE=1）而静默触发，排查成本极高。
 *
 * 判定依据：真实主进程 process.type === 'browser'；RUN_AS_NODE 模式下为 undefined。
 */
function ensureElectronRuntime(): void {
  if (!process.versions.electron) {
    process.stderr.write(
      '[kb] 主进程必须以 Electron 运行，请勿用 node 直接启动。请执行：npm run desktop\n',
    );
    process.exit(1);
  }
  if (process.type !== 'browser' && !process.env.KB_ELECTRON_RESPAWNED) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    env.KB_ELECTRON_RESPAWNED = '1';
    // process.execPath 即 electron 二进制自身，用它重启即可回到 GUI 模式
    const r = spawnSync(process.execPath, [__filename, ...process.argv.slice(1)], {
      env,
      cwd: process.cwd(),
      stdio: 'inherit',
    });
    process.exit(typeof r.status === 'number' ? r.status : 1);
  }
}

ensureElectronRuntime();

// 延迟到守卫之后再加载，确保拿到的是模块对象而非 exe 路径字符串
const electron = require('electron') as typeof import('electron');
const { app, BrowserWindow, dialog, ipcMain, shell } = electron;

/** 后端监听端口（唯一 Python FastAPI 后端，默认 3800） */
const PORT = Number(process.env.KB_PORT ?? 3800);
/** 是否为开发模式（加载 Vite dev server） */
const IS_DEV = false; // prod 模式：file:// 加载构建产物；Origin=null 放行 origin 守卫

/** 渲染产物（Vite build 输出，base:'./' → file:// 可加载） */
const RENDERER_INDEX = path.join(__dirname, '..', '..', 'client', 'index.html');
/** preload 脚本（编译产物）：src/preload → dist/main/preload（从 dist/main/main 上溯一级） */
const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'index.js');
/** 项目根目录（dist/main/main/ → 上溯 3 级） */
const PROJECT_ROOT = path.join(__dirname, '..', '..', '..');
let mainWindow: BrowserWindowInstance | null = null;
/** 由主进程拉起的 Python 后端子进程（自包含 exe 内唯一后端来源） */
let backendChild: ChildProcess | null = null;

/**
 * 「后端就绪」信号：窗口创建后立刻返回给渲染进程，渲染进程据此收起启动画面。
 * 主进程后台并行启动后端，就绪时 resolve(true)，失败/超时 resolve(false)。
 * 用共享 Promise 而非一次性 IPC 事件，可避免渲染进程晚启动时错过通知。
 */
let resolveBackendReady: ((ok: boolean) => void) | null = null;
const backendReady = new Promise<boolean>((resolve) => {
  resolveBackendReady = resolve;
});

/**
 * API 基址的唯一真相源在 src/preload/index.ts：
 *   apiBaseUrl  = http://127.0.0.1:<port>/api/v1
 *   bootstrapUrl= http://127.0.0.1:<port>/internal/bootstrap
 * 主进程不再重复暴露常量，避免两份口径漂移。
 */

/**
 * 探测并自动启动 Ollama 嵌入服务。
 * - 先探测 11434 端口是否已在监听（Ollama 可能已在运行）
 * - 如果未运行，尝试用系统安装的 ollama.exe 启动（ollama serve）
 * - 等待端口就绪（最多 15 秒）
 * - 返回 { running: boolean, started: boolean }
 */
async function ensureOllamaRunning(): Promise<{ running: boolean; started: boolean }> {
  const OLLAMA_PORT = 11434;

  // 先探测是否已在运行
  const probeRunning = (): Promise<boolean> => {
    return new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${OLLAMA_PORT}/api/tags`, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('error', () => resolve(false));
      req.setTimeout(1500, () => { req.destroy(); resolve(false); });
    });
  };

  if (await probeRunning()) {
    return { running: true, started: false };
  }

  // 尝试找到并启动 ollama
  const ollamaExe = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe');
  let spawned = false;
  try {
    if (fsSync.existsSync(ollamaExe)) {
      // ollama serve 会作为后台服务持续运行
      const child = spawn(ollamaExe, ['serve'], {
        cwd: path.dirname(ollamaExe),
        env: { ...process.env },
        stdio: 'ignore',
        windowsHide: true,
        detached: true,
      });
      child.unref();
      spawned = true;
      // eslint-disable-next-line no-console
      console.error('[main] Ollama 进程已启动 (PID:', child.pid, ')');
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[main] 启动 Ollama 失败:', err);
  }

  if (!spawned) return { running: false, started: false };

  // 轮询等待 Ollama 就绪（最多 15 秒）
  for (let i = 0; i < 30; i++) {
    await new Promise<void>((r) => setTimeout(r, 500));
    if (await probeRunning()) {
      return { running: true, started: true };
    }
  }
  return { running: false, started: true };
}

/**
 * 探测后端健康端点是否就绪。
 * 注意：这里刻意不用同步的 powershell / netstat 端口探测——execFileSync 会阻塞
 * Electron 主线程数秒（PowerShell 冷启动），窗口因此迟迟画不出来。
 * 健康探测本身就是判断「是否已有可用后端」的唯一依据，纯 Node HTTP 异步即可。
 */
function probeHealth(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/internal/health`, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * 解析后端启动所需的 python 可执行文件与环境。
 * - 打包后（process.resourcesPath 下存在 python/）：使用自包含的 Python，
 *   通过 PYTHONPATH 注入打包的 venv-site（依赖）与 know_rag_src（后端源码），
 *   全程不依赖系统 Python 与项目目录，且 windowsHide 保证不弹任何命令行窗口。
 * - 开发态：回退到 know-rag/.venv 或系统 python / uv，便于本地调试。
 */
function resolveBackendLaunch(): { pythonExe: string; env: NodeJS.ProcessEnv; cwd: string } {
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const bundledPy = path.join(resourcesPath, 'python', 'python.exe');
    if (fsSync.existsSync(bundledPy)) {
      const venvSite = path.join(resourcesPath, 'venv-site');
      const srcDir = path.join(resourcesPath, 'know_rag_src');
      const env: NodeJS.ProcessEnv = { ...process.env };
      // PYTHONPATH 优先于打包 site-packages 内的陈旧 .pth，确保导入打包后的 know_rag
      env.PYTHONPATH = `${venvSite}${path.delimiter}${srcDir}`;
      return { pythonExe: bundledPy, env, cwd: resourcesPath };
    }
  }
  // 开发态回退：项目内 .venv
  const devVenv = path.join(PROJECT_ROOT, 'know-rag', '.venv', 'Scripts', 'python.exe');
  if (fsSync.existsSync(devVenv)) {
    return { pythonExe: devVenv, env: { ...process.env }, cwd: path.join(PROJECT_ROOT, 'know-rag') };
  }
  // 最后回退：系统 python / uv（需在 PATH）
  return { pythonExe: 'python', env: { ...process.env }, cwd: path.join(PROJECT_ROOT, 'know-rag') };
}

/**
 * 拉起 Python 后端子进程（uvicorn）。端口已被占用时直接复用，不重复拉起。
 * 使用 windowsHide:true —— 这是「真 exe、零黑窗」的关键：后端在隐藏窗口中运行。
 */
async function startBackendProcess(): Promise<void> {
  // 已有健康后端（例如用户另开了一个实例）就直接复用，不重复 spawn。
  if (await probeHealth()) {
    console.error(`[main] 端口 ${PORT} 已有就绪的 Python 后端，直接复用`);
    return;
  }
  const { pythonExe, env, cwd } = resolveBackendLaunch();
  const backendLog = path.join(app.getPath('userData'), 'kb-backend.log');
  let logStream: fsSync.WriteStream;
  try {
    logStream = fsSync.createWriteStream(backendLog, { flags: 'a' });
    logStream.write(`\n=== backend launch @ ${new Date().toISOString()} ===\n`);
    logStream.write(`python=${pythonExe}\ncwd=${cwd}\nPYTHONPATH=${env.PYTHONPATH ?? ''}\n`);
  } catch {
    logStream = fsSync.createWriteStream('NUL', { flags: 'a' }) as unknown as fsSync.WriteStream;
  }

  backendChild = spawn(
    pythonExe,
    ['-m', 'uvicorn', 'know_rag.api.main:app', '--host', '127.0.0.1', '--port', String(PORT), '--log-level', 'warning'],
    {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  backendChild.stdout?.pipe(logStream);
  backendChild.stderr?.pipe(logStream);
  backendChild.on('error', (err) => {
    console.error('[main] 启动 Python 后端失败:', err);
  });
  backendChild.on('exit', (code, signal) => {
    console.error(`[main] Python 后端退出 code=${code} signal=${signal}`);
    if (backendChild && backendChild.exitCode !== null) backendChild = null;
  });
  console.error(`[main] Python 后端已拉起 (PID: ${backendChild.pid})`);
}

/** 拉起后端服务：主进程先 spawn Python 后端，再健康检查等待就绪 */
async function startServer(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let resolved = false;
    const fail = (msg: string) => {
      if (resolved) return;
      resolved = true;
      clearInterval(interval);
      clearTimeout(timer);
      reject(new Error(msg));
    };

    const interval = setInterval(async () => {
      if (resolved) return;
      const ok = await probeHealth();
      if (ok) {
        resolved = true;
        clearInterval(interval);
        clearTimeout(timer);
        console.error('[main] Python 后端已就绪');
        resolve();
      }
    }, 500);

    const timer = setTimeout(() => {
      fail(`Python 后端服务未就绪（30s），请确认后端依赖已随包打入`);
    }, 30000);
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'KB Tool',
    backgroundColor: '#1c1b19', /* 洇墨夜墨主题底色：暖深灰，与 --color-paper-300 dark 一致 */
    // 自定义应用图标（打包后位于 resources/app/build/icon.png，开发时位于项目 build/）
    icon: path.join(PROJECT_ROOT, 'build', 'icon.png'),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [`--kb-port=${PORT}`, `--kb-dev=${IS_DEV ? '1' : '0'}`],
    },
  });

  if (IS_DEV) {
    void mainWindow.loadURL('http://localhost:5173');
  } else {
    void mainWindow.loadFile(RENDERER_INDEX);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** 注册 IPC handler（对应 preload 暴露的 kbBridge 方法） */
function registerIpc(): void {
  ipcMain.handle(KB_IPC.openPathDialog, async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择导入目录',
      properties: ['openDirectory'],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  ipcMain.handle(KB_IPC.openLogFolder, async () => {
    const logDir = path.join(process.env.APPDATA ?? app.getPath('appData'), 'KnowledgeBase', 'logs');
    await shell.openPath(logDir);
  });

  ipcMain.handle(KB_IPC.getAppVersion, () => app.getVersion());

  ipcMain.handle(KB_IPC.ping, () => true);

  // 渲染进程在挂载 React 前等待后端就绪；窗口本身已提前显示启动画面，不阻塞首帧。
  ipcMain.handle(KB_IPC.whenBackendReady, () => backendReady);

  // 在资源管理器中定位并选中（用于文件树「跳转到文件所在位置」）
  ipcMain.handle(KB_IPC.showItemInFolder, (_e, absPath: string) => {
    if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) {
      return `路径不合法：${String(absPath)}`;
    }
    // shell.showItemInFolder 在 Windows 上对不存在路径会静默失败，先做存在性判定给前端明确反馈
    if (!fsSync.existsSync(absPath)) {
      return `路径不存在：${absPath}`;
    }
    shell.showItemInFolder(absPath);
    return null;
  });

  // 以系统默认方式打开（目录→资源管理器，文件→关联程序）
  ipcMain.handle(KB_IPC.openPath, async (_e, absPath: string) => {
    if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) {
      return `路径不合法：${String(absPath)}`;
    }
    if (!fsSync.existsSync(absPath)) {
      return `路径不存在：${absPath}`;
    }
    const err = await shell.openPath(absPath);
    return err ? err : null;
  });

  ipcMain.handle(KB_IPC.platform, () => process.platform);
}

/**
 * 退出清理：主进程拉起的 Python 后端子进程在退出时一并回收（Windows 下连其子进程树一起杀）。
 */
function cleanup(): void {
  if (backendChild && backendChild.pid) {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(backendChild.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } else {
        backendChild.kill('SIGTERM');
      }
    } catch {
      /* 忽略清理异常 */
    }
    backendChild = null;
  }
}

async function main(): Promise<void> {
  // 默认启用硬件加速。
  // 早先为了规避无 GPU 环境的 FATAL（"GPU process isn't usable. Goodbye."）默认禁用 GPU，
  // 结果整个窗口的阴影 / 模糊 / 纸纤维混合层全部走 SwiftShader 软渲染，点击后要等一帧
  // 才看到结果，就是「点了卡一下才反应」的主因。正常桌面机器应走 GPU 合成；
  // 仅无 GPU 的远程 / 虚拟环境显式设置 KB_DISABLE_GPU=1 时才退回软渲染。
  const disableGpu = process.env.KB_DISABLE_GPU === '1';
  if (disableGpu) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    // 注意：不要追加 --disable-software-rasterizer，否则 SwiftShader 软渲染也被禁用，
    // 无 GPU 环境下窗口直接白屏（此前 FATAL 崩溃与白屏都源于过度禁用）。
  }

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  registerIpc();

  await app.whenReady();
  // eslint-disable-next-line no-console
  console.error('[main] app ready');

  // ── 秒开关键：后端 spawn 与窗口创建真正并行 ──────────────────────────
  // Python 冷启动（import uvicorn/fastapi/sqlite-vec…）比 Chromium 建窗口慢，
  // 所以先把后端/Ollama 的异步任务全部发起点燃，再同步 createWindow()。
  // 旧实现串行等 Ollama(最多15s)+后端(最多30s) 才建窗口，是首屏最大瓶颈。
  // 渲染进程通过共享 Promise 等就绪信号，窗口先显示启动画面，不白屏、不发失败请求。

  // Ollama 仅为 RAG 嵌入所需，不阻塞启动；探测/拉起放到后台独立进行。
  void (async () => {
    try {
      const ollamaStatus = await ensureOllamaRunning();
      // eslint-disable-next-line no-console
      console.error(`[main] Ollama 状态: running=${ollamaStatus.running}, started=${ollamaStatus.started}`);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[main] Ollama 启动检查失败（非致命）:', err);
    }
  })();

  // 后端启动后台进行，完成后 resolve 共享 Promise → 渲染进程收起启动画面。
  void (async () => {
    try {
      await startBackendProcess();
      await startServer();
      resolveBackendReady?.(true);
    } catch (err) {
      console.error('[main] Python 后端连接失败:', err);
      resolveBackendReady?.(false);
      try {
        const logDir = path.join(app.getPath('userData'), 'kb-backend.log');
        dialog.showErrorBox(
          'Know 知识库启动失败',
          `Python 后端服务未能就绪，应用无法正常工作。\n\n常见原因：\n  · 后端依赖未随包打入（打包问题）\n  · 端口 ${PORT} 被其他程序占用\n\n排查日志：${logDir}`,
        );
      } catch {
        /* 对话框不可用时至少保留控制台报错 */
      }
    }
  })();

  createWindow();
  // eslint-disable-next-line no-console
  console.error('[main] 窗口已创建（首帧立即可见）');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('window-all-closed', () => {
  cleanup();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', cleanup);

void main();
