# Debugging MCP User Guide

This guide will walk you through utilizing the **Debugging MCP Server** with an LLM host to efficiently diagnose and troubleshoot your applications.

## Workflows

The server is designed for modular debugging. Here is the recommended flow when confronted with an error:

### 1. The "Debug Error" Workflow
When an error occurs, trigger the `debug-error` prompt provided by the server. Provide the error message or stack trace as context.

The LLM will automatically perform these steps:
1. Parse the error and find the affected files.
2. Search the codebase using `search_codebase` to find the failing function.
3. Check `get_recent_commits` to see if someone recently broke this logic.
4. If a live debug session is available, it will use `inspect_runtime_state`.
5. Formulate a hypothesis and suggest a fix.

### 2. Live Debugging Workflow (DAP & V8 CDP)

To let the LLM inspect real variables while your code is paused:

1. **Start your app in debug mode.**
   For Node.js (V8 Inspector CDP), run your app with the inspect flag:
   ```bash
   node --inspect-brk=9229 app.js
   ```

2. **Connect the Debugger Client.**
   Have the LLM call the `connect_dap` tool. The MCP Server will automatically detect whether the target port is using DAP or V8 Inspector and switch protocols accordingly.
   * `port`: 9229 (or your target port)

3. **Inspect.**
   Once connected and your app hits a breakpoint, use `inspect_runtime_state`. The LLM will receive a formatted dump of the current thread, call stack, variables, and closures.

4. **Navigate Execution (Stepping).**
   Use `step_debugger` with an action (`continue`, `next`, `stepIn`, `stepOut`). The server will execute the command and wait up to 3 seconds for the application to pause again at the next line, returning the new paused state.

5. **Evaluate.**
   Use `evaluate_expression` (e.g. `user.id`) to dig deeper into objects that weren't fully expanded in the snapshot. You are restricted to safe evaluate modes to prevent unintended mutations.

6. **Disconnect.**
   Use `disconnect_dap` to let the debugger continue freely or shut down the connection cleanly.

### 3. Finding Regression Causes
Use the `correlate-failure` prompt when something that used to work suddenly drops. You just describe the failure, and the LLM will scan `get_recent_commits` with diffs turned on to rank suspect commits.

## Integrating With OpenClaw & VS Code

Because this server connects purely over `stdio`, you can register it in VS Code or agent environments like OpenClaw directly. 

**Example OpenClaw Server Config:**
```json
{
  "mcpServers": {
    "debugging": {
      "command": "node",
      "args": ["c:/Users/luisc/Documents/MCP/debugging mcp/build/index.js"]
    }
  }
}
```

## Security Best Practices

- Make sure you are running the server in the directory you want to isolate (the Workspace Root).
- The Policy layer prevents paths like `../../` from leaking outside the workspace.
- The `run_tests` tool requires you (or the agent explicitly) to pass `confirm: true`. Do not bypass this if you are letting an agent run autonomously.
