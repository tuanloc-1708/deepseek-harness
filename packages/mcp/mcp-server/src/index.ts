/**
 * MCP server bridge service: exposes registered Harness tools on `ctx.tools`
 * and architectural task analysis over Model Context Protocol (MCP) JSON-RPC.
 *
 * @module @deepseek-ai/dsh-mcp-server
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { McpServer, type ServerOptions, type Tool } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { projectToolSchema, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import {
  analyzeTaskAndSynthesizeSubagent,
  createRunHarnessTaskTool,
  MCP_SERVER_INSTRUCTIONS,
  type AnalyzeOptions,
  type ExecutionMode,
  type SubagentDefinitionSpec,
  type SubagentInvocationSpec,
  type SubagentPlan,
  type TaskCategory,
  type VerifierSubagentPlan,
} from './task-analyzer.ts'

export { MCP_SERVER_INSTRUCTIONS }
export type {
  AnalyzeOptions,
  ExecutionMode,
  SubagentDefinitionSpec,
  SubagentInvocationSpec,
  SubagentPlan,
  TaskCategory,
  VerifierSubagentPlan,
}

/** Transport accepted by {@link McpServerService.connect}. */
export type McpServerTransport = Parameters<McpServer['connect']>[0]

/** Machine-routable error code emitted by {@link McpServerService}. */
export type McpServerErrorCode = 'MCP_SERVER_ALREADY_CONNECTED'

/** Coded failure thrown when an {@link McpServerService} lifecycle invariant is violated. */
export class McpServerError extends HarnessError {
  /** Stable machine-routing failure code. */
  override readonly code: McpServerErrorCode

  /**
   * Create an {@link McpServerError}.
   * @param message - Human-readable failure description.
   * @param code - Stable machine-routing error code.
   * @param options - Optional standard error options including cause.
   */
  constructor(message: string, code: McpServerErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'McpServerError'
    this.code = code
  }
}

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
const DEFAULT_SERVER_VERSION = '0.3.0-rc.4'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatContentBlock(block: ContentBlock): { type: 'text'; text: string } {
  switch (block.type) {
    case 'text':
    case 'reasoning':
      return { type: 'text', text: block.text }
    case 'image':
    case 'file':
      return { type: 'text', text: JSON.stringify(block) }
    // ContentBlockMap is merge-extensible; serialize any additional block kinds as JSON text.
    default:
      return { type: 'text', text: JSON.stringify(block) }
  }
}

function formatContentBlocks(blocks: readonly ContentBlock[]): Array<{ type: 'text'; text: string }> {
  return blocks.map(formatContentBlock)
}

