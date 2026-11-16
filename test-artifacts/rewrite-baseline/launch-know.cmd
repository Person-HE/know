@echo off
setlocal
rem ============================================================
rem  Know 桌面端一键启动链（本地完整运行）
rem   1) 确保 Ollama 在线（向量 RAG 必须的嵌入/生成；缺则拉起，最多等 ~40s，失败也不阻塞启动）
rem   2) 真实 Python 后端 (know-rag) 提供 /internal/* 与 /api/v1/*
rem   3) Electron prod 桌面窗口
rem  数据：D:\projects\SystemSOP\Know\kb-data (真实文件夹 + SQLite)
rem  说明：本机已装模型 nomic-embed-text(嵌入) / qwen2.5:7b(生成)；首次需 `ollama pull` 这两个。
rem ============================================================
set KB_PORT=3800
set KNOW_HOST=127.0.0.1
set KNOW_PORT=3800
rem 空 token => 本地桌面直连不启用鉴权（require_token 只作用于原生 /ask）
set KNOW_AUTH_TOKEN=
set PYTHONPATH=D:\projects\SystemSOP\Know\know-rag\src
set OLLAMA_EXE=C:\Users\LENOVO\AppData\Local\Programs\Ollama\ollama.exe

rem ── 1) 确保 Ollama 在线（向量 RAG 满血的前提）──
curl --noproxy "*" -s -o nul -f "http://127.0.0.1:11434/api/tags" >nul 2>&1
if errorlevel 1 (
  echo [launch] Ollama 未运行，正在拉起 ...
  if exist "%OLLAMA_EXE%" (start "Ollama" /MIN "%OLLAMA_EXE%" serve) else (start "Ollama" /MIN ollama serve)
)
set /a O_WAIT=0
:waitollama
set /a O_WAIT+=1
curl --noproxy "*" -s -o nul -f "http://127.0.0.1:11434/api/tags" >nul 2>&1
if not errorlevel 1 goto ollamaready
if %O_WAIT% GEQ 40 goto ollamaready
ping -n 2 127.0.0.1 >nul 2>&1
goto waitollama
:ollamaready

rem ── 2) 启动真实 Python 后端（know-rag /api/v1 + /internal）──
cd /d "D:\projects\SystemSOP\Know\know-rag"
start "KB-Backend" /MIN "D:\projects\SystemSOP\Know\know-rag\.venv\Scripts\python.exe" -m uvicorn know_rag.api.main:app --host 127.0.0.1 --port 3800 --log-level warning

rem 真实后端启动比 mock 慢（要 import 全模块 + 建库 + 种子），必须轮询健康检查
rem 用 --noproxy 避开系统代理把 127.0.0.1 转发出去；用 ping 代替 timeout（避免 GNU coreutils 影射）
set /a tries=0
:wait
set /a tries+=1
curl --noproxy "*" -s -o nul -f "http://127.0.0.1:3800/internal/health" >nul 2>&1
if not errorlevel 1 goto ready
if %tries% GEQ 40 goto ready
ping -n 2 127.0.0.1 >nul 2>&1
goto wait
:ready

rem ── 3) 启动 Electron 桌面应用（生产产物，无需重建）──
start "" "D:\projects\SystemSOP\Know\node_modules\electron\dist\electron.exe" "D:\projects\SystemSOP\Know\dist\main\main\index.js"
endlocal
