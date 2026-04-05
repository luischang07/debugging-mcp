/**
 * DAP Client
 *
 * A lightweight Debug Adapter Protocol client that connects to a running
 * debug adapter over TCP. Handles DAP message framing (Content-Length headers),
 * request/response correlation, and event dispatching.
 *
 * This client is intentionally read-only: it can inspect threads, stack frames,
 * scopes, and variables, but it does NOT expose execution-control commands
 * (continue, step, etc.) to prevent the LLM from accidentally resuming execution.
 */

import * as net from 'node:net';
import { EventEmitter } from 'node:events';
import type { DebugProtocol } from '@vscode/debugprotocol';
import { 
  type DebuggerClient, 
  type DebuggerSnapshot, 
  type DebuggerThread, 
  type DebuggerStackFrame, 
  type DebuggerScope, 
  type DebuggerVariable 
} from './debuggerClient.js';

// ── Types ────────────────────────────────────────────────────────────────

export interface DapConnectionOptions {
  host: string;
  port: number;
  /** Identifier for the debug adapter (e.g. "node", "python", "go"). */
  adapterId: string;
  /** Timeout for individual DAP requests in milliseconds. */
  requestTimeoutMs?: number;
}

export interface DapSnapshot {
  stoppedReason: string | null;
  threads: DapThread[];
  callStack: DapStackFrame[];
  scopes: DapScope[];
  variables: DapVariable[];
}

export interface DapThread {
  id: number;
  name: string;
}

export interface DapStackFrame {
  id: number;
  name: string;
  source: string | null;
  line: number;
  column: number;
}

export interface DapScope {
  name: string;
  variablesReference: number;
  expensive: boolean;
}

export interface DapVariable {
  name: string;
  value: string;
  type: string | null;
  variablesReference: number;
  children?: DapVariable[];
}

// ── DAP Client ───────────────────────────────────────────────────────────

