#!/bin/bash
# Run the whole workbench on this machine at no cost. Needs Node 24+ and uv.
#   ./scripts/run-local.sh              history in a local SQLite file
#   ./scripts/run-local.sh --postgres   history in the database at DATABASE_URL
set -euo pipefail
cd "$(dirname "$0")/.."

export PORT="${PORT:-8000}"
export HOST="${HOST:-127.0.0.1}"

pnpm_() { npx --yes pnpm@10.26.1 "$@"; }
uv sync --frozen
pnpm_ install --frozen-lockfile
BASE_PATH=/ pnpm_ --filter @workspace/cascadegraph run build

if [[ "${1:-}" == "--postgres" ]]; then
  : "${DATABASE_URL:?Set DATABASE_URL to a PostgreSQL connection string}"
  unset CASCADEGRAPH_DB_PATH
  uv run --frozen python -m cascadegraph_runtime.setup_database
else
  export CASCADEGRAPH_DB_PATH="${CASCADEGRAPH_DB_PATH:-$PWD/cascadegraph.sqlite3}"
fi

export CASCADEGRAPH_STATIC_DIR="$PWD/artifacts/cascadegraph/dist/public"
echo "CascadeGraph is starting at http://$HOST:$PORT"
exec uv run --frozen python -m cascadegraph_runtime
