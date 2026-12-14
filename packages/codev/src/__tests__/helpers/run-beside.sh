#!/bin/sh
# Runs the script beside the link this was started by: `<link>.body` (#2277; see warm-executables.ts).
[ "$*" = --warm-up ] && exit 0
exec /bin/sh "$0.body" "$@"
