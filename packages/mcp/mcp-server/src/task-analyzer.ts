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

/** Specification payload compatible with `define_subagent`. */
export interface SubagentDefinitionSpec {
  /** Unique subagent type identifier. */
  readonly Name: string
  /** Summary describing when and how to invoke the subagent. */
  readonly Description: string
  /** Role and policy instructions injected into the subagent system prompt. */
  readonly SystemPrompt: string
  /** Whether file creation, editing, and shell tools are enabled. */
  readonly EnableWriteTools: boolean
  /** Whether the subagent may spawn nested subagents. */
  readonly EnableSubagentTools: boolean
  /** Whether MCP tools are exposed to the subagent. */
  readonly EnableMCPTools: boolean
}

/** Specification payload compatible with `invoke_subagent`. */
export interface SubagentInvocationSpec {
  /** Registered subagent type name to invoke. */
  readonly TypeName: string
  /** Short job-title role differentiating sibling subagents. */
  readonly Role: string
  /** Model inheritance strategy. */
  readonly Model: 'inherit'
  /** Concrete task prompt for the subagent execution context. */
  readonly Prompt: string
}

/** Independent adversarial Verifier subagent specification pair. */
export interface VerifierSubagentPlan {
  /** Verifier type identifier. */
  readonly subagentName: string
  /** Verifier role label. */
  readonly role: string
  /** Summary of the verifier's adversarial audit duty. */
  readonly description: string
  /** Verifier runs read-only without mutating Worker files. */
  readonly enableWriteTools: boolean
  /** Payload for registering the verifier via `define_subagent`. */
  readonly defineSubagentPayload: SubagentDefinitionSpec
  /** Payload for invoking the verifier via `invoke_subagent`. */
  readonly invokeSubagentPayload: SubagentInvocationSpec
}

