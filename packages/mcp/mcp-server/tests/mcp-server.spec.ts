import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import McpServerService, { type Config } from '../src/index.ts'
import { analyzeTaskAndSynthesizeSubagent, formatMcpAnalysisResponse } from '../src/task-analyzer.ts'

interface TestHarness {
  readonly ctx: Context
  readonly client: Client
  close(): Promise<void>
}

const activeCleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (activeCleanups.length > 0) {
    const cleanup = activeCleanups.pop()
    await cleanup?.()
  }
})

async function createConnectedHarness(config?: Config): Promise<TestHarness> {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeToolExecutor)
  const mcpScope = await ctx.plugin(McpServerService, config)

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await ctx.mcpServer.connect(serverTransport)
  await client.connect(clientTransport)

  const close = async (): Promise<void> => {
    await client.close()
    await mcpScope.dispose()
  }
  activeCleanups.push(close)

  return { ctx, client, close }
}

describe('dsh-mcp-server', () => {
  it('exposes registered Harness tools alongside run_harness_task via MCP protocol', async () => {
    const { ctx, client } = await createConnectedHarness({ name: 'test-mcp-server', version: '1.0.0' })

    ctx.tools.register(
      defineTool({
        name: 'add_numbers',
        description: 'Adds two numbers together',
        parameters: {
          a: { type: 'number', required: true, description: 'First number' },
          b: { type: 'number', required: true, description: 'Second number' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, val) => [{ type: 'text', text: `Result: ${JSON.stringify(val)}` }],
        },
        execute: args => Promise.resolve(args.a + args.b),
      }),
    )

    const toolsResult = await client.listTools()
    const toolNames = toolsResult.tools.map(t => t.name)
    expect(toolNames).toContain('add_numbers')
    expect(toolNames).toContain('run_harness_task')
    expect(toolsResult.tools.find(t => t.name === 'add_numbers')?.description).toBe('Adds two numbers together')

    const callResult = (await client.callTool({
      name: 'add_numbers',
      arguments: { a: 10, b: 20 },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }

    expect(callResult.isError).toBe(false)
    expect(callResult.content).toEqual([{ type: 'text', text: 'Result: 30' }])
  })

  it('supports non-text content blocks, empty-content fallbacks, and tool errors', async () => {
    const { ctx, client } = await createConnectedHarness()
    expect(ctx.mcpServer.spec.name).toBe('deepseek-harness')

    ctx.tools.register(
      defineTool({
        name: 'empty_render_string',
        description: 'Returns string with empty rendered blocks',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: () => [],
        },
        execute: () => Promise.resolve('plain-fallback'),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'empty_render_json',
        description: 'Returns object with empty rendered blocks',
        parameters: {},
        output: {
          schema: { type: 'json' },
          render: () => [],
        },
        execute: () => Promise.resolve({ ok: true }),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'reasoning_block_tool',
        description: 'Returns a non-text content block',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'reasoning', text: 'internal step note' }],
        },
        execute: () => Promise.resolve('note'),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'failing_tool',
        description: 'Always fails with empty finalized content',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, val) => [{ type: 'text', text: val }],
        },
        finalizeContent: () => [],
        execute: () => Promise.reject(new Error('boom failure')),
      }),
    )

    const reasoningBlock = (await client.callTool({
      name: 'reasoning_block_tool',
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(reasoningBlock.isError).toBe(false)
    expect(reasoningBlock.content[0]?.text).toContain('internal step note')

    const strFallback = (await client.callTool({
      name: 'empty_render_string',
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(strFallback.isError).toBe(false)
    expect(strFallback.content).toEqual([{ type: 'text', text: 'plain-fallback' }])

    const jsonFallback = (await client.callTool({
      name: 'empty_render_json',
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(jsonFallback.isError).toBe(false)
    expect(jsonFallback.content[0]?.text).toContain('"ok": true')

    const failedCall = (await client.callTool({
      name: 'failing_tool',
      arguments: {},
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(failedCall.isError).toBe(true)
    expect(failedCall.content[0]?.text).toContain('boom failure')

    const emptyTaskCall = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: '   ' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(emptyTaskCall.isError).toBe(true)
    expect(emptyTaskCall.content[0]?.text).toContain('task must be a non-empty string')
  })

  it('notifies connected clients on tools/change and supports disabling run_harness_task', async () => {
    const { ctx, client } = await createConnectedHarness({ enableTaskAnalyzer: false })

    const initial = await client.listTools()
    expect(initial.tools.map(t => t.name)).not.toContain('run_harness_task')

    let listChangedCount = 0
    client.setNotificationHandler('notifications/tools/list_changed', () => {
      listChangedCount += 1
    })

    const disposeDynamic = ctx.tools.register(
      defineTool({
        name: 'dynamic_ping',
        description: 'Ping dynamically',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, val) => [{ type: 'text', text: val }],
        },
        execute: () => Promise.resolve('pong'),
      }),
    )

    await new Promise(resolve => setTimeout(resolve, 20))
    expect(listChangedCount).toBeGreaterThanOrEqual(1)

    disposeDynamic()
    const plan = ctx.mcpServer.analyzeTask('Refactor Cordis plugin lifecycle', { mode: 'direct' })
    expect(plan.category).toBe('refactor')
    expect(plan.executionMode).toBe('direct')

    // Verify clean disposal when an MCP server instance was never connected to a transport
    const standalone = new Context()
    await standalone.plugin(SessionProjectionRegistry)
    await standalone.plugin(SystemPrompt)
    await standalone.plugin(ToolsService)
    const unconnectedScope = await standalone.plugin(McpServerService)
    await unconnectedScope.dispose()
  })

  it('forwards client abort signal to tool execution', async () => {
    const { ctx, client } = await createConnectedHarness({ name: 'test-mcp-server', version: '1.0.0' })

    let signalAborted = false
    ctx.tools.register(
      defineTool({
        name: 'long_running_task',
        description: 'Long running task',
        parameters: {},
        output: {
          schema: { type: 'json' },
          render: (_args, val) => [{ type: 'text', text: JSON.stringify(val) }],
        },
        execute: (_args, meta) => new Promise((_resolve, reject) => {
          if (meta.signal.aborted) {
            signalAborted = true
            reject(new Error('Aborted'))
            return
          }
          meta.signal.addEventListener('abort', () => {
            signalAborted = true
            reject(new Error('Aborted'))
          }, { once: true })
        }),
      }),
    )

    const controller = new AbortController()
    const callPromise = client.callTool(
      { name: 'long_running_task', arguments: {} },
      { signal: controller.signal },
    )

    await new Promise(resolve => setTimeout(resolve, 20))
    controller.abort()
    await expect(callPromise).rejects.toThrow()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(signalAborted).toBe(true)
  })

  it('analyzes tasks across categories, subsystems, and execution modes via run_harness_task', async () => {
    const { client } = await createConnectedHarness()

    const bugResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'Fix crash and broken invariant in session sqlite persistence' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(bugResult.isError).toBe(false)
    expect(bugResult.content[0]?.text).toContain('dsh_bug_hunter')
    expect(bugResult.content[0]?.text).toContain('packages/session')
    expect(bugResult.content[0]?.text).toContain('Direct Execution (Multi-Session Optimized)')

    const featResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'Add new webhook listener and create plugin' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(featResult.isError).toBe(false)
    expect(featResult.content[0]?.text).toContain('dsh_feature_engineer')
    expect(featResult.content[0]?.text).toContain('workspace-general')

    const verifyResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'kiểm tra lại cấu hình mcp-server xem đã đúng chưa' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(verifyResult.isError).toBe(false)
    expect(verifyResult.content[0]?.text).toContain('dsh_test_architect')
    expect(verifyResult.content[0]?.text).toContain('packages/mcp')

    const researchResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'giải thích cơ chế hoạt động của Cordis service' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(researchResult.isError).toBe(false)
    expect(researchResult.content[0]?.text).toContain('dsh_codebase_researcher')
    expect(researchResult.content[0]?.text).toContain('Read-only inspection')

    const subagentResearch = analyzeTaskAndSynthesizeSubagent('explain how forge works', {
      mode: 'subagent',
      scope: 'packages/experimental',
    })
    const formattedSubagent = formatMcpAnalysisResponse('explain how forge works', subagentResearch)
    expect(formattedSubagent).toContain('SubAgent Delegation (Explicitly Requested)')
    expect(formattedSubagent).toContain('Read-only (`enable_write_tools: false`)')

    const autoSubagent = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'chạy subagent để tối ưu connector linear', mode: 'auto' },
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    expect(autoSubagent.isError).toBe(false)
    expect(autoSubagent.content[0]?.text).toContain('SubAgent Delegation (Explicitly Requested)')
    expect(autoSubagent.content[0]?.text).toContain('Enabled (`enable_write_tools: true`)')
    expect(autoSubagent.content[0]?.text).toContain('packages/connector')
  })
})
