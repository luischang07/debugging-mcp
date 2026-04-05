/**
 * initialize_session Tool
 * 
 * Auto-detects the workspace's technology stack, log paths, and test runners.
 * Gives the LLM a quick overview of the project before deeper debugging.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

interface SessionInfo {
  detectedFrameworks: string[];
  packageManager: string | null;
  testRunner: string | null;
  logPaths: string[];
  entryPoints: string[];
  languages: string[];
}

/** Quick check if a file exists. */
async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect the workspace's tech stack by looking at marker files.
 */
async function detectSession(workspaceRoot: string): Promise<SessionInfo> {
  const info: SessionInfo = {
    detectedFrameworks: [],
    packageManager: null,
    testRunner: null,
    logPaths: [],
    entryPoints: [],
    languages: [],
  };

  // ── Package manager detection ──
  if (await exists(path.join(workspaceRoot, 'pnpm-lock.yaml'))) {
    info.packageManager = 'pnpm';
  } else if (await exists(path.join(workspaceRoot, 'yarn.lock'))) {
    info.packageManager = 'yarn';
  } else if (await exists(path.join(workspaceRoot, 'bun.lockb'))) {
    info.packageManager = 'bun';
  } else if (await exists(path.join(workspaceRoot, 'package-lock.json'))) {
    info.packageManager = 'npm';
  }

  // ── package.json analysis ──
  const pkgPath = path.join(workspaceRoot, 'package.json');
  if (await exists(pkgPath)) {
    info.languages.push('JavaScript/TypeScript');
    try {
      const raw = await fs.promises.readFile(pkgPath, 'utf-8');
      const pkg = JSON.parse(raw);
      const allDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
      };

      // Frameworks
      if (allDeps['next']) info.detectedFrameworks.push('Next.js');
      if (allDeps['react']) info.detectedFrameworks.push('React');
      if (allDeps['vue']) info.detectedFrameworks.push('Vue');
      if (allDeps['svelte'] || allDeps['@sveltejs/kit']) info.detectedFrameworks.push('Svelte');
      if (allDeps['express']) info.detectedFrameworks.push('Express');
      if (allDeps['fastify']) info.detectedFrameworks.push('Fastify');
      if (allDeps['hono']) info.detectedFrameworks.push('Hono');
      if (allDeps['@nestjs/core']) info.detectedFrameworks.push('NestJS');
      if (allDeps['@angular/core']) info.detectedFrameworks.push('Angular');

      // Test runners
      if (allDeps['vitest']) info.testRunner = 'vitest';
      else if (allDeps['jest']) info.testRunner = 'jest';
      else if (allDeps['mocha']) info.testRunner = 'mocha';
      else if (allDeps['ava']) info.testRunner = 'ava';
      else if (pkg.scripts?.test) info.testRunner = `custom (${pkg.scripts.test})`;

      // Entry points
      if (pkg.main) info.entryPoints.push(pkg.main);
      if (pkg.module) info.entryPoints.push(pkg.module);
    } catch {
      // Ignore parse errors
    }
  }

  // ── Python detection ──
  if (
    (await exists(path.join(workspaceRoot, 'requirements.txt'))) ||
    (await exists(path.join(workspaceRoot, 'pyproject.toml'))) ||
    (await exists(path.join(workspaceRoot, 'setup.py')))
  ) {
    info.languages.push('Python');
    if (await exists(path.join(workspaceRoot, 'pytest.ini')) ||
        await exists(path.join(workspaceRoot, 'conftest.py'))) {
      info.testRunner = info.testRunner || 'pytest';
    }
    if (await exists(path.join(workspaceRoot, 'manage.py'))) {
      info.detectedFrameworks.push('Django');
    }
  }

  // ── Go detection ──
  if (await exists(path.join(workspaceRoot, 'go.mod'))) {
    info.languages.push('Go');
    info.testRunner = info.testRunner || 'go test';
  }

  // ── Rust detection ──
  if (await exists(path.join(workspaceRoot, 'Cargo.toml'))) {
    info.languages.push('Rust');
    info.testRunner = info.testRunner || 'cargo test';
  }

  // ── Common log paths ──
  const logCandidates = ['logs', 'log', '.log', 'tmp/logs', 'var/log'];
  for (const candidate of logCandidates) {
    if (await exists(path.join(workspaceRoot, candidate))) {
      info.logPaths.push(candidate);
    }
  }

  return info;
}

/**
 * Register the initialize_session tool on the MCP server.
 */
export function registerInitializeSession(server: McpServer, workspaceRoot: string): void {
  server.registerTool(
    'initialize_session',
    {
      title: 'Initialize Debug Session',
      description:
        'Auto-detects the workspace\'s technology stack, package manager, test runner, ' +
        'log paths, and entry points. Call this first to establish context before debugging.',
      inputSchema: {
        workspace_path: z
          .string()
          .optional()
          .describe(
            'Override path for the workspace root. Defaults to the server\'s configured workspace.',
          ),
      },
    },
    async ({ workspace_path }) => {
      const root = workspace_path || workspaceRoot;
      const session = await detectSession(root);

      const summary = [
        `**Workspace**: ${root}`,
        `**Languages**: ${session.languages.join(', ') || 'Unknown'}`,
        `**Frameworks**: ${session.detectedFrameworks.join(', ') || 'None detected'}`,
        `**Package Manager**: ${session.packageManager || 'Unknown'}`,
        `**Test Runner**: ${session.testRunner || 'None detected'}`,
        `**Entry Points**: ${session.entryPoints.join(', ') || 'None found'}`,
        `**Log Paths**: ${session.logPaths.join(', ') || 'None found'}`,
      ].join('\n');

      return {
        content: [{ type: 'text', text: summary }],
      };
    },
  );
}
