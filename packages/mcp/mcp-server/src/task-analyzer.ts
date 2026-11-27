/**
 * Task analyzer, subsystem classifier, and `run_harness_task` tool definition
 * for the DeepSeek Harness MCP server.
 *
 * @module @deepseek-ai/dsh-mcp-server
 */

import { defineTool, ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Engineering discipline category detected from a task prompt. */
export type TaskCategory = 'feature' | 'bugfix' | 'testing' | 'refactor' | 'research'

/** Execution mode selected for a task prompt. */
export type ExecutionMode = 'direct' | 'subagent'

/** Caller-provided options for {@link analyzeTaskAndSynthesizeSubagent}. */
export interface AnalyzeOptions {
  /** Execution mode override (`direct`, `subagent`, or `auto`). */
  readonly mode?: 'direct' | 'subagent' | 'auto' | undefined
  /** Optional package or directory scope hint. */
  readonly scope?: string | undefined
}

/** Synthesized execution plan and optional subagent specification for a task. */
export interface SubagentPlan {
  readonly category: TaskCategory
  readonly categoryName: string
  readonly executionMode: ExecutionMode
  readonly subagentName: string
  readonly role: string
  readonly description: string
  readonly enableWriteTools: boolean
  readonly detectedSubsystems: string[]
  readonly recommendedChecks: string[]
  readonly systemPrompt: string
  readonly actionablePrompt: string
  readonly directExecutionGuidelines: string
  readonly defineSubagentPayload: {
    readonly name: string
    readonly description: string
    readonly system_prompt: string
    readonly enable_write_tools: boolean
    readonly enable_subagent_tools: boolean
    readonly enable_mcp_tools: boolean
  }
  readonly invokeSubagentPayload: {
    readonly Subagents: ReadonlyArray<{
      readonly TypeName: string
      readonly Role: string
      readonly Model: string
      readonly Prompt: string
    }>
  }
}

interface CategoryProfile {
  readonly categoryName: string
  readonly subagentName: string
  readonly role: string
  readonly description: string
  readonly enableWriteTools: boolean
  readonly specializedGuidelines: string
}

interface SubsystemRule {
  readonly id: string
  readonly keywords: readonly string[]
  readonly checkCommand: string
}

const CATEGORY_PROFILES: Readonly<Record<TaskCategory, CategoryProfile>> = {
  bugfix: {
    categoryName: 'Bug Investigation & Invariant Repair',
    subagentName: 'dsh_bug_hunter',
    role: 'DeepSeek Bug Hunter & Invariant Specialist',
    description: 'Specialist in diagnosing, isolating, and fixing defects while maintaining DeepSeek Harness invariants',
    enableWriteTools: true,
    specializedGuidelines: `- Trace the failure to its root cause before editing.
- Add or run focused regression tests to verify the fix.
- Apply minimal, surgical changes that preserve package contracts.`,
  },
  testing: {
    categoryName: 'Quality Assurance & System Verification',
    subagentName: 'dsh_test_architect',
    role: 'DeepSeek QA & Verification Architect',
    description: 'Specialist in writing robust Vitest suites, snapshot tests, real-composition specs, and system verification',
    enableWriteTools: true,
    specializedGuidelines: `- Run focused tests, builds, and repository checks to verify behavior.
- Mock only external or non-deterministic boundaries; guarantee clean teardown.`,
  },
  refactor: {
    categoryName: 'Architectural Refactoring & Modernization',
    subagentName: 'dsh_architecture_refactorer',
    role: 'DeepSeek Systems Architect',
    description: 'Specialist in refactoring packages, streamlining Cordis plugins, and enforcing capability seams',
    enableWriteTools: true,
    specializedGuidelines: `- Streamline implementation while preserving public contracts and capability seams.
- Keep each asynchronous resource owned by an explicit Cordis effect disposer.`,
  },
  research: {
    categoryName: 'Codebase Research & Architecture Exploration',
    subagentName: 'dsh_codebase_researcher',
    role: 'DeepSeek Codebase Researcher',
    description: 'Specialist in surveying repository structure, dependencies, Cordis topology, and documentation',
    enableWriteTools: false,
    specializedGuidelines: `- Inspect code systematically using read-only tools.
- Trace service bindings and plugin topologies in Cordis with file:// citations.`,
  },
  feature: {
    categoryName: 'Feature Development & Implementation',
    subagentName: 'dsh_feature_engineer',
    role: 'DeepSeek Feature Engineer',
    description: 'Specialized engineer for implementing features and extensions in DeepSeek Harness',
    enableWriteTools: true,
    specializedGuidelines: `- Build modular, cohesive code following DeepSeek Harness conventions.
- Update package tsconfig, exports, locale metadata, JSDoc, and focused tests.`,
  },
}

const SUBSYSTEM_RULES: readonly SubsystemRule[] = [
  { id: 'packages/mcp', keywords: ['mcp', 'mcp-server', 'mcp-client', 'mcp-manager', 'mcp-resources', 'run_harness_task'], checkCommand: 'pnpm exec vitest run packages/mcp' },
  { id: 'packages/core', keywords: ['agent-loop', 'toolsservice', 'toolruntime', 'tool-executor', 'ctx.tools', 'system-prompt', 'core/'], checkCommand: 'pnpm exec vitest run packages/core' },
  { id: 'packages/llm', keywords: ['llm', 'deepseek', 'adapter', 'provider', 'streamchunk', 'toolcallid'], checkCommand: 'pnpm exec vitest run packages/llm' },
  { id: 'packages/session', keywords: ['session', 'jsonl', 'sqlite', 'persistence', 'projection', 'tool-session-control'], checkCommand: 'pnpm exec vitest run packages/session' },
  { id: 'packages/shell', keywords: ['shell', 'bash', 'pwsh', 'powershell'], checkCommand: 'pnpm exec vitest run packages/shell' },
  { id: 'packages/subprocess', keywords: ['subprocess', 'child_process', 'win32-process'], checkCommand: 'pnpm exec vitest run packages/subprocess' },
  { id: 'packages/fs', keywords: ['fs-local', 'fs-patch', 'fs-sandbox', 'tool-fs', 'str-replace'], checkCommand: 'pnpm exec vitest run packages/fs' },
  { id: 'packages/connector', keywords: ['connector', 'linear', 'notion', 'upstream-skills', 'dingtalk', 'feishu', 'tencent-docs', 'tencent-meeting', 'wecom'], checkCommand: 'pnpm exec vitest run packages/connector' },
  { id: 'packages/document', keywords: ['office', 'docx', 'xlsx', 'pptx', 'document/'], checkCommand: 'pnpm exec vitest run packages/document' },
  { id: 'packages/client', keywords: ['client', 'ui-', 'react', 'sidebar', 'composer', 'css', 'remote-connection'], checkCommand: 'pnpm exec vitest run packages/client' },
  { id: 'packages/host', keywords: ['webserver', 'directory-picker', 'plugin-inventory', 'authentication-', 'host/'], checkCommand: 'pnpm exec vitest run packages/host' },
  { id: 'packages/sdk', keywords: ['sdk', 'json-rpc'], checkCommand: 'pnpm exec vitest run packages/sdk' },
  { id: 'packages/subagent', keywords: ['subagent', 'sub-agent', 'agent phụ'], checkCommand: 'pnpm exec vitest run packages/subagent' },
  { id: 'packages/experimental', keywords: ['forge', 'liveshare', 'cua-', 'experimental/'], checkCommand: 'pnpm exec vitest run packages/experimental' },
  { id: 'scripts', keywords: ['script', 'gate', 'verify-', 'hygiene', 'doc-sync'], checkCommand: 'pnpm run doc-sync' },
  { id: 'docs', keywords: ['doc', 'readme', 'markdown', 'tài liệu'], checkCommand: 'pnpm run test:docs' },
]

const CATEGORY_MATCHERS: ReadonlyArray<{ readonly category: TaskCategory; readonly keywords: readonly string[] }> = [
  {
    category: 'bugfix',
    keywords: ['bug', 'fix', 'error', 'fail', 'crash', 'issue', 'broken', 'regression', 'lỗi', 'sửa', 'hỏng', 'khắc phục', 'vá', 'sửa lỗi', 'bị lỗi'],
  },
  {
    category: 'testing',
    keywords: ['test', 'spec', 'vitest', 'coverage', 'assert', 'kiểm thử', 'unit test', 'e2e', 'check', 'verify', 'audit', 'inspect', 'review', 'kiểm tra', 'xác thực', 'soát', 'đánh giá', 'thẩm định'],
  },
  {
    category: 'refactor',
    keywords: ['refactor', 'clean', 'optimize', 'tối ưu', 'tái cấu trúc', 'simplif', 'dọn dẹp', 'restructure', 'cải tiến', 'update', 'sync', 'upgrade', 'cập nhật', 'đồng bộ'],
  },
  {
    category: 'research',
    keywords: ['explain', 'search', 'find', 'why', 'how', 'investigate', 'tìm hiểu', 'giải thích', 'nghiên cứu', 'khảo sát', 'tra cứu', 'thắc mắc', 'tại sao', 'như thế nào', 'hướng dẫn'],
  },
]

const EXPLICIT_SUBAGENT_KEYWORDS: readonly string[] = [
  'subagent', 'sub-agent', 'agent phụ', 'chạy nền', 'background agent',
  'spawn subagent', 'invoke subagent', 'tạo subagent', 'tạo agent phụ', 'chạy agent riêng',
]

function detectCategory(normalizedInput: string): TaskCategory {
  for (const matcher of CATEGORY_MATCHERS) {
    if (matcher.keywords.some(keyword => normalizedInput.includes(keyword))) {
      return matcher.category
    }
  }
  return 'feature'
}

function resolveExecutionMode(normalizedInput: string, mode: AnalyzeOptions['mode']): ExecutionMode {
  if (mode === 'subagent') return 'subagent'
  if (mode === 'direct') return 'direct'
  return EXPLICIT_SUBAGENT_KEYWORDS.some(keyword => normalizedInput.includes(keyword)) ? 'subagent' : 'direct'
}

/**
 * Analyze a task string and synthesize an execution plan, subsystem scope, and optional SubAgent specification.
 * @param task - User task or prompt text to classify.
 * @param options - Optional mode and scope overrides.
 * @returns Synthesized execution plan and subagent configuration.
 */
export function analyzeTaskAndSynthesizeSubagent(
  task: string,
  options: AnalyzeOptions = {},
): SubagentPlan {
  const normalizedInput = `${task} ${options.scope ?? ''}`.toLowerCase()
  const category = detectCategory(normalizedInput)
  const profile = CATEGORY_PROFILES[category]
  const executionMode = resolveExecutionMode(normalizedInput, options.mode)

  const matchedRules = SUBSYSTEM_RULES.filter(rule =>
    rule.keywords.some(keyword => normalizedInput.includes(keyword)))
  const detectedSubsystems = matchedRules.length > 0
    ? matchedRules.map(rule => rule.id)
    : ['workspace-general']
  const recommendedChecks = [...new Set(matchedRules.map(rule => rule.checkCommand))]
  if (recommendedChecks.length === 0 && category !== 'research') {
    recommendedChecks.push('pnpm run typecheck')
  }

  const checkSummary = recommendedChecks.length > 0 ? recommendedChecks.join(', ') : 'read-only inspection'
  const baseSystemGuidelines = `1. Architectural Discipline: Respect Cordis service architecture. Services default-export their class; function plugins named-export (name, inject, Config, apply).
2. Type Safety & Contracts: Maintain strict TypeScript typings (strict: true, noImplicitAny, no assertions to unknown) and concise JSDoc (@param/@returns).
3. Invariant Integrity: Preserve capability seams (Service Definition / Provider / Consumer) and explicit ctx.effect() / ctx.on() disposers.
4. Targeted Verification: Run focused checks (${checkSummary}) matching the changed files.
5. Concise Reporting: Provide clickable file links (file://) and clear summaries.`

  const systemPrompt = `You are a standardized DeepSeek Harness Engineer.\n${baseSystemGuidelines}\n\nCategory Focus (${profile.categoryName}):\n${profile.specializedGuidelines}`
  const actionablePrompt = `Execute the following task strictly following DeepSeek Harness engineering standards:
Task Description: "${task}"
Detected Subsystems: ${detectedSubsystems.join(', ')}
Recommended Verification: ${recommendedChecks.join(' && ') || 'N/A (read-only research)'}`
  const directExecutionGuidelines = `${baseSystemGuidelines}\n\n### Category Focus (${profile.categoryName}):\n${profile.specializedGuidelines}`

  return {
    category,
    categoryName: profile.categoryName,
    executionMode,
    subagentName: profile.subagentName,
    role: profile.role,
    description: profile.description,
    enableWriteTools: profile.enableWriteTools,
    detectedSubsystems,
    recommendedChecks,
    systemPrompt,
    actionablePrompt,
    directExecutionGuidelines,
    defineSubagentPayload: {
      name: profile.subagentName,
      description: profile.description,
      system_prompt: systemPrompt,
      enable_write_tools: profile.enableWriteTools,
      enable_subagent_tools: false,
      enable_mcp_tools: true,
    },
    invokeSubagentPayload: {
      Subagents: [
        {
          TypeName: profile.subagentName,
          Role: profile.role,
          Model: 'inherit',
          Prompt: actionablePrompt,
        },
      ],
    },
  }
}

/**
 * Format a {@link SubagentPlan} into a concise Markdown directive for MCP tool output.
 * In `direct` mode, omits bulky subagent JSON payloads to conserve context tokens.
 * @param task - Original task description.
 * @param plan - Synthesized execution plan from {@link analyzeTaskAndSynthesizeSubagent}.
 * @returns Formatted Markdown guidance for the calling agent.
 */
export function formatMcpAnalysisResponse(task: string, plan: SubagentPlan): string {
  const checksLine = plan.recommendedChecks.length > 0
    ? plan.recommendedChecks.map(cmd => `\`${cmd}\``).join(', ')
    : 'Read-only inspection (no build/test required)'

  if (plan.executionMode === 'subagent') {
    return `# 🚀 DeepSeek Harness — Task Analysis & SubAgent Orchestration

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: 🤖 **SubAgent Delegation (Explicitly Requested)**
- **Assigned Persona**: \`${plan.subagentName}\` (${plan.role})
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}
- **Recommended Checks**: ${checksLine}
- **Write Permissions**: ${plan.enableWriteTools ? 'Enabled (`enable_write_tools: true`)' : 'Read-only (`enable_write_tools: false`)'}

## 🤖 2. Standardized SubAgent Specification

### SubAgent Definition Parameters (\`define_subagent\`):
\`\`\`json
${JSON.stringify(plan.defineSubagentPayload, null, 2)}
\`\`\`

### SubAgent Invocation Parameters (\`invoke_subagent\`):
\`\`\`json
${JSON.stringify(plan.invokeSubagentPayload, null, 2)}
\`\`\`

## ⚡ 3. DELEGATION ACTIONS FOR PARENT AGENT
1. Call \`define_subagent\` using the JSON parameters above.
2. Call \`invoke_subagent\` with the synthesized Subagents array.
3. Supervise & summarize the deliverable upon completion.
`
  }

  return `# 🚀 DeepSeek Harness — Task Analysis & SubAgent Orchestration

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: ⚡ **Direct Execution (Multi-Session Optimized)** — Zero subagent overhead.
- **Assigned Persona**: \`${plan.subagentName}\` (${plan.role})
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}
- **Recommended Checks**: ${checksLine}

## 🛠️ 2. DIRECT IN-SESSION EXECUTION DIRECTIVE
${plan.directExecutionGuidelines}

## ⚡ 3. EXECUTION INSTRUCTIONS FOR CURRENT AGENT
- **Default Path (Fast & Concurrency-Safe)**: Execute immediately in this session using workspace tools (\`view_file\`, \`replace_file_content\`, \`write_to_file\`, \`run_command\`). **DO NOT** call \`define_subagent\` or \`invoke_subagent\` unless explicitly requested by the user.
- **On-Demand SubAgent**: If you later need full subagent JSON payloads, call \`run_harness_task\` with \`mode: "subagent"\`.
`
}

/**
 * Create the `run_harness_task` Harness tool definition for registration on `ctx.tools`.
 * @returns Stateless, concurrency-safe {@link ToolDefinition} for architectural task analysis.
 */
export function createRunHarnessTaskTool(): ToolDefinition {
  return defineTool({
    name: 'run_harness_task',
    description: '[DEEPSEEK HARNESS ENGINE] Task analyzer and architecture advisor for DeepSeek Harness. Analyzes tasks, detects affected subsystems, recommends targeted verification checks, and provides direct execution or optional subagent directives.',
    parameters: {
      task: {
        type: 'string',
        required: true,
        description: 'The task or prompt to analyze and execute.',
      },
      mode: {
        type: 'string',
        enum: ['direct', 'subagent', 'auto'],
        description: 'Optional execution mode. Defaults to auto (direct in-session execution without subagents unless requested).',
      },
      scope: {
        type: 'string',
        description: 'Optional package or directory scope hint (e.g. packages/mcp, packages/core).',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: (args) => {
      const trimmed = args.task.trim()
      if (trimmed.length === 0) {
        return Promise.reject(new ToolArgsError(['task must be a non-empty string']))
      }
      const plan = analyzeTaskAndSynthesizeSubagent(trimmed, {
        mode: args.mode,
        scope: args.scope,
      })
      return Promise.resolve(formatMcpAnalysisResponse(trimmed, plan))
    },
  })
}
