/**
 * workspace://logs Resource
 * 
 * Provides real-time access to application logs found in the workspace.
 * Scans common log directories and returns the most recent log entries.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { truncate } from '../server/normalizer.js';

/** Common log file locations to scan. */
const LOG_CANDIDATES = [
  'logs',
  'log',
  '.log',
  'tmp/logs',
  'var/log',
];

/** Log file extensions. */
const LOG_EXTENSIONS = new Set(['.log', '.err', '.out']);

/**
 * Find all log files in the workspace.
 */
async function findLogFiles(workspaceRoot: string): Promise<string[]> {
  const logFiles: string[] = [];

  for (const candidate of LOG_CANDIDATES) {
    const dir = path.join(workspaceRoot, candidate);
    try {
      const stat = await fs.promises.stat(dir);
      if (stat.isDirectory()) {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isFile() && LOG_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
            logFiles.push(path.join(dir, entry.name));
          }
        }
      } else if (stat.isFile()) {
        logFiles.push(dir);
      }
    } catch {
      // Directory doesn't exist, skip
    }
  }

  // Also check for log files in the workspace root
  try {
    const rootEntries = await fs.promises.readdir(workspaceRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.isFile() && LOG_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        logFiles.push(path.join(workspaceRoot, entry.name));
      }
    }
  } catch {
    // Skip
  }

  return logFiles;
}

/**
 * Read the tail of a log file (last N lines).
 */
async function tailFile(filePath: string, lines: number = 50): Promise<string> {
  try {
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const allLines = content.split('\n');
    const tail = allLines.slice(-lines).join('\n');
    return tail;
  } catch {
    return '[unreadable]';
  }
}

/**
 * Register the workspace://logs resource on the MCP server.
 */
export function registerWorkspaceLogs(server: McpServer, workspaceRoot: string): void {
  server.registerResource(
    'workspace-logs',
    'workspace://logs',
    {
      title: 'Workspace Logs',
      description:
        'Real-time access to application log files found in the workspace. ' +
        'Scans common log directories and returns the most recent entries.',
      mimeType: 'text/plain',
    },
    async (uri) => {
      const logFiles = await findLogFiles(workspaceRoot);

      if (logFiles.length === 0) {
        return {
          contents: [
            {
              uri: uri.href,
              text: 'No log files found in the workspace.',
            },
          ],
        };
      }

      const sections: string[] = [`Found ${logFiles.length} log file(s):\n`];

      for (const logFile of logFiles) {
        const relativePath = path.relative(workspaceRoot, logFile);
        const tail = await tailFile(logFile);
        sections.push(
          `── ${relativePath} ──\n${truncate(tail, 2000)}\n`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            text: truncate(sections.join('\n'), 8000),
          },
        ],
      };
    },
  );
}
