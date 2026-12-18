/**
 * Built-artifact smoke: plain `node` executes `./lib/bin.js` over stdio JSON-RPC
 * without tsx or source path aliases, serving `run_harness_task` and exiting 0 on EOF.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { describe, expect, it } from 'vitest'

interface McpCallResponse {
  content: Array<{ type: string; text: string }>
  isError?: boolean
}

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const binPath = join(packageRoot, 'lib', 'bin.js')

function cleanNodeEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key === 'NODE_OPTIONS' || key === 'TSX_TSCONFIG_PATH' || key === 'NODE_PATH') continue
    env[key] = value
  }
  return env
}

describe.skipIf(!existsSync(binPath))('built lib/bin.js stdio MCP entrypoint (plain node)', () => {
  it('serves run_harness_task over StdioClientTransport and exits 0 on stdin EOF', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath],
      cwd: packageRoot,
      env: cleanNodeEnv(),
      stderr: 'pipe',
    })
    const client = new Client({ name: 'built-bin-e2e-client', version: '1.0.0' })
    let stderrOutput = ''
    let transportClosed = false
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrOutput += chunk.toString('utf8')
    })
    transport.onclose = () => {
      transportClosed = true
    }

    try {
      await client.connect(transport)
      const instructions = client.getInstructions() ?? ''
      expect(instructions).toContain('Zero-Bloat Orchestration')
      expect(instructions).toContain("schedule(DurationSeconds=300, TimerCondition='any')")
      expect(instructions).toContain('STATUS: DONE')
      expect(instructions).toContain("manage_subagents(Action='kill_all')")

      const toolsResult = await client.listTools()
      const runHarnessTaskTool = toolsResult.tools.find(t => t.name === 'run_harness_task')
      expect(runHarnessTaskTool).toBeDefined()
      expect(runHarnessTaskTool?.description).toContain('Zero-Bloat Orchestration, 5-minute Watchdog')

      const callResult = (await client.callTool({
        name: 'run_harness_task',
        arguments: { task: 'Fix bug in storage-sqlite' },
      })) as McpCallResponse
      expect(callResult.isError).toBe(false)
      const text = callResult.content[0]?.text ?? ''
      expect(text).toContain('packages/storage')
      expect(text).not.toContain('packages/session')
      expect(text).not.toContain('Worker SubAgent Specification')

      const subagentResult = (await client.callTool({
        name: 'run_harness_task',
        arguments: { task: 'Generate bulk dataset in packages/mcp', mode: 'subagent' },
      })) as McpCallResponse
      expect(subagentResult.isError).toBe(false)
      const subagentText = subagentResult.content[0]?.text ?? ''
      expect(subagentText).toContain('Zero-Bloat Orchestration & Sub-Agent Watchdog Directives')
      expect(subagentText).toContain("schedule(DurationSeconds=300, TimerCondition='any')")
      expect(subagentText).toContain("manage_subagents(Action='list')")
      expect(subagentText).toContain('STATUS: DONE')
      expect(subagentText).toContain("manage_subagents(Action='kill_all')")
      expect(subagentText).toContain('"EnableWriteTools": false')
    } finally {
      await client.close()
    }
    expect(transportClosed).toBe(true)
    expect(stderrOutput).toBe('')

    const child = spawn(process.execPath, [binPath], {
      cwd: packageRoot,
      env: cleanNodeEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      const stdoutLines: string[] = []
      let stdoutBuffer = ''
      let eofStderr = ''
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
        eofStderr += chunk.toString('utf8')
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
          clientInfo: { name: 'built-bin-eof-client', version: '1.0.0' },
        },
      })}\n`)
      await expect.poll(() => stdoutLines.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1)
      child.stdin.end()
      expect(await exitPromise).toEqual({ code: 0, signal: null })
      expect(eofStderr).toBe('')
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
  })
})
