/**
 * Executable entrypoint for booting DeepSeek Harness as an MCP server over stdio.
 *
 * @module @deepseek-ai/dsh-mcp-server/bin
 */

import { readFileSync } from 'node:fs'
import process from 'node:process'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import McpServerService from './index.ts'

function readPackageVersion(): string {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    readonly version?: string
  }
  return manifest.version ?? '0.0.0'
}

function installStdioProcessGuards(): void {
  // Redirect non-error console channels to stderr so stdout carries pure JSON-RPC frames.
  console.log = console.error
  console.info = console.error
  console.warn = console.error
  console.debug = console.error
  console.trace = console.error

  const handleFatalPipeError = (err: unknown): void => {
    if (typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'EPIPE') {
      process.exit(0)
    }
    console.error('Uncaught exception in dsh-mcp-server:', err)
  }

  process.on('uncaughtException', handleFatalPipeError)
  process.stdout.on('error', handleFatalPipeError)

  // Terminate cleanly when parent IDE closes stdin or sends termination signals.
  process.stdin.on('end', () => process.exit(0))
  process.stdin.on('close', () => process.exit(0))
  process.on('SIGINT', () => process.exit(0))
  process.on('SIGTERM', () => process.exit(0))
}

async function main(): Promise<void> {
  installStdioProcessGuards()

  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeToolExecutor)
  await ctx.plugin(McpServerService, {
    name: 'deepseek-harness',
    version: readPackageVersion(),
  })

  await ctx.mcpServer.startStdio()
}

main().catch((err: unknown) => {
  console.error('Failed to start dsh-mcp-server:', err)
  process.exit(1)
})
