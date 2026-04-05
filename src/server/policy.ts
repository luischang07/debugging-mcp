/**
 * Policy Layer
 * 
 * Enforces safety constraints on tool execution.
 * Prevents unsafe actions and restricts execution scope to 
 * the workspace root.
 */

import * as path from 'node:path';

/** Characters / patterns that are never allowed in shell arguments. */
const DANGEROUS_PATTERNS = [
  /[;&|`$]/,         // shell metacharacters
  /\.\.\//,          // path traversal
  /rm\s+-rf/i,       // destructive commands
  /format\s+/i,      // disk format
  /del\s+\/s/i,      // recursive delete (Windows)
];

/**
 * Validates that a file path is within the allowed workspace root.
 * Throws if the path escapes the workspace.
 */
export function assertPathWithinWorkspace(filePath: string, workspaceRoot: string): void {
  const resolved = path.resolve(workspaceRoot, filePath);
  const normalizedRoot = path.resolve(workspaceRoot);

  if (!resolved.startsWith(normalizedRoot)) {
    throw new Error(
      `Path "${filePath}" resolves outside the workspace root "${normalizedRoot}". Access denied.`
    );
  }
}

/**
 * Validates that a shell command does not contain dangerous patterns.
 * Throws if the command is considered unsafe.
 */
export function assertSafeCommand(command: string): void {
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(command)) {
      throw new Error(
        `Command rejected by policy layer: matches dangerous pattern ${pattern}. ` +
        `Command: "${command}"`
      );
    }
  }
}

/**
 * Allowed DAP evaluation contexts.
 * "hover" and "watch" are read-only and safe.
 * "repl" is blocked because it can execute arbitrary code in the debuggee.
 */
const DAP_ALLOWED_EVAL_CONTEXTS = new Set(['hover', 'watch']);

/**
 * Validates that a DAP evaluation context is safe.
 * Blocks the "repl" context which can mutate debuggee state.
 */
export function assertSafeEvalContext(context: string): void {
  if (!DAP_ALLOWED_EVAL_CONTEXTS.has(context)) {
    throw new Error(
      `DAP evaluation context "${context}" is not allowed by policy. ` +
      `Allowed contexts: ${[...DAP_ALLOWED_EVAL_CONTEXTS].join(', ')}. ` +
      `The "repl" context is blocked because it can execute arbitrary code in the debuggee.`
    );
  }
}
