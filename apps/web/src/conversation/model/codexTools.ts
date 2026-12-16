/**
 * Codex's tool steps as the page names them (Spec 2410, R6.4, R7.2). Tower sends each with a name of its
 * own beginning `codex.` (never a Claude Code tool's name) and an input it built from named fields:
 *
 * | name | input |
 * |---|---|
 * | `codex.command` | `command`; `status`, `exit_code` when the record gives them |
 * | `codex.file-change` | `changes`: `{ path, kind: 'add' \| 'delete' \| 'update', diff? }[]`; `status` |
 * | `codex.patch` | `patch`: the patch text |
 * | `codex.plan` | `text`; or `explanation` and `steps: { step, status }[]` |
 * | `codex.mcp` | `server`, `tool`, `status`; `arguments` |
 * | `codex.web-search` | `query` |
 * | `codex.tool` | `name`; `arguments` or `input` |
 *
 * Here, apart from the cards (`tools/Codex.tsx`), so the closed line's words come with the item model.
 */

const LABELS: Readonly<Record<string, string>> = {
  'codex.command': 'Command',
  'codex.file-change': 'File change',
  'codex.patch': 'Patch',
  'codex.plan': 'Plan',
  'codex.mcp': 'MCP',
  'codex.web-search': 'Web search',
  'codex.tool': 'Tool',
};

/** The words a Codex step is named by; null for a name that is not Codex's. */
export function codexToolLabel(name: string): string | null {
  return Object.hasOwn(LABELS, name) ? LABELS[name] : null;
}

function fields(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A file change's files, as sent. */
export interface CodexFileChange {
  path: string;
  kind: 'add' | 'delete' | 'update';
  diff: string | null;
}

export function codexFileChanges(input: unknown): CodexFileChange[] {
  const changes = fields(input).changes;
  if (!Array.isArray(changes)) return [];
  return changes.flatMap(change => {
    const { path, kind, diff } = fields(change);
    if (typeof path !== 'string' || (kind !== 'add' && kind !== 'delete' && kind !== 'update')) return [];
    return [{ path, kind, diff: typeof diff === 'string' ? diff : null }];
  });
}

/** The files a patch names (`*** Add File: <path>` and the like), in order. */
export function patchFiles(patch: string): string[] {
  const files: string[] = [];
  for (const line of patch.split('\n')) {
    const found = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    if (found !== null) files.push(found[1].trim());
  }
  return files;
}

function andMore(first: string | undefined, count: number): string {
  if (first === undefined) return '';
  return count > 1 ? `${first} (and ${count - 1} more)` : first;
}

/** A Codex step's one-line detail on its closed line: its command, files, query, tool. */
export function codexToolDetail(name: string, input: unknown): string {
  const given = fields(input);
  switch (name) {
    case 'codex.command':
      return text(given.command);
    case 'codex.file-change': {
      const files = codexFileChanges(input);
      return andMore(files[0]?.path, files.length);
    }
    case 'codex.patch': {
      const files = patchFiles(text(given.patch));
      return andMore(files[0], files.length);
    }
    case 'codex.plan':
      return text(given.explanation) || text(given.text);
    case 'codex.mcp':
      return [text(given.server), text(given.tool)].filter(part => part !== '').join('.');
    case 'codex.web-search':
      return text(given.query);
    case 'codex.tool':
      return text(given.name);
    default:
      return '';
  }
}
