/**
 * MCP server bridge service: exposes registered Harness tools on `ctx.tools`
 * and architectural task analysis over Model Context Protocol (MCP) JSON-RPC.
 *
 * @module @deepseek-ai/dsh-mcp-server
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { McpServer, type Tool } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import {
  analyzeTaskAndSynthesizeSubagent,
  createRunHarnessTaskTool,
  type AnalyzeOptions,
  type ExecutionMode,
  type SubagentPlan,
  type TaskCategory,
} from './task-analyzer.ts'

export type { AnalyzeOptions, ExecutionMode, SubagentPlan, TaskCategory }

declare module '@deepseek-ai/cordis' {
  interface Context {
    mcpServer: McpServerService
  }
}

/** Configuration for {@link McpServerService}. */
export interface Config {
  /** Server implementation name advertised during MCP initialization. */
  readonly name?: string
  /** Server implementation version advertised during MCP initialization. */
  readonly version?: string
  /** Whether to register the built-in `run_harness_task` analyzer tool on `ctx.tools`. */
  readonly enableTaskAnalyzer?: boolean
}

/** Resolved runtime specification for {@link McpServerService}. */
export interface ResolvedMcpServerConfig {
  /** Server implementation name advertised during MCP initialization. */
  readonly name: string
  /** Server implementation version advertised during MCP initialization. */
  readonly version: string
  /** Whether to register the built-in `run_harness_task` analyzer tool on `ctx.tools`. */
  readonly enableTaskAnalyzer: boolean
}

const DEFAULT_SERVER_NAME = 'deepseek-harness'
const DEFAULT_SERVER_VERSION = '0.2.3-alpha.2'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatContentBlocks(blocks: readonly ContentBlock[]): Array<{ type: 'text'; text: string }> {
  return blocks.map(block => ({
    type: 'text' as const,
    text: block.type === 'text' ? block.text : JSON.stringify(block),
  }))
}

function formatToolResult(outcome: ToolExecutionResult): {
  content: Array<{ type: 'text'; text: string }>
  isError: boolean
} {
  if (outcome.isError) {
    return {
      content: outcome.content.length > 0
        ? formatContentBlocks(outcome.content)
        : [{ type: 'text', text: outcome.error.message }],
      isError: true,
    }
  }

  if (outcome.content.length > 0) {
    return {
      content: formatContentBlocks(outcome.content),
      isError: false,
    }
  }

  const fallbackText = typeof outcome.value === 'string'
    ? outcome.value
    : JSON.stringify(outcome.value, null, 2)
  return {
    content: [{ type: 'text', text: fallbackText }],
    isError: false,
  }
}

/**
 * Cordis service that bridges `ctx.tools` and `run_harness_task` onto an MCP `McpServer`.
 */
export class McpServerService extends Service<ResolvedMcpServerConfig> {
  static readonly inject = ['tools']

  static readonly Config: z<Config, ResolvedMcpServerConfig> = z.object({
    name: z.string().default(DEFAULT_SERVER_NAME).description('Server implementation name advertised during MCP initialization.'),
    version: z.string().default(DEFAULT_SERVER_VERSION).description('Server implementation version advertised during MCP initialization.'),
    enableTaskAnalyzer: z.boolean().default(true).description('Register the built-in run_harness_task architectural analyzer on ctx.tools.'),
  })

  /** Resolved configuration active on this service instance. */
  readonly spec: ResolvedMcpServerConfig
  /** Underlying MCP server instance. */
  readonly server: McpServer
  private callSeq = 0
  private connected = false

  constructor(ctx: Context, config: ResolvedMcpServerConfig) {
    super(ctx, 'mcpServer')
    this.spec = config

    this.server = new McpServer(
      { name: this.spec.name, version: this.spec.version },
      { capabilities: { tools: { listChanged: true } } },
    )

    this.setupHandlers()
    this.registerEffects(ctx)
  }

  private registerEffects(ctx: Context): void {
    ctx.effect(() => {
      const disposeChangeListener = ctx.on('tools/change', () => {
        if (this.connected) {
          this.server.sendToolListChanged()
        }
      })

      const disposeAnalyzer = this.spec.enableTaskAnalyzer
        ? this.ctx.tools.register(createRunHarnessTaskTool())
        : undefined

      return async () => {
        disposeChangeListener()
        disposeAnalyzer?.()
        await this.close()
      }
    })
  }

  private setupHandlers(): void {
    this.server.server.setRequestHandler('tools/list', () => {
      const tools: Tool[] = this.ctx.tools.schemas().map(schema => ({
        name: schema.name,
        description: schema.description,
        inputSchema: schema.parameters as Tool['inputSchema'],
      }))
      return { tools }
    })

    this.server.server.setRequestHandler('tools/call', async (request, context) => {
      const { name: toolName, arguments: rawArgs } = request.params
      const args: Record<string, unknown> = isRecord(rawArgs) ? rawArgs : {}
      const callId = ToolCallId(`mcp-${Date.now()}-${++this.callSeq}`)

      const batch = await this.ctx.tools.execute({
        calls: [
          {
            type: 'tool-call',
            id: callId,
            name: toolName,
            arguments: JSON.stringify(args),
          },
        ],
        signal: context.mcpReq.signal,
      })
      return {
        content: batch.results.flatMap(entry => formatToolResult(entry.result).content),
        isError: batch.results.some(entry => entry.result.isError),
      }
    })
  }

  /**
   * Analyze a task string directly through the service without an MCP transport round-trip.
   * @param task - Task description to classify.
   * @param options - Optional execution mode and subsystem scope overrides.
   * @returns Synthesized execution plan and subagent specification.
   */
  analyzeTask(task: string, options?: AnalyzeOptions): SubagentPlan {
    return analyzeTaskAndSynthesizeSubagent(task, options)
  }

  /**
   * Connect the MCP server to an arbitrary MCP transport (stdio, in-memory, or HTTP).
   * @param transport - MCP transport instance to attach.
   * @returns Promise that resolves once the transport handshake is bound.
   */
  async connect(transport: Parameters<McpServer['connect']>[0]): Promise<void> {
    await this.server.connect(transport)
    this.connected = true
  }

  /**
   * Close the active MCP transport connection if connected.
   * @returns Promise that resolves once the underlying server closes.
   */
  async close(): Promise<void> {
    if (!this.connected) return
    this.connected = false
    await this.server.close()
  }

  /**
   * Connect the MCP server to a `StdioServerTransport` over process `stdin` and `stdout`.
   * Exits cleanly when the parent client closes the stdio pipe.
   * @returns Promise that resolves once the stdio transport is connected.
   */
  /* v8 ignore start -- process stdio transport glue is exercised by the bin entrypoint */
  async startStdio(): Promise<void> {
    const transport = new StdioServerTransport()
    transport.onclose = () => {
      process.exit(0)
    }
    transport.onerror = (err: Error) => {
      console.error('MCP StdioServerTransport error:', err)
    }
    await this.connect(transport)
  }
  /* v8 ignore stop */
}

export default McpServerService