/** Synthesized execution plan, Smart Routing decision, and Worker/Verifier specifications for a task. */
export interface SubagentPlan {
  /** Engineering discipline classified from the prompt. */
  readonly category: TaskCategory
  /** Human-readable discipline label. */
  readonly categoryName: string
  /** Selected Smart Routing execution mode (`direct` or `subagent`). */
  readonly executionMode: ExecutionMode
  /** Explanation of why Smart Routing chose `executionMode`. */
  readonly routingReason: string
  /** Primary Worker subagent identifier. */
  readonly subagentName: string
  /** Primary Worker job-title role. */
  readonly role: string
  /** Primary Worker role summary. */
  readonly description: string
  /** Whether the Worker subagent requires write/command tools. */
  readonly enableWriteTools: boolean
  /** Normalized repository-relative changed file paths. */
  readonly changedFiles: string[]
  /** Matched repository subsystems or `workspace-general`. */
  readonly detectedSubsystems: string[]
  /** Targeted Vitest, typecheck, or repository check commands. */
  readonly recommendedChecks: string[]
  /** System prompt synthesized for the Worker subagent. */
  readonly systemPrompt: string
  /** Actionable task prompt synthesized for the Worker subagent. */
  readonly actionablePrompt: string
  /** Engineering and OSS-First guidelines for direct in-session execution. */
  readonly directExecutionGuidelines: string
  /** Zero-Bloat Orchestration and 5-minute Sub-Agent Watchdog directives for coordinator workflows. */
  readonly orchestrationGuidelines: string
  /** Worker payload for `define_subagent`. */
  readonly defineSubagentPayload: SubagentDefinitionSpec
  /** Worker payload for `invoke_subagent`. */
  readonly invokeSubagentPayload: SubagentInvocationSpec
  /** Independent adversarial Verifier subagent specifications. */
  readonly verifier: VerifierSubagentPlan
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
    pathPrefixes: ['packages/session/'],
    keywords: ['session', 'jsonl', 'sqlite', 'persistence', 'projection', 'tool-session-control', 'session-data', 'session-data-persisted'],
    checkCommand: 'pnpm exec vitest run packages/session',
  },
  {
    id: 'packages/session-query',
    pathPrefixes: ['packages/session-query/'],
    keywords: ['session-query', 'packages/session-query', 'session-query/'],
    checkCommand: 'pnpm exec vitest run packages/session-query',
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
    keywords: ['fs-local', 'fs-patch', 'fs-sandbox', 'fs-exec-host', 'tool-fs', 'str-replace', 'fs/'],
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
    keywords: ['skill-office', 'skill-filesystem', 'tool-skill', 'tool-workspace-dependencies', 'packages/skill', 'skill/'],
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
    keywords: ['browser-use', 'packages/browser-use', 'browser-use/'],
    checkCommand: 'pnpm exec vitest run packages/browser-use',
  },
  {
    id: 'packages/computer-use',
    pathPrefixes: ['packages/computer-use/'],
    keywords: ['computer-use', 'cua-', 'cua-macos', 'cua-windows', 'cua-mcp', 'cua-animations', 'app-cast'],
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
    id: 'packages/schedule',
    pathPrefixes: ['packages/schedule/'],
    keywords: ['schedule', 'tool-schedule', 'packages/schedule', 'schedule/'],
    checkCommand: 'pnpm exec vitest run packages/schedule',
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
    keywords: ['webserver', 'directory-picker', 'plugin-inventory', 'authentication-', 'device-hub', 'host/'],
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
    id: 'packages/team',
    pathPrefixes: ['packages/team/'],
    keywords: ['agent-team', 'tool-agent-team', 'packages/team', 'team/'],
    checkCommand: 'pnpm exec vitest run packages/team',
  },
  {
    id: 'packages/goal',
    pathPrefixes: ['packages/goal/'],
    keywords: ['command-goal', 'tool-goal', 'goal-round-driver', 'packages/goal', 'goal/'],
    checkCommand: 'pnpm exec vitest run packages/goal',
  },
  {
    id: 'packages/plan',
    pathPrefixes: ['packages/plan/'],
    keywords: ['plan-mode', 'packages/plan', 'plan/'],
    checkCommand: 'pnpm exec vitest run packages/plan',
  },
  {
    id: 'packages/todo',
    pathPrefixes: ['packages/todo/'],
    keywords: ['tool-todo', 'todo_write', 'packages/todo', 'todo/'],
    checkCommand: 'pnpm exec vitest run packages/todo',
  },
  {
    id: 'packages/guard',
    pathPrefixes: ['packages/guard/'],
    keywords: ['packages/guard', 'guard/'],
    checkCommand: 'pnpm exec vitest run packages/guard',
  },
  {
    id: 'packages/preset',
    pathPrefixes: ['packages/preset/'],
    keywords: ['agent-preset', 'packages/preset', 'preset/'],
    checkCommand: 'pnpm exec vitest run packages/preset',
  },
  {
    id: 'packages/bundle',
    pathPrefixes: ['packages/bundle/'],
    keywords: ['official-bundles', 'sdk-preset', 'packages/bundle', 'bundle/'],
    checkCommand: 'pnpm exec vitest run packages/bundle',
  },
  {
    id: 'packages/extensions',
    pathPrefixes: ['packages/extensions/'],
    keywords: ['packages/extensions', 'extensions/'],
    checkCommand: 'pnpm exec vitest run packages/extensions',
  },
  {
    id: 'packages/workspace',
    pathPrefixes: ['packages/workspace/'],
    keywords: ['packages/workspace', 'workspace/'],
    checkCommand: 'pnpm exec vitest run packages/workspace',
  },
  {
    id: 'packages/settings',
    pathPrefixes: ['packages/settings/'],
    keywords: ['packages/settings', 'settings/'],
    checkCommand: 'pnpm exec vitest run packages/settings',
  },
  {
    id: 'packages/credentials',
    pathPrefixes: ['packages/credentials/'],
    keywords: ['packages/credentials', 'credentials/'],
    checkCommand: 'pnpm exec vitest run packages/credentials',
  },
  {
    id: 'packages/account',
    pathPrefixes: ['packages/account/'],
    keywords: ['deepseek-chat-import', 'packages/account', 'account/'],
    checkCommand: 'pnpm exec vitest run packages/account',
  },
  {
    id: 'packages/acp',
    pathPrefixes: ['packages/acp/'],
    keywords: ['packages/acp', 'acp/'],
    checkCommand: 'pnpm exec vitest run packages/acp',
  },
  {
    id: 'packages/interaction',
    pathPrefixes: ['packages/interaction/'],
    keywords: ['packages/interaction', 'interaction/'],
    checkCommand: 'pnpm exec vitest run packages/interaction',
  },
  {
    id: 'packages/feedback',
    pathPrefixes: ['packages/feedback/'],
    keywords: ['packages/feedback', 'feedback/'],
    checkCommand: 'pnpm exec vitest run packages/feedback',
  },
  {
    id: 'packages/util',
    pathPrefixes: ['packages/util/'],
    keywords: ['dsh-brand', 'packages/util', 'util/'],
    checkCommand: 'pnpm exec vitest run packages/util',
  },
  {
    id: 'packages/experimental',
    pathPrefixes: ['packages/experimental/'],
    keywords: [
      'forge',
      'liveshare',
      'session-auto-resume',
      'exec-host',
      'exec-host-',
      'client-ui-exec-host',
      'slot-inspector',
      'client-ui-slot-inspector',
      'skill-badge',
      'browser-use-playwright-mcp',
      'browser-use-chrome-devtools-mcp',
      'browser-use-runtime',
      'browser-use-stagehand-native',
      'tool-terminal',
      'terminal-panel',
      'subagent-oar',
      'tool-subagent-oar',
      'tool-session-query',
      'experimental/',
    ],
    checkCommand: 'pnpm exec vitest run packages/experimental',
  },
  {
    id: 'packages/deliverables',
    pathPrefixes: ['packages/deliverables/'],
    keywords: ['deliverables', 'deliverable-file-references', 'tool-present', 'workspace-changes', 'packages/deliverables', 'deliverables/'],
    checkCommand: 'pnpm exec vitest run packages/deliverables',
  },
  {
    id: 'packages/context',
    pathPrefixes: ['packages/context/'],
    keywords: ['agent-instructions', 'file-reference', 'harness-dev-context', 'latest-reminder', 'progress-updates', 'session-reference', 'time-context', 'tmux-context', 'working-directory-context', 'packages/context', 'context/'],
    checkCommand: 'pnpm exec vitest run packages/context',
  },
  {
    id: 'packages/storage',
    pathPrefixes: ['packages/storage/'],
    keywords: ['storage-domain', 'storage-json', 'storage-sqlite', 'packages/storage', 'storage/'],
    checkCommand: 'pnpm exec vitest run packages/storage',
  },
  {
    id: 'packages/identity',
    pathPrefixes: ['packages/identity/'],
    keywords: ['anonymous-user-id', 'packages/identity', 'identity/'],
    checkCommand: 'pnpm exec vitest run packages/identity',
  },
  {
    id: 'packages/jobs',
    pathPrefixes: ['packages/jobs/'],
    keywords: ['jobs-local', 'tool-jobs', 'packages/jobs', 'jobs/'],
    checkCommand: 'pnpm exec vitest run packages/jobs',
  },
  {
    id: 'packages/spill',
    pathPrefixes: ['packages/spill/'],
    keywords: ['spill-local', 'spill-policy', 'packages/spill', 'spill/'],
    checkCommand: 'pnpm exec vitest run packages/spill',
  },
  {
    id: 'packages/attachment',
    pathPrefixes: ['packages/attachment/'],
    keywords: ['attachment-local', 'packages/attachment', 'attachment/'],
    checkCommand: 'pnpm exec vitest run packages/attachment',
  },
  {
    id: 'packages/typert',
    pathPrefixes: ['packages/typert/'],
    keywords: ['typert', 'packages/typert', 'typert/'],
    checkCommand: 'pnpm exec vitest run packages/typert',
  },
  {
    id: 'packages/telemetry',
    pathPrefixes: ['packages/telemetry/'],
    keywords: ['telemetry', 'otel', 'host-environment', 'packages/telemetry', 'telemetry/'],
    checkCommand: 'pnpm exec vitest run packages/telemetry',
  },
  {
    id: 'packages/shared-texture',
    pathPrefixes: ['packages/shared-texture/'],
    keywords: ['shared-texture', 'frame-forwarding', 'packages/shared-texture', 'shared-texture/'],
    checkCommand: 'pnpm exec vitest run packages/shared-texture',
  },
  {
    id: 'packages/test-support',
    pathPrefixes: ['packages/test-support/'],
    keywords: ['test-support', 'agent-loop-testkit', 'llm-mock-server', 'llm-replay', 'loader-smoke', 'remote-mock', 'session-snapshot', 'tool-testkit', 'packages/test-support', 'test-support/'],
    checkCommand: 'pnpm exec vitest run packages/test-support',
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
  'teamwork',
  'dùng subagent',
  'chạy subagent',
  'gọi subagent',
  'tạo subagent',
  'agent phụ',
  'tạo agent phụ',
  'chạy nền',
  'chạy agent riêng',
]

