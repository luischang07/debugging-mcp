/**
 * get_recent_commits Tool
 * 
 * Wraps `git log` to retrieve recent commit history.
 * Useful for correlating code changes with a failure.
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { truncate } from '../server/normalizer.js';

const execAsync = promisify(exec);

/**
 * Register the get_recent_commits tool on the MCP server.
 */
export function registerGetRecentCommits(server: McpServer, workspaceRoot: string): void {
  server.registerTool(
    'get_recent_commits',
    {
      title: 'Get Recent Commits',
      description:
        'Retrieves recent git commits for the workspace. Useful for correlating code changes ' +
        'with failures. Returns commit hash, author, date, and message.',
      inputSchema: {
        count: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(10)
          .describe('Number of recent commits to retrieve.'),
        file: z
          .string()
          .optional()
          .describe('Optional file path to filter commits by.'),
        since: z
          .string()
          .optional()
          .describe('Only show commits after this date (e.g. "2025-01-01", "3 days ago").'),
        show_diff: z
          .boolean()
          .optional()
          .default(false)
          .describe('Include the diff (stat) for each commit.'),
      },
    },
    async ({ count, file, since, show_diff }) => {
      const formatStr = show_diff
        ? '%H|%an|%ai|%s'
        : '%H|%an|%ai|%s';

      let cmd = `git log -n ${count} --pretty=format:"${formatStr}"`;
      if (show_diff) cmd += ' --stat';
      if (since) cmd += ` --since="${since}"`;
      if (file) cmd += ` -- "${file}"`;

      try {
        const { stdout, stderr } = await execAsync(cmd, {
          cwd: workspaceRoot,
          maxBuffer: 5 * 1024 * 1024,
          timeout: 15_000,
        });

        if (!stdout.trim()) {
          return {
            content: [{ type: 'text', text: 'No commits found matching the criteria.' }],
          };
        }

        if (stderr.trim()) {
          return {
            content: [{ type: 'text', text: `Git warning: ${stderr.trim()}\n\n${truncate(stdout, 6000)}` }],
          };
        }

        return {
          content: [{ type: 'text', text: truncate(stdout, 6000) }],
        };
      } catch (err) {
        const error = err as { message?: string };
        return {
          content: [
            {
              type: 'text',
              text: `Failed to retrieve git history: ${error.message || 'Unknown error'}. ` +
                'Make sure the workspace is a git repository.',
            },
          ],
          isError: true,
        };
      }
    },
  );
}
