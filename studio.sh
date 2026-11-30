#!/bin/sh
set -eu
STUDIO_HOME=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export PYTHONPATH="$STUDIO_HOME${PYTHONPATH:+:$PYTHONPATH}"
exec "$STUDIO_HOME/.venv/bin/python" -m studio.cli "$@"
