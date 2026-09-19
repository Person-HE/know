# Know（本地知识库桌面工具 · 冻土样方）

> 单机本地 AI 知识管理：多格式文档解析、图谱构建、AI 问答、可续传任务。  
> **数据不出机**：Express 本地服务 + Electron 桌面壳 + CLI。

## 定位

解决个人知识工作者面对海量多格式（含音视频、图片）散落文件时：无法快速结构化理解文件夹全貌、难以追溯文档间语义关联、缺少「懂你」且操作可控的本地 AI 助手。

## 架构

```
Electron 桌面 UI  ──HTTP──►  本地 Express 服务
CLI (kb)         ──HTTP──►       │
                                 ├─ SQLite + sqlite-vec（向量）
                                 ├─ 文档解析（PDF/Word/OCR/媒体）
                                 ├─ 图谱与画像
                                 └─ 任务队列（可续传）
```

| 层 | 技术 |
|----|------|
| 客户端 | React 18 + Vite + Tailwind + Cytoscape 图谱 |
| 本地服务 | Express + Sequelize/Umzug + better-sqlite3 + sqlite-vec |
| 桌面 | Electron |
| 模型/解析 | transformers.js · tesseract.js · pdfjs · mammoth · sharp |
| 原生依赖 | better-sqlite3 / sqlite-vec / sharp（Windows 预编译） |

## 快速开始

```bash
cd kb-tool
npm ci
npm run typecheck
npm test                 # 仅 src 单测（不含 .archive-legacy）
npm run build:server
npm run build:main
npm run build:cli
npm run build:client

npm start                # 本地服务
npm run desktop          # 全量构建 + Electron
npm run cli -- --help
npm run cli -- commands --json
```

## CLI（外部程序 / AI）

`kb` CLI 覆盖后端全部业务能力（系统/知识库/文档/AI 问答/图谱/任务/草稿/画像/认知/个人蒸馏）。

- **机器可读目录**：`kb commands --json`
- **完整参数说明**：[kb-tool/docs/CLI.md](kb-tool/docs/CLI.md)
- **帮助**：`kb help` / `kb help doc list` / `kb <cmd> --help`
- **退出码**：0 成功 / 1 通用 / 2 参数 / 3 服务未启动 / 4 版本不兼容 / 5 权限 / 6 超时

## 目录

```
Know/
├── docs/                 # 需求/架构/模块规格（27 份，唯一真源见 00_requirements.md）
└── kb-tool/
    ├── src/{server,client,main,cli,preload,renderer,shared}
    ├── vitest.config.ts  # 测试只扫 src/**
    └── package.json
```

## 隐私与限制

- **零上传**：文档与向量库默认落在本机 SQLite；LLM API Key 由用户自配。
- **只读库模式**：可对敏感知识库关闭「允许 AI 改写」。
- **Windows 原生模块**：better-sqlite3 / sqlite-vec / sharp 依赖预编译二进制；跨平台打包见 `scripts/pack-win.js`。
- `.archive-legacy/` 为历史探测目录，**不参与测试与构建**。

## 量化数据（可复现）

采集环境：**Windows 11 · Node.js v24.12.0 · npm 11.6.2**  
采集日期：**2026-09-17**  
复现命令：

```bash
cd kb-tool
npm ci
npm test
npm run typecheck
```

| 指标 | 数值 |
|------|------|
| Vitest | **5 files / 30 tests 全部通过**（15.9 s，仅 `src/**`；采集于 2026-09-19 · Windows 11 · Node v24.12.0） |
| TypeScript typecheck（server/client/main/cli 四套） | **0 error** |
| 需求/设计文档 | **27** 份 |
| 关键依赖 | better-sqlite3 · sqlite-vec · sequelize · express · electron · vitest |

> 全量 `build:all` 与 Electron 打包依赖本机原生编译工具链，耗时随机器变化。

## 部署说明

本项目为 **本地桌面工具**，不提供云托管运行时。仓库用于源码分发与版本管理。

## License

UNLICENSED（见 package.json）。
