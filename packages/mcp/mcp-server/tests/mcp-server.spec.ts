import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService, {
  defineTool,
  type ToolDefinition,
  type ToolHostId,
  type ToolHostTarget,
  type ToolRegistry,
} from '@deepseek-ai/dsh-tools'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { Protocol } from '@modelcontextprotocol/server'
import McpServerService, { MCP_SERVER_INSTRUCTIONS, McpServerError, type Config } from '../src/index.ts'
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
  await ctx.plugin(PersistedSessionDataService)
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
    expect(toolsResult.tools.find(t => t.name === 'run_harness_task')?.description).toBe(
      '[DEEPSEEK HARNESS ENGINE] Smart-routing task analyzer and architecture advisor for DeepSeek Harness. Routes small 1-2 file tasks to Direct Execution and large, multi-stage, bulk-generation, or /goal tasks to disjoint-file-ownership Sub-Agent Workers + an Independent Verifier, emitting Zero-Bloat Orchestration, 5-minute Watchdog, OSS-First, and verification directives.',
    )

    const instructions = client.getInstructions()
    expect(instructions).toBe(MCP_SERVER_INSTRUCTIONS)
    expect(instructions).toContain('Zero-Data-In-Main')
    expect(instructions).toContain('_brief.md')
    expect(instructions).toContain('_audit_report.md')
    expect(instructions).toContain('run_workflow')
    expect(instructions).toContain('ConversationService/CreateConversation')
    expect(instructions).toContain("schedule(DurationSeconds=300, TimerCondition='any')")
    expect(instructions).toContain("manage_subagents(Action='list')")
    expect(instructions).toContain('send_message')
    expect(instructions).toContain('STATUS: DONE')
    expect(instructions).toContain("manage_subagents(Action='kill_all')")
    expect(instructions).toContain('dsh_independent_verifier')
    expect(instructions).toContain('EnableWriteTools: false')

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
                attachmentId: AttachmentId('img-1'),
                mediaType: 'image/png',
                width: 10,
                height: 10,
                bytes: 42,
              },
            },
            {
              type: 'file',
              attachment: {
                attachmentId: AttachmentId('file-1'),
                name: 'notes.txt',
                bytes: 12,
              },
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
    expect(client.getInstructions()).toBeUndefined()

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

    // Guard path when underlying McpServer reports disconnected during tools/change
    const sendSpy = vi.spyOn(ctx.mcpServer.server.server, 'sendToolListChanged')
    sendSpy.mockClear()
    vi.spyOn(ctx.mcpServer.server, 'isConnected').mockReturnValueOnce(false)
    const disposeNoop = ctx.tools.register(
      defineTool({
        name: 'noop_ping',
        description: 'Noop ping',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
        execute: () => Promise.resolve('ok'),
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
    vi.spyOn(ctx.mcpServer.server, 'isConnected').mockReturnValueOnce(false)
    disposeNoop()

    const plan = ctx.mcpServer.analyzeTask('Refactor Cordis plugin lifecycle', { mode: 'direct' })
    expect(plan.category).toBe('refactor')
    expect(plan.executionMode).toBe('direct')

    // Verify clean disposal and guard paths when an MCP server instance was never connected to a transport
    const standalone = new Context()
    await standalone.plugin(PersistedSessionDataService)
    await standalone.plugin(SessionProjectionRegistry)
    await standalone.plugin(SystemPrompt)
    await standalone.plugin(ToolsService)
    await standalone.plugin(nativeToolRegistry)
    const unconnectedScope = await standalone.plugin(McpServerService)
    await expect(standalone.mcpServer.whenClosed()).resolves.toBeUndefined()
    const disposeUnconnectedTool = standalone.tools.register(
      defineTool({
        name: 'unconnected_ping',
        description: 'Unconnected ping',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
        execute: () => Promise.resolve('ok'),
      }),
    )
    disposeUnconnectedTool()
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
    expect(bugResult.content[0]?.text).not.toContain('Worker SubAgent Specification')
    expect(bugResult.content[0]?.text).not.toContain('Independent Adversarial Verifier Specification')
    expect(bugResult.content[0]?.text).not.toContain('Zero-Bloat Orchestration & Sub-Agent Watchdog Directives')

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
    const autoSubagentText = autoSubagent.content[0]?.text ?? ''
    expect(autoSubagentText).toContain('SubAgent Orchestration (Smart Routing)')
    expect(autoSubagentText).toContain('Enabled (`EnableWriteTools: true`)')
    expect(autoSubagentText).toContain('packages/connector')
    expect(autoSubagentText).toContain('Zero-Bloat Orchestration & Sub-Agent Watchdog Directives')
    expect(autoSubagentText).toContain('Zero-Data-In-Main')
    expect(autoSubagentText).toContain('Shared Brief File')
    expect(autoSubagentText).toContain('_brief.md')
    expect(autoSubagentText).toContain('Summary-Only Report')
    expect(autoSubagentText).toContain('_audit_report.md')
    expect(autoSubagentText).toContain('run_workflow')
    expect(autoSubagentText).toContain('ConversationService/CreateConversation')
    expect(autoSubagentText).toContain("schedule(DurationSeconds=300, TimerCondition='any')")
    expect(autoSubagentText).toContain("manage_subagents(Action='list')")
    expect(autoSubagentText).toContain('send_message')
    expect(autoSubagentText).toContain('STATUS: DONE')
    expect(autoSubagentText).toContain("manage_subagents(Action='kill_all')")

    // Smart Routing: /goal, bulk/multi-stage, /teamwork, and cross-subsystem auto-route to subagent + Verifier
    const goalPlan = analyzeTaskAndSynthesizeSubagent('/goal build feature in packages/plan')
    expect(goalPlan.executionMode).toBe('subagent')
    expect(goalPlan.routingReason).toContain('/goal')
    expect(goalPlan.detectedSubsystems).toEqual(['packages/plan'])
    expect(goalPlan.defineSubagentPayload.SystemPrompt).toContain('Disjoint File-Ownership Isolation')
    expect(goalPlan.defineSubagentPayload.SystemPrompt).toContain('_brief.md')
    expect(goalPlan.defineSubagentPayload.SystemPrompt).toContain('STATUS: DONE')
    expect(goalPlan.defineSubagentPayload.SystemPrompt).toContain('send_message')
    expect(goalPlan.verifier.defineSubagentPayload.EnableWriteTools).toBe(false)
    expect(goalPlan.verifier.defineSubagentPayload.SystemPrompt).toContain('OSS-First Audit')
    expect(goalPlan.verifier.defineSubagentPayload.SystemPrompt).toContain('_audit_report.md')
    expect(goalPlan.verifier.defineSubagentPayload.SystemPrompt).toContain('<= 5 lines')
    expect(goalPlan.verifier.defineSubagentPayload.SystemPrompt).toContain('STATUS: DONE')
    expect(goalPlan.verifier.invokeSubagentPayload.Prompt.split('\n').length).toBeLessThanOrEqual(5)
    expect(goalPlan.verifier.invokeSubagentPayload.Prompt).toContain('_audit_report.md')
    expect(goalPlan.verifier.invokeSubagentPayload.Prompt).toContain('STATUS: DONE')
    expect(goalPlan.orchestrationGuidelines).toContain('Zero-Data-In-Main')
    expect(goalPlan.orchestrationGuidelines).toContain("schedule(DurationSeconds=300, TimerCondition='any')")
    expect(goalPlan.orchestrationGuidelines).toContain("manage_subagents(Action='kill_all')")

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
    expect(bulkPlan.invokeSubagentPayload.Prompt).toContain('<scratch/_brief.md>')
    expect(bulkPlan.invokeSubagentPayload.Prompt).toContain('STATUS: DONE')
    const workerPromptLines = bulkPlan.invokeSubagentPayload.Prompt.split('\n').length
    expect(workerPromptLines).toBeGreaterThanOrEqual(3)
    expect(workerPromptLines).toBeLessThanOrEqual(5)

    const crossSubsystemPlan = analyzeTaskAndSynthesizeSubagent('update gateway and sidebar layout')
    expect(crossSubsystemPlan.executionMode).toBe('subagent')
    expect(crossSubsystemPlan.detectedSubsystems).toContain('packages/api')
    expect(crossSubsystemPlan.detectedSubsystems).toContain('packages/client')

    const teamworkPlan = analyzeTaskAndSynthesizeSubagent('/teamwork refactor tool-todo')
    expect(teamworkPlan.executionMode).toBe('subagent')
    expect(teamworkPlan.detectedSubsystems).toContain('packages/todo')

    const forcedDirectGoal = analyzeTaskAndSynthesizeSubagent('/goal quick check', { mode: 'direct' })
    expect(forcedDirectGoal.executionMode).toBe('direct')

    // v0.3.0-rc.4 subsystem rules and removed packages/workflow non-regressions
    const schedulePlan = analyzeTaskAndSynthesizeSubagent('add cron trigger in tool-schedule')
    expect(schedulePlan.detectedSubsystems).toEqual(['packages/schedule'])
    expect(schedulePlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/schedule'])
    expect(schedulePlan.executionMode).toBe('direct')

    const removedWorkflowPlan = analyzeTaskAndSynthesizeSubagent('workflow tool-ralph')
    expect(removedWorkflowPlan.detectedSubsystems).toEqual(['workspace-general'])
    expect(removedWorkflowPlan.detectedSubsystems).not.toContain('packages/' + 'workflow')
    expect(removedWorkflowPlan.detectedSubsystems).not.toContain('packages/schedule')

    const deliverablesPlan = analyzeTaskAndSynthesizeSubagent('implement workspace-changes in tool-present')
    expect(deliverablesPlan.detectedSubsystems).toEqual(['packages/deliverables'])
    expect(deliverablesPlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/deliverables'])

    const contextPlan = analyzeTaskAndSynthesizeSubagent('update time-context reminder')
    expect(contextPlan.detectedSubsystems).toEqual(['packages/context'])
    expect(contextPlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/context'])
    expect(analyzeTaskAndSynthesizeSubagent('explain context window management').detectedSubsystems).toEqual(['workspace-general'])

    const storagePlan = analyzeTaskAndSynthesizeSubagent('fix storage-sqlite migration')
    expect(storagePlan.detectedSubsystems).toEqual(['packages/storage'])
    expect(storagePlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/storage'])
    expect(analyzeTaskAndSynthesizeSubagent('explain local storage layout').detectedSubsystems).toEqual(['workspace-general'])

    const telemetryPlan = analyzeTaskAndSynthesizeSubagent('inspect otel host-environment spans')
    expect(telemetryPlan.detectedSubsystems).toEqual(['packages/telemetry'])
    expect(telemetryPlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/telemetry'])

    const sharedTexturePlan = analyzeTaskAndSynthesizeSubagent('optimize frame-forwarding shared-texture')
    expect(sharedTexturePlan.detectedSubsystems).toEqual(['packages/shared-texture'])
    expect(sharedTexturePlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/shared-texture'])

    const sessionQueryFilePlan = analyzeTaskAndSynthesizeSubagent('inspect retrieval query', {
      changedFiles: ['packages/session-query/session-query/src/index.ts'],
    })
    expect(sessionQueryFilePlan.detectedSubsystems).toEqual(['packages/session-query'])
    expect(sessionQueryFilePlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/session-query'])
    expect(sessionQueryFilePlan.executionMode).toBe('direct')

    const sessionQueryKeywordPlan = analyzeTaskAndSynthesizeSubagent('fix session-query fts index')
    expect(sessionQueryKeywordPlan.detectedSubsystems).toEqual(['packages/session-query'])
    expect(sessionQueryKeywordPlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/session-query'])

    const sessionDataPlan = analyzeTaskAndSynthesizeSubagent('update session-data-persisted checkpoint')
    expect(sessionDataPlan.detectedSubsystems).toEqual(['packages/session'])

    const execHostPlan = analyzeTaskAndSynthesizeSubagent('fix exec-host routing')
    expect(execHostPlan.detectedSubsystems).toEqual(['packages/experimental'])
    expect(execHostPlan.recommendedChecks).toEqual(['pnpm exec vitest run packages/experimental'])

    expect(analyzeTaskAndSynthesizeSubagent('fix client-ui-exec-host panel').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('fix skill-badge icon').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('fix browser-use-playwright-mcp driver').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('fix tool-terminal resize').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('fix subagent-oar dispatch').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('fix tool-session-query filter').detectedSubsystems).toEqual(['packages/experimental'])
    expect(analyzeTaskAndSynthesizeSubagent('inspect client-ui-slot-inspector bounds').detectedSubsystems).toEqual(['packages/experimental'])

    expect(analyzeTaskAndSynthesizeSubagent('fix skill-office loader').detectedSubsystems).toEqual(['packages/skill'])
    expect(analyzeTaskAndSynthesizeSubagent('fix skill-filesystem scan').detectedSubsystems).toEqual(['packages/skill'])
    expect(analyzeTaskAndSynthesizeSubagent('fix tool-skill prompt').detectedSubsystems).toEqual(['packages/skill'])
    expect(analyzeTaskAndSynthesizeSubagent('fix tool-workspace-dependencies parser').detectedSubsystems).toEqual(['packages/skill'])

    const identityPlan = analyzeTaskAndSynthesizeSubagent('rotate anonymous-user-id')
    expect(identityPlan.detectedSubsystems).toEqual(['packages/identity'])

    const jobsPlan = analyzeTaskAndSynthesizeSubagent('fix jobs-local background runner')
    expect(jobsPlan.detectedSubsystems).toEqual(['packages/jobs'])

    const spillPlan = analyzeTaskAndSynthesizeSubagent('tune spill-policy threshold')
    expect(spillPlan.detectedSubsystems).toEqual(['packages/spill'])

    const attachmentPlan = analyzeTaskAndSynthesizeSubagent('verify attachment-local digest')
    expect(attachmentPlan.detectedSubsystems).toEqual(['packages/attachment'])

    const typertPlan = analyzeTaskAndSynthesizeSubagent('update typert generator')
    expect(typertPlan.detectedSubsystems).toEqual(['packages/typert'])

    const testSupportPlan = analyzeTaskAndSynthesizeSubagent('extend tool-testkit helper')
    expect(testSupportPlan.detectedSubsystems).toEqual(['packages/test-support'])

    expect(analyzeTaskAndSynthesizeSubagent('update fs-exec-host').detectedSubsystems).toEqual(['packages/fs'])
    expect(analyzeTaskAndSynthesizeSubagent('fix cua-mcp bridge').detectedSubsystems).toEqual(['packages/computer-use'])
    expect(analyzeTaskAndSynthesizeSubagent('fix tencent-docs sync').detectedSubsystems).toEqual(['packages/connector'])

    const deviceHubPlan = analyzeTaskAndSynthesizeSubagent('update device-hub pairing')
    expect(deviceHubPlan.detectedSubsystems).toEqual(['packages/host'])

    const sdkPresetPlan = analyzeTaskAndSynthesizeSubagent('update sdk-preset bundle')
    expect(sdkPresetPlan.detectedSubsystems).toEqual(['packages/bundle'])

    const chatImportPlan = analyzeTaskAndSynthesizeSubagent('fix deepseek-chat-import parser')
    expect(chatImportPlan.detectedSubsystems).toEqual(['packages/account'])
  })

  it('supports run_harness_task alongside ctx.tools.setHosts()', async () => {
    const { ctx, client } = await createConnectedHarness()
    const remoteTarget: ToolHostTarget = { id: 'remote-host' as ToolHostId, cwd: '/remote/work' }
    let roots: Pick<ToolRegistry, 'get' | 'getAll'> = { get: () => undefined, getAll: () => [] }
    const wrappedTools = new WeakMap<ToolDefinition, ToolDefinition>()
    let resolveHostCalls = 0
    const wrapTool = (definition: ToolDefinition): ToolDefinition => {
      let wrapped = wrappedTools.get(definition)
      if (wrapped === undefined) {
        wrapped = {
          ...definition,
          origin: definition,
          resolveHost: () => {
            resolveHostCalls += 1
            return remoteTarget
          },
        }
        wrappedTools.set(definition, wrapped)
      }
      return wrapped
    }
    const hostRegistry: ToolRegistry = {
      register: () => { throw new Error('a host registry has no tools of its own') },
      include: (source) => {
        roots = source
        return () => { roots = { get: () => undefined, getAll: () => [] } }
      },
      get: (name, scope) => {
        const definition = roots.get(name, scope)
        if (definition === undefined) return undefined
        return wrapTool(definition)
      },
      getAll: scope => roots.getAll(scope).map(wrapTool),
    }
    ctx.tools.setHosts(hostRegistry)

    let boundSeenHost: ToolHostTarget | undefined
    ctx.tools.register(
      defineTool({
        name: 'bound_probe',
        host: 'bound',
        description: 'Reads bound execution host',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: (_args, exec) => {
          boundSeenHost = exec.host
          return Promise.resolve('bound-ok')
        },
      }),
    )

    const boundResult = (await client.callTool({ name: 'bound_probe', arguments: {} })) as McpCallResponse
    expect(boundResult.isError).toBe(false)
    expect(boundResult.content).toEqual([{ type: 'text', text: 'bound-ok' }])
    expect(boundSeenHost).toEqual(remoteTarget)
    expect(resolveHostCalls).toBe(1)

    const taskResult = (await client.callTool({
      name: 'run_harness_task',
      arguments: { task: 'fix tool-schedule cron' },
    })) as McpCallResponse
    expect(taskResult.isError).toBe(false)
    expect(taskResult.content[0]?.text).toContain('packages/schedule')
    expect(resolveHostCalls).toBe(1)
  })

  it('validates MCP tools/call arguments at wire and handler boundaries', async () => {
    // oxlint-disable-next-line typescript/unbound-method -- capture registered tools/call handler via prototype spy
    const originalSetRequestHandler = Protocol.prototype.setRequestHandler
    let capturedCallHandler: ((...callArgs: unknown[]) => Promise<McpCallResponse>) | undefined
    vi.spyOn(Protocol.prototype, 'setRequestHandler').mockImplementation(
      function (this: Protocol<never>, ...args: Parameters<typeof originalSetRequestHandler>) {
        if (args[0] === 'tools/call' && typeof args[1] === 'function') {
          capturedCallHandler = args[1]
        }
        Reflect.apply(originalSetRequestHandler, this, args)
      },
    )

    const { ctx } = await createConnectedHarness()
    let executed = false
    ctx.tools.register(
      defineTool({
        name: 'echo_probe',
        description: 'Echoes text',
        parameters: { text: { type: 'string' } },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        execute: () => {
          executed = true
          return Promise.resolve('ok')
        },
      }),
    )

    expect(capturedCallHandler).toBeDefined()
    const abortSignal = new AbortController().signal
    for (const invalidArgs of [['bad'], 'bad', null]) {
      const response = await capturedCallHandler?.(
        { method: 'tools/call', params: { name: 'echo_probe', arguments: invalidArgs } },
        { mcpReq: { signal: abortSignal } },
      )
      expect(response).toEqual({
        content: [{ type: 'text', text: 'MCP tool arguments must be a JSON object' }],
        isError: true,
      })
    }
    expect(executed).toBe(false)

    // Verify raw JSON-RPC wire traffic with non-object arguments is rejected by the MCP server transport boundary
    const rawCtx = new Context()
    await rawCtx.plugin(PersistedSessionDataService)
    await rawCtx.plugin(SessionProjectionRegistry)
    await rawCtx.plugin(SystemPrompt)
    await rawCtx.plugin(ToolsService)
    await rawCtx.plugin(nativeToolRegistry)
    const rawScope = await rawCtx.plugin(McpServerService)
    activeCleanups.push(async () => { await rawScope.dispose() })

    const [rawClientTransport, rawServerTransport] = InMemoryTransport.createLinkedPair()
    const received: Array<{ id?: unknown; error?: { code?: number; message?: string } }> = []
    rawClientTransport.onmessage = (message) => {
      if ('id' in message) {
        received.push(message)
      }
    }
    await rawCtx.mcpServer.connect(rawServerTransport)
    await rawClientTransport.start()

    await rawClientTransport.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'raw-client', version: '1.0.0' },
      },
    })
    await rawClientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    for (const [index, invalidArgs] of [['bad'], 'bad', null].entries()) {
      const params: Record<string, unknown> = {
        name: 'run_harness_task',
        arguments: invalidArgs,
      }
      await rawClientTransport.send({
        jsonrpc: '2.0',
        id: index + 2,
        method: 'tools/call',
        params,
      })
    }

    await expect.poll(() => received.length).toBe(4)
    for (const id of [2, 3, 4]) {
      const reply = received.find(msg => msg.id === id)
      expect(reply?.error?.code).toBe(-32602)
    }
    await rawClientTransport.close()
  })

  it('rejects duplicate or closing connect(), shares concurrent close(), restores on connect failure, and chains transport onclose', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    await ctx.plugin(nativeToolRegistry)
    const mcpScope = await ctx.plugin(McpServerService)
    activeCleanups.push(async () => { await mcpScope.dispose() })

    // Failing transport start() cleans up closedPromise and restores previous onclose
    const [, failingServerTransport] = InMemoryTransport.createLinkedPair()
    let priorFailingCloseCalled = false
    failingServerTransport.onclose = () => { priorFailingCloseCalled = true }
    vi.spyOn(failingServerTransport, 'start').mockRejectedValueOnce(new Error('transport bind failed'))
    await expect(ctx.mcpServer.connect(failingServerTransport)).rejects.toThrow('transport bind failed')
    await expect(ctx.mcpServer.whenClosed()).resolves.toBeUndefined()
    failingServerTransport.onclose?.()
    expect(priorFailingCloseCalled).toBe(true)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    let priorOnCloseCalled = false
    serverTransport.onclose = () => { priorOnCloseCalled = true }
    const client = new Client({ name: 'lifecycle-client', version: '1.0.0' })
    await ctx.mcpServer.connect(serverTransport)
    await client.connect(clientTransport)
    const closedPromise = ctx.mcpServer.whenClosed()

    // Duplicate connect while already connected rejects with McpServerError
    const [, extraServerTransport] = InMemoryTransport.createLinkedPair()
    await expect(ctx.mcpServer.connect(extraServerTransport)).rejects.toMatchObject({
      name: 'McpServerError',
      code: 'MCP_SERVER_ALREADY_CONNECTED',
    })

    // Concurrent close() shares in-flight closingPromise and blocks connect() during close
    let resolveServerClose!: () => void
    const serverCloseGate = new Promise<void>((resolve) => { resolveServerClose = resolve })
    const originalClose = ctx.mcpServer.server.close.bind(ctx.mcpServer.server)
    vi.spyOn(ctx.mcpServer.server, 'close').mockImplementationOnce(async () => {
      await serverCloseGate
      await originalClose()
    })

    const closePromise1 = ctx.mcpServer.close()
    const closePromise2 = ctx.mcpServer.close()
    await expect(ctx.mcpServer.connect(extraServerTransport)).rejects.toBeInstanceOf(McpServerError)

    resolveServerClose()
    await Promise.all([closePromise1, closePromise2])
    await closedPromise
    expect(priorOnCloseCalled).toBe(true)
    await client.close()
  })

  it('prevents concurrent connect() races, waits for in-flight connect() in close(), and preserves active whenClosed() on rejected startStdio()', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    await ctx.plugin(nativeToolRegistry)
    const mcpScope = await ctx.plugin(McpServerService)
    activeCleanups.push(async () => { await mcpScope.dispose() })

    // Case 1: Concurrent connect(t2) & startStdio() while connect(t1) is suspended in transport.start()
    const [c1Transport, s1Transport] = InMemoryTransport.createLinkedPair()
    const [, s2Transport] = InMemoryTransport.createLinkedPair()
    let resolveS1Start!: () => void
    const s1StartGate = new Promise<void>((resolve) => { resolveS1Start = resolve })
    const origS1Start = s1Transport.start.bind(s1Transport)
    vi.spyOn(s1Transport, 'start').mockImplementationOnce(async () => {
      await s1StartGate
      await origS1Start()
    })

    const connect1 = ctx.mcpServer.connect(s1Transport)
    const closed1 = ctx.mcpServer.whenClosed()
    await expect(ctx.mcpServer.connect(s2Transport)).rejects.toMatchObject({
      name: 'McpServerError',
      code: 'MCP_SERVER_ALREADY_CONNECTED',
    })
    await expect(ctx.mcpServer.startStdio()).rejects.toMatchObject({
      name: 'McpServerError',
      code: 'MCP_SERVER_ALREADY_CONNECTED',
    })

    resolveS1Start()
    await connect1
    const client1 = new Client({ name: 'race-client', version: '1.0.0' })
    await client1.connect(c1Transport)
    const callRes = (await client1.callTool({
      name: 'run_harness_task',
      arguments: { task: 'fix tool-schedule cron' },
    })) as McpCallResponse
    expect(callRes.isError).toBe(false)
    // A rejected startStdio() while connected must not overwrite the active closedPromise
    await expect(ctx.mcpServer.startStdio()).rejects.toMatchObject({
      name: 'McpServerError',
      code: 'MCP_SERVER_ALREADY_CONNECTED',
    })
    await client1.close()
    await closed1

    // Case 2: close() invoked while a succeeding connect() is in-flight waits for connect(), closes it, and resolves whenClosed()
    const [, s3Transport] = InMemoryTransport.createLinkedPair()
    let resolveS3Start!: () => void
    const s3StartGate = new Promise<void>((resolve) => { resolveS3Start = resolve })
    const origS3Start = s3Transport.start.bind(s3Transport)
    vi.spyOn(s3Transport, 'start').mockImplementationOnce(async () => {
      await s3StartGate
      await origS3Start()
    })

    const connect3 = ctx.mcpServer.connect(s3Transport)
    const closed3 = ctx.mcpServer.whenClosed()
    const closeDuringConnect3 = ctx.mcpServer.close()
    await expect(ctx.mcpServer.connect(s2Transport)).rejects.toMatchObject({
      name: 'McpServerError',
      code: 'MCP_SERVER_ALREADY_CONNECTED',
    })
    resolveS3Start()
    await Promise.all([connect3, closeDuringConnect3, closed3])

    // Case 3: close() invoked while a failing connect() is in-flight absorbs the connect error and settles cleanly
    const [, s4Transport] = InMemoryTransport.createLinkedPair()
    let rejectS4Start!: (reason: Error) => void
    const s4StartGate = new Promise<void>((_resolve, reject) => { rejectS4Start = reject })
    vi.spyOn(s4Transport, 'start').mockImplementationOnce(async () => {
      await s4StartGate
    })

    const connect4 = ctx.mcpServer.connect(s4Transport)
    const closeDuringConnect4 = ctx.mcpServer.close()
    rejectS4Start(new Error('in-flight connect failure'))
    await expect(connect4).rejects.toThrow('in-flight connect failure')
    await expect(closeDuringConnect4).resolves.toBeUndefined()
    await expect(ctx.mcpServer.whenClosed()).resolves.toBeUndefined()
  })

  it('supports HMR re-mount cycle on the same Cordis context', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    await ctx.plugin(nativeToolRegistry)
    activeCleanups.push(async () => { await ctx.fiber.dispose() })

    const scope1 = await ctx.plugin(McpServerService, { name: 'hmr-server', version: '0.3.0-rc.4' })
    const [clientTransport1, serverTransport1] = InMemoryTransport.createLinkedPair()
    const client1 = new Client({ name: 'hmr-client-1', version: '1.0.0' })
    await ctx.mcpServer.connect(serverTransport1)
    await client1.connect(clientTransport1)
    const firstRes = (await client1.callTool({
      name: 'run_harness_task',
      arguments: { task: 'fix tool-schedule cron' },
    })) as McpCallResponse
    expect(firstRes.isError).toBe(false)
    await client1.close()
    await scope1.dispose()

    const scope2 = await ctx.plugin(McpServerService, { name: 'hmr-server-reloaded', version: '0.3.0-rc.4' })
    const [clientTransport2, serverTransport2] = InMemoryTransport.createLinkedPair()
    const client2 = new Client({ name: 'hmr-client-2', version: '1.0.0' })
    await ctx.mcpServer.connect(serverTransport2)
    await client2.connect(clientTransport2)
    const secondRes = (await client2.callTool({
      name: 'run_harness_task',
      arguments: { task: 'fix storage-sqlite migration' },
    })) as McpCallResponse
    expect(secondRes.isError).toBe(false)
    expect(secondRes.content[0]?.text).toContain('packages/storage')
    await client2.close()
    await scope2.dispose()
  })

  it('boots standalone stdio binary and exits 0 on stdin EOF', { timeout: 15_000 }, async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../..')
    const binPath = resolve(import.meta.dirname, '../src/bin.ts')
    const child = spawn(process.execPath, ['--import', 'tsx/esm', binPath], {
      cwd: repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    try {
      const stdoutLines: string[] = []
      let stdoutBuffer = ''
      let stderrOutput = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8')
        for (;;) {
          const newlineIndex = stdoutBuffer.indexOf('\n')
          if (newlineIndex < 0) break
          const line = stdoutBuffer.slice(0, newlineIndex).trim()
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1)
          if (line.length > 0) stdoutLines.push(line)
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderrOutput += chunk.toString('utf8')
      })

      const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
        child.once('exit', (code, signal) => {
          resolveExit({ code, signal })
        })
      })

      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'stdio-e2e-client', version: '1.0.0' },
        },
      })}\n`)
      await expect.poll(() => stdoutLines.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1)

      const initReply = JSON.parse(stdoutLines[0] ?? '{}') as {
        result?: { serverInfo?: { name?: string; version?: string } }
      }
      expect(initReply.result?.serverInfo).toEqual({ name: 'deepseek-harness', version: '0.3.0-rc.4' })

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`)
      await expect.poll(() => stdoutLines.length, { timeout: 10000 }).toBeGreaterThanOrEqual(2)

      const listReply = JSON.parse(stdoutLines[1] ?? '{}') as {
        result?: { tools?: Array<{ name: string }> }
      }
      expect(listReply.result?.tools?.map(t => t.name)).toContain('run_harness_task')

      child.stdin.end()
      const exitResult = await exitPromise
      expect(stderrOutput).toBe('')
      expect(exitResult).toEqual({ code: 0, signal: null })
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
  })

  it('exits with code 1 on fatal error in src/bin.ts without McpServerService.close() overwriting exitCode', { timeout: 15_000 }, async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../..')
    const binUrl = pathToFileURL(resolve(import.meta.dirname, '../src/bin.ts')).href
    const runnerScript = [
      'const attachTrigger = (event) => {',
      '  if (event !== "data") return',
      '  process.stdin.off("newListener", attachTrigger)',
      '  queueMicrotask(() => {',
      '    process.stdin.on("data", (chunk) => {',
      '      if (chunk.toString("utf8").includes("notifications/__trigger_fatal")) {',
      '        queueMicrotask(() => { throw new Error("fatal-bin-crash") })',
      '      }',
      '    })',
      '  })',
      '}',
      'process.stdin.on("newListener", attachTrigger)',
      `await import(${JSON.stringify(binUrl)})`,
    ].join('\n')

    const child = spawn(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', runnerScript], {
      cwd: repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    try {
      const stdoutLines: string[] = []
      let stdoutBuffer = ''
      let stderrOutput = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8')
        for (;;) {
          const newlineIndex = stdoutBuffer.indexOf('\n')
          if (newlineIndex < 0) break
          const line = stdoutBuffer.slice(0, newlineIndex).trim()
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1)
          if (line.length > 0) stdoutLines.push(line)
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderrOutput += chunk.toString('utf8')
      })

      const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
        child.once('exit', (code, signal) => {
          resolveExit({ code, signal })
        })
      })

      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'stdio-fatal-client', version: '1.0.0' },
        },
      })}\n`)
      await expect.poll(() => stdoutLines.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1)

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/__trigger_fatal' })}\n`)
      const exitResult = await exitPromise
      expect(exitResult).toEqual({ code: 1, signal: null })
      expect(stderrOutput).toContain('fatal-bin-crash')
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
  })
})
