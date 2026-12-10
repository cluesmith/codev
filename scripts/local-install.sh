#!/usr/bin/env bash
# Pack workspace packages into tarballs and install them globally for testing.
# Run from the monorepo root: pnpm -w run local-install [-- options]
#
# Options (#2118; all off by default, so a plain run behaves as before):
#   --prefix <dir>       install under <dir> instead of the global prefix, beside the
#                        installed Codev; the Tower is then not restarted unless
#                        --restart is given, since it does not run from <dir>
#   --no-restart         do not restart the Tower after installing
#   --restart            restart it even with --prefix (through that prefix's afx)
#   --allow-stale-build  install a build that does not match the checkout, on purpose

set -e

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

PREFIX=""
RESTART=""
ALLOW_STALE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix)
      [ -n "$2" ] || { echo "local-install: --prefix needs a directory" >&2; exit 2; }
      PREFIX="$2"; shift 2 ;;
    --prefix=*) PREFIX="${1#--prefix=}"; shift ;;
    --no-restart) RESTART=no; shift ;;
    --restart) RESTART=yes; shift ;;
    --allow-stale-build) ALLOW_STALE=1; shift ;;
    --) shift ;;
    *) echo "local-install: unknown option $1" >&2; exit 2 ;;
  esac
done
if [ -z "$RESTART" ]; then
  if [ -n "$PREFIX" ]; then RESTART=no; else RESTART=yes; fi
fi

# Refuse a build that does not match the checkout (#2118): packing packs whatever dist/ holds, so
# after a `git pull` without `pnpm build` it would install the previous build, and the version
# string would not tell.
if ! STALE_REASON="$(node scripts/build-stamp.mjs check packages/codev/dist/build-stamp.json 2>&1)"; then
  if [ "$ALLOW_STALE" -eq 1 ]; then
    echo "local-install: installing anyway (--allow-stale-build): $STALE_REASON" >&2
  else
    echo "local-install: refused. $STALE_REASON" >&2
    echo "Run 'pnpm build' first, or pass --allow-stale-build to install this build on purpose." >&2
    exit 1
  fi
fi

# Workaround pnpm's prefix redirection: when this script is invoked via
# `pnpm -w run local-install`, pnpm sets `npm_config_prefix` to the workspace
# root, which makes `npm install -g` install into <workspace>/lib/node_modules
# instead of the actual system-global location. The result: the script
# reports "Installed" but the system binary is unchanged. Unset the override
# so npm uses the user's real global prefix (e.g. /opt/homebrew). Also clear
# the matching pnpm var for completeness.
unset npm_config_prefix
unset PNPM_CONFIG_PREFIX

# With --prefix, every npm call below acts on that prefix only.
NPM_PREFIX=()
if [ -n "$PREFIX" ]; then
  mkdir -p "$PREFIX"
  PREFIX="$(cd "$PREFIX" && pwd)"
  NPM_PREFIX=(--prefix "$PREFIX")
fi

# Pack — clear stale tarballs first so the install glob matches exactly one file.
# codev-types is packed+installed too: codev now imports it at runtime (the
# request-auth wire constants), so it must be a real installed dependency, not
# just resolved from the workspace at build time.
rm -f packages/types/*.tgz packages/core/*.tgz packages/sdk/*.tgz packages/codev/*.tgz
pnpm --filter @cluesmith/codev-types pack --pack-destination packages/types
pnpm --filter @cluesmith/codev-core pack --pack-destination packages/core
pnpm --filter @cluesmith/codev-sdk pack --pack-destination packages/sdk
pnpm --filter @cluesmith/codev pack --pack-destination packages/codev

# Uninstall first — `npm install -g` over an existing same-name package
# is sometimes a silent no-op, leaving the previous version installed.
# The rm -rf is belt-and-suspenders: when the tarball version matches the
# previously-installed version, npm's same-version short-circuit can leave
# stale files on disk even after uninstall+install.
GLOBAL_ROOT="$(npm root -g "${NPM_PREFIX[@]}")"
npm uninstall -g "${NPM_PREFIX[@]}" @cluesmith/codev @cluesmith/codev-core @cluesmith/codev-sdk @cluesmith/codev-types 2>/dev/null || true
rm -rf "$GLOBAL_ROOT/@cluesmith/codev" "$GLOBAL_ROOT/@cluesmith/codev-core" "$GLOBAL_ROOT/@cluesmith/codev-sdk" "$GLOBAL_ROOT/@cluesmith/codev-types"

npm install -g "${NPM_PREFIX[@]}" \
  "$REPO_ROOT/packages/types/cluesmith-codev-types-"*.tgz \
  "$REPO_ROOT/packages/core/cluesmith-codev-core-"*.tgz \
  "$REPO_ROOT/packages/sdk/cluesmith-codev-sdk-"*.tgz \
  "$REPO_ROOT/packages/codev/cluesmith-codev-"*.tgz

# pnpm pack strips the executable bit from shell scripts in the tarball,
# which causes "GitHub CLI unavailable" errors when overview.ts tries to
# spawn scripts/forge/github/*.sh. Restore +x after install.
find "$GLOBAL_ROOT/@cluesmith/codev/scripts/forge" -name '*.sh' -exec chmod +x {} +

AFX=afx
if [ -n "$PREFIX" ]; then
  # npm puts global binaries in <prefix>/bin on POSIX and in <prefix> itself on Windows.
  [ -d "$PREFIX/bin" ] && BIN_DIR="$PREFIX/bin" || BIN_DIR="$PREFIX"
  echo "Installed under $PREFIX: $("$BIN_DIR/codev" --version)"
  echo "Binaries: $BIN_DIR/codev and $BIN_DIR/afx"
  AFX="$BIN_DIR/afx"
else
  echo "Installed: $(codev --version)"
fi

if [ "$RESTART" = no ]; then
  echo "Tower not restarted (it keeps running its current code)."
  exit 0
fi

# Restart Tower so it picks up the new code (with --prefix and --restart, onto the prefix's).
"$AFX" tower stop && "$AFX" tower start

echo "Tower restarted — new code is now live."