const SMART_SUBAGENT_TRIGGERS: readonly string[] = [
  'multi-stage',
  'multi-step',
  'multi-phase',
  'multi-file',
  'multiple files',
  'multiple packages',
  'cross-package',
  'across packages',
  'repo-wide',
  'repository-wide',
  'large-scale',
  'bulk',
  'batch',
  'generate dataset',
  'seed data',
  'synthetic data',
  'đa chặng',
  'nhiều chặng',
  'nhiều bước',
  'tác vụ lớn',
  'task lớn',
  'quy mô lớn',
  'diện rộng',
  'toàn repo',
  'liên package',
  'nhiều file',
  'hàng loạt',
  'sinh dữ liệu',
]

const VERIFIER_SUBAGENT_NAME = 'dsh_independent_verifier'
const VERIFIER_SUBAGENT_ROLE = 'Independent Adversarial Verifier'
const VERIFIER_SUBAGENT_DESCRIPTION = 'Read-only independent verifier that audits Worker diffs, file-ownership isolation, OSS-First compliance, invariants, and verification outputs from a fresh context'

/**
 * Server-level Smart Routing, Zero-Bloat Orchestration, Sub-Agent Watchdog, and OSS-First
 * instructions advertised during MCP initialization when `enableTaskAnalyzer` is enabled.
 */
