#!/usr/bin/env bash
# Run every Phase 1 test suite against the LOCAL stack and keep the raw output as evidence.
# Needs: supabase start, scripts/dev_db_setup.sh, the API on :8000 and the web app on :3000 (for E2E).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${OUT:-$ROOT/docs/test-results}"
mkdir -p "$OUT"
STATUS=$(supabase status -o json 2>/dev/null)
export ECL_SUPABASE_PUBLISHABLE_KEY="$(echo "$STATUS" | python3 -c 'import json,sys;print(json.load(sys.stdin)["PUBLISHABLE_KEY"])')"
export ECL_SUPABASE_SECRET_KEY="$(echo "$STATUS" | python3 -c 'import json,sys;print(json.load(sys.stdin)["SECRET_KEY"])')"
export E2E_SUPABASE_PUBLISHABLE_KEY="$ECL_SUPABASE_PUBLISHABLE_KEY" E2E_SUPABASE_SECRET_KEY="$ECL_SUPABASE_SECRET_KEY"
fail=0
run() { local name="$1"; shift; echo "== $name"; if (cd "$ROOT" && "$@") >"$OUT/$name.txt" 2>&1; then echo "   PASS"; else echo "   FAIL (see $OUT/$name.txt)"; fail=1; fi; }

{ date -u +"run at %Y-%m-%dT%H:%M:%SZ"; git -C "$ROOT" rev-parse HEAD; supabase --version; node --version; python3 --version; } > "$OUT/environment.txt" 2>&1
run 01-database-pgtap        supabase test db
run 01b-database-pgtap-detail scripts/pgtap_detail.sh
run 02-api-lint              bash -c "cd services/api && .venv/bin/ruff check ecl_api tests"
run 03-api-integration       bash -c "cd services/api && .venv/bin/pytest -v -p no:cacheprovider"
run 04-web-typecheck         bash -c "cd apps/web && npx tsc --noEmit"
run 05-web-unit              bash -c "cd apps/web && npx vitest run"
run 06-web-e2e               bash -c "cd apps/web && npx playwright test --reporter=list"
# The build replaces .next, so it runs after E2E (restart `next start` afterwards).
run 07-web-build             bash -c "cd apps/web && NEXT_TELEMETRY_DISABLED=1 npx next build"
run 08-bundle-secret-scan    bash -c "! grep -rnoE 'sb_secret_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}' apps/web/.next/static && echo 'no keys or tokens in the browser bundle'"
run 09-dependency-audit      bash -c "cd apps/web && npm audit --omit=dev && cd ../../services/api && .venv/bin/pip-audit --skip-editable"
exit $fail
