#!/usr/bin/env node
/**
 * Spec 2041: a stub architect for the landing-page suites' test Towers, run as
 * `TOWER_ARCHITECT_CMD="<node> <this file>"`. Tower appends the arguments it gives claude; the stub
 * takes them, writes nothing, prints a prompt and stays up until its terminal ends it, so a
 * workspace's architect terminal is live without a real harness.
 */

process.stdout.write('stub architect\r\n> ');
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
