/**
 * run_tests Tool
 * 
 * Executes the detected test suite in the workspace.
 * Requires explicit confirmation via the `confirm` flag to prevent
 * accidental execution. Enforced by the policy layer.
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { assertSafeCommand } from '../server/policy.js';
import { truncate } from '../server/normalizer.js';

const execAsync = promisify(exec);

/** Auto-detect the test command for the workspace. */
async function detectTestCommand(workspaceRoot: string): Promise<string | null> {
  const pkgPath = path.join(workspaceRoot, 'package.json');
  try {
    const raw = await fs.promises.readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(raw);

    // Check for scripts.test
    if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified" && exit 1') {
      return `npm test`;
    }

    // Fall back to common runners
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (allDeps['vitest']) return 'npx vitest run';
    if (allDeps['jest']) return 'npx jest';
    if (allDeps['mocha']) return 'npx mocha';
  } catch {
    // Not a JS project — try other ecosystems
  }

  // Python
  const pytestExists = await fs.promises.access(path.join(workspaceRoot, 'pytest.ini')).then(() => true).catch(() => false);
  const conftestExists = await fs.promises.access(path.join(workspaceRoot, 'conftest.py')).then(() => true).catch(() => false);
  if (pytestExists || conftestExists) return 'pytest';

  // Go
  const goModExists = await fs.promises.access(path.join(workspaceRoot, 'go.mod')).then(() => true).catch(() => false);
  if (goModExists) return 'go test ./...';

  // Rust
  const cargoExists = await fs.promises.access(path.join(workspaceRoot, 'Cargo.toml')).then(() => true).catch(() => false);
  if (cargoExists) return 'cargo test';

  return null;
}

/**
 * Register the run_tests tool on the MCP server.
 */
export function registerRunTests(server: McpServer, workspaceRoot: string): void {
  server.registerTool(
    'run_tests',
    {
      title: 'Run Tests',
      description:
        'Executes the workspace\'s test suite. Auto-detects the appropriate test runner. ' +
        'The `confirm` flag MUST be set to true to actually execute — this is a safety measure.',
      inputSchema: {
        confirm: z
          .boolean()
          .describe('Must be true to execute tests. Safety gate to prevent accidental runs.'),
        command: z
          .string()
          .optional()
          .describe('Override the auto-detected test command.'),
        timeout_ms: z
          .number()
          .int()
          .min(1000)
          .max(300_000)
          .optional()
          .default(60_000)
          .describe('Maximum execution time in milliseconds.'),
      },
    },
    async ({ confirm, command, timeout_ms }) => {
      if (!confirm) {
        return {
          content: [
            {
              type: 'text',
              text: 'Test execution was NOT confirmed. Set `confirm: true` to run tests.',
            },
          ],
          isError: true,
        };
      }

      const testCommand = command || (await detectTestCommand(workspaceRoot));
      if (!testCommand) {
        return {
          content: [
            {
              type: 'text',
              text: 'Could not auto-detect a test runner. Please specify the `command` parameter.',
            },
          ],
          isError: true,
        };
      }

      // Policy check
      assertSafeCommand(testCommand);

      try {
        const { stdout, stderr } = await execAsync(testCommand, {
          cwd: workspaceRoot,
          maxBuffer: 5 * 1024 * 1024,
          timeout: timeout_ms,
        });

        const output = [
          `**Command**: \`${testCommand}\``,
          '',
          '**stdout**:',
          '```',
          truncate(stdout, 4000),
          '```',
        ];

        if (stderr.trim()) {
          output.push('', '**stderr**:', '```', truncate(stderr, 2000), '```');
        }

        return { content: [{ type: 'text', text: output.join('\n') }] };
      } catch (err) {
        const error = err as { stdout?: string; stderr?: string; message?: string };
        return {
          content: [
            {
              type: 'text',
              text: [
                `**Command**: \`${testCommand}\``,
                '',
                '**Test run failed:**',
                '```',
                truncate(error.stderr || error.stdout || error.message || 'Unknown error', 4000),
                '```',
              ].join('\n'),
            },
          ],
          isError: true,
        };
      }
    },
  );
}
