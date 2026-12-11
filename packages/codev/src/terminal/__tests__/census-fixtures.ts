/**
 * Test fixtures (#2201): POSIX process-table entries as the census reports them, with the
 * program its second `ps` read gives (`ps -o ucomm`): the file name of the executable, which for
 * a process started the ordinary way is the file name of its first argument.
 */

/** The program `ps -o ucomm` reports for a process started as `cmdline`. */
export function posixProgram(cmdline: string): string {
  const first = cmdline.trim().split(/\s+/)[0] ?? '';
  return first.slice(first.lastIndexOf('/') + 1);
}

/** A process as the POSIX census reports it: its argv and its program. */
export function posixProcess(cmdline: string): { cmdline: string; program: string } {
  return { cmdline, program: posixProgram(cmdline) };
}
