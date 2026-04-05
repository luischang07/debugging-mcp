/**
 * Normalizer
 * 
 * Converts raw debugging context (stack traces, log lines, error objects)
 * into a compact, structured format that is easy for an LLM to reason over.
 */

export interface NormalizedError {
  message: string;
  type: string;
  stackFrames: StackFrame[];
  rawTrace?: string;
}

export interface StackFrame {
  file: string;
  line: number | null;
  column: number | null;
  functionName: string;
}

/**
 * Parse a stack trace string into structured StackFrame objects.
 * Handles both V8 (Node/Chrome) and Firefox/Safari style traces.
 */
export function parseStackTrace(trace: string): StackFrame[] {
  const frames: StackFrame[] = [];
  const lines = trace.split('\n');

  // V8 style: "    at functionName (file:line:col)"
  const v8Regex = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/;

  // Firefox style: "functionName@file:line:col"
  const firefoxRegex = /^(.+?)@(.+?):(\d+):(\d+)$/;

  for (const line of lines) {
    let match = v8Regex.exec(line);
    if (match) {
      frames.push({
        functionName: match[1] || '<anonymous>',
        file: match[2],
        line: parseInt(match[3], 10),
        column: parseInt(match[4], 10),
      });
      continue;
    }

    match = firefoxRegex.exec(line);
    if (match) {
      frames.push({
        functionName: match[1] || '<anonymous>',
        file: match[2],
        line: parseInt(match[3], 10),
        column: parseInt(match[4], 10),
      });
    }
  }

  return frames;
}

/**
 * Normalize a raw error string or object into a structured NormalizedError.
 */
export function normalizeError(raw: string): NormalizedError {
  const lines = raw.split('\n');
  const firstLine = lines[0] || 'Unknown error';

  // Try to extract error type and message (e.g., "TypeError: Cannot read property...")
  const typeMatch = /^(\w+Error):\s*(.+)$/.exec(firstLine);

  return {
    type: typeMatch ? typeMatch[1] : 'Error',
    message: typeMatch ? typeMatch[2] : firstLine,
    stackFrames: parseStackTrace(raw),
    rawTrace: raw,
  };
}

/**
 * Truncate text to a maximum length, appending an ellipsis if truncated.
 * Useful for keeping LLM context concise.
 */
export function truncate(text: string, maxLength: number = 5000): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '\n... [truncated]';
}
