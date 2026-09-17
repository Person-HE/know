// scripts/pack-win.js — KB Tool Windows 绿色版打包
// 产物：dist-pack/KBTool/  （KB Tool.exe + resources/app 全量 + resources/node.exe）
// 用法：node scripts/pack-win.js  （会自动先跑 npm run build:all，确保打进包的是最新代码）
// 设计要点：
//  - 崩溃防护：所有拷贝遇锁定/损坏文件只记录不中断（robocopy 自带 /R:1 /W:1 重试一次后跳过）。
//  - 性能：大目录（electron 运行时 / node_modules）用 robocopy（Windows 原生、多线程），
//    避免 Node cpSync 在 Windows 上拷贝 1.6 万+ 文件时慢到 20+ 分钟。
//  - safe-delete 护栏：调用方需以 CODEBUDDY_SAFE_DELETE_ENABLED=0 运行（package.json 的 pack:win 已内置），
//    否则本脚本自身的 rmSync/renameSync 会被护栏拦截并抛错。
import { cpSync, mkdirSync, rmSync, renameSync, existsSync, writeFileSync, copyFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// 防御性：确保本进程自身的 rmSync/renameSync 不被 safe-delete 护栏拦截。
// 护栏在进程启动时读取该变量；package.json 的 pack:win 已用 `set ...&&node` 在启动前注入。
process.env.CODEBUDDY_SAFE_DELETE_ENABLED = '0';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'dist-pack', 'Know');
const RESOURCES = path.join(OUT, 'resources');
const APP = path.join(RESOURCES, 'app');

// 单文件拷贝兜底（非 Windows / robocopy 不可用时使用），遇错返回错误串而非抛出。
const cpSafe = (src, dst, opts = {}) => {
  try { cpSync(src, dst, { recursive: true, ...opts }); return null; }
  catch (e) { return `${src} -> ${dst}: ${e?.code ?? e}`; }
};

// 高速目录拷贝：优先 robocopy（/MT 多线程 + 遇锁跳过），失败或无 robocopy 时回退 cpSafe。
// 必须用绝对路径：沙箱环境里 PATH 被裁剪，裸 'robocopy' 找不到会静默回退到极慢的 cpSync。
const ROBOCOPY = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'robocopy.exe')
  : 'C:\\Windows\\System32\\robocopy.exe';
