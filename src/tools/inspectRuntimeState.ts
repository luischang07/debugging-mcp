/**
 * inspect_runtime_state Tools
 *
 * Registers four MCP tools that bridge the MCP server to a live
 * Debug Adapter Protocol session:
 *
 *   - connect_dap         — Establish a TCP connection to a debug adapter
 *   - inspect_runtime_state — Retrieve threads, stack trace, scopes & variables
 *   - evaluate_expression — Evaluate an expression in the debuggee's context
 *   - disconnect_dap      — Cleanly tear down the DAP connection
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import axios from 'axios';
import { DapClient } from '../dap/dapClient.js';
import { V8InspectorClient } from '../dap/v8InspectorClient.js';
import { type DebuggerClient, type DebuggerVariable, type DebuggerSnapshot } from '../dap/debuggerClient.js';
import { assertSafeEvalContext } from '../server/policy.js';
import { truncate } from '../server/normalizer.js';

/** Singleton Debugger client instance — one connection at a time. */
let activeDebuggerClient: DebuggerClient | null = null;

// ── Discovery helpers ──────────────────────────────────────────────────

async function detectProtocol(host: string, port: number): Promise<'v8' | 'dap'> {
  try {
    // Try to hit the V8 inspector's JSON metadata endpoint
    const res = await axios.get(`http://${host}:${port}/json/list`, { timeout: 1000 });
    if (res.data && Array.isArray(res.data)) {
      return 'v8';
    }
  } catch (err) {
    // Connection refused or timed out — likely not a V8 inspector
  }
  return 'dap';
}

// ── Formatting helpers ─────────────────────────────────────────────────

function formatVariableTree(variables: DebuggerVariable[], indent = 0): string {
  const pad = '  '.repeat(indent);
  const lines: string[] = [];

  for (const v of variables) {
    const typeStr = v.type ? ` (${v.type})` : '';
    lines.push(`${pad}${v.name} = ${v.value}${typeStr}`);

    if (v.children && v.children.length > 0) {
      lines.push(formatVariableTree(v.children, indent + 1));
    }
  }

  return lines.join('\n');
}

function formatSnapshot(snapshot: DebuggerSnapshot): string {
  const sections: string[] = [];

  // Header
  if (snapshot.stoppedReason) {
    sections.push(`**Stopped**: ${snapshot.stoppedReason}`);
  } else {
    sections.push('**Status**: Running (no breakpoint hit)');
  }

  // Threads
  sections.push('');
  sections.push(`**Threads** (${snapshot.threads.length}):`);
  for (const t of snapshot.threads) {
    sections.push(`  [${t.id}] ${t.name}`);
  }

  // Call Stack
  if (snapshot.callStack.length > 0) {
    sections.push('');
    sections.push('**Call Stack**:');
    for (let i = 0; i < snapshot.callStack.length; i++) {
      const f = snapshot.callStack[i];
      const location = f.source ? `${f.source}:${f.line}:${f.column}` : '<unknown>';
      const marker = i === 0 ? ' ◄ current' : '';
      sections.push(`  #${i} ${f.name} at ${location}${marker}`);
    }
  }

  // Scopes
  if (snapshot.scopes.length > 0) {
    sections.push('');
    sections.push('**Scopes**:');
    for (const s of snapshot.scopes) {
      const expensiveTag = s.expensive ? ' [expensive, skipped]' : '';
      sections.push(`  - ${s.name}${expensiveTag}`);
    }
  }

  // Variables
  if (snapshot.variables.length > 0) {
    sections.push('');
    sections.push('**Variables**:');
    sections.push('```');
    sections.push(formatVariableTree(snapshot.variables));
    sections.push('```');
  }

  return sections.join('\n');
}

// ── Tool registration ──────────────────────────────────────────────────

