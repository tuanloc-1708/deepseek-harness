import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import McpServerService, { type Config } from '../src/index.ts'
import { analyzeTaskAndSynthesizeSubagent, formatMcpAnalysisResponse } from '../src/task-analyzer.ts'

interface TestHarness {
  readonly ctx: Context
  readonly client: Client
  close(): Promise<void>
}

interface McpCallResponse {
  content: Array<{ type: string; text: string }>
  isError?: boolean
}

const activeCleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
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
  await ctx.plugin(nativeToolRegistry)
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
    })) as McpCallResponse

    expect(callResult.isError).toBe(false)
    expect(callResult.content).toEqual([{ type: 'text', text: 'Result: 30' }])
  })

  it('formats ContentBlock variants, empty-content fallbacks, and tool errors', async () => {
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
        name: 'mixed_blocks_tool',
        description: 'Returns reasoning, image, file, and tool-addition blocks',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: () => [
            { type: 'reasoning', text: 'internal step note' },
            {
              type: 'image',
              attachment: {
                id: 'img-1',
                mediaType: 'image/png',
                width: 10,
                height: 10,
                byteSize: 42,
              } as never,
            },
            {
              type: 'file',
              attachment: {
                id: 'file-1',
                name: 'notes.txt',
                mediaType: 'text/plain',
                byteSize: 12,
              } as never,
            },
            { type: 'tool-addition', toolName: 'extra_tool' },
          ],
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

    const mixedBlocks = (await client.callTool({
      name: 'mixed_blocks_tool',
    })) as McpCallResponse
    expect(mixedBlocks.isError).toBe(false)
    expect(mixedBlocks.content).toHaveLength(4)
    expect(mixedBlocks.content[0]?.text).toBe('internal step note')
    expect(mixedBlocks.content[1]?.text).toContain('"type":"image"')
    expect(mixedBlocks.content[2]?.text).toContain('"type":"file"')
    expect(mixedBlocks.content[3]?.text).toContain('"type":"tool-addition"')

    const strFallback = (await client.callTool({
      name: 'empty_render_string',
    })) as McpCallResponse
    expect(strFallback.isError).toBe(false)
    expect(strFallback.content).toEqual([{ type: 'text', text: 'plain-fallback' }])

    const jsonFallback = (await client.callTool({
      name: 'empty_render_json',
    })) as McpCallResponse
    expect(jsonFallback.isError).toBe(false)
    expect(jsonFallback.content[0]?.text).toContain('"ok": true')

    const failedCall = (await client.callTool({
      name: 'failing_tool',
      arguments: {},
    })) as McpCallResponse
    expect(failedCall.isError).toBe(true)
    expect(failedCall.content[0]?.text).toContain('boom failure')

    const emptyTaskCall = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: '   ' },
    })) as McpCallResponse
    expect(emptyTaskCall.isError).toBe(true)
    expect(emptyTaskCall.content[0]?.text).toContain('task must be a non-empty string')
  })

  it('notifies connected clients on tools/change, logs rejected notifications, and supports disabling run_harness_task', async () => {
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

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(ctx.mcpServer.server.server, 'sendToolListChanged').mockRejectedValueOnce(new Error('transport closed'))
    disposeDynamic()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(errorSpy).toHaveBeenCalledWith('MCP tools/list_changed notification failed:', expect.any(Error))

    const plan = ctx.mcpServer.analyzeTask('Refactor Cordis plugin lifecycle', { mode: 'direct' })
    expect(plan.category).toBe('refactor')
    expect(plan.executionMode).toBe('direct')

    // Verify clean disposal when an MCP server instance was never connected to a transport
    const standalone = new Context()
    await standalone.plugin(SessionProjectionRegistry)
    await standalone.plugin(SystemPrompt)
    await standalone.plugin(ToolsService)
    await standalone.plugin(nativeToolRegistry)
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

  it('analyzes tasks with word-boundary accuracy, Smart Routing, file ownership, Verifier, OSS-First, and changedFiles targeting', async () => {
    const { client } = await createConnectedHarness()

    const bugResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'Fix crash and broken invariant in session sqlite persistence' },
    })) as McpCallResponse
    expect(bugResult.isError).toBe(false)
    expect(bugResult.content[0]?.text).toContain('dsh_bug_hunter')
    expect(bugResult.content[0]?.text).toContain('packages/session')
    expect(bugResult.content[0]?.text).toContain('Direct Execution (Smart Routing)')
    expect(bugResult.content[0]?.text).toContain('OSS-First (No Reinventing)')
    expect(bugResult.content[0]?.text).toContain('read_file')

    const featResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'Add new webhook listener and create plugin' },
    })) as McpCallResponse
    expect(featResult.isError).toBe(false)
    expect(featResult.content[0]?.text).toContain('dsh_feature_engineer')
    expect(featResult.content[0]?.text).toContain('workspace-general')

    // Word-boundary non-regressions: prefix/fixture != fix, checkpoint/specific != check/spec
    const prefixResearch = analyzeTaskAndSynthesizeSubagent('explain prompt prefix fixture caching')
    expect(prefixResearch.category).toBe('research')
    expect(prefixResearch.executionMode).toBe('direct')

    const checkpointResearch = analyzeTaskAndSynthesizeSubagent('explain checkpoint sidebar specific layout')
    expect(checkpointResearch.category).toBe('research')
    expect(checkpointResearch.detectedSubsystems).toContain('packages/client')

    // Working on packages/subagent must NOT falsely trigger subagent execution mode
    const subagentPkgBug = analyzeTaskAndSynthesizeSubagent('fix bug in packages/subagent lifecycle', {
      scope: 'packages/subagent',
    })
    expect(subagentPkgBug.category).toBe('bugfix')
    expect(subagentPkgBug.executionMode).toBe('direct')
    expect(subagentPkgBug.detectedSubsystems).toContain('packages/subagent')

    // Small 1–2 file task remains direct under Smart Routing even across two explicit file paths
    const twoFileDirect = analyzeTaskAndSynthesizeSubagent('tweak export types', {
      changedFiles: ['packages/core/tools/src/index.ts', 'packages/client/config/src/index.ts'],
    })
    expect(twoFileDirect.executionMode).toBe('direct')
    expect(twoFileDirect.directExecutionGuidelines).toContain('OSS-First')

    // Exact path targeting via changedFiles (3+ files auto-routes to disjoint-ownership Workers + Verifier)
    const changedFilesCall = (await client.callTool({
      name: 'run_harness_task',
      arguments: {
        task: 'kiểm tra lại cấu hình mcp-server và IM',
        changedFiles: [
          '.\\packages\\mcp\\mcp-server\\package.json',
          'vendor/im/im-core/src/index.ts',
          'docs/architecture.md',
          '   ',
        ],
      },
    })) as McpCallResponse
    expect(changedFilesCall.isError).toBe(false)
    expect(changedFilesCall.content[0]?.text).toContain('dsh_test_architect')
    expect(changedFilesCall.content[0]?.text).toContain('dsh_independent_verifier')
    expect(changedFilesCall.content[0]?.text).toContain('packages/mcp')
    expect(changedFilesCall.content[0]?.text).toContain('vendor/im')
    expect(changedFilesCall.content[0]?.text).toContain('pnpm run constraints')
    expect(changedFilesCall.content[0]?.text).toContain('pnpm run test:docs')
    expect(changedFilesCall.content[0]?.text).toContain('Changed Files')
    expect(changedFilesCall.content[0]?.text).toContain('Disjoint File Ownership')

    const researchResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'giải thích cơ chế hoạt động của Cordis service' },
    })) as McpCallResponse
    expect(researchResult.isError).toBe(false)
    expect(researchResult.content[0]?.text).toContain('dsh_codebase_researcher')
    expect(researchResult.content[0]?.text).toContain('Read-only inspection')

    const subagentResearch = analyzeTaskAndSynthesizeSubagent('explain how forge works', {
      mode: 'subagent',
      scope: 'packages/experimental',
    })
    expect(subagentResearch.defineSubagentPayload.Name).toBe('dsh_codebase_researcher')
    expect(subagentResearch.defineSubagentPayload.EnableWriteTools).toBe(false)
    expect(subagentResearch.invokeSubagentPayload.TypeName).toBe('dsh_codebase_researcher')
    expect(subagentResearch.verifier.subagentName).toBe('dsh_independent_verifier')
    expect(subagentResearch.verifier.defineSubagentPayload.EnableWriteTools).toBe(false)
    const formattedSubagent = formatMcpAnalysisResponse('explain how forge works', subagentResearch)
    expect(formattedSubagent).toContain('SubAgent Orchestration (Smart Routing)')
    expect(formattedSubagent).toContain('Read-only (`EnableWriteTools: false`)')
    expect(formattedSubagent).toContain('Independent Adversarial Verifier Specification')

    const autoSubagent = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'chạy subagent để tối ưu connector linear', mode: 'auto' },
    })) as McpCallResponse
    expect(autoSubagent.isError).toBe(false)
    expect(autoSubagent.content[0]?.text).toContain('SubAgent Orchestration (Smart Routing)')
    expect(autoSubagent.content[0]?.text).toContain('Enabled (`EnableWriteTools: true`)')
    expect(autoSubagent.content[0]?.text).toContain('packages/connector')

    // Smart Routing: /goal, bulk/multi-stage, /teamwork, and cross-subsystem auto-route to subagent + Verifier
    const goalPlan = analyzeTaskAndSynthesizeSubagent('/goal build feature in packages/plan')
    expect(goalPlan.executionMode).toBe('subagent')
    expect(goalPlan.routingReason).toContain('/goal')
    expect(goalPlan.detectedSubsystems).toEqual(['packages/plan'])
    expect(goalPlan.defineSubagentPayload.SystemPrompt).toContain('Disjoint File-Ownership Isolation')
    expect(goalPlan.verifier.defineSubagentPayload.SystemPrompt).toContain('OSS-First Audit')

    // File paths containing /goal (like packages/goal/README.md) must NOT falsely trigger /goal slash command
    const goalPathDirect = analyzeTaskAndSynthesizeSubagent('fix typo in packages/goal/README.md', {
      changedFiles: ['packages/goal/README.md'],
    })
    expect(goalPathDirect.executionMode).toBe('direct')
    expect(goalPathDirect.detectedSubsystems).toContain('packages/goal')

    const bulkPlan = analyzeTaskAndSynthesizeSubagent('tạo dữ liệu hàng loạt và đồng bộ packages/team')
    expect(bulkPlan.executionMode).toBe('subagent')
    expect(bulkPlan.detectedSubsystems).toContain('packages/team')
    expect(bulkPlan.invokeSubagentPayload.Prompt).toContain('<assign disjoint ownedFiles list for this worker>')

    const crossSubsystemPlan = analyzeTaskAndSynthesizeSubagent('update gateway and sidebar layout')
    expect(crossSubsystemPlan.executionMode).toBe('subagent')
    expect(crossSubsystemPlan.detectedSubsystems).toContain('packages/api')
    expect(crossSubsystemPlan.detectedSubsystems).toContain('packages/client')

    const teamworkPlan = analyzeTaskAndSynthesizeSubagent('/teamwork refactor tool-todo')
    expect(teamworkPlan.executionMode).toBe('subagent')
    expect(teamworkPlan.detectedSubsystems).toContain('packages/todo')

    const forcedDirectGoal = analyzeTaskAndSynthesizeSubagent('/goal quick check', { mode: 'direct' })
    expect(forcedDirectGoal.executionMode).toBe('direct')
  })
})
