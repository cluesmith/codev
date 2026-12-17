// @vitest-environment node
/**
 * Issue #2401: `DecisionsPanel` does not bring the terminal's code with it. Built as a host that embeds
 * these views builds it (its entry the panel, React its own), the first chunk and every chunk it imports
 * hold no xterm and no `AgentPane`; those are in a chunk loaded only by the import at the first Open.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import type { Rollup } from 'vite';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '../..');

let chunks: Rollup.OutputChunk[] = [];

beforeAll(async () => {
  const result = await build({
    configFile: false,
    root: WEB,
    mode: 'production',
    logLevel: 'silent',
    plugins: [react()],
    build: {
      write: false,
      lib: { entry: 'src/machine/DecisionsPanel.tsx', formats: ['es'], fileName: 'decisions-panel' },
      rollupOptions: { external: [/^react(\/|$)/, /^react-dom(\/|$)/] },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
  chunks = outputs.flatMap((out) => out.output).filter((file): file is Rollup.OutputChunk => file.type === 'chunk');
}, 300_000);

const TERMINAL = /\/node_modules\/.*@xterm\/|\/src\/components\/(AgentPane|Terminal)\.tsx$/;

/** The chunk `name` and every chunk it imports statically, however deep. */
function loadedWith(name: string, seen = new Set<string>()): Rollup.OutputChunk[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const chunk = chunks.find((c) => c.fileName === name);
  if (!chunk) throw new Error(`no chunk ${name}: ${chunks.map((c) => c.fileName).join(', ')}`);
  // React is the host's own (external), not a chunk.
  const own = chunk.imports.filter((next) => chunks.some((c) => c.fileName === next));
  return [chunk, ...own.flatMap((next) => loadedWith(next, seen))];
}

describe("DecisionsPanel's first chunk", () => {
  it('holds no xterm and no AgentPane, nor does anything it imports; they load by the import at Open', () => {
    const entry = chunks.find((chunk) => chunk.isEntry);
    expect(entry).toBeDefined();
    const first = loadedWith(entry!.fileName);
    expect(first.flatMap((chunk) => chunk.moduleIds.filter((id) => TERMINAL.test(id)))).toEqual([]);
    const later = chunks.filter((chunk) => !first.includes(chunk));
    const terminal = later.flatMap((chunk) => chunk.moduleIds).filter((id) => TERMINAL.test(id));
    expect(terminal.some((id) => id.endsWith('/src/components/AgentPane.tsx'))).toBe(true);
    expect(terminal.some((id) => /@xterm\/xterm/.test(id))).toBe(true);
    // Reached only by a dynamic import from what the first chunk loads.
    expect(first.some((chunk) => chunk.dynamicImports.length > 0)).toBe(true);
  });
});
