import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rootManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
const version = typeof rootManifest.version === 'string' ? rootManifest.version : '0.0.0'

const normalizedRootDir = rootDir.replaceAll('\\', '/')
const binPath = path.join(rootDir, 'packages', 'mcp', 'mcp-server', 'lib', 'bin.js').replaceAll('\\', '/')

if (!fs.existsSync(binPath)) {
  console.error(`❌ Error: MCP server binary not found at ${binPath}`)
  console.error('👉 Run "pnpm run build:artifacts" (or rebuild packages/mcp/mcp-server) first.')
  process.exit(1)
}

const targetConfigs = [
  path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
  path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'mcp_config.json'),
]

const schemaDirs = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'mcp', 'deepseek-harness'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'mcp', 'deepseek-harness'),
]

const toolSchema = {
  name: 'run_harness_task',
  description: '[DEEPSEEK HARNESS ENGINE] Smart-routing task analyzer and architecture advisor for DeepSeek Harness. Routes small 1-2 file tasks to Direct Execution and large, multi-stage, bulk-generation, or /goal tasks to disjoint-file-ownership Sub-Agent Workers + an Independent Verifier, while enforcing OSS-First dependency reuse and targeted verification checks.',
  parameters: {
    type: 'object',
    properties: {
      task: {
        type: 'string',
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
    required: ['task'],
  },
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readExistingMcpConfig(configFile) {
  if (!fs.existsSync(configFile)) return { mcpServers: {} }
  const raw = fs.readFileSync(configFile, 'utf8').trim()
  if (!raw) return { mcpServers: {} }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    let reason = String(error)
    if (error instanceof Error) reason = error.message
    throw new Error(
      `Invalid JSON in existing MCP config at ${configFile} (${reason}); refusing to overwrite existing configuration.`,
      { cause: error },
    )
  }

  if (!isPlainObject(parsed)) {
    throw new Error(
      `Invalid MCP config at ${configFile}: top-level value must be a JSON object; refusing to overwrite existing configuration.`,
    )
  }

  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    throw new Error(
      `Invalid MCP config at ${configFile}: "mcpServers" must be a JSON object; refusing to overwrite existing configuration.`,
    )
  }

  let mcpServers = {}
  if (parsed.mcpServers !== undefined) mcpServers = { ...parsed.mcpServers }
  return {
    ...parsed,
    mcpServers,
  }
}

const instructionsContent = `# DeepSeek Harness MCP Server Instructions

## Engine Overview
The \`deepseek-harness\` MCP server (v${version}) provides Smart Routing, architectural assessment, OSS-First dependency guidance, subsystem detection, targeted check recommendations, and Worker + Independent Verifier orchestration plans for this workspace.

## WORKFLOW PROTOCOL (SMART ROUTING & MULTI-SESSION)
1. **Direct In-Session Execution (Small Tasks: 1–2 files)**:
   - For localized edits, simple bugfixes, targeted tests, and single-module queries touching **1–2 files**, execute **directly in the current session** using workspace tools (\`read_file\`, \`edit_file\`, \`write_file\`, \`run_command\`).
   - Follow DeepSeek Harness engineering discipline (Cordis service architecture, strict TypeScript without \`as unknown\` or nested ternaries, capability seams, targeted Vitest checks).

2. **Sub-Agent Smart Routing (Large / Multi-Stage / Bulk / \`/goal\` Tasks)**:
   - Automatically **recommend and allow** delegating via \`define_subagent\` / \`invoke_subagent\` when the task spans **3+ files** or **2+ subsystems**, involves **multi-stage workflows**, performs **bulk/batch data generation**, runs **\`/goal\`**, or is explicitly requested by the user (\`"dùng subagent"\`, \`"chạy nền"\`, \`"spawn subagent"\`, \`"/teamwork"\`).
   - **Disjoint File-Ownership Workers**: Partition target files so each Worker owns a strict, non-overlapping \`ownedFiles\` slice with explicit deliverable expectations; parallel Workers must never edit the same file.
   - **Independent Adversarial Verifier**: Pair Workers with \`dsh_independent_verifier\` (\`EnableWriteTools: false\`, isolated fresh context) to audit Worker diffs, file-ownership compliance, OSS-First reuse, invariants, edge cases, and test/typecheck evidence before final reporting.

3. **OSS-First Rule (No Reinventing)**:
   - Always prefer standard, actively maintained open-source libraries/frameworks (or Node.js built-ins) over hand-rolling custom parsers, validators, state machines, protocols, or utilities.

4. **Architectural Guidance (\`run_harness_task\`)**:
   - Call \`run_harness_task\` with \`{ "task": "...", "scope": "...", "changedFiles": [...] }\` to obtain Smart Routing decisions, affected package groups, targeted verification commands, and ready-to-use Worker + Verifier JSON payloads when routed to \`subagent\` (or override explicitly via \`mode: "direct" | "subagent"\`).
`

try {
  for (const configFile of targetConfigs) {
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    const config = readExistingMcpConfig(configFile)
    config.mcpServers['deepseek-harness'] = {
      command: 'node',
      args: [binPath],
      cwd: normalizedRootDir,
    }
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
    console.log(`✅ Configured MCP server in: ${configFile}`)
  }

  const pluginMcpConfig = path.join(rootDir, '.agents', 'plugins', 'deepseek-harness', 'mcp_config.json')
  fs.mkdirSync(path.dirname(pluginMcpConfig), { recursive: true })
  fs.writeFileSync(
    pluginMcpConfig,
    `${JSON.stringify(
      {
        mcpServers: {
          'deepseek-harness': {
            command: 'node',
            args: ['./packages/mcp/mcp-server/lib/bin.js'],
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  console.log(`✅ Updated workspace plugin MCP config: ${pluginMcpConfig}`)

  for (const schemaDir of schemaDirs) {
    fs.mkdirSync(schemaDir, { recursive: true })
    const schemaFile = path.join(schemaDir, 'run_harness_task.json')
    fs.writeFileSync(schemaFile, `${JSON.stringify(toolSchema, null, 2)}\n`, 'utf8')
    console.log(`✅ Deployed tool schema in: ${schemaFile}`)

    const instructionsFile = path.join(schemaDir, 'instructions.md')
    fs.writeFileSync(instructionsFile, instructionsContent, 'utf8')
    console.log(`✅ Deployed instructions in: ${instructionsFile}`)
  }

  console.log(`\n🎉 Configured deepseek-harness MCP (v${version}) across Antigravity!`)
  console.log(`🚀 Binary path: ${binPath}\n`)
} catch (err) {
  console.error('❌ Failed to configure MCP server:', err)
  process.exit(1)
}
