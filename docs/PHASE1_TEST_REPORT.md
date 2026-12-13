# ECL Intelligence: Phase 1 test report

**Result: every suite passed, 0 failures.** These are executed results, not planned ones. The raw output
of each run is in [`docs/test-results/`](test-results/).

| | |
|---|---|
| Commit tested | `2c1094947b54e672e5a91e31348ab46d61b3fc93` (branch `phase-1-foundation`) |
| Run at | 2026-12-13 12:05 UTC (17:05 Pakistan time) |
| Environment | Local Supabase stack (CLI 3.6.0, Postgres 17.12), freshly reset before the run; Node 22.23; Python 3.13.18; Google Chrome (headless) |
| How to repeat | `./scripts/test_all.sh` (see README) |

## Suites

| # | Suite | What it exercises | Result | Raw output |
|---|---|---|---|---|
| 1 | Database security and governance (pgTAP) | RLS, ethical walls, separation of duties, MFA, immutability, audit, storage policies, run as real database roles | **107 / 107 passed** | [01](test-results/01-database-pgtap.txt), [each assertion](test-results/01b-database-pgtap-detail.txt) |
| 2 | API lint (ruff, incl. bandit security rules) | Code quality and security lint | **Clean** | [02](test-results/02-api-lint.txt) |
| 3 | API integration (pytest) | The FastAPI service against real Auth (JWTs, TOTP MFA), real Storage and the real database. Nothing mocked | **18 / 18 passed** | [03](test-results/03-api-integration.txt) |
| 4 | Web type check (tsc) | Whole web app | **Clean** | [04](test-results/04-web-typecheck.txt) |
| 5 | Web unit (vitest) | Formatting, workflow rules, API client (sends only the user's token), UI components | **15 / 15 passed** | [05](test-results/05-web-unit.txt) |
| 6 | End to end (Playwright, Chrome) | Eight user journeys J1 to J8 through the real UI, API, Auth, Storage and database | **8 / 8 passed** | [06](test-results/06-web-e2e.txt) |
| 7 | Production build (Next.js) | All 16 routes compile | **Passed** | [07](test-results/07-web-build.txt) |
| 8 | Browser-bundle secret scan | No secret key or JWT anywhere in the shipped JavaScript | **0 matches** | [08](test-results/08-bundle-secret-scan.txt) |
| 9 | Dependency audit (npm audit, pip-audit) | Known vulnerabilities in runtime dependencies | **0 found** | [09](test-results/09-dependency-audit.txt) |

A repository secret scan (keys, tokens, private keys in tracked files) also found nothing.

### End-to-end journeys

| Journey | What a person does in the browser |
|---|---|
| J1 | A new administrator signs in, completes the profile, is blocked from creating an organisation until MFA is set up, enrols an authenticator, creates the organisation and adds four colleagues |
| J2 | The admin creates a client, sees the ethical-wall notice (no client data without an engagement role), creates an engagement, staffs it (manager, preparer, reviewer, approver) and adds a legal entity |
| J3 | The preparer creates the FY2026 period, uploads evidence (SHA-256 recorded), downloads it (hash re-checked), raises a lock request and submits it to the reviewer. No approve button is offered to the preparer |
| J4 | The reviewer starts the review and raises a query. Completing the review is refused while the query is open. The preparer answers (and cannot resolve it), the reviewer resolves it and completes the review. The reviewer is not offered approval |
| J5 | The approver tries to approve without MFA and is refused, enrols MFA, approves. The item is frozen and the period shows as locked. The preparer can no longer edit the period and is offered only a reopen request |
| J6 | A member of the same organisation who is not on the engagement opens the period, review and engagement links directly and gets "not found" for each, and sees no review items |
| J7 | The admin filters the audit log (review changes by the approver; evidence downloads by the preparer) and exports it as CSV, which contains the download event |
| J8 | Every item in the main navigation opens a working screen with no placeholder text; the standards register shows IFRS 9 citations |

Screenshots taken during the journeys: [`docs/screenshots/`](screenshots/).

## Acceptance criteria (from the approved design, Step 9)

| Criterion | Status | Evidence |
|---|---|---|
| **P1-AC1** A user sees only clients they are engaged on (or all, if the admin switch is on) | **Met** | pgTAP: about 20 isolation tests (other tenant, other client, removed member, deactivated member, admin with walls on and off). API `test_isolation`. E2E J2, J6. *Gap:* the design called for a full matrix of 9 roles × every table × 4 operations; the suite covers each role and each table but not every combination. I recommend completing the matrix in Phase 2. |
| **P1-AC2** No one approves their own work; three distinct sign-offs where configured | **Met** | pgTAP: preparer cannot approve, cannot self-nominate as reviewer, reviewer cannot approve under 3 sign-offs, 2 sign-offs allowed only by setting and logged as `SOD_EXCEPTION`. API `test_period_and_lock_workflow`. E2E J3 to J5. |
| **P1-AC3** Approved items cannot be changed by any role, including the database owner | **Met, with one limit** | pgTAP: approved and rejected items, locked periods, evidence and audit rows refuse update and delete even as the table owner; truncate refused. *Limit:* a Postgres superuser can switch triggers off. On Supabase Cloud no customer role is a true superuser, but this is a platform control, not an application one. |
| **P1-AC4** Every create, update and transition is in the audit log with before and after values | **Met** | pgTAP audit tests; API `test_audit_trail`; E2E J7 (UI filter and CSV export compared with the actions performed). |
| **P1-AC5** Evidence stored under the client's path, hashed, immutable, downloadable only by permitted users | **Met** | pgTAP: 12 storage and evidence tests. API `test_evidence` (hash computed on upload, re-verified on download, integrity failure logged). E2E J3. |
| **P1-AC6** MFA required for org admins and approvers | **Met** | pgTAP: admin actions and approval refused at AAL1. API `test_create_organisation_needs_mfa`. E2E J1 and J5 in the real UI. |
| **P1-AC7** No secret key in any frontend bundle or repository file | **Met** | Suite 8 (bundle) and the repository scan; unit test confirms the browser sends only the user's own token. |
| **P1-AC8** All Phase 1 screens work end to end on staging, with no placeholder navigation | **Met locally; staging pending** | E2E J1 to J8 cover every screen; J8 checks the navigation inventory. There is no staging environment yet: you chose local Supabase because the free plan has no spare project slot. Staging needs a free slot (pausing another project) or another free organisation. |
| **P1-AC9** Locking a period needs an approved review; a locked period rejects edits | **Met** | pgTAP: direct status change refused, lock only on approval, locked period cannot be edited even by the owner, reopen via approved review. API and E2E J5. |
| **P1-AC10** Test report with executed results, linked to a commit | **Met locally** | This report, generated from the run above, linked to the commit. A CI workflow (`.github/workflows/ci.yml`) is included to produce the same report on every pull request from GitHub Actions. |

## Known limitations and open items

1. **No staging environment yet** (P1-AC8). Everything runs on the local Supabase stack. No paid plan is used.
2. **IFRS citations are unverified.** The 41 paragraph references in the standards register were drafted from knowledge and are marked "Not verified" in the app. A qualified reviewer must check them against the authorised IFRS text before the methodology is frozen.
3. **RLS test matrix** is not yet the full roles × tables × operations grid (P1-AC1 gap above).
4. **Superuser trigger bypass** (P1-AC3 limit above).
5. **No ECL calculations.** By design: Phase 1 is the governance foundation. The dashboard says so, and there are no menu items for modules that do not exist yet.
6. Invitation e-mails go to the local Mailpit inbox; real e-mail delivery needs an SMTP provider when staging is set up.
