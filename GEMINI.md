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
  2. **Independent Adversarial Verifier**: Pair Workers with an independent Verifier subagent (`dsh_independent_verifier`, fresh isolated context, read-only / verification-only) to audit diffs, challenge assumptions, verify invariants and OSS-First compliance, and validate test/typecheck outputs before final sign-off.

### 2. OSS-First & Architectural Guidance (`run_harness_task`)
- **OSS-First (No Reinventing)**: Always prefer standard, actively maintained open-source libraries/frameworks (or Node.js built-ins) over hand-rolling custom parsers, validators, state machines, protocols, or utilities, per [AGENTS.md](AGENTS.md) and [dependencies policy](.agents/notes/implemented/process/2026-07-26-dependencies-over-hand-rolling.md).
- Consult the DeepSeek Harness MCP engine via `call_mcp_tool`:
  - `ServerName`: `"deepseek-harness"`
  - `ToolName`: `"run_harness_task"`
  - `Arguments`: `{ "task": "<user prompt>", "scope": "<optional dir>", "changedFiles": ["..."] }`
- Under default `mode: "auto"`, `run_harness_task` applies Smart Routing and outputs either Direct Execution directives or Disjoint-Ownership Worker + Independent Verifier specifications.

### 3. DeepSeek Harness Engineering Standards
Enforce these standards in both direct execution and subagent delegation:
1. **Architectural Discipline**: Respect Cordis service architecture. Services default-export their class; function plugins named-export (`name`, `inject`, `Config`, `apply`).
2. **OSS-First & Reuse**: Use maintained OSS packages and existing repo helpers rather than hand-rolling custom implementations.
3. **Type Safety & Contracts**: Maintain strict TypeScript typings (`strict: true`, `noImplicitAny`, no `as unknown`, no nested ternaries) and concise JSDoc.
4. **Invariant Integrity**: Preserve capability seams and explicit `ctx.effect()` / `ctx.on()` disposers.
5. **Comprehensive Verification & Reporting**: Verify edits with targeted Vitest, `tsc`, and repo gates; report concisely with clickable `file://` links.
