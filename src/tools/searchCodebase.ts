/**
 * search_codebase Tool
 * 
 * Fast text search across the workspace using Node.js built-in fs.
 * Falls back to a recursive file walk when ripgrep is not available.
 * Respects the policy layer for path containment.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { assertPathWithinWorkspace } from '../server/policy.js';
import { truncate } from '../server/normalizer.js';

const execAsync = promisify(exec);

/** File extensions to include in search by default. */
const SEARCHABLE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.json', '.md', '.yaml', '.yml',
  '.html', '.css', '.scss', '.py', '.go', '.rs', '.java', '.rb',
  '.sh', '.bash', '.zsh', '.env', '.toml', '.cfg', '.ini', '.xml',
  '.sql', '.graphql', '.proto', '.dockerfile',
]);

/** Directories to always skip. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '__pycache__',
  '.venv', 'venv', 'coverage', '.nyc_output', '.cache',
]);

interface SearchResult {
  file: string;
  line: number;
  content: string;
}

/**
 * Try to search with ripgrep first (much faster on large repos).
 * Returns null if rg is not found.
 */
async function searchWithRipgrep(
  query: string,
  workspaceRoot: string,
  maxResults: number,
  caseSensitive: boolean,
): Promise<SearchResult[] | null> {
  try {
    const caseFlag = caseSensitive ? '' : '-i';
    const cmd = `rg --json ${caseFlag} -m ${maxResults} -- "${query.replace(/"/g, '\\"')}"`;
    const { stdout } = await execAsync(cmd, {
      cwd: workspaceRoot,
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    });

    const results: SearchResult[] = [];
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed.type === 'match') {
          results.push({
            file: path.relative(workspaceRoot, parsed.data.path.text),
            line: parsed.data.line_number,
            content: parsed.data.lines.text.trim(),
          });
        }
      } catch {
        // Skip non-JSON lines
      }
    }
    return results;
  } catch (err: unknown) {
    // If rg is not found, fall through to manual search
    const error = err as { code?: string };
    if (error.code === 'ENOENT' || (err instanceof Error && err.message.includes('not found'))) {
      return null;
    }
    // rg found but returned non-zero (e.g. no matches) — return empty
    return [];
  }
}

/**
 * Fallback: recursive file walk search using built-in fs.
 */
async function searchManual(
  query: string,
  workspaceRoot: string,
  maxResults: number,
  caseSensitive: boolean,
): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  const queryToMatch = caseSensitive ? query : query.toLowerCase();

  async function walk(dir: string): Promise<void> {
    if (results.length >= maxResults) return;

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxResults) return;

      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          await walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SEARCHABLE_EXTENSIONS.has(ext) && entry.name.toLowerCase() !== 'dockerfile') continue;

        try {
          const filePath = path.join(dir, entry.name);
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const lines = content.split('\n');

          for (let i = 0; i < lines.length && results.length < maxResults; i++) {
            const lineContent = caseSensitive ? lines[i] : lines[i].toLowerCase();
            if (lineContent.includes(queryToMatch)) {
              results.push({
                file: path.relative(workspaceRoot, filePath),
                line: i + 1,
                content: lines[i].trim(),
              });
            }
          }
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(workspaceRoot);
  return results;
}

/**
 * Register the search_codebase tool on the MCP server.
 */
export function registerSearchCodebase(server: McpServer, workspaceRoot: string): void {
  server.registerTool(
    'search_codebase',
    {
      title: 'Search Codebase',
      description:
        'Fast text search across the workspace files. Uses ripgrep when available, ' +
        'falls back to a recursive file walk. Returns matching file paths, line numbers, ' +
        'and line content.',
      inputSchema: {
        query: z.string().describe('The text pattern to search for.'),
        case_sensitive: z
          .boolean()
          .optional()
          .default(false)
          .describe('Whether the search should be case-sensitive.'),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .default(50)
          .describe('Maximum number of results to return.'),
        path: z
          .string()
          .optional()
          .describe('Optional subdirectory to scope the search to (relative to workspace root).'),
      },
    },
    async ({ query, case_sensitive, max_results, path: subPath }) => {
      let searchRoot = workspaceRoot;
      if (subPath) {
        assertPathWithinWorkspace(subPath, workspaceRoot);
        searchRoot = path.resolve(workspaceRoot, subPath);
      }

      // Try ripgrep first
      let results = await searchWithRipgrep(query, searchRoot, max_results, case_sensitive);
      if (results === null) {
        // Fallback to manual search
        results = await searchManual(query, searchRoot, max_results, case_sensitive);
      }

      if (results.length === 0) {
        return {
          content: [{ type: 'text', text: `No results found for "${query}".` }],
        };
      }

      const formatted = results
        .map((r) => `${r.file}:${r.line}  ${r.content}`)
        .join('\n');

      return {
        content: [
          {
            type: 'text',
            text: truncate(
              `Found ${results.length} result(s) for "${query}":\n\n${formatted}`,
              8000,
            ),
          },
        ],
      };
    },
  );
}
