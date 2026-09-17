# 重构进度快照

> 2026 · 冻融裂隙概念落地

## 已完成

### 架构
- `docs/REFACTOR-ARCHITECTURE.md` / `docs/REFACTOR-DESIGN.md`
- 后端：`src/server/core/`（DI Container + Facade）+ `src/server/modules/*` 薄安装门面
- bootstrap 改为组合根：共享服务单例绑定、适配器抽出 `bootstrap/adapters.ts`
- TaskService↔TaskScheduler 循环依赖改为 `setScheduler`
- 根目录垃圾文件归档至 `.archive-legacy/`

### 客户端
- 新入口 `src/client/`：design tokens（OKLCH 冻融）、UI kit、AppShell（含冻融仪）
- `src/client/shared/`：api / stores / hooks / utils / types / constants / components
- `src/client/features/*`：workspace / graph / chat / drafts / libraries / profile / settings
- Vite `@` → `src/client`；`tsconfig.client.json`
- 构建输出 `dist/client`；Electron `RENDERER_INDEX` 已指向 client

### 验证（已通过）
- `tsc -p tsconfig.json`（server）✅
- `tsc -p tsconfig.client.json` ✅
- `tsc -p tsconfig.main.json` ✅
- `tsc -p tsconfig.cli.json` ✅
- `vite build` → `dist/client` ✅
- 后端进程启动 + `GET /internal/health` → 200（db ok；vectorDb 依赖本机 sqlite-vec）

## 后续建议
- 删除或归档旧 `src/renderer`（业务组件已迁至 `src/client/shared/components`）
- 图谱 chunk（cytoscape）可 manualChunks 拆分
- Command Palette ⌘K、个人蒸馏页、Onboarding 完整流程可按 feature 继续加深
- `vectorDb: down` 需确认 vectors.db / sqlite-vec 加载

## 保留资产（契约）
- 全部 HTTP 路径与响应形状
- LocalToken / OriginGuard / 限流 / 加密设置
- 任务 checkpoint、只读隔离、草稿 Saga
- 向量检索 L2 归一化与双表加权
