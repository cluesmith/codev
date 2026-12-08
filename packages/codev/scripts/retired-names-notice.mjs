// Issue #2126: Codev 4.0.1 renamed the Site Manager to the Machine Manager, with its settings and
// its role override, and reads only the new names. Tell the person installing when
// ~/.codev/config.json still has an old setting (Tower refuses to start while it does) or
// ~/.codev/roles/ an old-named role override. Never fails the install.
//
// The names live in one place, the built `lib/retired-names.js`, which needs nothing but Node.
// Run before the package is built (a workspace's first install), there is nothing to read with.
//
// No shebang: postinstall imports it and the tests run it with `node`, and on a Windows checkout
// (CRLF) a shebang line breaks vitest's import of it.

import { pathToFileURL } from 'node:url';

/**
 * Print each notice to stderr. Nothing to read with (no build yet) prints nothing; any other
 * failure prints one line saying the check did not run and how to run it, and the install goes on.
 * `load` is the module's loader, a seam for the tests.
 */
export async function reportRetiredNames(load = () => import('../dist/lib/retired-names.js')) {
  try {
    const names = await load();
    for (const notice of names.retiredNameNotices()) console.error(`\n${notice}\n`);
  } catch (err) {
    if (err && err.code === 'ERR_MODULE_NOT_FOUND') return;
    const reason = err instanceof Error ? err.message : String(err);
    console.error(
      `\nCodev: could not check ~/.codev for the Machine Manager's settings under their old names (${reason}). ` +
        'Run `codev doctor` to check.\n',
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await reportRetiredNames();
}
