/**
 * Electron 主进程。
 * 职责：
 *   1. 以子进程方式拉起后端 Express 服务（系统 Node，避免 Electron 原生模块 ABI 失配）
 *   2. 等待后端 /internal/health 就绪
 *   3. 创建渲染窗口（prod 加载 file:// 内建产物，dev 加载 Vite dev server）
 *   4. 通过 preload contextBridge 暴露 kbBridge（对话框 / 日志目录等原生能力）
 *   5. 退出时清理子进程与单实例锁
 */
import path from 'node:path';
import fsSync from 'node:fs';
// 仅类型导入：编译后完全擦除，不影响运行时加载顺序（守卫必须先于 require('electron')）
import type { BrowserWindow as BrowserWindowInstance } from 'electron';
import http from 'node:http';
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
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

/** 后端监听端口（与 bootstrap.ts 默认值一致） */
const PORT = Number(process.env.KB_PORT ?? 3800);
/** 是否为开发模式（加载 Vite dev server） */
const IS_DEV = process.env.KB_DEV === '1';

/** 渲染产物（Vite build 输出，base:'./' → file:// 可加载） */
const RENDERER_INDEX = path.join(__dirname, '..', '..', 'client', 'index.html');
/** preload 脚本（编译产物）：src/preload → dist/main/preload（从 dist/main/main 上溯一级） */
const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'index.js');
/** 项目根目录（dist/main/main/ → 上溯 3 级） */
const PROJECT_ROOT = path.join(__dirname, '..', '..', '..');
/** 数据目录（与 src/server/common/constants/limits.ts 的 KB_DATA_DIR 语义一致） */
const KB_DATA_DIR =
  process.env.KB_DATA_DIR ??
  path.join(process.env.APPDATA ?? process.env.LOCALAPPDATA ?? '', 'KnowledgeBase');

/** 后端子进程引用（退出时 kill） */
let serverProc: ChildProcess | null = null;
let mainWindow: BrowserWindowInstance | null = null;

/**
 * 知识库相对路径 → 绝对路径解析（安全性核心）：
 * 1. 归一化分隔符为 '/'，剥离首尾斜杠，'' / '/' 视为库根目录；
 * 2. 拒绝 '..'、绝对路径、盘符、保留名与非法字符，防止越出知识库目录；
 * 3. path.join 后再做 startsWith 复核（双重防线），根目录直返。
 */
function resolveKbAbsPath(kbName: unknown, relPath: unknown): { abs?: string; err?: string } {
  if (typeof kbName !== 'string' || kbName.trim().length === 0) {
    return { err: '知识库名不合法' };
  }
  const name = kbName.trim();
  if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) {
    return { err: `知识库名不合法：${name}` };
  }
  if (typeof relPath !== 'string') {
    return { err: `路径不合法：${String(relPath)}` };
  }
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (norm.length === 0) {
    return { abs: KB_DATA_DIR };
  }
  if (norm.length > 1024) {
    return { err: '路径过长' };
  }
  const segments = norm.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..' || /^[a-zA-Z]:$/.test(seg) || /[\\/:*?"<>|]/.test(seg) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(seg)) {
      return { err: `路径包含非法段：${seg}` };
    }
  }
  const root = path.join(KB_DATA_DIR, name);
  const abs = path.join(root, ...segments);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) {
    return { err: '路径越出知识库目录' };
  }
  return { abs };
}

/** 相对路径定位：目录 → 资源管理器进入目录；文件 → 定位并选中 */
function revealResolvedPath(abs: string): string | null {
  if (!fsSync.existsSync(abs)) {
    return `路径不存在：${abs}`;
  }
  if (fsSync.statSync(abs).isDirectory()) {
    void shell.openPath(abs);
    return null;
  }
  shell.showItemInFolder(abs);
  return null;
}

/** 后端 HTTP 基址（renderer 通过 kbBridge 使用绝对地址，生产 file:// 下仍可访问 127.0.0.1） */
export const API_BASE_URL = `http://127.0.0.1:${PORT}/api/v1`;
export const BOOTSTRAP_URL = `http://127.0.0.1:${PORT}/internal/bootstrap`;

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
 * 解析真实 Node 可执行文件路径。
 * 注：ELECTRON_RUN_AS_NODE 在本环境的 Electron 构建中不可用（子进程无输出），
 * 故后端服务必须以系统 Node 运行，避免原生模块（better-sqlite3/sqlite-vec）ABI 失配。
 */