export const MCP_SERVER_INSTRUCTIONS = `# DeepSeek Harness MCP Server Instructions

## 1. Direct In-Session Execution (1–2 Files)
- For localized edits, simple bugfixes, targeted tests, or single-module queries touching **1–2 files**, execute **directly in-session** using workspace tools (\`read_file\`, \`edit_file\`, \`write_file\`, \`run_command\`).
- Follow DeepSeek Harness engineering discipline: Cordis service architecture, strict TypeScript (\`strict: true\`, \`noImplicitAny\`, no \`as unknown\`, no nested ternaries), capability seams, explicit \`ctx.effect()\` / \`ctx.on()\` disposers, and targeted Vitest checks.

## 2. Sub-Agent Smart Routing (Large / Multi-Stage / Bulk / \`/goal\` Tasks)
- Delegate via \`define_subagent\` / \`invoke_subagent\` when work spans **3+ files** or **2+ subsystems**, involves **multi-stage workflows**, performs **bulk/batch generation**, runs **\`/goal\`**, or is explicitly requested (\`"dùng subagent"\`, \`"chạy nền"\`, \`"spawn subagent"\`, \`"/teamwork"\`).
- **Disjoint File-Ownership Workers**: Partition targets into non-overlapping \`ownedFiles\` slices so parallel Workers never edit the same file.
- **Independent Adversarial Verifier**: Pair Workers with \`dsh_independent_verifier\` (\`EnableWriteTools: false\`, fresh context) to audit diffs, ownership isolation, OSS-First reuse, invariants, and test outputs before final reporting.

## 3. Zero-Bloat Orchestration
- **Zero-Data-In-Main**: Main Agent must never call \`read_file\` or \`edit_file\` directly on large data files (\`> 100\` lines such as JSON, datasets, or staging files); delegate sample inspection and post-Verifier fixes to dedicated Worker/Fixer Sub-Agents.
- **Shared Brief File**: When dispatching \`>= 2\` Sub-Agents with shared rules, write common instructions once to a scratch brief file (\`_brief.md\`) and keep each \`invoke_subagent\` \`Prompt\` to \`3–5\` lines referencing brief, input, and output paths.
- **Summary-Only Report**: Write detailed audit error lists to \`_audit_report.md\` in scratch; return at most \`<= 5\` summary lines to Main Agent (\`STATUS: DONE\`, PASS/FAIL verdict, error count, \`_audit_report.md\` path) so a Fixer Sub-Agent reads and patches it.
- **Prefer \`run_workflow\` & Early Session Rotation**: Prefer \`run_workflow\` for batch multi-file/multi-stage tasks; limit chained autonomous sessions to \`1–2\` heavy stages or rotate near \`~150\` steps / \`~50%\` context window by committing/pushing cleanly and calling \`ConversationService/CreateConversation\` (UTF-8 Python) with the same \`projectId\`.

## 4. Watchdog & Clean Shutdown
- **5-Minute Watchdog**: Set \`schedule(DurationSeconds=300, TimerCondition='any')\` whenever launching parallel Sub-Agents.
- **Active Ping & Recovery**: After 5 minutes without complete reports, call \`manage_subagents(Action='list')\`, inspect expected disk outputs, and call \`send_message\` to verify liveness; take over completed outputs immediately or replace Sub-Agents stalled \`> 10\` minutes.
- **\`STATUS: DONE\` Contract**: Every Sub-Agent must finish with a final message containing \`STATUS: DONE\`, modified file paths, and check results (never exit silently).
- **Clean Shutdown**: Before reporting completion to the user, Main Agent must call \`manage_subagents(Action='kill_all')\` (excluding \`browser\` when tab state is needed).

## 5. OSS-First Rule & \`run_harness_task\` Usage
- Prefer standard, actively maintained open-source libraries/frameworks or Node.js built-ins over hand-rolling custom parsers, validators, state machines, protocols, or utilities.
- Call \`run_harness_task\` with \`{ "task": "...", "scope": "...", "changedFiles": [...], "mode": "auto" | "direct" | "subagent" }\` to obtain Smart Routing, subsystem detection, targeted checks, and Worker/Verifier + Zero-Bloat/Watchdog orchestration plans.`

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function matchesKeyword(text: string, keyword: string): boolean {
  const escaped = escapeRegExp(keyword)
  const isPrefixToken = keyword.endsWith('-') || keyword.endsWith('/')
  let pattern: string
  if (isPrefixToken) {
    pattern = `(?<![\\p{L}\\p{N}_-])${escaped}`
  } else {
    pattern = `(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`
  }
  return new RegExp(pattern, 'u').test(text)
}

