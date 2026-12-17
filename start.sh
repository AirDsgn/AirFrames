#!/bin/sh
set -eu
cd -P "$(dirname "$0")"
exec python3 -X utf8 tools/build.py --run
