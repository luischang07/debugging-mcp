#!/usr/bin/env node

/**
 * Debugging MCP Server — Entry Point
 * 
 * A Model Context Protocol server for structured debugging assistance.
 * Exposes tools, resources, and prompts that help an LLM host
 * diagnose errors, search codebases, and correlate failures.
 * 
 * Transport: stdio (for local VS Code / CLI integration)
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

// ── Server metadata ──
import { SERVER_NAME, SERVER_VERSION, SERVER_CAPABILITIES } from './server/capabilities.js';

// ── Tools ──
import { registerSearchCodebase } from './tools/searchCodebase.js';
import { registerInitializeSession } from './tools/initializeSession.js';
import { registerRunTests } from './tools/runTests.js';
import { registerGetRecentCommits } from './tools/getRecentCommits.js';
import { registerInspectRuntimeState } from './tools/inspectRuntimeState.js';

// ── Resources ──
import { registerWorkspaceStructure } from './resources/workspaceStructure.js';
import { registerWorkspaceLogs } from './resources/workspaceLogs.js';

// ── Prompts ──
import { registerDebugErrorPrompt } from './prompts/debugError.js';
import { registerExplainStacktracePrompt } from './prompts/explainStacktrace.js';
import { registerCorrelateFailurePrompt } from './prompts/correlateFailure.js';

// ── Resolve workspace root ──
// Defaults to the current working directory. Can be overridden via
// the WORKSPACE_ROOT environment variable.
const workspaceRoot = process.env.WORKSPACE_ROOT || process.cwd();

async function main(): Promise<void> {
  // ── Create the MCP server ──
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: SERVER_CAPABILITIES },
  );

  // ── Register Tools (Step 1 & 2 from build order) ──
  registerSearchCodebase(server, workspaceRoot);
  registerInitializeSession(server, workspaceRoot);
  registerRunTests(server, workspaceRoot);
  registerGetRecentCommits(server, workspaceRoot);

  // ── Register DAP Tools (Step 4 from build order) ──
  registerInspectRuntimeState(server);

  // ── Register Resources (Step 1 from build order) ──
  registerWorkspaceStructure(server, workspaceRoot);
  registerWorkspaceLogs(server, workspaceRoot);

  // ── Register Prompts (Step 3 from build order) ──
  registerDebugErrorPrompt(server);
  registerExplainStacktracePrompt(server);
  registerCorrelateFailurePrompt(server);

  // ── Connect via stdio transport ──
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Log to stderr so it doesn't interfere with the stdio JSON-RPC channel
  console.error(`[${SERVER_NAME}] Server started (v${SERVER_VERSION})`);
  console.error(`[${SERVER_NAME}] Workspace: ${workspaceRoot}`);
  console.error(`[${SERVER_NAME}] Transport: stdio`);
}

main().catch((err) => {
  console.error('Fatal error starting MCP server:', err);
  process.exit(1);
});