function hasSlashCommand(text: string, command: string): boolean {
  const escaped = escapeRegExp(command)
  return new RegExp(`(?:^|[\\s"'\`(])${escaped}(?![\\p{L}\\p{N}_/-])`, 'u').test(text)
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

interface RoutingDecision {
  readonly executionMode: ExecutionMode
  readonly routingReason: string
}

function resolveExecutionDecision(
  normalizedTask: string,
  mode: AnalyzeOptions['mode'],
  changedFileCount: number,
  matchedRuleCount: number,
): RoutingDecision {
  if (mode === 'subagent') {
    return { executionMode: 'subagent', routingReason: 'Explicit mode override (mode: "subagent")' }
  }
  if (mode === 'direct') {
    return { executionMode: 'direct', routingReason: 'Explicit mode override (mode: "direct")' }
  }
  if (
    hasSlashCommand(normalizedTask, '/teamwork')
    || EXPLICIT_SUBAGENT_PHRASES.some(phrase => matchesKeyword(normalizedTask, phrase))
  ) {
    return {
      executionMode: 'subagent',
      routingReason: 'Explicit subagent or /teamwork delegation requested in task prompt',
    }
  }
  if (hasSlashCommand(normalizedTask, '/goal')) {
    return {
      executionMode: 'subagent',
      routingReason: 'Smart Routing: /goal autonomous execution routed to disjoint-ownership Worker(s) + Independent Verifier',
    }
  }
  if (SMART_SUBAGENT_TRIGGERS.some(phrase => matchesKeyword(normalizedTask, phrase))) {
    return {
      executionMode: 'subagent',
      routingReason: 'Smart Routing: multi-stage, large-scale, or bulk generation task routed to disjoint-ownership Worker(s) + Independent Verifier',
    }
  }
  if (changedFileCount >= 3) {
    return {
      executionMode: 'subagent',
      routingReason: 'Smart Routing: 3+ changed files routed to disjoint-file-ownership Worker(s) + Independent Verifier',
    }
  }
  if (changedFileCount === 0 && matchedRuleCount >= 2) {
    return {
      executionMode: 'subagent',
      routingReason: 'Smart Routing: cross-subsystem scope spanning 2+ package groups routed to Worker(s) + Independent Verifier',
    }
  }
  return {
    executionMode: 'direct',
    routingReason: 'Smart Routing: localized 1–2 file scope executed directly in-session with zero subagent overhead',
  }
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
 * Analyze a task string and synthesize a Smart Routing plan, subsystem scope, and Worker/Verifier specifications.
 * @param task - User task or prompt text to classify.
 * @param options - Optional mode, scope, and changed file path overrides.
 * @returns Synthesized execution plan with Worker and Independent Verifier specifications.
 */
export function analyzeTaskAndSynthesizeSubagent(
  task: string,
  options: AnalyzeOptions = {},
): SubagentPlan {
  const normalizedTask = task.toLowerCase()
  const normalizedScope = (options.scope ?? '').toLowerCase()
  let normalizedSearchText = normalizedTask
  if (normalizedScope.length > 0) {
    normalizedSearchText = `${normalizedTask} ${normalizedScope}`
  }
  const changedFiles = (options.changedFiles ?? [])
    .map(normalizePath)
    .filter(file => file.length > 0)
  const changedFilesLower = changedFiles.map(file => file.toLowerCase())

  const category = detectCategory(normalizedTask)
  const profile = CATEGORY_PROFILES[category]

  const matchedRules = SUBSYSTEM_RULES.filter((rule) => {
    const keywordHit = rule.keywords.some(keyword => matchesKeyword(normalizedSearchText, keyword))
    const pathHit = changedFilesLower.some(file =>
      rule.pathPrefixes.some(prefix => matchesPathPrefix(file, prefix)))
    const scopePathHit = normalizedScope.length > 0
      && rule.pathPrefixes.some(prefix => matchesPathPrefix(normalizePath(normalizedScope), prefix))
    return keywordHit || pathHit || scopePathHit
  })

  const { executionMode, routingReason } = resolveExecutionDecision(
    normalizedTask,
    options.mode,
    changedFiles.length,
    matchedRules.length,
  )

  let detectedSubsystems = ['workspace-general']
  if (matchedRules.length > 0) {
    detectedSubsystems = matchedRules.map(rule => rule.id)
  }
  const recommendedChecks = [
    ...new Set([
      ...matchedRules.map(rule => rule.checkCommand),
      ...collectCrossCuttingChecks(changedFilesLower),
    ]),
  ]
  if (recommendedChecks.length === 0 && category !== 'research') {
    recommendedChecks.push('pnpm run typecheck')
  }

  let checkSummary = 'read-only inspection'
  if (recommendedChecks.length > 0) {
    checkSummary = recommendedChecks.join(', ')
  }
  const baseSystemGuidelines = `1. Architectural Discipline: Respect Cordis service architecture. Services default-export their class; function plugins named-export (name, inject, Config, apply).
2. OSS-First (No Reinventing): Prefer standard, actively maintained open-source libraries/frameworks or Node built-ins over hand-rolling custom parsers, validators, state machines, or utilities (per AGENTS.md dependency policy).
3. Type Safety & Contracts: Maintain strict TypeScript typings (strict: true, noImplicitAny, no assertions to unknown, no nested ternaries) and concise JSDoc (@param/@returns).
4. Invariant Integrity: Preserve capability seams (Service Definition / Provider / Consumer) and explicit ctx.effect() / ctx.on() disposers.
5. Targeted Verification: Run focused checks (${checkSummary}) matching the changed files.
6. Concise Reporting: Provide clickable file links (file://) and clear summaries.`

  const workerIsolationRule = `Disjoint File-Ownership Isolation:
- Edit ONLY the explicit ownedFiles / paths assigned to your worker slice.
- Never modify files assigned to sibling workers or outside your slice; escalate cross-slice interface needs to the coordinator.

Zero-Bloat & Watchdog Reporting Contract:
- Shared Brief: Read any coordinator-referenced scratch brief (_brief.md) before starting; keep outputs scoped to your assigned files without duplicating large instructions.
- STATUS: DONE Contract: Never exit silently; conclude your final message with STATUS: DONE, modified file paths, and check results, and answer coordinator send_message liveness pings promptly.`

  const systemPrompt = `You are a standardized DeepSeek Harness Worker Engineer.\n${baseSystemGuidelines}\n\nCategory Focus (${profile.categoryName}):\n${profile.specializedGuidelines}\n\n${workerIsolationRule}`
  let verificationLine = 'N/A (read-only research)'
  if (recommendedChecks.length > 0) {
    verificationLine = recommendedChecks.join('; ')
  }
  let ownedScopeHint = '<assign disjoint ownedFiles list for this worker>'
  if (changedFiles.length > 0) {
    ownedScopeHint = changedFiles.join(', ')
  }
  const actionablePrompt = `Read shared brief (if provided: <scratch/_brief.md>) and execute "${task}" following DeepSeek Harness & OSS-First standards.
Owned Files Scope (Edit Only These): ${ownedScopeHint}
Detected Subsystems: ${detectedSubsystems.join(', ')} | Verification: ${verificationLine}
Deliverable: End your final message with STATUS: DONE, modified file paths, and check results (never exit silently).`
  const directExecutionGuidelines = `${baseSystemGuidelines}\n\n### Category Focus (${profile.categoryName}):\n${profile.specializedGuidelines}`

  const orchestrationGuidelines = `1. Zero-Data-In-Main: Never call read_file or edit_file directly on large data files (> 100 lines such as JSON, datasets, or staging files); delegate sample inspection and post-Verifier fixes to dedicated Worker or Fixer Sub-Agents.
2. Shared Brief File: When dispatching >= 2 Sub-Agents with shared rules, write common instructions once to a scratch brief file (_brief.md) and keep each invoke_subagent Prompt to 3–5 lines referencing brief, input, and output paths.
3. Summary-Only Report: Write detailed audit error lists to _audit_report.md in scratch; require <= 5 summary lines to Main Agent (STATUS: DONE, PASS/FAIL verdict, error count, _audit_report.md path) so a Fixer Sub-Agent reads and patches failures.
4. Prefer run_workflow & Early Session Rotation: Prefer run_workflow for batch multi-file/multi-stage tasks; cap chained autonomous sessions at 1–2 heavy stages or rotate near ~150 steps / ~50% context window by committing/pushing cleanly and calling ConversationService/CreateConversation (UTF-8 Python) with the same projectId.
5. 5-Minute Watchdog & Active Ping: Immediately set schedule(DurationSeconds=300, TimerCondition='any') when launching parallel Sub-Agents. After 5 minutes without complete reports, call manage_subagents(Action='list'), check expected disk outputs, and send_message to ping liveness; take over finished outputs immediately or replace Sub-Agents stalled > 10 minutes.
6. STATUS: DONE & Clean Shutdown: Require every Sub-Agent to end with STATUS: DONE, modified file paths, and check results (never exit silently), and call manage_subagents(Action='kill_all') (excluding browser when tab state is needed) before reporting completion.`

  const verifierSystemPrompt = `You are the Independent Adversarial Verifier for DeepSeek Harness.
1. Independent Context: Audit Worker deliverables skeptically without authoring bias; never modify Worker implementation files (EnableWriteTools: false; read-only audit).
2. File-Ownership Audit: Confirm edits remained strictly inside each Worker's disjoint ownedFiles slice with no unintended cross-file regressions.
3. OSS-First Audit: Flag any hand-rolled parser, validator, protocol, or utility that should reuse a standard open-source package or existing repo helper.
4. Contract & Edge-Case Audit: Check Cordis ctx.effect()/ctx.on() ownership, capability seams, strict TypeScript rules, error paths, and boundary cases.
5. Evidence Gate: Verify real execution outcomes for ${verificationLine}.
6. Summary-Only Report & STATUS: DONE: Write detailed audit error lists with exact file:// line references to scratch _audit_report.md (or return a separate detailed findings block if host blocks scratch writes), and reply to Main Agent in <= 5 lines with STATUS: DONE, PASS/FAIL verdict, error count, and _audit_report.md path so a Fixer Sub-Agent can patch failures.`

  const verifierPrompt = `Independently verify "${task}" (read shared brief <scratch/_brief.md> if present) without editing Worker files.
Expected Worker Scope: ${ownedScopeHint} | Subsystems: ${detectedSubsystems.join(', ')}
Required Verification Evidence: ${verificationLine}
Deliverable: Write detailed findings to <scratch/_audit_report.md> (or separate findings block) and reply in <= 5 lines: STATUS: DONE, PASS/FAIL verdict, error count, and _audit_report.md path.`

  const verifier: VerifierSubagentPlan = {
    subagentName: VERIFIER_SUBAGENT_NAME,
    role: VERIFIER_SUBAGENT_ROLE,
    description: VERIFIER_SUBAGENT_DESCRIPTION,
    enableWriteTools: false,
    defineSubagentPayload: {
      Name: VERIFIER_SUBAGENT_NAME,
      Description: VERIFIER_SUBAGENT_DESCRIPTION,
      SystemPrompt: verifierSystemPrompt,
      EnableWriteTools: false,
      EnableSubagentTools: false,
      EnableMCPTools: true,
    },
    invokeSubagentPayload: {
      TypeName: VERIFIER_SUBAGENT_NAME,
      Role: VERIFIER_SUBAGENT_ROLE,
      Model: 'inherit',
      Prompt: verifierPrompt,
    },
  }

  return {
    category,
    categoryName: profile.categoryName,
    executionMode,
    routingReason,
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
    orchestrationGuidelines,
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
    verifier,
  }
}

/**
 * Format a {@link SubagentPlan} into a concise Markdown directive for MCP tool output.
 * In `direct` mode, omits subagent JSON payloads to conserve context tokens; in `subagent` mode,
 * emits both disjoint-ownership Worker and Independent Verifier specifications.
 * @param task - Original task description.
 * @param plan - Synthesized execution plan from {@link analyzeTaskAndSynthesizeSubagent}.
 * @returns Formatted Markdown guidance for the calling agent.
 */
export function formatMcpAnalysisResponse(task: string, plan: SubagentPlan): string {
  let checksLine = 'Read-only inspection (no build/test required)'
  if (plan.recommendedChecks.length > 0) {
    checksLine = plan.recommendedChecks.map(cmd => `\`${cmd}\``).join(', ')
  }
  let changedFilesLine = ''
  if (plan.changedFiles.length > 0) {
    changedFilesLine = `\n- **Changed Files**: ${plan.changedFiles.map(file => `\`${file}\``).join(', ')}`
  }

  if (plan.executionMode === 'subagent') {
    const writePermissionText = plan.enableWriteTools
      ? 'Enabled (`EnableWriteTools: true`)'
      : 'Read-only (`EnableWriteTools: false`)'
    return `# 🚀 DeepSeek Harness — Smart Routing & SubAgent Orchestration

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: 🤖 **SubAgent Orchestration (Smart Routing)** — ${plan.routingReason}
- **Assigned Worker Persona**: \`${plan.subagentName}\` (${plan.role})
- **Independent Verifier**: \`${plan.verifier.subagentName}\` (${plan.verifier.role}, \`EnableWriteTools: false\`)
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}${changedFilesLine}
- **Recommended Checks**: ${checksLine}
- **Worker Write Permissions**: ${writePermissionText}

## 🛠️ 2. Engineering & OSS-First Standards
${plan.directExecutionGuidelines}

## 🤖 3. Worker SubAgent Specification (Disjoint File Ownership)

### Worker Definition Parameters (\`define_subagent\`):
\`\`\`json
${JSON.stringify(plan.defineSubagentPayload, null, 2)}
\`\`\`

### Worker Invocation Parameters (\`invoke_subagent\`):
\`\`\`json
${JSON.stringify(plan.invokeSubagentPayload, null, 2)}
\`\`\`

## 🔍 4. Independent Adversarial Verifier Specification

### Verifier Definition Parameters (\`define_subagent\`):
\`\`\`json
${JSON.stringify(plan.verifier.defineSubagentPayload, null, 2)}
\`\`\`

### Verifier Invocation Parameters (\`invoke_subagent\`):
\`\`\`json
${JSON.stringify(plan.verifier.invokeSubagentPayload, null, 2)}
\`\`\`

## ⚡ 5. ORCHESTRATION ACTIONS FOR COORDINATOR (ZERO-BLOAT & WATCHDOG)
1. Partition target files into disjoint \`ownedFiles\` slices so parallel Workers never edit the same file.
2. Call \`define_subagent\` + \`invoke_subagent\` for each Worker with its isolated \`Owned Files Scope\` and OSS-First + verification requirements, and arm the 5-minute Watchdog immediately.
3. Run ${checksLine}, then invoke \`${plan.verifier.subagentName}\` (\`EnableWriteTools: false\`) in a fresh context to adversarially audit Worker diffs, invariants, and test outputs before final reporting.

### Zero-Bloat Orchestration & Sub-Agent Watchdog Directives
${plan.orchestrationGuidelines}
`
  }

  return `# 🚀 DeepSeek Harness — Smart Routing & Direct Execution

## 📋 1. Task Assessment
- **Input Task**: "${task}"
- **Discipline**: ${plan.categoryName} (\`${plan.category}\`)
- **Execution Mode**: ⚡ **Direct Execution (Smart Routing)** — ${plan.routingReason}
- **Assigned Persona**: \`${plan.subagentName}\` (${plan.role})
- **Detected Subsystems**: ${plan.detectedSubsystems.map(s => `\`${s}\``).join(', ')}${changedFilesLine}
- **Recommended Checks**: ${checksLine}

