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
  /** Optional list of repository-relative changed file paths for exact check targeting. */
  readonly changedFiles?: readonly string[] | undefined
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
  readonly changedFiles: string[]
  readonly detectedSubsystems: string[]
  readonly recommendedChecks: string[]
  readonly systemPrompt: string
  readonly actionablePrompt: string
  readonly directExecutionGuidelines: string
  readonly defineSubagentPayload: {
    readonly Name: string
    readonly Description: string
    readonly SystemPrompt: string
    readonly EnableWriteTools: boolean
    readonly EnableSubagentTools: boolean
    readonly EnableMCPTools: boolean
  }
  readonly invokeSubagentPayload: {
    readonly TypeName: string
    readonly Role: string
    readonly Model: 'inherit'
    readonly Prompt: string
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
  readonly pathPrefixes: readonly string[]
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
  {
    id: 'packages/mcp',
    pathPrefixes: ['packages/mcp/'],
    keywords: ['mcp', 'mcp-server', 'mcp-client', 'mcp-manager', 'mcp-resources', 'mcp-account', 'run_harness_task'],
    checkCommand: 'pnpm exec vitest run packages/mcp',
  },
  {
    id: 'packages/core',
    pathPrefixes: ['packages/core/'],
    keywords: ['agent-loop', 'toolsservice', 'toolruntime', 'tool-registry', 'ctx.tools', 'system-prompt', 'core/'],
    checkCommand: 'pnpm exec vitest run packages/core',
  },
  {
    id: 'packages/api',
    pathPrefixes: ['packages/api/'],
    keywords: ['gateway', 'remote-access', 'session-controller', 'api/'],
    checkCommand: 'pnpm exec vitest run packages/api',
  },
  {
    id: 'packages/boot',
    pathPrefixes: ['packages/boot/'],
    keywords: ['app-boot', 'plugin-manager', 'plugin-market', 'remote-config', 'boot/'],
    checkCommand: 'pnpm exec vitest run packages/boot',
  },
  {
    id: 'packages/llm',
    pathPrefixes: ['packages/llm/'],
    keywords: ['llm', 'pi-ai', 'deepseek-messages', 'streamchunk', 'toolcallid', 'llm/'],
    checkCommand: 'pnpm exec vitest run packages/llm',
  },
  {
    id: 'packages/session',
    pathPrefixes: ['packages/session/', 'packages/session-query/'],
    keywords: ['session', 'jsonl', 'sqlite', 'persistence', 'projection', 'tool-session-control', 'session-query'],
    checkCommand: 'pnpm exec vitest run packages/session',
  },
  {
    id: 'packages/compaction',
    pathPrefixes: ['packages/compaction/'],
    keywords: ['compaction', 'image-offload', 'pruner'],
    checkCommand: 'pnpm exec vitest run packages/compaction',
  },
  {
    id: 'packages/shell',
    pathPrefixes: ['packages/shell/'],
    keywords: ['shell', 'bash', 'pwsh', 'powershell'],
    checkCommand: 'pnpm exec vitest run packages/shell',
  },
  {
    id: 'packages/subprocess',
    pathPrefixes: ['packages/subprocess/'],
    keywords: ['subprocess', 'child_process', 'win32-process'],
    checkCommand: 'pnpm exec vitest run packages/subprocess',
  },
  {
    id: 'packages/terminal',
    pathPrefixes: ['packages/terminal/'],
    keywords: ['terminal', 'pty', 'terminal/'],
    checkCommand: 'pnpm exec vitest run packages/terminal',
  },
  {
    id: 'packages/ptc-runtime',
    pathPrefixes: ['packages/ptc-runtime/'],
    keywords: ['ptc', 'ptc-runtime', 'run_code'],
    checkCommand: 'pnpm exec vitest run packages/ptc-runtime',
  },
  {
    id: 'packages/sandbox',
    pathPrefixes: ['packages/sandbox/'],
    keywords: ['sandbox', 'sandbox-policy', 'sandbox-local'],
    checkCommand: 'pnpm exec vitest run packages/sandbox',
  },
  {
    id: 'packages/ssh',
    pathPrefixes: ['packages/ssh/'],
    keywords: ['ssh', 'fs-ssh', 'ssh-helper'],
    checkCommand: 'pnpm exec vitest run packages/ssh',
  },
  {
    id: 'packages/fs',
    pathPrefixes: ['packages/fs/'],
    keywords: ['fs-local', 'fs-patch', 'fs-sandbox', 'tool-fs', 'str-replace', 'fs/'],
    checkCommand: 'pnpm exec vitest run packages/fs',
  },
  {
    id: 'packages/lsp',
    pathPrefixes: ['packages/lsp/'],
    keywords: ['lsp', 'lsp-stdio', 'tool-lsp'],
    checkCommand: 'pnpm exec vitest run packages/lsp',
  },
  {
    id: 'packages/skill',
    pathPrefixes: ['packages/skill/'],
    keywords: ['skill-office', 'skill-badge', 'skill/'],
    checkCommand: 'pnpm exec vitest run packages/skill',
  },
  {
    id: 'packages/web',
    pathPrefixes: ['packages/web/'],
    keywords: ['web-fetch', 'web-search', 'tool-web', 'web/'],
    checkCommand: 'pnpm exec vitest run packages/web',
  },
  {
    id: 'packages/browser-use',
    pathPrefixes: ['packages/browser-use/'],
    keywords: ['browser-use', 'playwright-mcp', 'stagehand'],
    checkCommand: 'pnpm exec vitest run packages/browser-use',
  },
  {
    id: 'packages/computer-use',
    pathPrefixes: ['packages/computer-use/'],
    keywords: ['computer-use', 'cua-'],
    checkCommand: 'pnpm exec vitest run packages/computer-use',
  },
  {
    id: 'packages/connector',
    pathPrefixes: ['packages/connector/'],
    keywords: ['connector', 'connectors', 'linear', 'notion', 'upstream-skills', 'dingtalk', 'feishu', 'tencent-docs', 'tencent-meeting', 'wecom'],
    checkCommand: 'pnpm exec vitest run packages/connector',
  },
  {
    id: 'packages/document',
    pathPrefixes: ['packages/document/'],
    keywords: ['office', 'docx', 'xlsx', 'pptx', 'tool-document', 'document/'],
    checkCommand: 'pnpm exec vitest run packages/document',
  },
  {
    id: 'packages/workflow',
    pathPrefixes: ['packages/workflow/', 'packages/schedule/'],
    keywords: ['workflow', 'schedule', 'tool-schedule', 'tool-ralph'],
    checkCommand: 'pnpm exec vitest run packages/workflow packages/schedule',
  },
  {
    id: 'packages/client',
    pathPrefixes: ['packages/client/'],
    keywords: ['client', 'ui-', 'react', 'sidebar', 'composer', 'css', 'remote-connection', 'client/'],
    checkCommand: 'pnpm exec vitest run packages/client',
  },
  {
    id: 'packages/host',
    pathPrefixes: ['packages/host/'],
    keywords: ['webserver', 'directory-picker', 'plugin-inventory', 'authentication-', 'host/'],
    checkCommand: 'pnpm exec vitest run packages/host',
  },
  {
    id: 'packages/sdk',
    pathPrefixes: ['packages/sdk/'],
    keywords: ['sdk', 'json-rpc', 'sdk/'],
    checkCommand: 'pnpm exec vitest run packages/sdk',
  },
  {
    id: 'packages/subagent',
    pathPrefixes: ['packages/subagent/'],
    keywords: ['subagent', 'sub-agent', 'tool-subagent', 'subagent/'],
    checkCommand: 'pnpm exec vitest run packages/subagent',
  },
  {
    id: 'packages/experimental',
    pathPrefixes: ['packages/experimental/'],
    keywords: ['forge', 'liveshare', 'session-auto-resume', 'environment-', 'experimental/'],
    checkCommand: 'pnpm exec vitest run packages/experimental',
  },
  {
    id: 'vendor/im',
    pathPrefixes: ['vendor/im/'],
    keywords: ['im-core', 'im-adapter', 'im-markdown', 'lark', 'telegram', 'vendor/im'],
    checkCommand: 'pnpm exec vitest run vendor/im',
  },
  {
    id: 'apps',
    pathPrefixes: ['apps/'],
    keywords: ['apps/', 'desktop', 'cli', 'web-frontend'],
    checkCommand: 'pnpm run build:artifacts',
  },
  {
    id: 'python',
    pathPrefixes: ['python/'],
    keywords: ['python/', 'pytest'],
    checkCommand: 'pnpm run test:expected',
  },
  {
    id: 'native',
    pathPrefixes: ['native/'],
    keywords: ['native/', 'node-addon-system'],
    checkCommand: 'pnpm run build:native-system',
  },
  {
    id: 'scripts',
    pathPrefixes: ['scripts/'],
    keywords: ['script', 'scripts', 'gate', 'verify-', 'hygiene', 'doc-sync', 'constraints', 'scripts/'],
    checkCommand: 'pnpm run constraints',
  },
  {
    id: 'docs',
    pathPrefixes: ['docs/'],
    keywords: ['doc', 'docs', 'readme', 'markdown', 'tài liệu', 'docs/'],
    checkCommand: 'pnpm run test:docs',
  },
]