function formatToolResult(outcome: ToolExecutionResult): {
  content: Array<{ type: 'text'; text: string }>
  isError: boolean
} {
  if (outcome.isError) {
    if (outcome.content.length > 0) {
      return {
        content: formatContentBlocks(outcome.content),
        isError: true,
      }
    }
    return {
      content: [{ type: 'text', text: outcome.error.message }],
      isError: true,
    }
  }

  if (outcome.content.length > 0) {
    return {
      content: formatContentBlocks(outcome.content),
      isError: false,
    }
  }

  let fallbackText: string
  if (typeof outcome.value === 'string') {
    fallbackText = outcome.value
  } else {
    fallbackText = JSON.stringify(outcome.value, null, 2)
  }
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
  private connectingPromise: Promise<void> | undefined
  private closingPromise: Promise<void> | undefined
  private closedPromise: Promise<void> | undefined

  constructor(ctx: Context, config: ResolvedMcpServerConfig) {
    super(ctx, 'mcpServer')
    this.spec = config

    const serverOptions: ServerOptions = {
      capabilities: { tools: { listChanged: true } },
    }
    if (this.spec.enableTaskAnalyzer) {
      serverOptions.instructions = MCP_SERVER_INSTRUCTIONS
    }

    this.server = new McpServer(
      { name: this.spec.name, version: this.spec.version },
      serverOptions,
    )

    this.setupHandlers()
    this.registerEffects(ctx)
  }

  private registerEffects(ctx: Context): void {
    ctx.effect(() => {
      const disposeChangeListener = ctx.on('tools/change', () => {
        if (!this.connected || !this.server.isConnected()) return
        void this.server.server.sendToolListChanged().catch((err: unknown) => {
          console.error('MCP tools/list_changed notification failed:', err)
        })
      })

      let disposeAnalyzer: (() => void) | undefined
      if (this.spec.enableTaskAnalyzer) {
        disposeAnalyzer = this.ctx.tools.register(createRunHarnessTaskTool())
      }

      return async () => {
        disposeChangeListener()
        disposeAnalyzer?.()
        await this.close()
      }
    })
  }

  private setupHandlers(): void {
    this.server.server.setRequestHandler('tools/list', () => {
      const tools: Tool[] = this.ctx.tools.getAll().map((definition) => {
        const schema = projectToolSchema(definition, true)
        return {
          name: schema.name,
          description: schema.description,
          inputSchema: schema.parameters as Tool['inputSchema'],
        }
      })
      return { tools }
    })

    this.server.server.setRequestHandler('tools/call', async (request, context) => {
      const { name: toolName, arguments: rawArgs } = request.params
      if (rawArgs !== undefined && !isRecord(rawArgs)) {
        return {
          content: [{ type: 'text', text: 'MCP tool arguments must be a JSON object' }],
          isError: true,
        }
      }
      let args: Record<string, unknown> = {}
      if (rawArgs !== undefined) {
        args = rawArgs
      }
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
   * @param options - Optional execution mode, subsystem scope, and changed file overrides.
   * @returns Synthesized execution plan and subagent specification.
   */
  analyzeTask(task: string, options?: AnalyzeOptions): SubagentPlan {
    return analyzeTaskAndSynthesizeSubagent(task, options)
  }

  /**
   * Connect the MCP server to an arbitrary MCP transport (stdio, in-memory, or HTTP).
   * @param transport - MCP transport instance to attach.
   * @returns Promise that resolves once the transport handshake is bound.
   * @throws {@link McpServerError} with code `MCP_SERVER_ALREADY_CONNECTED` when already connected, connecting, or closing.
   */
  async connect(transport: McpServerTransport): Promise<void> {
    if (this.connected || this.connectingPromise !== undefined || this.closingPromise !== undefined) {
      throw new McpServerError('MCP server is already connected, connecting, or closing', 'MCP_SERVER_ALREADY_CONNECTED')
    }
    const previousOnClose = transport.onclose
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve
    })
    transport.onclose = () => {
      this.connected = false
      try {
        previousOnClose?.()
      } finally {
        resolveClosed()
      }
    }
    this.closedPromise = closed
    const attempt = (async () => {
      // Yield one microtask so `this.connectingPromise` is bound before `server.connect` runs or throws.
      await Promise.resolve()
      try {
        await this.server.connect(transport)
        this.connected = true
      } catch (error: unknown) {
        transport.onclose = previousOnClose
        this.closedPromise = undefined
        resolveClosed()
        throw error
      } finally {
        this.connectingPromise = undefined
      }
    })()
    this.connectingPromise = attempt
    await attempt
  }

  /**
   * Close the active MCP transport connection if connected or connecting.
   * Concurrent calls share the active close operation.
   * @returns Promise that resolves once the underlying server closes.
   */
  async close(): Promise<void> {
    if (this.closingPromise !== undefined) {
      await this.closingPromise
      return
    }
    if (!this.connected && this.connectingPromise === undefined) {
      return
    }
    const runClose = async (): Promise<void> => {
      try {
        if (this.connectingPromise !== undefined) {
          try {
            await this.connectingPromise
          } catch (_connectFailed) {
            // A failed connection attempt already restored the transport and cleared state.
          }
        }
        if (!this.connected) {
          return
        }
        try {
          await this.server.close()
        } finally {
          this.connected = false
        }
      } finally {
        this.closingPromise = undefined
      }
    }
    this.closingPromise = runClose()
    await this.closingPromise
  }

  /**
   * Wait for the active transport connection to close.
   * @returns Promise that resolves once the active transport closes, or immediately when no transport has been connected.
   */
  whenClosed(): Promise<void> {
    if (this.closedPromise !== undefined) {
      return this.closedPromise
    }
    return Promise.resolve()
  }

  /**
   * Connect the MCP server to a `StdioServerTransport` over process `stdin` and `stdout`.
   * Callers use {@link whenClosed} to tear down the host context when the pipe closes.
   * @returns Promise that resolves once the stdio transport is connected.
   */
  /* v8 ignore start -- process stdio transport glue is exercised by the bin entrypoint */
  async startStdio(): Promise<void> {
    const transport = new StdioServerTransport()
    transport.onerror = (err: Error) => {
      console.error('MCP StdioServerTransport error:', err)
    }
    await this.connect(transport)
  }
  /* v8 ignore stop */
}

export default McpServerService