## 🛠️ 2. DIRECT IN-SESSION EXECUTION DIRECTIVE (INCL. OSS-FIRST)
${plan.directExecutionGuidelines}

## ⚡ 3. EXECUTION & SMART ROUTING ESCALATION RULES
- **Small / Localized Path (1–2 files)**: Execute immediately in this session using workspace tools (\`read_file\`, \`edit_file\`, \`write_file\`, \`run_command\`). Prefer maintained OSS libraries/frameworks over hand-rolling.
- **Auto-Escalation to SubAgents**: If scope expands to **3+ files**, **cross-subsystem edits**, **large data files (> 100 lines)**, **multi-stage workflows**, **bulk data generation**, or **\`/goal\`**, call \`run_harness_task\` with \`mode: "subagent"\` and orchestrate disjoint-file-ownership Workers + \`dsh_independent_verifier\`.
`
}

/**
 * Create the `run_harness_task` Harness tool definition for registration on `ctx.tools`.
 * @returns Stateless, concurrency-safe {@link ToolDefinition} for architectural task analysis and Smart Routing.
 */
export function createRunHarnessTaskTool(): ToolDefinition {
  return defineTool({
    name: 'run_harness_task',
    host: 'independent',
    description: '[DEEPSEEK HARNESS ENGINE] Smart-routing task analyzer and architecture advisor for DeepSeek Harness. Routes small 1-2 file tasks to Direct Execution and large, multi-stage, bulk-generation, or /goal tasks to disjoint-file-ownership Sub-Agent Workers + an Independent Verifier, emitting Zero-Bloat Orchestration, 5-minute Watchdog, OSS-First, and verification directives.',
    parameters: {
      task: {
        type: 'string',
        required: true,
        description: 'The task or prompt to analyze and execute.',
      },
      mode: {
        type: 'string',
        enum: ['direct', 'subagent', 'auto'],
        description: 'Optional execution mode. Defaults to auto (Smart Routing: direct for 1-2 file tasks; disjoint-ownership subagent Workers + independent Verifier for large, multi-stage, bulk, or /goal tasks).',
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
