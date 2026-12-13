#!/usr/bin/env bash
# Local development only: give the API login role a password on the local Supabase database.
set -euo pipefail
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
psql "$DB_URL" -qc "alter role ecl_api password '${ECL_API_DB_PASSWORD:-ecl_api_local_dev}'"
echo "ecl_api password set for local development"
