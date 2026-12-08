#!/usr/bin/env node

// Issue #2126: Codev 4.0.1 renamed the Site Manager to the Machine Manager, with its settings and
// its role override, and reads only the new names. Tell the person installing when
// ~/.codev/config.json still has an old setting (Tower refuses to start while it does) or
// ~/.codev/roles/ an old-named role override. Never fails the install.
//
// The names live in one place, the built `lib/retired-names.js`, which needs nothing but Node.
// Run before the package is built (a workspace's first install), there is nothing to read with.

import { pathToFileURL } from 'node:url';

export async function reportRetiredNames() {
  let names;
  try {
    names = await import('../dist/lib/retired-names.js');
  } catch (err) {
    if (err && err.code === 'ERR_MODULE_NOT_FOUND') return;
    throw err;
  }
  for (const notice of names.retiredNameNotices()) console.error(`\n${notice}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await reportRetiredNames();
}
