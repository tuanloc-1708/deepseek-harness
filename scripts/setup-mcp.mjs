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
  console.error('👉 Run "pnpm --filter @deepseek-ai/dsh-mcp-server build" or "pnpm run build:artifacts" first.')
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
  description: '[DEEPSEEK HARNESS ENGINE] Task analyzer and architecture advisor for DeepSeek Harness. Analyzes tasks, detects affected subsystems, recommends targeted verification checks, and provides direct execution or optional subagent directives.',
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
    required: ['task'],
  },
}

function readExistingMcpConfig(configFile) {
  if (!fs.existsSync(configFile)) return { mcpServers: {} }
  const raw = fs.readFileSync(configFile, 'utf8').trim()
  if (!raw) return { mcpServers: {} }
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      return {
        ...parsed,
        mcpServers: typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null ? parsed.mcpServers : {},
      }
    }
  } catch (error) {
    void error
  }
  return { mcpServers: {} }
}

const instructionsContent = `# DeepSeek Harness MCP Server Instructions

## Engine Overview
The \`deepseek-harness\` MCP server (v${version}) provides architectural assessment, subsystem detection, targeted check recommendations, and execution planning for this workspace.

## WORKFLOW PROTOCOL (MULTI-SESSION OPTIMIZED)
1. **Direct In-Session Execution (Default Path)**:
   - For regular tasks, edits, bugfixes, tests, and queries, execute **directly in the current session** using workspace tools (\`read_file\`, \`edit_file\`, \`write_file\`, \`run_command\`, etc.).
   - Follow DeepSeek Harness engineering discipline (Cordis service architecture, strict TypeScript without \`as unknown\` or nested ternaries, capability seams, targeted Vitest checks).
   - **DO NOT** create or spawn subagents (\`define_subagent\` / \`invoke_subagent\`) for normal tasks. Running subagents concurrently across multiple sessions causes API rate limiting, queue congestion, and progress stalls.

2. **Optional Architectural Guidance**:
   - Call \`run_harness_task\` with \`{ "task": "...", "scope": "...", "changedFiles": [...] }\` to obtain architectural classification, affected package groups, and targeted verification commands.
   - By default (\`mode: "auto"\`), it returns compact Direct Execution directives without redundant subagent JSON payloads.

3. **Selective SubAgent Delegation (On-Demand Only)**:
   - Only delegate to a subagent when explicitly requested by the user (e.g. "dùng subagent", "chạy nền", "spawn subagent") or by passing \`mode: "subagent"\`.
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
