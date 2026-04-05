/**
 * Debugger Client Interface
 *
 * Defines the contract for different debugging protocols (DAP, V8/CDP)
 * so they can be swapped transparently by the MCP tools.
 */

export interface DebuggerThread {
  id: number | string;
  name: string;
}

export interface DebuggerStackFrame {
  id: number | string;
  name: string;
  source: string | null;
  line: number;
  column: number;
}

export interface DebuggerScope {
  name: string;
  variablesReference: number | string;
  expensive: boolean;
}

export interface DebuggerVariable {
  name: string;
  value: string;
  type: string | null;
  variablesReference: number | string;
  children?: DebuggerVariable[];
}

export interface DebuggerSnapshot {
  stoppedReason: string | null;
  threads: DebuggerThread[];
  callStack: DebuggerStackFrame[];
  scopes: DebuggerScope[];
  variables: DebuggerVariable[];
}

export interface DebuggerClient {
  /** Establish connection to the debug target. */
  connect(): Promise<{ capabilities: any }>;

  /** Cleanly disconnect from the target. */
  disconnect(): Promise<void>;

  /** Whether the client is currently connected. */
  get isConnected(): boolean;

  /** Fetch a full snapshot of the current state. */
  getSnapshot(
    threadId?: number | string,
    frameIndex?: number,
    maxVariables?: number,
    variableDepth?: number
  ): Promise<DebuggerSnapshot>;

  /** Evaluate an expression in the context of the paused program. */
  evaluate(
    expression: string,
    frameId?: number | string,
    context?: 'watch' | 'hover' | 'repl'
  ): Promise<{ result: string; type: string | null; variablesReference: number | string }>;

  /** Execute a step or resume command. Resolves when paused again, or times out. */
  stepCommand(
    command: 'continue' | 'next' | 'stepIn' | 'stepOut', 
    threadId?: number | string
  ): Promise<{ stoppedReason: string | null }>;
}
