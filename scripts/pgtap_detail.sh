#!/usr/bin/env bash
# Print every pgTAP assertion (ok / not ok) for the record; fails if any assertion fails.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
out=$(psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/001_phase1_security.test.sql" 2>&1 | grep -E '^(ok|not ok|#|[0-9]+\.\.[0-9]+)' || true)
echo "$out"
echo "$out" | grep -q '^ok' || { echo "no assertions ran"; exit 1; }
! echo "$out" | grep -q '^not ok'