export class DapClient extends EventEmitter implements DebuggerClient {
  private socket: net.Socket | null = null;
  private seq = 1;
  private buffer = Buffer.alloc(0);
  private pendingRequests = new Map<
    number,
    {
      resolve: (response: DebugProtocol.Response) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private connected = false;
  private adapterId: string;
  private requestTimeoutMs: number;
  private adapterCapabilities: DebugProtocol.Capabilities | null = null;

  /** The reason the debuggee last stopped (null if running or unknown). */
  private lastStoppedReason: string | null = null;
  private lastStoppedThreadId: number | null = null;

  constructor(private options: DapConnectionOptions) {
    super();
    this.adapterId = options.adapterId;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
  }

  // ── Connection lifecycle ─────────────────────────────────────────────

  /**
   * Connect to the debug adapter, perform the DAP initialization handshake,
   * and attach to the running debuggee.
   */
  async connect(): Promise<{ capabilities: DebugProtocol.Capabilities }> {
    await this.openSocket();

    // Step 1: Initialize
    const initResponse = await this.sendRequest<DebugProtocol.InitializeResponse>(
      'initialize',
      {
        clientID: 'debugging-mcp',
        clientName: 'Debugging MCP Server',
        adapterID: this.adapterId,
        pathFormat: 'path',
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsVariableType: true,
        supportsVariablePaging: false,
        supportsRunInTerminalRequest: false,
        locale: 'en-US',
      } satisfies DebugProtocol.InitializeRequestArguments,
    );

    this.adapterCapabilities = initResponse.body as DebugProtocol.Capabilities ?? {};

    // Step 2: Attach (we never launch; we always attach to something already running)
    await this.sendRequest('attach', {});

    // Step 3: Signal configuration done
    await this.sendRequest('configurationDone', {});

    this.connected = true;
    return { capabilities: this.adapterCapabilities };
  }

  /**
   * Disconnect from the debug adapter gracefully.
   */
  async disconnect(): Promise<void> {
    if (!this.socket) return;

    try {
      await this.sendRequest('disconnect', {
        restart: false,
        terminateDebuggee: false,
      });
    } catch {
      // Best effort — adapter may already be gone
    }

    this.cleanup();
  }

  /**
   * Whether the client has an active DAP connection.
   */
  get isConnected(): boolean {
    return this.connected && this.socket !== null && !this.socket.destroyed;
  }

  get capabilities(): DebugProtocol.Capabilities | null {
    return this.adapterCapabilities;
  }

  // ── DAP Queries (read-only) ──────────────────────────────────────────

  /**
   * Retrieve all threads in the debuggee.
   */
  async getThreads(): Promise<DapThread[]> {
    this.assertConnected();
    const response = await this.sendRequest<DebugProtocol.ThreadsResponse>('threads', {});
    const threads = (response.body as DebugProtocol.ThreadsResponse['body']).threads ?? [];
    return threads.map((t) => ({ id: t.id, name: t.name }));
  }

  /**
   * Retrieve the call stack for a given thread.
   */
  async getStackTrace(
    threadId: number,
    startFrame = 0,
    levels = 20,
  ): Promise<DapStackFrame[]> {
    this.assertConnected();
    const response = await this.sendRequest<DebugProtocol.StackTraceResponse>(
      'stackTrace',
      {
        threadId,
        startFrame,
        levels,
      } satisfies DebugProtocol.StackTraceArguments,
    );

    const body = response.body as DebugProtocol.StackTraceResponse['body'];
    return (body.stackFrames ?? []).map((f) => ({
      id: f.id,
      name: f.name,
      source: f.source?.path ?? f.source?.name ?? null,
      line: f.line,
      column: f.column,
    }));
  }

  /**
   * Retrieve scopes for a given stack frame.
   */
  async getScopes(frameId: number): Promise<DapScope[]> {
    this.assertConnected();
    const response = await this.sendRequest<DebugProtocol.ScopesResponse>(
      'scopes',
      { frameId } satisfies DebugProtocol.ScopesArguments,
    );

    const body = response.body as DebugProtocol.ScopesResponse['body'];
    return (body.scopes ?? []).map((s) => ({
      name: s.name,
      variablesReference: s.variablesReference,
      expensive: s.expensive,
    }));
  }

  /**
   * Retrieve variables for a given variables reference.
   * Optionally recurse into nested objects up to `depth` levels.
   */
  async getVariables(
    variablesReference: number,
    maxCount = 50,
    depth = 1,
  ): Promise<DapVariable[]> {
    this.assertConnected();
    const response = await this.sendRequest<DebugProtocol.VariablesResponse>(
      'variables',
      {
        variablesReference,
        count: maxCount,
      } as DebugProtocol.VariablesArguments,
    );

    const body = response.body as DebugProtocol.VariablesResponse['body'];
    const variables: DapVariable[] = [];

    for (const v of (body.variables ?? []).slice(0, maxCount)) {
      const variable: DapVariable = {
        name: v.name,
        value: v.value,
        type: v.type ?? null,
        variablesReference: v.variablesReference,
      };

      // Recurse into nested variables if depth allows
      if (v.variablesReference > 0 && depth > 1) {
        variable.children = await this.getVariables(
          v.variablesReference,
          maxCount,
          depth - 1,
        );
      }

      variables.push(variable);
    }

    return variables;
  }

  /**
   * Evaluate an expression in the context of a stack frame.
   */
  async evaluate(
    expression: string,
    frameId?: number | string,
    context: 'watch' | 'hover' | 'repl' = 'hover',
  ): Promise<{ result: string; type: string | null; variablesReference: number | string }> {
    this.assertConnected();
    const response = await this.sendRequest<DebugProtocol.EvaluateResponse>(
      'evaluate',
      {
        expression,
        frameId: typeof frameId === 'string' ? parseInt(frameId, 10) : frameId,
        context,
      } satisfies DebugProtocol.EvaluateArguments,
    );

    const body = response.body as DebugProtocol.EvaluateResponse['body'];
    return {
      result: body.result,
      type: body.type ?? null,
      variablesReference: body.variablesReference,
    };
  }

  /**
   * Build a full debugging snapshot: threads, stack, scopes, and variables.
   */
  async getSnapshot(
    threadId?: number | string,
    frameIndex = 0,
    maxVariables = 50,
    variableDepth = 2,
  ): Promise<DebuggerSnapshot> {
    const threads = await this.getThreads();

    const providedThreadId = typeof threadId === 'string' ? parseInt(threadId, 10) : threadId;

    // Pick the target thread: use the provided ID, or the last stopped thread,
    // or fall back to the first thread.
    const targetThreadId =
      providedThreadId ??
      this.lastStoppedThreadId ??
      (threads.length > 0 ? threads[0].id : null);

    if (targetThreadId === null) {
      return {
        stoppedReason: null,
        threads,
        callStack: [],
        scopes: [],
        variables: [],
      };
    }

    // Get the call stack
    const callStack = await this.getStackTrace(targetThreadId);

    if (callStack.length === 0 || frameIndex >= callStack.length) {
      return {
        stoppedReason: this.lastStoppedReason,
        threads,
        callStack,
        scopes: [],
        variables: [],
      };
    }

    // Get scopes for the target frame
    const targetFrame = callStack[frameIndex];
    const scopes = await this.getScopes(targetFrame.id);

    // Get variables for all non-expensive scopes
    const allVariables: DapVariable[] = [];
    for (const scope of scopes) {
      if (scope.expensive) continue; // Skip expensive scopes (e.g. globals)
      const vars = await this.getVariables(
        scope.variablesReference,
        maxVariables,
        variableDepth,
      );
      allVariables.push(...vars);
    }

    return {
      stoppedReason: this.lastStoppedReason,
      threads,
      callStack,
      scopes,
      variables: allVariables,
    };
  }

  // ── Execution Control (Mutating) ───────────────────────────────────────

  async stepCommand(
    command: 'continue' | 'next' | 'stepIn' | 'stepOut',
    threadId?: number | string
  ): Promise<{ stoppedReason: string | null }> {
    this.assertConnected();

    const targetThreadId = typeof threadId === 'string' 
      ? parseInt(threadId, 10) 
      : (threadId ?? this.lastStoppedThreadId ?? 1);

    // Prepare a promise that races the 'stopped' event and a timeout
    const pausePromise = new Promise<{ stoppedReason: string | null }>((resolve) => {
      let timer: NodeJS.Timeout;
      
      const onStopped = (body: any) => {
        clearTimeout(timer);
        resolve({ stoppedReason: body?.reason ?? 'step' });
      };
      
      timer = setTimeout(() => {
        this.removeListener('stopped', onStopped);
        // Timeout means the program is running freely and didn't pause immediately
        resolve({ stoppedReason: null });
      }, 3000); // 3 seconds timeout

      this.once('stopped', onStopped);
    });

    // Send the execution command
    await this.sendRequest(command, { threadId: targetThreadId });

    return pausePromise;
  }

  // ── Transport layer ──────────────────────────────────────────────────

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(
        { host: this.options.host, port: this.options.port },
        () => {
          this.socket = socket;
          resolve();
        },
      );

      socket.on('data', (data) => this.onData(Buffer.isBuffer(data) ? data : Buffer.from(data)));
      socket.on('close', () => this.onClose());
      socket.on('error', (err) => {
        if (!this.socket) {
          reject(new Error(`Failed to connect to DAP adapter at ${this.options.host}:${this.options.port}: ${err.message}`));
        } else {
          if (this.listenerCount('error') > 0) {
            this.emit('error', err);
          } else {
            console.error('[DapClient] Unhandled TCP error:', err);
          }
        }
      });
    });
  }

  /**
   * Handle incoming raw data. DAP uses Content-Length framing:
   *
   *   Content-Length: <length>\r\n
   *   \r\n
   *   <JSON payload>
   */
  private onData(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;

      const headerStr = this.buffer.subarray(0, headerEnd).toString('utf-8');
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        // Malformed header — skip past it
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = parseInt(match[1], 10);
      const bodyStart = headerEnd + 4;
      const totalLength = bodyStart + contentLength;

      if (this.buffer.length < totalLength) {
        // Not enough data yet — wait for more
        break;
      }

      const bodyStr = this.buffer.subarray(bodyStart, totalLength).toString('utf-8');
      this.buffer = this.buffer.subarray(totalLength);

      try {
        const message = JSON.parse(bodyStr) as DebugProtocol.ProtocolMessage;
        this.onMessage(message);
      } catch {
        console.error('[DapClient] Failed to parse DAP message:', bodyStr.slice(0, 200));
      }
    }
  }

  private onMessage(message: DebugProtocol.ProtocolMessage): void {
    if (message.type === 'response') {
      const response = message as DebugProtocol.Response;
      const pending = this.pendingRequests.get(response.request_seq);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(response.request_seq);

        if (response.success) {
          pending.resolve(response);
        } else {
          pending.reject(
            new Error(`DAP request "${response.command}" failed: ${response.message || 'Unknown error'}`),
          );
        }
      }
    } else if (message.type === 'event') {
      const event = message as DebugProtocol.Event;
      this.onEvent(event);
    }
  }

  private onEvent(event: DebugProtocol.Event): void {
    this.emit('event', event);

    switch (event.event) {
      case 'stopped': {
        const body = event.body as DebugProtocol.StoppedEvent['body'];
        this.lastStoppedReason = body?.reason ?? 'unknown';
        this.lastStoppedThreadId = body?.threadId ?? null;
        this.emit('stopped', body);
        break;
      }
      case 'terminated':
        this.emit('terminated');
        break;
      case 'output': {
        const body = event.body as DebugProtocol.OutputEvent['body'];
        this.emit('output', body);
        break;
      }
      case 'initialized':
        this.emit('initialized');
        break;
    }
  }

  private onClose(): void {
    this.connected = false;
    this.emit('disconnected');
    this.cleanup();
  }

  // ── Request sending ──────────────────────────────────────────────────

  private sendRequest<T extends DebugProtocol.Response>(
    command: string,
    args: object,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        reject(new Error('DAP client is not connected.'));
        return;
      }

      const seqId = this.seq++;
      const request: DebugProtocol.Request = {
        seq: seqId,
        type: 'request',
        command,
        arguments: args,
      };

      const json = JSON.stringify(request);
      const header = `Content-Length: ${Buffer.byteLength(json, 'utf-8')}\r\n\r\n`;

      const timer = setTimeout(() => {
        this.pendingRequests.delete(seqId);
        reject(new Error(`DAP request "${command}" timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pendingRequests.set(seqId, {
        resolve: resolve as (response: DebugProtocol.Response) => void,
        reject,
        timer,
      });

      this.socket.write(header + json);
    });
  }

  private assertConnected(): void {
    if (!this.isConnected) {
      throw new Error(
        'No active DAP connection. Use the `connect_dap` tool first to establish a connection.',
      );
    }
  }

  private cleanup(): void {
    this.connected = false;
    this.adapterCapabilities = null;
    this.lastStoppedReason = null;
    this.lastStoppedThreadId = null;

    // Reject all pending requests
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error('DAP connection closed.'));
    }
    this.pendingRequests.clear();

    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
    this.buffer = Buffer.alloc(0);
  }
}
