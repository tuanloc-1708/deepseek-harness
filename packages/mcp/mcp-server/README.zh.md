---
description: "通过 Model Context Protocol stdio JSON-RPC 暴露已注册的 Harness 工具与架构任务分析能力。"
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-server

[English](README.md) | 中文

## 概述

`dsh-mcp-server` 将注册在 `ctx.tools` 上的工具与内置的 `run_harness_task` 架构分析器桥接到 Model Context Protocol（MCP）服务器。外部 IDE 与智能体宿主可通过 stdio 或内存传输连接，列出由 `ctx.tools.getAll()` 投影出的工具模式，在工具变化时接收 `notifications/tools/list_changed` 通知，并通过协作式 `AbortSignal` 取消执行中的工具调用。调用 `run_harness_task` 可获取 Smart Routing、Zero-Bloat Orchestration（零膨胀编排）、5 分钟 Watchdog、OSS-First 及针对性验证指引。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在外部 MCP 客户端配置中启动编译后的 stdio 服务器二进制文件，或在 Cordis 组合中将 `McpServerService` 与 `@deepseek-ai/dsh-tools` 以及根工具注册表（如 `@deepseek-ai/dsh-tool-registry-native`）一并挂载。

### 最小配置

```yaml
- id: mcp-server
  name: '@deepseek-ai/dsh-mcp-server'
  config:
    name: deepseek-harness
    enableTaskAnalyzer: true
```

在已构建的仓库检出中运行独立 stdio 服务器：

```sh
node packages/mcp/mcp-server/lib/bin.js
```

构建完成后，可在仓库根目录运行 `pnpm run setup:mcp`，将 stdio 二进制入口、`run_harness_task.json` 工具模式及 `instructions.md` 工作流规范（涵盖 Smart Routing、Zero-Bloat Orchestration、5 分钟 Watchdog 与 OSS-First 规则）写入 Antigravity IDE 配置。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

`McpServerService` 注册在 `ctx.mcpServer` 上，并将 MCP 的 `tools/list` 与 `tools/call` 处理器绑定到 `ctx.tools.getAll()`（经由 `projectToolSchema` 投影）和 `ctx.tools.execute()`。启用 `enableTaskAnalyzer` 时，`McpServerService` 会在 MCP 初始化阶段通告 `MCP_SERVER_INSTRUCTIONS`，且 Cordis effect 会在 `ctx.tools` 上注册 `run_harness_task` 并订阅 `tools/change`，使已连接的 MCP 客户端实时收到工具列表变更通知。销毁插件作用域时会移除监听、注销 `run_harness_task` 并关闭活动 MCP 传输。

| 源文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `McpServerService` 生命周期、MCP JSON-RPC 处理器、`ContentBlock` 格式化与批量工具执行桥接 |
| [`src/task-analyzer.ts`](src/task-analyzer.ts) | 词边界任务分类、`changedFiles` 与子系统映射、Smart Routing、Zero-Bloat 与 Watchdog 编排指引及 `run_harness_task` 工具定义 |
| [`src/bin.ts`](src/bin.ts) | 独立 stdio 进程入口、信号驱动的上下文关闭与管道错误守卫 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [MCP 客户端](../mcp-client/README.zh.md)——从 Harness 连接到外部 MCP 服务器的出站桥接。
- [MCP 管理器](../mcp-manager/README.zh.md)——对已配置和插件贡献的 MCP 客户端进行运行时管理。
- [工具子系统](../../../docs/subsystems/tools.zh.md)——工具定义、根注册表与批量执行语义。

-----

<a id="model-experience"></a>
## 模型体验

### 暴露的 MCP 工具

#### 模型看到的内容

外部 MCP 宿主会看到 `ctx.tools` 根注册表暴露的所有工具，并在 `enableTaskAnalyzer` 为 `true` 时看到 `run_harness_task` 以及服务端级别的 `MCP_SERVER_INSTRUCTIONS`。调用 `run_harness_task` 并传入任务描述以及可选的 `scope`、`mode` 或 `changedFiles` 参数后，会返回结构化的 Markdown 指引，列出 Smart Routing 路由决策、OSS-First 依赖复用规范、检测到的子系统、推荐验证命令，以及直接执行说明或文件所有权隔离的 Worker 与独立验证器规范（`dsh_independent_verifier`，`EnableWriteTools: false`），同时包含 Zero-Bloat Orchestration（`_brief.md`、`_audit_report.md`、`run_workflow` 与早期会话轮换）和 Watchdog 生命周期规则（`schedule(DurationSeconds=300, TimerCondition='any')`、5 分钟时通过 `manage_subagents(Action='list')` 与 `send_message` 主动探测、替换超过 10 分钟停滞任务、`STATUS: DONE` 收尾及 `manage_subagents(Action='kill_all')` 清理）。

#### Token 影响

在 `direct` 模式（`auto` 智能路由为局部 1–2 个文件任务所选模式）下，`run_harness_task` 会省略子智能体 JSON 载荷，以提供紧凑指引。针对跨子系统、多阶段、批量数据生成、`/goal` 或显式请求子智能体的任务，`auto` 会切换至 `subagent` 模式并输出文件所有权隔离的 Worker 与独立验证器 JSON 载荷，同时附带 Zero-Bloat Orchestration 约束（禁止主智能体直接读写超 100 行数据文件、以 3–5 行提示词引用 `_brief.md`、经 `_audit_report.md` 回传不超过 5 行的审计摘要，并在 1–2 个重阶段、约 150 步或约 50% 上下文时早期轮换）以降低主上下文膨胀。

#### KV Cache 影响

工具模式按注册顺序保持确定性；动态增删工具时会通过 `notifications/tools/list_changed` 通知已连接的 MCP 客户端。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- `tools/list` 与 `tools/call` 在根 `ctx.tools` 作用域下运行，不附带所属 `Agent` 的回合日志。
- 非文本 `ContentBlock` 引用（例如 `image` 与 `file` 附件）会序列化为 JSON 文本块返回给 MCP 客户端。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
