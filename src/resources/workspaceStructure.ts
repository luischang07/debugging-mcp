/**
 * workspace://structure Resource
 * 
 * Provides a dynamic map of the workspace directory tree.
 * Skips common non-essential directories (node_modules, .git, etc.)
 * and limits depth to keep the output concise.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** Directories to skip when building the tree. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '__pycache__',
  '.venv', 'venv', 'coverage', '.nyc_output', '.cache', '.turbo',
]);

/**
 * Build a text representation of the directory tree.
 */
async function buildTree(
  dir: string,
  prefix: string = '',
  maxDepth: number = 4,
  currentDepth: number = 0,
): Promise<string> {
  if (currentDepth >= maxDepth) {
    return `${prefix}... (max depth reached)\n`;
  }

  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return `${prefix}[unreadable]\n`;
  }

  // Sort: directories first, then files, alphabetically
  entries.sort((a, b) => {
    if (a.isDirectory() && !b.isDirectory()) return -1;
    if (!a.isDirectory() && b.isDirectory()) return 1;
    return a.name.localeCompare(b.name);
  });

  let result = '';
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isLast = i === entries.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const childPrefix = isLast ? '    ' : '│   ';

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        result += `${prefix}${connector}${entry.name}/ (skipped)\n`;
        continue;
      }
      result += `${prefix}${connector}${entry.name}/\n`;
      result += await buildTree(
        path.join(dir, entry.name),
        prefix + childPrefix,
        maxDepth,
        currentDepth + 1,
      );
    } else {
      result += `${prefix}${connector}${entry.name}\n`;
    }
  }

  return result;
}

/**
 * Register the workspace://structure resource on the MCP server.
 */
export function registerWorkspaceStructure(server: McpServer, workspaceRoot: string): void {
  server.registerResource(
    'workspace-structure',
    'workspace://structure',
    {
      title: 'Workspace Structure',
      description:
        'A dynamic directory tree of the workspace. Excludes common non-essential ' +
        'directories like node_modules and .git. Limited to 4 levels deep.',
      mimeType: 'text/plain',
    },
    async (uri) => {
      const tree = await buildTree(workspaceRoot);
      return {
        contents: [
          {
            uri: uri.href,
            text: `Workspace: ${workspaceRoot}\n\n${tree}`,
          },
        ],
      };
    },
  );
}