export function registerInspectRuntimeState(server: McpServer): void {
  // ─── connect_dap ───────────────────────────────────────────────────

  server.registerTool(
    'connect_dap',
    {
      title: 'Connect to Debug Adapter',
      description:
        'Establishes a TCP connection to a running Debug Adapter Protocol (DAP) server. ' +
        'This must be called before `inspect_runtime_state` or `evaluate_expression`. ' +
        'The debug adapter must already be listening on the specified host and port ' +
        '(e.g., a Node.js app started with `--inspect-brk`, or a VS Code debug adapter in server mode).',
      inputSchema: {
        host: z
          .string()
          .optional()
          .default('127.0.0.1')
          .describe('The host where the debug adapter is listening.'),
        port: z
          .number()
          .int()
          .min(1)
          .max(65535)
          .describe('The TCP port where the debug adapter is listening.'),
        adapter_id: z
          .string()
          .optional()
          .default('node')
          .describe(
            'Identifier for the type of debug adapter (e.g., "node", "python", "go", "cppdbg"). ' +
            'Used during the DAP initialize handshake.',
          ),
        protocol: z
          .enum(['auto', 'v8', 'dap'])
          .optional()
          .default('auto')
          .describe('The protocol to use. "auto" will try to detect if it is a V8 inspector first.'),
        timeout_ms: z
          .number()
          .int()
          .min(1000)
          .max(30000)
          .optional()
          .default(5000)
          .describe('Timeout in milliseconds for individual DAP requests.'),
      },
    },
    async ({ host, port, adapter_id, protocol: requestedProtocol, timeout_ms }) => {
      // Disconnect existing session if any
      if (activeDebuggerClient?.isConnected) {
        await activeDebuggerClient.disconnect();
      }

      // Protocol Detection
      let protocol: 'v8' | 'dap' = 'dap';
      let detectionNote = '';

      if (requestedProtocol === 'v8') {
        protocol = 'v8';
        detectionNote = '(Forced V8)';
      } else if (requestedProtocol === 'dap') {
        protocol = 'dap';
        detectionNote = '(Forced DAP)';
      } else {
        // Auto-detect
        protocol = await detectProtocol(host, port);
        detectionNote = `(Auto-detected: ${protocol.toUpperCase()})`;
      }
      
      if (protocol === 'v8') {
        activeDebuggerClient = new V8InspectorClient({
          host,
          port,
          requestTimeoutMs: timeout_ms,
        });
      } else {
        activeDebuggerClient = new DapClient({
          host,
          port,
          adapterId: adapter_id,
          requestTimeoutMs: timeout_ms,
        });
      }

      try {
        const { capabilities } = await activeDebuggerClient.connect();

        return {
          content: [
            {
              type: 'text',
              text: [
                `**Connected** to ${protocol.toUpperCase()} debugger at \`${host}:${port}\` ${detectionNote}`,
                '',
                'You can now use `inspect_runtime_state` to view the live debugging state.',
              ].join('\n'),
            },
          ],
        };
      } catch (err) {
        activeDebuggerClient = null;
        const error = err as Error;
        return {
          content: [
            {
              type: 'text',
              text: [
                `**Connection failed** ${detectionNote}: ${error.message}`,
                '',
                protocol === 'dap' && requestedProtocol === 'auto' 
                  ? 'Note: Auto-detection fell back to DAP (TCP). If you are debugging Node.js, try setting `protocol: "v8"` explicitly.'
                  : '',
              ].join('\n'),
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ─── inspect_runtime_state ─────────────────────────────────────────

  server.registerTool(
    'inspect_runtime_state',
    {
      title: 'Inspect Runtime State',
      description:
        'Retrieves the live debugging snapshot from a connected DAP session: ' +
        'threads, call stack, scopes, and local variables with their current values. ' +
        'Requires an active DAP connection (call `connect_dap` first). ' +
        'Most useful when the debuggee is stopped at a breakpoint.',
      inputSchema: {
        thread_id: z
          .union([z.number().int(), z.string()])
          .optional()
          .describe(
            'The thread to inspect. Defaults to the thread that last stopped (hit a breakpoint). ' +
            'Use `inspect_runtime_state` once without this to see all threads.',
          ),
        frame_index: z
          .number()
          .int()
          .min(0)
          .optional()
          .default(0)
          .describe('The stack frame index to inspect (0 = top of stack, i.e., current frame).'),
        max_variables: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .default(50)
          .describe('Maximum number of variables to retrieve per scope.'),
        variable_depth: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .default(2)
          .describe(
            'How many levels deep to expand nested objects/arrays. ' +
            '1 = top-level only, 2 = one level of nesting, etc.',
          ),
      },
    },
    async ({ thread_id, frame_index, max_variables, variable_depth }) => {
      if (!activeDebuggerClient?.isConnected) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active debugger connection. Use `connect_dap` first.',
            },
          ],
          isError: true,
        };
      }

      try {
        const snapshot = await activeDebuggerClient.getSnapshot(
          thread_id,
          frame_index,
          max_variables,
          variable_depth,
        );

        return {
          content: [{ type: 'text', text: truncate(formatSnapshot(snapshot), 10000) }],
        };
      } catch (err) {
        const error = err as Error;
        return {
          content: [
            {
              type: 'text',
              text: `**Failed to inspect runtime state**: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ─── evaluate_expression ───────────────────────────────────────────

  server.registerTool(
    'evaluate_expression',
    {
      title: 'Evaluate Expression',
      description:
        'Evaluates an expression in the context of the debuggee\'s current state. ' +
        'Requires an active DAP connection and typically works best when the debuggee is stopped. ' +
        'The `context` parameter restricts what kind of evaluation is performed: ' +
        '"hover" (default, safe, no side effects) or "watch".',
      inputSchema: {
        expression: z.string().describe('The expression to evaluate (e.g. "user.name", "arr.length", "x + y").'),
        frame_id: z
          .union([z.number().int(), z.string()])
          .optional()
          .describe(
            'The stack frame ID in which to evaluate the expression. ' +
            'If omitted, uses the top frame of the last stopped thread.',
          ),
        context: z
          .enum(['hover', 'watch'])
          .optional()
          .default('hover')
          .describe(
            'The evaluation context. "hover" is safe and read-only. ' +
            '"watch" is also read-only but may format results differently.',
          ),
      },
    },
    async ({ expression, frame_id, context }) => {
      if (!activeDebuggerClient?.isConnected) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active debugger connection. Use `connect_dap` first.',
            },
          ],
          isError: true,
        };
      }

      // Policy check
      assertSafeEvalContext(context);

      try {
        let targetFrameId: string | number | undefined = frame_id;
        if (targetFrameId === undefined) {
          const snapshot = await activeDebuggerClient.getSnapshot();
          if (snapshot.callStack.length > 0) {
            targetFrameId = snapshot.callStack[0].id;
          }
        }

        const result = await activeDebuggerClient.evaluate(expression, targetFrameId, context);

        const typeStr = result.type ? ` (${result.type})` : '';
        return {
          content: [
            {
              type: 'text',
              text: [
                `**Expression**: \`${expression}\``,
                `**Result**: ${result.result}${typeStr}`,
              ].join('\n'),
            },
          ],
        };
      } catch (err) {
        const error = err as Error;
        return {
          content: [
            {
              type: 'text',
              text: `**Evaluation failed**: ${error.message}\n\nExpression: \`${expression}\``,
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ─── step_debugger ───────────────────────────────────────────────────

  server.registerTool(
    'step_debugger',
    {
      title: 'Step Debugger',
      description:
        'Controls execution flow of the debuggee. Use this to resume, step over, step into, or step out. ' +
        'Requires an established debugging connection which is currently paused. ' +
        'This command will mutate the state of the debuggee and wait up to 3 seconds for it to pause again.',
      inputSchema: {
        action: z
          .enum(['continue', 'next', 'stepIn', 'stepOut'])
          .describe('The execution action to perform. next = Step Over, continue = Resume.'),
        thread_id: z
          .union([z.number().int(), z.string()])
          .optional()
          .describe('The thread to step. If omitted, uses the last stopped thread.'),
      },
    },
    async ({ action, thread_id }) => {
      if (!activeDebuggerClient?.isConnected) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active debugger connection. Use `connect_dap` first.',
            },
          ],
          isError: true,
        };
      }

      try {
        const { stoppedReason } = await activeDebuggerClient.stepCommand(action, thread_id);
        
        if (stoppedReason) {
          return {
            content: [
              {
                type: 'text',
                text: `**Executed \`${action}\`**. The program has paused again.\n\n` +
                      `**Stopped Reason**: ${stoppedReason}\n\n` +
                      `Use \`inspect_runtime_state\` to view the new state.`,
              },
            ],
          };
        } else {
          return {
            content: [
              {
                type: 'text',
                text: `**Executed \`${action}\`**. The program is now running (did not pause within 3 seconds).`,
              },
            ],
          };
        }
      } catch (err) {
        const error = err as Error;
        return {
          content: [
            {
              type: 'text',
              text: `**Step failed**: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ─── disconnect_dap ────────────────────────────────────────────────

  server.registerTool(
    'disconnect_dap',
    {
      title: 'Disconnect from Debug Adapter',
      description:
        'Cleanly disconnects from the current DAP session. ' +
        'The debuggee continues running — this does NOT terminate it. ' +
        'Idempotent: safe to call even if not connected.',
      inputSchema: {},
    },
    async () => {
      if (!activeDebuggerClient) {
        return {
          content: [{ type: 'text', text: 'No active debugger connection to disconnect.' }],
        };
      }

      try {
        await activeDebuggerClient.disconnect();
      } catch {
        // Best effort
      }

      activeDebuggerClient = null;
      return {
        content: [{ type: 'text', text: '**Disconnected** from debugger session.' }],
      };
    },
  );
}
