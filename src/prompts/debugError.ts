/**
 * debug-error Prompt
 * 
 * Orchestrates the LLM to use the available tools to find root causes.
 * This is the primary prompt that kicks off a debugging session.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export function registerDebugErrorPrompt(server: McpServer): void {
  server.registerPrompt(
    'debug-error',
    {
      title: 'Debug Error',
      description:
        'Given an error message or stack trace, orchestrate a structured debugging workflow ' +
        'using the available tools. Identifies likely root causes and suggests next actions.',
      argsSchema: {
        error: z.string().describe('The error message, stack trace, or description of the failure.'),
        context: z
          .string()
          .optional()
          .describe('Additional context about when/how the error occurred.'),
      },
    },
    ({ error, context }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: [
              'You are a senior debugging assistant. A developer has encountered an error and needs help finding the root cause.',
              '',
              '## Error',
              '```',
              error,
              '```',
              '',
              context ? `## Additional Context\n${context}\n` : '',
              '## Your Workflow',
              '1. **Analyze the error** — Parse the error message and stack trace to identify the error type, affected file(s), and line numbers.',
              '2. **Search the codebase** — Use `search_codebase` to find the relevant source code around the error location.',
              '3. **Check recent changes** — Use `get_recent_commits` to see if a recent commit introduced the issue.',
              '4. **Inspect live state** — If a DAP session is connected (use `connect_dap` if a debug port is available), call `inspect_runtime_state` to retrieve the live call stack, variable values, and scopes at the point of failure. Use `evaluate_expression` to test hypotheses about variable state.',
              '5. **Inspect the workspace** — Use the `workspace://structure` resource to understand the project layout.',
              '6. **Formulate a hypothesis** — Based on your findings, identify the most likely root cause.',
              '7. **Suggest a fix** — Provide a concrete, actionable suggestion for resolving the issue.',
              '',
              '## Output Format',
              'Provide your analysis in this structure:',
              '- **Root Cause**: What is causing the error',
              '- **Evidence**: What you found in the code/logs/commits',
              '- **Suggested Fix**: Concrete steps or code changes to resolve it',
              '- **Risk Assessment**: How confident you are and what else could be wrong',
            ].join('\n'),
          },
        },
      ],
    }),
  );
}