const CATEGORY_MATCHERS: ReadonlyArray<{ readonly category: TaskCategory; readonly keywords: readonly string[] }> = [
  {
    category: 'bugfix',
    keywords: ['bug', 'bugfix', 'fix', 'fixed', 'fixing', 'error', 'fail', 'failing', 'failure', 'crash', 'issue', 'broken', 'regression', 'lỗi', 'sửa', 'hỏng', 'khắc phục', 'vá', 'sửa lỗi', 'bị lỗi'],
  },
  {
    category: 'testing',
    keywords: ['test', 'tests', 'testing', 'spec', 'vitest', 'coverage', 'assert', 'kiểm thử', 'unit test', 'e2e', 'check', 'checks', 'verify', 'audit', 'inspect', 'review', 'kiểm tra', 'xác thực', 'soát', 'đánh giá', 'thẩm định'],
  },
  {
    category: 'refactor',
    keywords: ['refactor', 'refactoring', 'clean', 'cleanup', 'optimize', 'optimizing', 'tối ưu', 'tái cấu trúc', 'simplify', 'simplification', 'dọn dẹp', 'restructure', 'cải tiến', 'update', 'upgrade', 'sync', 'migrate', 'migration', 'cập nhật', 'đồng bộ'],
  },
  {
    category: 'research',
    keywords: ['explain', 'search', 'find', 'why', 'how', 'investigate', 'tìm hiểu', 'giải thích', 'nghiên cứu', 'khảo sát', 'tra cứu', 'thắc mắc', 'tại sao', 'như thế nào', 'hướng dẫn'],
  },
]

