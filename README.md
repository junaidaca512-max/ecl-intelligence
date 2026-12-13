# ECL Intelligence

A multi-client platform for IFRS 9 expected credit loss (ECL) work, for corporates, banks and financial
institutions, and the audit and advisory firms that serve them.

**Status: Phase 1 (foundation) of 10, awaiting acceptance.** Phase 1 delivers organisations, clients,
legal entities, engagements and teams, reporting periods, a maker-checker review and approval workflow,
evidence files with integrity hashes, an immutable audit log and a standards register. It contains
**no ECL calculations yet**: those arrive in later phases, each with its own tests and sign-off.

| Part | Path | Stack |
|---|---|---|
| Database, auth, storage | `supabase/` | Supabase Postgres 17 with row-level security, Auth with TOTP MFA, private Storage |
| API | `services/api/` | Python 3.13, FastAPI, asyncpg (queries run as the signed-in user so RLS applies) |
| Web app | `apps/web/` | Next.js 16, React 19, TypeScript, Tailwind 4 |
| Test evidence | `docs/` | Phase 1 test report, raw outputs of every suite, screenshots |

Design (architecture, data model, controls, phase plan): see the Phase 1 design pack linked in the PR.

## Run it locally

Needs Docker, Node 22, Python 3.13 and the Supabase CLI (`npm i -g supabase`). Nothing here uses a paid
cloud service.

```bash
# 1. Database, Auth and Storage
supabase start -x realtime,imgproxy,studio,edge-runtime,logflare,vector,supavisor,postgres-meta
./scripts/dev_db_setup.sh                 # local-only password for the API's database role
supabase status                           # note the Publishable and Secret keys

# 2. API (http://localhost:8000, docs at /docs)
cd services/api
python3 -m venv .venv && .venv/bin/pip install -e '.[test]'
cp .env.example .env                      # paste the two keys from `supabase status`
.venv/bin/uvicorn ecl_api.main:app --port 8000

# 3. Web app (http://localhost:3000)
cd apps/web
npm ci
cp .env.example .env.local                # paste the Publishable key only
npx next build && npx next start -p 3000
```

Public sign-up is off. Create the first user with Supabase Auth (local: `http://127.0.0.1:54321`, or
Mailpit at `http://127.0.0.1:54324` for invitation e-mails), sign in, set up MFA, then create the
organisation. Everyone else joins by invitation from an organisation admin.

## Tests

```bash
./scripts/test_all.sh      # every suite; raw output saved under docs/test-results/
```

Database (pgTAP), API integration (real Auth, MFA, Storage), lint, type check, unit, Chrome end-to-end,
production build, browser-bundle secret scan, and dependency audit. See
[docs/PHASE1_TEST_REPORT.md](docs/PHASE1_TEST_REPORT.md).

## Security rules this code keeps

- Client isolation and ethical walls are enforced in the database (RLS on every table), not only in the UI.
- The browser holds only the publishable key and the user's own session. The Auth secret key is used
  server-side only, to send invitations, after the caller is checked as an admin.
- No one approves their own work. Approval needs MFA and, by default, three different people.
- Approved records, locked periods, evidence and the audit log cannot be changed or deleted.
- IFRS text is not reproduced. The standards register cites paragraph numbers and links to the IFRS
  Foundation; every citation stays "not verified" until a technical reviewer signs it off.
