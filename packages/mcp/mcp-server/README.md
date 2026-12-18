---
description: "Expose registered Harness tools and architectural task analysis over Model Context Protocol stdio JSON-RPC."
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-server

English | [中文](README.zh.md)

## Summary

`dsh-mcp-server` bridges tools registered on `ctx.tools` and the built-in `run_harness_task` architectural analyzer onto a Model Context Protocol (MCP) server. External IDE and agent hosts connect over stdio or an in-memory transport, list projected tool schemas from `ctx.tools.getAll()`, receive `notifications/tools/list_changed` updates when tools change, and execute calls with cooperative `AbortSignal` cancellation.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Launch the compiled stdio server binary from an external MCP client configuration, or mount `McpServerService` in a Cordis composition alongside `@deepseek-ai/dsh-tools` and a root tool registry such as `@deepseek-ai/dsh-tool-registry-native`.

### Minimal configuration

```yaml
- id: mcp-server
  name: '@deepseek-ai/dsh-mcp-server'
  config:
    name: deepseek-harness
    enableTaskAnalyzer: true
```

To run the standalone stdio server from a built checkout:

```sh
node packages/mcp/mcp-server/lib/bin.js
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`McpServerService` registers on `ctx.mcpServer` and binds MCP `tools/list` and `tools/call` handlers to `ctx.tools.getAll()` (projected through `projectToolSchema`) and `ctx.tools.execute()`. When `enableTaskAnalyzer` is enabled, a Cordis effect registers `run_harness_task` on `ctx.tools` and subscribes to `tools/change` so connected MCP clients receive live tool-list updates. Disposing the plugin scope removes the listener, unregisters `run_harness_task`, and closes the active MCP transport.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | `McpServerService` lifecycle, MCP JSON-RPC handlers, `ContentBlock` formatting, and batch tool execution bridge |
| [`src/task-analyzer.ts`](src/task-analyzer.ts) | Word-boundary task classification, `changedFiles` and subsystem mapping, and `run_harness_task` tool definition |
| [`src/bin.ts`](src/bin.ts) | Standalone stdio process entrypoint, signal-driven context shutdown, and pipe error guards |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP client](../mcp-client/README.md) — outbound connections from Harness to external MCP servers.
- [MCP manager](../mcp-manager/README.md) — runtime management of configured and plugin-contributed MCP clients.
- [Tools subsystem](../../../docs/subsystems/tools.md) — tool definitions, root registries, and batch execution semantics.

-----

<a id="model-experience"></a>
## Model Experience

### Exposed MCP tools

#### What the model sees

External MCP hosts see every tool exposed by the root registry on `ctx.tools` plus `run_harness_task` when `enableTaskAnalyzer` is `true`. Calling `run_harness_task` with a task description and optional `scope`, `mode`, or `changedFiles` returns structured Markdown directives with Smart Routing decisions, OSS-First guidance, detected subsystems, recommended verification commands, and direct-execution or Worker + Independent Verifier specifications.

#### Token effect

In `direct` mode (selected by `auto` Smart Routing for localized 1–2 file tasks), `run_harness_task` omits subagent JSON payloads so callers receive compact guidance. For large, cross-subsystem, multi-stage, bulk-generation, `/goal`, or explicit subagent tasks, `auto` switches to `subagent` mode and emits disjoint-file-ownership Worker and Independent Verifier JSON payloads.

#### KV Cache effect

Tool schemas remain deterministic in registration order; dynamic tool additions or removals notify connected MCP clients through `notifications/tools/list_changed`.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- `tools/list` and `tools/call` operate against the root `ctx.tools` scope without an owning `Agent` turn log.
- Non-text `ContentBlock` references such as `image` and `file` attachments are serialized as JSON text blocks for MCP clients.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