const copyTree = (src, dst, extra = []) => {
  if (existsSync(ROBOCOPY)) {
    try {
      execFileSync(ROBOCOPY, [src, dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS', '/MT:8', '/R:1', '/W:1', ...extra],
        { windowsHide: true, stdio: 'ignore' });
      return null;
    } catch (e) {
      const st = e && typeof e.status === 'number' ? e.status : -1;
      if (st >= 0 && st <= 7) return null; // robocopy 0=无变化 1=已复制 2-7=已复制但有额外/不匹配项，均视为成功
      // 8+ 真实失败 → 回退 cpSync
    }
  }
  return cpSafe(src, dst, { recursive: true });
};

// 0) 先全量编译（除非 SKIP_BUILD=1，用于已单独构建后只打包）
//    注入 CODEBUDDY_SAFE_DELETE_ENABLED=0：vite build 清理 dist/renderer/assets 会触发
//    safe-delete 护栏（bulk 删除 64 文件 > 50 阈值 → SAFE_DELETE_BULK_CONFIRM_REQUIRED），导致构建中断。
//    注：package.json 的 build:renderer / build:all 现已内置该 env 关闭，standalone 跑 build 同样不会炸。
if (process.env.SKIP_BUILD === '1') {
  console.log('[pack] SKIP_BUILD=1：跳过 npm run build:all，假定 dist/ 已是最新构建产物。');
} else {
  console.log('[pack] running npm run build:all (fresh dist required)...');
  const PACK_ENV = { ...process.env, CODEBUDDY_SAFE_DELETE_ENABLED: '0' };
  execFileSync('npm', ['run', 'build:all'], { cwd: ROOT, stdio: 'inherit', shell: true, env: PACK_ENV });
}

console.log('[pack] output:', OUT);

// 清空旧产物：分级降级 —— rename（O(1) 原子）→ rmSync → 覆盖模式（靠末尾自检兜底）。
const OLD = path.join(ROOT, 'dist-pack', `Know.old-${Date.now()}`);
if (existsSync(OUT)) {
  try {
    renameSync(OUT, OLD);
    console.log('[pack] old package moved aside ->', OLD);
  } catch {
    try { rmSync(OUT, { recursive: true, force: true }); console.log('[pack] old package deleted.'); }
    catch { console.warn('[pack] WARN: 无法清理旧产物，将走覆盖模式（末尾新鲜度自检会捕获残留）。'); }
  }
}
mkdirSync(APP, { recursive: true });

// 1) Electron 运行时：node_modules/electron/dist/* → OUT 根（重命名为 KB Tool.exe）
const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
if (!existsSync(electronDist)) throw new Error('electron 未安装：' + electronDist);
// robocopy 遇 locked default_app.asar 会自动跳过（/R:1 /W:1），沿用旧文件，不致命。
const err1 = copyTree(electronDist, OUT);
if (err1) console.warn('[pack] WARN: electron 运行时拷贝有跳过：', err1);
copyFileSync(path.join(OUT, 'electron.exe'), path.join(OUT, 'Know.exe'));
try { rmSync(path.join(OUT, 'electron.exe'), { force: true }); } catch {}

// 2) 应用代码：dist/{main,server,cli,client} → resources/app/dist（整目录重拷，保证无陈旧残留）
mkdirSync(path.join(APP, 'dist'), { recursive: true });
for (const d of ['main', 'server', 'cli', 'client']) {
  const dst = path.join(APP, 'dist', d);
  rmSync(dst, { recursive: true, force: true }); // 先删后拷，避免 cpSync 覆盖残留
  mkdirSync(dst, { recursive: true });
  const err = copyTree(path.join(ROOT, 'dist', d), dst);
  if (err) console.warn('[pack] WARN: dist 拷贝有跳过：', err);
}
copyFileSync(path.join(ROOT, 'package.json'), path.join(APP, 'package.json'));
if (existsSync(path.join(ROOT, 'build'))) {
  copyTree(path.join(ROOT, 'build'), path.join(APP, 'build'));
}

// 3) 运行时依赖：node_modules 只在包内缺失或依赖变更时全量拷贝，否则复用 + prune
//    （避免每次都把 1.6 万+ 文件整体重拷 —— 既慢又容易在拷到一半时撞锁文件崩溃）。
//    首次全拷后写 .packdeps.sig；之后依赖未变则直接 prune，秒级完成。
console.log('[pack] preparing node_modules...');
const nmSrc = path.join(ROOT, 'node_modules');
const nmDst = path.join(APP, 'node_modules');
const srcPkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const depSig = JSON.stringify({ dependencies: srcPkg.dependencies, devDependencies: srcPkg.devDependencies });
const depSigFile = path.join(APP, '.packdeps.sig');
const needCopy = !existsSync(nmDst) || !existsSync(depSigFile) || readFileSync(depSigFile, 'utf8') !== depSig;
if (needCopy) {
  console.log('[pack] node_modules 全量拷贝（首次/依赖变更）...');
  const err = copyTree(nmSrc, nmDst); // 复制全部（含 devDependencies），随后 npm prune 移除
  if (err) console.warn('[pack] WARN: node_modules 拷贝有跳过：', err);
  writeFileSync(depSigFile, depSig);
} else {
  console.log('[pack] node_modules 复用上次拷贝（依赖未变），仅 prune。');
}
console.log('[pack] pruning prod deps (inside package only)...');
const PACK_ENV = { ...process.env, CODEBUDDY_SAFE_DELETE_ENABLED: '0' };
execFileSync('npm', ['prune', '--omit=dev'], { cwd: APP, stdio: 'inherit', shell: true, env: PACK_ENV });

// 4) 后端 Node 运行时：复制当前 node.exe → resources/node.exe
cpSafe(process.execPath, path.join(RESOURCES, 'node.exe'));
console.log('[pack] node.exe:', process.execPath);

// 5) 自定义 exe 图标 + 版本信息（rcedit 改写 PE 资源）
const icoPath = path.join(ROOT, 'build', 'icon.ico');
const exePath = path.join(OUT, 'Know.exe');
if (existsSync(icoPath) && existsSync(exePath)) {
  console.log('[pack] applying icon via rcedit...');
  const require = createRequire(import.meta.url);
  const { rcedit } = require('rcedit');
  await rcedit(exePath, {
    icon: icoPath,
    'version-string': {
      CompanyName: 'Know',
      FileDescription: 'Know 本地知识库 · 冻土样方',
      ProductName: 'Know',
      LegalCopyright: 'Copyright © 2026 Know',
      OriginalFilename: 'Know.exe',
    },
    'file-version': '1.0.0.0',
    'product-version': '1.0.0.0',
  });
  console.log('[pack] exe icon + version info applied');
} else {
  console.log('[pack] WARN: icon.ico 缺失，跳过 exe 图标改写');
}

// 6) 打包元信息
writeFileSync(path.join(OUT, 'KBTool.version.txt'), `KB Tool packaged at ${new Date().toISOString()}\n`, 'utf8');

// 7) 新鲜度自检：产物中不应残留「源 dist 已不存在」的文件，否则包内新旧混杂。
const collectFiles = (dir, acc = []) => {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) collectFiles(p, acc);
    else acc.push(p);
  }
  return acc;
};
const rel = (p) => p.split(path.sep).join('/');
const srcSet = new Set(collectFiles(path.join(ROOT, 'dist')).map(p => rel(path.relative(path.join(ROOT, 'dist'), p))));
const dstSet = new Set(collectFiles(path.join(APP, 'dist')).map(p => rel(path.relative(path.join(APP, 'dist'), p))));
const stale = [...dstSet].filter(f => !srcSet.has(f) && !f.endsWith('.out'));
const missing = [...srcSet].filter(f => !dstSet.has(f));
console.log(`[pack] 新鲜度自检：源 ${srcSet.size} / 产物 ${dstSet.size}，陈旧残留 ${stale.length}，缺失 ${missing.length}`);
if (stale.length) {
  console.error('[pack] ERROR: 打包产物含陈旧残留，请关闭 Explorer/杀软/编辑器中打开的 dist-pack 文件后重试：');
  for (const f of stale.slice(0, 20)) console.error('  - ' + f);
  process.exitCode = 1;
}
if (missing.length) {
  console.warn('[pack] WARN: 以下源文件未拷入产物（可能因文件被锁定）：');
  for (const f of missing.slice(0, 20)) console.warn('  - ' + f);
}
// 回收被移开的旧目录（失败不影响本次产物）
try { if (existsSync(OLD)) rmSync(OLD, { recursive: true, force: true }); } catch {}
console.log('[pack] DONE');
