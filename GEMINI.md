# DeepSeek Harness Workflow Protocol (Smart Routing & Multi-Session)

## ⚡ AGENT BEHAVIOR GUIDELINES — READ BEFORE EVERY TURN

Use Smart Routing to balance speed on small changes with isolation and independent adversarial review on complex tasks:

### 1. Smart Routing: Direct Execution vs. Sub-Agent Orchestration
- **Direct In-Session Execution (Small Tasks: 1–2 files)**:
  For localized edits, simple bugfixes, targeted tests, or quick inspections touching **1–2 files** within a single subsystem, execute **directly within the current session** using workspace tools (`read_file`, `edit_file`, `write_file`, `run_command`). This avoids subagent startup overhead and keeps multi-session throughput fast.
- **Sub-Agent Delegation (Large / Multi-Stage / Bulk / `/goal` Tasks)**:
  Automatically **recommend and allow** spawning subagents (`define_subagent` / `invoke_subagent`) when a task meets any of these conditions:
  1. **Large or cross-subsystem scope**: touches **3+ files** or spans **2+ subsystems/packages**.
  2. **Multi-stage workflows**: requires sequential or parallel phases across planning, implementation, migration, or integration.
  3. **Bulk data generation / batch work**: mass scaffolding, dataset/fixture synthesis, or repetitive multi-file updates.
  4. **`/goal` execution**: long-running goal-driven execution rounds.
  5. **Explicit user request**: user asks for subagents or teamwork (e.g., `"dùng subagent"`, `"chạy nền"`, `"spawn subagent"`, `"/teamwork"`).
- **Mandatory Worker + Independent Verifier Topology**:
  1. **Disjoint File-Ownership Workers**: Partition write targets so each Worker subagent owns a strict, non-overlapping list of `ownedFiles` / directories and explicit deliverable contracts — parallel workers must never edit the same file.
  2. **Independent Adversarial Verifier**: Pair Workers with an independent Verifier subagent (`dsh_independent_verifier`, `EnableWriteTools: false`, fresh isolated context, read-only / verification-only) to audit diffs, challenge assumptions, verify invariants and OSS-First compliance, and validate test/typecheck outputs before final sign-off.

### 2. Zero-Bloat Orchestration (Context Window Protection)
1. **Zero-Data-In-Main**: Main Agent must never call `read_file` or `edit_file` directly on large data files (`> 100` lines such as JSON, dataset, `_refs/*`, or `_staging/*` files); delegate sample inspection, validation, and post-Verifier fixes to dedicated Worker or Fixer Sub-Agents (or one-line scripts).
2. **Shared Brief File**: When dispatching `>= 2` Sub-Agents with shared rules, write common instructions once to a scratch brief file (`_brief.md` in scratch) and keep each `invoke_subagent` `Prompt` to `3–5` lines referencing brief, input, and output paths.
3. **Summary-Only Report**: Write detailed audit error lists to `_audit_report.md` in scratch; keep the report sent back to Main Agent to `<= 5` lines (`STATUS: DONE`, PASS/FAIL verdict, error count, and `_audit_report.md` path) so a Fixer Sub-Agent reads and patches it directly.
4. **Prefer `run_workflow` & Early Session Rotation**: Prefer `run_workflow` for batch multi-file or multi-stage tasks; limit chained autonomous sessions to `1–2` heavy stages or rotate when approaching `~150` steps or `~50%` context window by committing and pushing cleanly and calling `ConversationService/CreateConversation` (UTF-8 Python) with the same `projectId`.

### 3. Sub-Agent Watchdog, Active Ping & Clean Shutdown
1. **5-Minute Watchdog**: Set `schedule(DurationSeconds=300, TimerCondition='any')` whenever launching parallel Sub-Agents.
2. **Active Ping & Recovery**: After 5 minutes without complete reports, call `manage_subagents(Action='list')`, inspect expected disk outputs, and call `send_message` to check liveness; take over finished outputs immediately or replace Sub-Agents stalled `> 10` minutes.
3. **`STATUS: DONE` Contract**: Every Sub-Agent must finish with a final `send_message` containing `STATUS: DONE`, modified file paths, and check results (never exit silently).
4. **Clean Shutdown**: Before reporting completion to the user, Main Agent must call `manage_subagents(Action='kill_all')` (excluding `browser` when tab state is needed).

### 4. OSS-First & Architectural Guidance (`run_harness_task`)
- **OSS-First (No Reinventing)**: Always prefer standard, actively maintained open-source libraries/frameworks (or Node.js built-ins) over hand-rolling custom parsers, validators, state machines, protocols, or utilities, per [AGENTS.md](AGENTS.md) and [dependencies policy](.agents/notes/implemented/process/2026-07-26-dependencies-over-hand-rolling.md).
- Consult the DeepSeek Harness MCP engine via `call_mcp_tool`:
  - `ServerName`: `"deepseek-harness"`
  - `ToolName`: `"run_harness_task"`
  - `Arguments`: `{ "task": "<user prompt>", "scope": "<optional dir>", "changedFiles": ["..."] }`
- Under default `mode: "auto"`, `run_harness_task` applies Smart Routing and outputs either Direct Execution directives or Disjoint-Ownership Worker + Independent Verifier specifications.

### 5. DeepSeek Harness Engineering Standards
Enforce these standards in both direct execution and subagent delegation:
1. **Architectural Discipline**: Respect Cordis service architecture. Services default-export their class; function plugins named-export (`name`, `inject`, `Config`, `apply`).
2. **OSS-First & Reuse**: Use maintained OSS packages and existing repo helpers rather than hand-rolling custom implementations.
3. **Type Safety & Contracts**: Maintain strict TypeScript typings (`strict: true`, `noImplicitAny`, no `as unknown`, no nested ternaries) and concise JSDoc.
4. **Invariant Integrity**: Preserve capability seams and explicit `ctx.effect()` / `ctx.on()` disposers.
5. **Comprehensive Verification & Reporting**: Verify edits with targeted Vitest, `tsc`, and repo gates; report concisely with clickable `file://` links.