const EXPLICIT_SUBAGENT_PHRASES: readonly string[] = [
  'use subagent',
  'spawn subagent',
  'invoke subagent',
  'delegate to subagent',
  'background agent',
  'run in background',
  'dùng subagent',
  'chạy subagent',
  'gọi subagent',
  'tạo subagent',
  'agent phụ',
  'tạo agent phụ',
  'chạy nền',
  'chạy agent riêng',
]

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function matchesKeyword(text: string, keyword: string): boolean {
  const escaped = escapeRegExp(keyword)
  const isPrefixToken = keyword.endsWith('-') || keyword.endsWith('/')
  const pattern = isPrefixToken
    ? `(?<![\\p{L}\\p{N}_])${escaped}`
    : `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
  return new RegExp(pattern, 'u').test(text)
}

function normalizePath(filePath: string): string {
  return filePath.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
}

function matchesPathPrefix(normalizedFileLower: string, prefix: string): boolean {
  const bare = prefix.slice(0, -1)
  return normalizedFileLower.startsWith(prefix) || normalizedFileLower === bare
}

function detectCategory(normalizedTask: string): TaskCategory {
  for (const matcher of CATEGORY_MATCHERS) {
    if (matcher.keywords.some(keyword => matchesKeyword(normalizedTask, keyword))) {
      return matcher.category
    }
  }
  return 'feature'
}

function resolveExecutionMode(normalizedTask: string, mode: AnalyzeOptions['mode']): ExecutionMode {
  if (mode === 'subagent') return 'subagent'
  if (mode === 'direct') return 'direct'
  return EXPLICIT_SUBAGENT_PHRASES.some(phrase => matchesKeyword(normalizedTask, phrase)) ? 'subagent' : 'direct'
}

function collectCrossCuttingChecks(normalizedFilesLower: readonly string[]): string[] {
  const checks: string[] = []
  const touchesManifest = normalizedFilesLower.some(file =>
    file === 'package.json' || file.endsWith('/package.json'),
  )
  if (touchesManifest) {
    checks.push('pnpm run constraints')
  }
  const touchesDocs = normalizedFilesLower.some(file =>
    file === 'agents.md'
    || file.startsWith('docs/')
    || file.endsWith('/readme.md')
    || file.endsWith('/readme.zh.md'),
  )
  if (touchesDocs) {
    checks.push('pnpm run test:docs')
  }
  return checks
}

/**
 * Analyze a task string and synthesize an execution plan, subsystem scope, and optional SubAgent specification.
 * @param task - User task or prompt text to classify.
 * @param options - Optional mode, scope, and changed file path overrides.
 * @returns Synthesized execution plan and subagent configuration.
 */
export function analyzeTaskAndSynthesizeSubagent(
  task: string,
  options: AnalyzeOptions = {},
): SubagentPlan {
  const normalizedTask = task.toLowerCase()
  const normalizedScope = (options.scope ?? '').toLowerCase()
  const normalizedSearchText = normalizedScope.length > 0
    ? `${normalizedTask} ${normalizedScope}`
    : normalizedTask
  const changedFiles = (options.changedFiles ?? [])
    .map(normalizePath)
    .filter(file => file.length > 0)
  const changedFilesLower = changedFiles.map(file => file.toLowerCase())

  const category = detectCategory(normalizedTask)
  const profile = CATEGORY_PROFILES[category]
  const executionMode = resolveExecutionMode(normalizedTask, options.mode)

  const matchedRules = SUBSYSTEM_RULES.filter((rule) => {
    const keywordHit = rule.keywords.some(keyword => matchesKeyword(normalizedSearchText, keyword))
    const pathHit = changedFilesLower.some(file =>
      rule.pathPrefixes.some(prefix => matchesPathPrefix(file, prefix)))
    const scopePathHit = normalizedScope.length > 0
      && rule.pathPrefixes.some(prefix => matchesPathPrefix(normalizePath(normalizedScope), prefix))
    return keywordHit || pathHit || scopePathHit
  })

  const detectedSubsystems = matchedRules.length > 0
    ? matchedRules.map(rule => rule.id)
    : ['workspace-general']
  const recommendedChecks = [
    ...new Set([
      ...matchedRules.map(rule => rule.checkCommand),
      ...collectCrossCuttingChecks(changedFilesLower),
    ]),
  ]
  if (recommendedChecks.length === 0 && category !== 'research') {
    recommendedChecks.push('pnpm run typecheck')
  }

  const checkSummary = recommendedChecks.length > 0 ? recommendedChecks.join(', ') : 'read-only inspection'
  const baseSystemGuidelines = `1. Architectural Discipline: Respect Cordis service architecture. Services default-export their class; function plugins named-export (name, inject, Config, apply).
2. Type Safety & Contracts: Maintain strict TypeScript typings (strict: true, noImplicitAny, no assertions to unknown, no nested ternaries) and concise JSDoc (@param/@returns).
3. Invariant Integrity: Preserve capability seams (Service Definition / Provider / Consumer) and explicit ctx.effect() / ctx.on() disposers.
4. Targeted Verification: Run focused checks (${checkSummary}) matching the changed files.
5. Concise Reporting: Provide clickable file links (file://) and clear summaries.`

  const systemPrompt = `You are a standardized DeepSeek Harness Engineer.\n${baseSystemGuidelines}\n\nCategory Focus (${profile.categoryName}):\n${profile.specializedGuidelines}`
  const verificationLine = recommendedChecks.length > 0
    ? recommendedChecks.join('; ')
    : 'N/A (read-only research)'
  const actionablePrompt = `Execute the following task strictly following DeepSeek Harness engineering standards:
Task Description: "${task}"
Detected Subsystems: ${detectedSubsystems.join(', ')}
Recommended Verification: ${verificationLine}`
  const directExecutionGuidelines = `${baseSystemGuidelines}\n\n### Category Focus (${profile.categoryName}):\n${profile.specializedGuidelines}`

  return {
    category,
    categoryName: profile.categoryName,
    executionMode,
    subagentName: profile.subagentName,
    role: profile.role,
    description: profile.description,
    enableWriteTools: profile.enableWriteTools,
    changedFiles,
    detectedSubsystems,
    recommendedChecks,
    systemPrompt,
    actionablePrompt,
    directExecutionGuidelines,
    defineSubagentPayload: {
      Name: profile.subagentName,
      Description: profile.description,
      SystemPrompt: systemPrompt,
      EnableWriteTools: profile.enableWriteTools,
      EnableSubagentTools: false,
      EnableMCPTools: true,
    },
    invokeSubagentPayload: {
      TypeName: profile.subagentName,
      Role: profile.role,
      Model: 'inherit',
      Prompt: actionablePrompt,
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
  const changedFilesLine = plan.changedFiles.length > 0
    ? `\n- **Changed Files**: ${plan.changedFiles.map(file => `\`${file}\``).join(', ')}`
    : ''

  if (plan.executionMode === 'subagent') {
    const writePermissionText = plan.enableWriteTools
      ? 'Enabled (`EnableWriteTools: true`)'
      : 'Read-only (`EnableWriteTools: false`)'
    return `# 🚀 DeepSeek Harness — Task Analysis & SubAgent Orchestration

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: 🤖 **SubAgent Delegation (Explicitly Requested)**
- **Assigned Persona**: \`${plan.subagentName}\` (${plan.role})
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}${changedFilesLine}
- **Recommended Checks**: ${checksLine}
- **Write Permissions**: ${writePermissionText}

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
2. Call \`invoke_subagent\` with the synthesized invocation parameters.
3. Supervise & summarize the deliverable upon completion.
`
  }

  return `# 🚀 DeepSeek Harness — Task Analysis & SubAgent Orchestration

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: ⚡ **Direct Execution (Multi-Session Optimized)** — Zero subagent overhead.
- **Assigned Persona**: \`${plan.subagentName}\` (${plan.role})
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}${changedFilesLine}
- **Recommended Checks**: ${checksLine}

## 🛠️ 2. DIRECT IN-SESSION EXECUTION DIRECTIVE
${plan.directExecutionGuidelines}

## ⚡ 3. EXECUTION INSTRUCTIONS FOR CURRENT AGENT
- **Default Path (Fast & Concurrency-Safe)**: Execute immediately in this session using workspace tools (\`read_file\`, \`edit_file\`, \`write_file\`, \`run_command\`). **DO NOT** call \`define_subagent\` or \`invoke_subagent\` unless explicitly requested by the user.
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
      changedFiles: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of repository-relative changed file paths for exact subsystem and verification check selection.',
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
        changedFiles: args.changedFiles,
      })
      return Promise.resolve(formatMcpAnalysisResponse(trimmed, plan))
    },
  })
}
