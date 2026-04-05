/**
 * explain-stacktrace Prompt
 * 
 * Analyzes a provided stack trace using codebase search to give
 * a human-readable explanation of what went wrong.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export function registerExplainStacktracePrompt(server: McpServer): void {
  server.registerPrompt(
    'explain-stacktrace',
    {
      title: 'Explain Stack Trace',
      description:
        'Analyzes a stack trace and produces a human-readable explanation of the failure, ' +
        'walking through each frame and identifying the key transition points.',
      argsSchema: {
        stacktrace: z.string().describe('The full stack trace to analyze.'),
        language: z
          .string()
          .optional()
          .describe('The programming language (e.g., "TypeScript", "Python"). Auto-detected if omitted.'),
      },
    },
    ({ stacktrace, language }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: [
              'You are a stack trace analysis expert. Explain the following stack trace in simple, human-readable terms.',
              '',
              language ? `Language: ${language}` : '',
              '',
              '## Stack Trace',
              '```',
              stacktrace,
              '```',
              '',
              '## Your Analysis',
              '1. **Use `search_codebase`** to look up the source code for the top frames in the stack.',
              '2. **Walk through each frame** from top (most recent) to bottom (entry point).',
              '3. **Identify the key transition** — where the code went from "working" to "broken".',
              '4. **Explain** what the code was trying to do at each step, in plain English.',
              '',
              '## Output Format',
              '- **Error Summary**: One-sentence description',
              '- **Frame-by-Frame**: Explanation of each significant stack frame',
              '- **Root Frame**: The frame where the actual problem originates',
              '- **Suggested Investigation**: What to look at next',
            ].join('\n'),
          },
        },
      ],
    }),
  );
}
