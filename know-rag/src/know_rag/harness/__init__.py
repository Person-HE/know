"""harness：离线工具与 agent 回路，永不挂进生产 FastAPI。

模块分工：
- tools.py（卡 20）：工具注册、schema 出口、dispatch——模型看见什么、怎么执行、
  执行坏了怎么回话，全在这层，agent loop 不碰 HTTP 细节；
- agent.py（卡 21）：循环与三条护栏；
- kb_tools.py：与 eval.runner.Retriever 同形的最小检索口，给 agent 用；
- checkpoint.py：长任务断点续传；
- trace.py：/ask 时代留存的链路 trace 聚合与回放，现仅由 cli 子命令消费
  （trace_stats / replay / stats），已从生产路由抽离。

为什么 harness 独立成包而不是塞进 api/：agent loop、trace 聚合、checkpoint 的验收
（多步演示、护栏测试、回放）全部不依赖 HTTP——依赖 HTTP 的只有最外层 SSE 壳，
而那层已随原生 /ask 链路在架构收敛中移除。剥开壳能单测的东西，不该为了测它先起服务。

注意：原挂在 harness 下的 GPU 显存让口（gpu_budget）已迁至 know_rag.gpu，
因为它是生产嵌入链路真实调用的组件，不属于离线工具。
"""
