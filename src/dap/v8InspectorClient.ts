/**
 * V8 Inspector Client
 *
 * Direct support for the V8 Inspector Protocol (CDP) over WebSockets.
 * Allows the MCP server to connect directly to `node --inspect`.
 */

import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import axios from 'axios';
import { 
  type DebuggerClient, 
  type DebuggerSnapshot, 
  type DebuggerThread, 
  type DebuggerStackFrame, 
  type DebuggerScope, 
  type DebuggerVariable 
} from './debuggerClient.js';

export interface V8ConnectionOptions {
  host: string;
  port: number;
  requestTimeoutMs?: number;
}

export class V8InspectorClient extends EventEmitter implements DebuggerClient {
  private ws: WebSocket | null = null;
  private messageId = 1;
  private pendingRequests = new Map<number, { resolve: (res: any) => void; reject: (err: any) => void; timer: any }>();
  private connected = false;
  private requestTimeoutMs: number;
  
  /** Current execution context info captured during pause. */
  private pausedCallFrames: any[] | null = null;
  private pausedReason: string | null = null;

  constructor(private options: V8ConnectionOptions) {
    super();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
  }

  // ── Connection lifecycle ─────────────────────────────────────────────

  async connect(): Promise<{ capabilities: any }> {
    const { host, port } = this.options;
    
    // 1. Discover the WebSocket URL
    let wsUrl: string;
    try {
      const response = await axios.get(`http://${host}:${port}/json/list`, { timeout: 2000 });
      const targets = response.data;
      if (!Array.isArray(targets) || targets.length === 0) {
        throw new Error('No debug targets found at the specified port.');
      }
      wsUrl = targets[0].webSocketDebuggerUrl;
      if (!wsUrl) {
        throw new Error('Target found but webSocketDebuggerUrl is missing.');
      }
    } catch (err: any) {
      throw new Error(`Failed to discover V8 inspector at ${host}:${port}: ${err.message}`);
    }

    // 2. Connect via WebSocket
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(wsUrl);

      this.ws.on('open', async () => {
        try {
          // First mark as connected so `this.send` can pass the assertion
          this.connected = true;

          // Enable required domains
          await this.send('Debugger.enable', {});
          await this.send('Runtime.enable', {});
          
          resolve({ capabilities: { supportsV8: true } });
        } catch (err) {
          this.connected = false;
          reject(err);
        }
      });

      this.ws.on('message', (data) => this.onMessage(data.toString()));
      this.ws.on('error', (err) => {
        if (!this.connected) {
          reject(err);
        } else {
          // If there are no listeners, emitting 'error' crashes Node.js.
          if (this.listenerCount('error') > 0) {
            this.emit('error', err);
          } else {
            console.error('[V8InspectorClient] Unhandled WebSocket error:', err);
          }
        }
      });
      this.ws.on('close', () => this.onClose());
    });
  }

  async disconnect(): Promise<void> {
    if (this.ws) {
      this.ws.close();
    }
    this.cleanup();
  }

  get isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  // ── CDP Queries (read-only) ──────────────────────────────────────────

  async getSnapshot(
    _threadId?: string | number,
    frameIndex = 0,
    maxVariables = 50,
    variableDepth = 2
  ): Promise<DebuggerSnapshot> {
    this.assertConnected();

    // If not paused, we can't get a full stack/variables snapshot in CDP easily
    if (!this.pausedCallFrames) {
      return {
        stoppedReason: null,
        threads: [{ id: 1, name: 'Main Thread' }],
        callStack: [],
        scopes: [],
        variables: [],
      };
    }

    const frames = this.pausedCallFrames;
    const callStack: DebuggerStackFrame[] = frames.map((f, i) => ({
      id: f.callFrameId,
      name: f.functionName || '(anonymous)',
      source: f.location?.scriptId || null, // Simplified
      line: f.location?.lineNumber + 1 || 0,
      column: f.location?.columnNumber + 1 || 0,
    }));

    if (frameIndex >= frames.length) {
      return {
        stoppedReason: this.pausedReason,
        threads: [{ id: 1, name: 'Main Thread' }],
        callStack,
        scopes: [],
        variables: [],
      };
    }

    const targetFrame = frames[frameIndex];
    const scopes: DebuggerScope[] = targetFrame.scopeChain.map((s: any, idx: number) => ({
      name: s.type,
      variablesReference: s.object.objectId,
      expensive: s.type === 'global',
    }));

    const variables: DebuggerVariable[] = [];
    for (const scope of scopes) {
      if (scope.expensive) continue;
      const vars = await this.resolveProperties(scope.variablesReference as string, maxVariables, variableDepth);
      variables.push(...vars);
    }

    return {
      stoppedReason: this.pausedReason,
      threads: [{ id: 1, name: 'Main Thread' }],
      callStack,
      scopes,
      variables,
    };
  }

  async evaluate(
    expression: string,
    frameId?: string | number,
    context: 'watch' | 'hover' | 'repl' = 'hover'
  ): Promise<{ result: string; type: string | null; variablesReference: string | number }> {
    this.assertConnected();

    const params: any = {
      expression,
      silent: true,
      returnByValue: false,
    };

    if (frameId) {
      params.callFrameId = frameId.toString();
    }

    const res = frameId 
      ? await this.send('Debugger.evaluateOnCallFrame', params)
      : await this.send('Runtime.evaluate', params);

    const result = res.result;
    return {
      result: result.description || String(result.value),
      type: result.type || null,
      variablesReference: result.objectId || 0,
    };
  }

  // ── Execution Control (Mutating) ───────────────────────────────────────

  async stepCommand(
    command: 'continue' | 'next' | 'stepIn' | 'stepOut',
    _threadId?: number | string
  ): Promise<{ stoppedReason: string | null }> {
    this.assertConnected();

    let cdpCommand = '';
    switch (command) {
      case 'continue': cdpCommand = 'Debugger.resume'; break;
      case 'next': cdpCommand = 'Debugger.stepOver'; break;
      case 'stepIn': cdpCommand = 'Debugger.stepInto'; break;
      case 'stepOut': cdpCommand = 'Debugger.stepOut'; break;
    }

    const pausePromise = new Promise<{ stoppedReason: string | null }>((resolve) => {
      let timer: NodeJS.Timeout;

      const onStopped = (params: any) => {
        clearTimeout(timer);
        resolve({ stoppedReason: params?.reason ?? 'step' });
      };

      timer = setTimeout(() => {
        this.removeListener('stopped', onStopped);
        // Timeout means the program is running freely and didn't pause immediately
        resolve({ stoppedReason: null });
      }, 3000); // 3 seconds timeout

      this.once('stopped', onStopped);
    });

    await this.send(cdpCommand, {});

    return pausePromise;
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async resolveProperties(objectId: string, maxCount: number, depth: number): Promise<DebuggerVariable[]> {
    if (depth <= 0) return [];

    const res = await this.send('Runtime.getProperties', {
      objectId,
      ownProperties: true,
    });

    const vars: DebuggerVariable[] = [];
    for (const prop of (res.result || []).slice(0, maxCount)) {
      if (!prop.enumerable || !prop.value) continue;

      const variable: DebuggerVariable = {
        name: prop.name,
        value: prop.value.description || String(prop.value.value),
        type: prop.value.type || null,
        variablesReference: prop.value.objectId || 0,
      };

      if (prop.value.objectId && depth > 1) {
        variable.children = await this.resolveProperties(prop.value.objectId, maxCount, depth - 1);
      }

      vars.push(variable);
    }
    return vars;
  }

  private onMessage(data: string) {
    const msg = JSON.parse(data);

    if (msg.id) {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message));
        else pending.resolve(msg.result);
      }
    } else if (msg.method === 'Debugger.paused') {
      this.pausedCallFrames = msg.params.callFrames;
      this.pausedReason = msg.params.reason;
      this.emit('stopped', msg.params);
    } else if (msg.method === 'Debugger.resumed') {
      this.pausedCallFrames = null;
      this.pausedReason = null;
      this.emit('resumed');
    }
  }

  private send(method: string, params: any): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.isConnected) return reject(new Error('V8 Inspector not connected.'));
      
      const id = this.messageId++;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`V8 request "${method}" timed out`));
      }, this.requestTimeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timer });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  private assertConnected() {
    if (!this.isConnected) throw new Error('V8 Inspector Client is not connected.');
  }

  private onClose() {
    this.connected = false;
    this.cleanup();
    this.emit('disconnected');
  }

  private cleanup() {
    this.pausedCallFrames = null;
    this.pausedReason = null;
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Connection closed.'));
    }
    this.pendingRequests.clear();
  }
}
