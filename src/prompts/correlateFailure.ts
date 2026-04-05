/**
 * correlate-failure Prompt
 * 
 * Links recent commits to a current failure state, helping identify
 * which change might have introduced a bug.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export function registerCorrelateFailurePrompt(server: McpServer): void {
  server.registerPrompt(
    'correlate-failure',
    {
      title: 'Correlate Failure with Recent Changes',
      description:
        'Links recent git commits to a current failure. Helps identify which change ' +
        'likely introduced the bug by cross-referencing error context with commit diffs.',
      argsSchema: {
        failure_description: z.string().describe('Description of the current failure or error.'),
        time_range: z
          .string()
          .optional()
          .default('7 days ago')
          .describe('How far back to look in git history (e.g., "3 days ago", "2025-01-01").'),
      },
    },
    ({ failure_description, time_range }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: [
              'You are a regression detective. A failure has been reported and you need to identify which recent commit most likely caused it.',
              '',
              '## Failure Description',
              failure_description,
              '',
              `## Investigation Window: since ${time_range}`,
              '',
              '## Your Workflow',
              `1. **Get recent commits** — Use \`get_recent_commits\` with \`show_diff: true\` and \`since: "${time_range}"\`.`,
              '2. **Analyze the failure** — Parse the error to identify affected files, functions, or modules.',
              '3. **Cross-reference** — For each commit, check if it modified any of the affected files using `search_codebase`.',
              '4. **Rank suspects** — Order commits by likelihood of causing the failure.',
              '',
              '## Output Format',
              '- **Most Likely Commit**: Hash, author, message, and why it\'s suspicious',
              '- **Affected Files**: Files modified by the suspect commit that overlap with the error',
              '- **Runner-Up Commits**: Other possible causes, ranked',
              '- **Recommended Action**: Specific steps to verify (e.g., `git bisect`, revert, targeted test)',
            ].join('\n'),
          },
        },
      ],
    }),
  );
}