/**
 * 解析真实 Node 可执行文件路径。
 * 注：ELECTRON_RUN_AS_NODE 在本环境的 Electron 构建中不可用（子进程无输出），
 * 故后端服务必须以系统 Node 运行，避免原生模块（better-sqlite3/sqlite-vec）ABI 失配。
 */
function resolveNodeBinary(): string {
  // 1) 打包版：resources/node.exe（KB Tool.exe 同级的 resources 目录，resources/app 内嵌应用）
  const bundledCandidates = [
    path.join(PROJECT_ROOT, '..', 'node.exe'), // 打包：resources/app/.. = resources/
    path.join(PROJECT_ROOT, 'resources', 'node.exe'), // 开发约定位置
  ];
  for (const c of bundledCandidates) {
    try {
      if (fsSync.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['node'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
    if (out) return out;
  } catch {
    // 忽略，回退
  }
  return 'node';
}

/**
 * 端口占用保护：查找占用指定本地端口的进程 PID（仅 Windows）。
 * 用于启动后端前清理「上次异常退出遗留的孤儿后端」，避免新后端 EADDRINUSE
 * 导致 20s 健康检查超时、app.quit()、用户看到“点击无反应”。
 */
function findPidOnPort(port: number): number | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`],
      { encoding: 'utf8', timeout: 5000 },
    ).trim();
    const pid = parseInt(out, 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** 强制结束进程（含子进程树） */
function killPid(pid: number): void {
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/F', '/T'], { stdio: 'ignore', timeout: 5000 });
  } catch {
    /* 忽略：进程可能已自行退出 */
  }
}

/** 探测后端健康端点是否就绪 */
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

/** 拉起后端服务子进程（就绪判定通过 HTTP 端口轮询，避免依赖子进程 stdio/管道） */
async function startServer(): Promise<ChildProcess> {
  // 端口占用保护：释放旧后端残留（孤儿进程 / 僵尸），避免新后端 EADDRINUSE
  // 导致 20s 健康检查超时 → app.quit() → 用户看到“点击无反应”。
  const occupiedPid = findPidOnPort(PORT);
  if (occupiedPid) {
    // eslint-disable-next-line no-console
    console.error(`[server] 端口 ${PORT} 被进程 ${occupiedPid} 占用，先释放再启动后端`);
    killPid(occupiedPid);
    await new Promise((r) => setTimeout(r, 600));
  }

  const nodeBin = resolveNodeBinary();
  const bootstrapPath = path.join(PROJECT_ROOT, 'dist', 'server', 'bootstrap.js');
  // eslint-disable-next-line no-console
  console.error(`[server] 使用 Node: ${nodeBin}，脚本: ${bootstrapPath}`);

  return new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn(nodeBin, [bootstrapPath], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, KB_PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    serverProc = child;

    child.stdout?.on('data', (c) => {
      // eslint-disable-next-line no-console
      console.error('[srv:out]', c.toString().trimEnd());
    });
    child.stderr?.on('data', (c) => {
      // eslint-disable-next-line no-console
      console.error('[srv:err]', c.toString().trimEnd());
    });

    let resolved = false;
    const fail = (msg: string) => {
      if (resolved) return;
      resolved = true;
      clearInterval(interval);
      clearTimeout(timer);
      reject(new Error(msg));
    };
    child.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.error('[server] 子进程错误:', err);
      fail(`后端子进程启动错误: ${err.message}`);
    });
    child.on('exit', (code) => {
      // eslint-disable-next-line no-console
      console.error(`[server] 子进程退出 code=${code}`);
      if (!resolved && code !== 0) fail(`后端子进程异常退出 code=${code}`);
    });

    const interval = setInterval(async () => {
      if (resolved) return;
      const ok = await probeHealth();
      if (ok) {
        resolved = true;
        clearInterval(interval);
        clearTimeout(timer);
        // eslint-disable-next-line no-console
        console.error('[main] 后端就绪');
        resolve(child);
      }
    }, 500);

    const timer = setTimeout(() => {
      fail(`后端服务启动超时（20s）`);
    }, 20000);
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Know · 冻土样方',
    backgroundColor: '#12151a', /* 冻融夜冰基底：oklch(0.185 0.012 218) 近似 */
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

  // 以知识库相对路径在资源管理器中定位（渲染进程不持有绝对路径，主进程负责解析与校验）
  ipcMain.handle(KB_IPC.revealKbPath, (_e, kbName: string, relPath: string) => {
    const { abs, err } = resolveKbAbsPath(kbName, relPath);
    if (err || !abs) return err ?? '路径解析失败';
    return revealResolvedPath(abs);
  });

  // 用系统默认程序打开知识库相对路径（目录=资源管理器，文件=关联程序）
  ipcMain.handle(KB_IPC.openKbPath, async (_e, kbName: string, relPath: string) => {
    const { abs, err } = resolveKbAbsPath(kbName, relPath);
    if (err || !abs) return err ?? '路径解析失败';
    if (!fsSync.existsSync(abs)) {
      return `路径不存在：${abs}`;
    }
    const openErr = await shell.openPath(abs);
    return openErr ? openErr : null;
  });

  // 把外部目录拷贝进知识库（%DATA%/<kbName>/<basename>），返回相对路径供后端 scan 入库
  ipcMain.handle(KB_IPC.importExternalFolder, (_e, kbName: string, sourceAbsPath: string) => {
    const { abs: kbRoot, err } = resolveKbAbsPath(kbName, '');
    if (err || !kbRoot) return err ?? '知识库目录解析失败';
    if (typeof sourceAbsPath !== 'string' || sourceAbsPath.trim().length === 0) {
      return '源目录路径不合法';
    }
    const src = path.resolve(sourceAbsPath);
    let srcStat: fsSync.Stats;
    try {
      srcStat = fsSync.statSync(src);
    } catch {
      return `源目录不存在：${src}`;
    }
    if (!srcStat.isDirectory()) {
      return '请选择文件夹（不支持单文件直接导入）';
    }
    const base = path.basename(src);
    if (!base || base === '.' || base === '..' || /[\\/:*?"<>|]/.test(base)) {
      return `源目录名不合法：${base}`;
    }
    const dest = path.join(kbRoot, base);
    if (fsSync.existsSync(dest)) {
      return null; // 已存在同名目录 → 由调用方提示
    }
    try {
      fsSync.cpSync(src, dest, { recursive: true, verbatimSymlinks: false });
    } catch (copyErr) {
      return `目录拷贝失败：${(copyErr as Error)?.message ?? String(copyErr)}`;
    }
    return base;
  });
}

/** 退出清理 */
function cleanup(): void {
  if (serverProc && !serverProc.killed) {
    serverProc.kill();
  }
  serverProc = null;
}

async function main(): Promise<void> {
  // 无头/远程/虚拟机等无可用 GPU 的环境下，Chromium 的 GPU 进程会崩溃并触发
  // "GPU process isn't usable. Goodbye." 直接 FATAL 退出，应用完全起不来（见 desktop-run4.log）。
  // 本工具为文本密集型界面，禁用硬件加速不影响可用性。
  // 默认启用软渲染保命；确需硬加速时设置 KB_DISABLE_GPU=0 显式关闭。
  const disableGpu = process.env.KB_DISABLE_GPU !== '0';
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

  // 先确保 Ollama 嵌入服务就绪（自动启动 ollama serve），再启动后端
  // eslint-disable-next-line no-console
  console.error('[main] 检查 Ollama 嵌入服务...');
  try {
    const ollamaStatus = await ensureOllamaRunning();
    // eslint-disable-next-line no-console
    console.error(`[main] Ollama 状态: running=${ollamaStatus.running}, started=${ollamaStatus.started}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[main] Ollama 启动检查失败（非致命）:', err);
  }

  try {
    await startServer();
  } catch (err) {
    console.error('[main] 后端服务启动失败:', err);
    try {
      dialog.showErrorBox(
        'KB Tool 启动失败',
        `后端服务未能在 20 秒内就绪，应用无法启动。\n\n可能原因：\n` +
          `• 端口 ${PORT} 被其他程序占用且无法释放\n` +
          `• 数据目录（AppData/Roaming/KnowledgeBase）权限不足\n` +
          `• 杀毒软件拦截了后端进程\n\n` +
          `错误详情：${err instanceof Error ? err.message : String(err)}\n\n` +
          `请关闭占用端口的程序后重试，或查看日志目录。`,
      );
    } catch {
      /* 对话框不可用时至少保留控制台报错 */
    }
    app.quit();
    return;
  }
  // eslint-disable-next-line no-console
  console.error('[main] 即将创建窗口');

  createWindow();
  // eslint-disable-next-line no-console
  console.error('[main] 窗口已创建');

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
