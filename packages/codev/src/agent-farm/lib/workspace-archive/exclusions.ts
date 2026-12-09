/**
 * Spec 2104 ("Never in the archive", X2): the workspace files export never writes into an
 * archive. Credential files are excluded always, and no flag brings them back; `.env*`
 * files are excluded unless `--include-env`; dependency and build folders are excluded only
 * when git ignores them (that half is applied by the export walk).
 */

/** Dependency and build folder names, excluded at any depth when git ignores the folder. */
export const DEPENDENCY_FOLDER_NAMES: ReadonlySet<string> = new Set([
  'node_modules', '.pnpm-store', 'bower_components', '.venv', 'venv', '__pycache__', '.tox',
  '.mypy_cache', '.pytest_cache', '.ruff_cache', 'dist', 'build', 'out', '.next', '.nuxt',
  '.turbo', '.cache', 'coverage', 'target', '.gradle',
]);

const CREDENTIAL_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];
const SSH_KEY_PREFIXES = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'];
const CREDENTIAL_NAMES = ['.netrc', '_netrc', '.git-credentials', '.pypirc', '.credentials.json'];
const TOKEN_CONFIG_NAMES = ['.npmrc', '.yarnrc.yml'];
const TOKEN_KEYS = ['_authToken', '_auth', '_password', 'npmAuthToken', 'npmAuthIdent'];

function segmentsOf(relPath: string): string[] {
  return relPath.split('/').filter((s) => s.length > 0);
}

/**
 * Whether the workspace file at `relPath` (`/`-separated, relative to the workspace path)
 * is a credential file, and which rule says so; null when it is not.
 *
 * `readText` is called only for `.npmrc` and `.yarnrc.yml`, whose content decides; a file
 * that cannot be read (null) is treated as holding a token, so a check that could not run
 * never lets a file through.
 */
export function credentialFileRule(relPath: string, readText: () => string | null): string | null {
  const segments = segmentsOf(relPath);
  const base = segments.at(-1);
  if (base === undefined) return null;
  const lower = base.toLowerCase();

  const extension = CREDENTIAL_EXTENSIONS.find((ext) => lower.endsWith(ext));
  if (extension !== undefined) return `*${extension}`;

  const sshPrefix = SSH_KEY_PREFIXES.find((prefix) => lower.startsWith(prefix));
  if (sshPrefix !== undefined && !lower.endsWith('.pub')) return `${sshPrefix}*`;

  if (CREDENTIAL_NAMES.includes(lower)) return base;

  if (lower === 'auth.json' && segments.slice(0, -1).includes('.codex')) return '.codex/auth.json';

  if (TOKEN_CONFIG_NAMES.includes(lower)) {
    const text = readText();
    if (text === null) return `${base} (could not be read to check for tokens)`;
    const key = TOKEN_KEYS.find((k) => text.includes(k));
    if (key !== undefined) return `${base} holding ${key}`;
  }

  return null;
}

/** Whether the workspace file at `relPath` is a `.env`, `.env.*` or `.envrc` file. */
export function isEnvFile(relPath: string): boolean {
  const base = segmentsOf(relPath).at(-1);
  return base === '.env' || base === '.envrc' || (base !== undefined && base.startsWith('.env.'));
}
