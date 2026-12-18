/**
 * Executable entrypoint for booting DeepSeek Harness as an MCP server over stdio.
 *
 * @module @deepseek-ai/dsh-mcp-server/bin
 */

import { readFileSync } from 'node:fs'
import process from 'node:process'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import McpServerService from './index.ts'

function readPackageVersion(): string {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    readonly version?: string
  }
  return manifest.version ?? '0.0.0'
}

function isBrokenPipeError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'EPIPE'
}

function createShutdownHandler(ctx: Context): (exitCode: number) => void {
  let shuttingDown = false
  return (exitCode: number): void => {
    if (shuttingDown) return
    shuttingDown = true
    void Promise.resolve(ctx.fiber.dispose()).catch((err: unknown) => {
      console.error('Error disposing dsh-mcp-server context:', err)
    }).finally(() => {
      process.exit(exitCode)
    })
  }
}

function installStdioProcessGuards(shutdown: (exitCode: number) => void): void {
  // Redirect non-error console channels to stderr so stdout carries pure JSON-RPC frames.
  console.log = console.error
  console.info = console.error
  console.warn = console.error
  console.debug = console.error
  console.trace = console.error

  const handleFatalError = (err: unknown): void => {
    if (isBrokenPipeError(err)) {
      shutdown(0)
      return
    }
    console.error('Uncaught exception in dsh-mcp-server:', err)
    shutdown(1)
  }

  process.on('uncaughtException', handleFatalError)
  process.stdout.on('error', handleFatalError)

  // Terminate cleanly when parent IDE closes stdin or sends termination signals.
  process.stdin.on('end', () => { shutdown(0) })
  process.stdin.on('close', () => { shutdown(0) })
  process.on('SIGINT', () => { shutdown(0) })
  process.on('SIGTERM', () => { shutdown(0) })
}

async function main(): Promise<void> {
  const ctx = new Context()
  const shutdown = createShutdownHandler(ctx)
  installStdioProcessGuards(shutdown)

  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeToolRegistry)
  await ctx.plugin(McpServerService, {
    name: 'deepseek-harness',
    version: readPackageVersion(),
  })

  await ctx.mcpServer.startStdio()
  void ctx.mcpServer.whenClosed().then(() => { shutdown(0) })
}

main().catch((err: unknown) => {
  console.error('Failed to start dsh-mcp-server:', err)
  process.exit(1)
})
