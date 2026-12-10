/**
 * Shell quoting shared by the launch-script writers (harness fragments, the
 * builder launch script, lifecycle reporting) and the Windows command launch
 * capability. A leaf module (no imports).
 */

/**
 * Escape a string for safe inclusion inside single quotes in bash.
 * Replaces ' with '\'' (end quote, escaped quote, start quote).
 */
export function shellEscapeSingleQuote(value: string): string {
  return value.replace(/'/g, "'\\''");
}

/**
 * A POSIX shell word for `value`: as it is when every character is safe unquoted, else
 * single-quoted (`shellEscapeSingleQuote`), so nothing in it is expanded or split. For command
 * lines porch prints for a person to run (`pr-merge`, `pr-create`).
 */
export function shellWord(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${shellEscapeSingleQuote(value)}'`;
}
