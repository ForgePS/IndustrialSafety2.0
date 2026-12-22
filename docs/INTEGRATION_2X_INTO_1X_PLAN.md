# Integrating 2.0 into the 1.0 platform

> **Superseded 2026-11-15** by `CONSOLIDATION_1X_INTO_2X_PLAN.md`: 1.0 now moves into 2.0 instead.

Status: plan, not started. Nothing in the 1.0 repository or AWS account has been changed.

## Decisions

| Question | Decision |
|---|---|
| How 2.0 lives inside 1.0 | 2.0 runs as its own service in 1.0's AWS, behind the same domain and login. 1.0's menu lists 2.0 modules. |
| Login | 1.0's Cognito for everything. 2.0 stops using Supabase Auth. |
| Data | 2.0 tables live in their own schema in 1.0's Aurora PostgreSQL. 1.0 owns shared records (tenants, sites, people); 2.0 receives copies. |
| Modules in both versions | 1.0 stays the default. A Creator switch moves one tenant's module to 2.0, after its data is migrated. |

Because of these choices, 2.0 keeps its own codebase and release cycle. A 2.0 release reaches 1.0 as a new container image plus its own migrations, so 2.0 features are never rebuilt in 1.0's code.

## Where the two platforms differ

| | 1.0 (forge-platform) | 2.0 (IndustrialSafety2.0) |
|---|---|---|
| Web | Next.js static export SPAs on S3 + CloudFront | Next.js server app (server components, server actions, 27 API routes) |
| API | NestJS `platform-api` on ECS | None; pages and actions query the database directly |
| Database | Aurora PostgreSQL 15, Drizzle, journal `0000`–`0114` | Supabase Postgres, 78 timestamped SQL migrations, about 24k lines |
| Tenancy | `tenant_id`, RLS forced through `SET LOCAL app.current_tenant_id` | `organization_id`, filtered in app code under the service role |
| Auth | Cognito, `__Host-forge-session` cookie, same-origin `/api` | Supabase Auth cookies; 281 references to `auth.users`, 71 to `auth.uid()` |
| Permissions | `industrial.<domain>.view/manage/approve`, `tenant_module_entitlements`, `feature_definitions` | `forge_permission_registry`, tenant roles and overrides, scopes, `forge_feature_registry` |
| Files | S3 | Supabase Storage (`forge-evidence`, `forge-support`, `forge-training`, `forge-wc-forms`) |
| Scheduling | Worker service with SQS | Three cron endpoints with bearer secrets; no scheduler configured |
| Deploy | Scripts: ECR, ECS task definition, ECS migrate task, static site sync | No hosted deployment |

2.0 has almost no Vercel coupling. Its Supabase coupling is heavy:

- about 1,370 `.from()` calls and 54 RPCs across 200 files, with no data-access layer;
- 117 security-definer functions;
- pgvector;
- Supabase Auth and Storage.

## Target architecture

```
                       CloudFront (one domain)
             ┌────────────────┼────────────────────┐
         /  (1.0 SPAs)     /api/*  (1.0)        /v2/*  (2.0)
         S3 static         NestJS on ECS        2.0 Next.js on ECS
                               │                   │   │
                               │            PostgREST sidecar (phase 1)
                               ▼                   ▼
                     Aurora PostgreSQL ── schema public (1.0) | schema forge2 (2.0)
                               │
                 SQS: shared-record events (tenant, site, person) ──► 2.0 sync worker
```

- **One domain.** 2.0 is served under a path prefix (`/v2`, set with 2.0's existing `BASEPATH`). The Cognito session cookie is `__Host-` and SameSite=Strict, so 2.0 has to be on the same host to receive it.
- **Login.** 1.0's `__Host-forge-session` cookie is an opaque session token, not a JWT; 1.0 keeps the Cognito refresh token on its side. 2.0's middleware exchanges the cookie at 1.0's `POST /api/v1/auth/session/refresh`, as 1.0's own pages do, and keeps the returned Cognito access token in its own HttpOnly cookie (`__Secure-forge2-access`, scoped to `/v2`) until it expires. Every request verifies that token with the same issuer, keys and client id as `platform-api`. When 1.0's cookie disappears (signed out in 1.0), 2.0 treats the person as signed out at once. The Cognito `sub` maps to a 2.0 user through `forge_identity_links`. Sign-in, sign-out and password flows stay in 1.0.
- **Database.** 2.0's migrations run into a `forge2` schema on the same Aurora cluster, under a dedicated database role that cannot write 1.0's tables. 2.0 keeps its own migration ledger, separate from Drizzle's journal. That avoids the journal `when` ordering problem and keeps 2.0 releases independent of 1.0's.
- **Data access, phase 1.** A PostgREST container runs next to 2.0 against the `forge2` schema. supabase-js talks to PostgREST, so the 1,370 existing queries keep working unchanged. Swapping to a typed data layer can then happen gradually instead of blocking the move.
- **Files.** A storage adapter replaces `supabase.storage` (12 files) with S3 under a `forge2/` prefix, keeping the bucket names as key prefixes.
- **Scheduling.** EventBridge Scheduler calls the three cron endpoints with secrets from Secrets Manager.
- **AI.** The OpenAI key and model settings move to Secrets Manager. 1.0's rule against direct OpenAI imports covers 1.0's own code; 2.0 keeps its provider interface as a separate service.

## Shared records

1.0 is the owner of tenants, sites (locations, divisions) and people. 2.0 keeps copies so its foreign keys, scopes and roles keep working.

- **Mapping table.** `forge2.platform_links` maps 1.0 `tenant_id` → 2.0 `organization_id`, 1.0 site ids → 2.0 `locations`/`divisions`, and Cognito `sub` / 1.0 user id → 2.0 user id.
- **How changes flow.** 1.0 publishes a change event on SQS when a tenant, site or person changes. A 2.0 sync worker applies it idempotently. A nightly full reconcile catches anything missed.
- **One direction.** These records are read-only in 2.0's UI once a tenant is linked. Edits happen in 1.0.
- **Users.** On Aurora, 2.0's `auth.users` references point at `forge2_auth.users`, a stand-in table that carries the Cognito `sub` and is filled by the sync. `auth.uid()` becomes `forge2_auth.uid()`, which reads the same request claims PostgREST sets. Both come from `integration/aurora/00_platform_shim.sql`, so no 2.0 migration has to change.

## Modules in both versions

1. 1.0's `INDUSTRIAL_MODULE_REGISTRY` and `tenant_module_entitlements` gain a "served by" value: `v1` (default) or `v2`.
2. When a tenant's module is `v2`, industrial-web's menu entry links to the `/v2/...` route, and 1.0's own screens for that module become read-only for that tenant.
3. Before the switch, a migration job copies that tenant's records for the module from 1.0's `industrial_*` tables into 2.0. 1.0's provenance columns (`source_collection`, `source_document_id`) give each record a stable key, so the job can run repeatedly without duplicating rows. 2.0 records keep that key in a `forge2.legacy_record_links` table.
4. The switch is allowed only after the job reports zero unmapped records, which follows the parity matrix rule of zero silent data loss.
5. Switching back to `v1` is possible until 2.0 has accepted new writes for that module. After that, going back needs a reverse copy.

Modules that only 2.0 has (Forge AI Command Center, help desk, and so on) need no migration. They show up in 1.0's menu once the tenant is entitled.

## How future 2.0 work reaches 1.0 as an update

Every 2.0 change must ship as one versioned release that deploys into 1.0's AWS without any code change in 1.0. The rules below make that hold.

### The release

- 2.0 CI builds one container image per release, tagged with the version and commit, and pushes it to 1.0's ECR.
- A migrate task applies that release's `forge2` migrations, then the ECS service rolls to the new image. This mirrors 1.0's existing deploy scripts.
- Each release carries an **integration manifest** (`integration/manifest.json`), built when the release is built and never committed. It lists the release's modules, routes, permission keys, feature flags and menu entries. 1.0 reads it at deploy time to register new menu entries, permission codes and feature definitions, so a new 2.0 module appears in 1.0 without a 1.0 code change.

### Guards in 2.0 CI

Every pull request must pass these checks before it can merge:

- **Portable SQL.** No new references to `auth.*`, `storage.*` or Supabase roles (`anon`, `authenticated`). Every object goes in the `forge2` schema.
- **Aurora parity.** All migrations apply cleanly to plain PostgreSQL 15 with only the extensions Aurora offers (pgcrypto, vector, btree_gist).
- **Manifest.** Every new route, permission and flag in code appears in the manifest, and the reverse.
- **No direct platform calls.** New code reaches auth, files and the scheduler only through the adapters.
- **Contract test.** A test signs in with a Cognito-shaped token, opens each manifest route under `/v2`, and checks tenant isolation.

### Versioning

- **Version numbers.** Releases use semantic versions. A minor release adds things; a major release removes or renames a route, permission or table.
- **Migrations.** Migrations only add. A column or table is dropped one release after the code stops using it, so rolling back one image never breaks the schema.
- **Changelog.** Each release has a changelog section listing anything that needs 1.0 attention.

## Phases

Phases 0–2 happen only in the 2.0 repository and need nothing from 1.0. Phases 3 and later change the 1.0 repository or AWS, and each one waits for your approval.

| Phase | Where | Work | Done when |
|---|---|---|---|
| 0 Portability groundwork | 2.0 | Migration translator and Aurora shim (`forge2`, `forge2_auth`, `forge2_ext`, `forge2_*` roles, own ledger), storage and identity adapters, integration manifest, CI guards, env list cleanup. See "Phase 0 as built" | All suites pass on a fresh reset with the new guards on, and the Aurora rehearsal passes |
| 1 Cognito sign-in | 2.0 | Auth adapter that verifies Cognito JWTs; local mode with a test issuer | 2.0 runs locally with Cognito-shaped tokens and no Supabase Auth |
| 2 Aurora rehearsal | 2.0 + local containers | Run 2.0 on plain Postgres 15 + PostgREST + S3-compatible storage (MinIO) | Full test sweep passes off Supabase |
| 3 Infrastructure | 1.0 repo (CDK), staging | ECS service, CloudFront `/v2/*` behaviour, `forge2` role, PostgREST, S3 prefix, EventBridge, secrets | 2.0 serves under `/v2` in staging with 1.0 login |
| 4 Shared-record sync | 1.0 + 2.0, staging | Change events from 1.0, 2.0 sync worker, nightly reconcile | A staging tenant's sites and people match in both |
| 5 First module | Staging, one tenant | Forge AI Command Center in 1.0's menu for a test tenant | Usable end to end in staging |
| 6 Module switch | 1.0 + 2.0 | "Served by" setting, Creator switch, per-module migration job (first: Incidents) | One staging tenant moved to 2.0 Incidents with zero unmapped records |
| 7 Production | Production, with your approval at each step | Same as staging, one tenant at a time | First production tenant live |

## Phase 0 as built

Migrations stay written for Supabase. They are translated at deploy time, so the 78 existing ones are untouched.

| Piece | Where | What it does |
|---|---|---|
| Translator | `scripts/portability/sql.cjs`, `translate-migrations.cjs` | Renames `public` → `forge2`, `auth` → `forge2_auth`, `extensions` → `forge2_ext`, and `anon`/`authenticated`/`service_role` → `forge2_*`. Covers quoted names, `schema public` and the role lists in `grant`/`revoke` strings run with `execute`. Leaves the `PUBLIC` keyword and `'public'` data values alone. Drops Storage policies, grants to Supabase's internal roles, and the schema and extension creation the shim already does (the migrator may create neither). Output goes to `integration/aurora/build/` (not committed) |
| Aurora shim | `integration/aurora/00_platform_shim.sql` | Run once per database by an administrator. Creates the three schemas and the roles (`forge2_migrator` owns 2.0's objects; `forge2_authenticator` is PostgREST's login), and makes the administrator a member of `forge2_migrator`, which Aurora's `rds_superuser` needs to hand it ownership. Adds the extensions, the `forge2_auth.users` stand-in, `uid()`/`role()`/`jwt()`, and the `forge2.schema_migrations` ledger. Gives `forge2_service` default rights on new tables, sequences and functions, as Supabase does for `service_role` |
| Rehearsal | `scripts/portability/rehearse-aurora.cjs` | Applies the shim and every translated migration to a scratch database as `forge2_migrator`, one transaction each, recorded in the ledger. Then checks that nothing landed outside the `forge2` schemas, that no grant or policy names a role Aurora won't have (Supabase's roles exist on the rehearsal server, so this is checked explicitly), and that `forge2_service` can use every table and sequence. Runs in CI. Local run: 78 migrations, 248 tables (all with row level security), 163 functions; `forge2_anon` keeps the boilerplate schema's grants on 11 tables, which go when the boilerplate does |
| Guard | `scripts/portability/check-portability.cjs`, `baseline.json` | Migrations newer than the baseline may use only what the shim provides. Code may reach Supabase Auth, Storage and Vercel only through `apps/web/src/lib/platform`; existing direct uses are listed and can only go down. Runs in CI |
| Storage adapter | `apps/web/src/lib/platform/storage.ts`, `storageS3.ts` | Upload, remove, signed link and download. Every server call site uses it. `FORGE_STORAGE_PROVIDER=s3` keeps 2.0's logical buckets as key prefixes in `FORGE_S3_BUCKET` (optionally under `FORGE_S3_KEY_PREFIX`, e.g. `forge2/`), region `AWS_REGION`, uploads encrypted `aws:kms` like 1.0 (`FORGE_S3_SSE`). `forge-1x-documents` is 1.0's document bucket (`FORGE_1X_DOCUMENT_BUCKET` = 1.0's `S3_DOCUMENT_BUCKET`), read by 1.0's keys and never written. `FORGE_S3_ENDPOINT` points at MinIO for local runs. Env list in `apps/web/.env.example` |
| Identity adapter | `apps/web/src/lib/platform/identity.ts` | `currentUser()` and `optionalUserId()`. All 10 former `getAuthUser` callers and the QR route use it; the Cognito driver is phase 1 |
| Manifest | `integration/manifest.json`, `scripts/portability/build-manifest.cjs` | Modules and features (33), permissions (208), menu entries (28, from `forge_experience_elements`), routes (155 pages, 24 API) and scheduled jobs, read from the migrated registries. Built per release, not committed; CI builds it on every pull request and uploads it as an artifact |

Still on Supabase after phase 0, by design: the sign-in, sign-up and sign-out screens (inside 1.0 those belong to 1.0), `my-profile` (the boilerplate avatar upload), and the session-refresh middleware.

## Phase 1 as built

`FORGE_AUTH_PROVIDER=cognito` (plus `NEXT_PUBLIC_FORGE_AUTH_PROVIDER=cognito` for the browser) switches sign-in to 1.0. Without it, 2.0 runs on Supabase Auth exactly as before.

| Piece | Where | What it does |
|---|---|---|
| Token checks and 1.0 calls | `apps/web/src/lib/platform/cognito.ts` | Verifies Cognito access tokens with the pool's published keys (issuer, client id, `token_use: access`, expiry). Calls 1.0's session refresh and profile endpoints. Works in middleware and server code |
| Middleware | `apps/web/src/lib/platform/cognitoMiddleware.ts` | Exchanges 1.0's session cookie for an access token when 2.0 has none or it expired. Drops 2.0's cookie when 1.0's is gone. Sends signed-out visitors and 2.0's `/auth` pages to 1.0's sign-in with `next` set. Redirects use `FORGE_APP_ORIGIN` (default `FORGE_PLATFORM_ORIGIN`), because middleware sees the server's own host, not the browser's |
| Identity driver | `apps/web/src/lib/platform/identity.ts` | `currentUser()` verifies the token again and maps the Cognito `sub` to a 2.0 user, cached for five minutes |
| User links | migration `20261115120000_forge_identity_links.sql` | `forge_identity_links` (provider, subject → user). `forge_identity_link_user` links an existing 2.0 user by email the first time they arrive, or creates the user and their directory row. It takes a per-subject lock, because a first page load sends several requests at once. Service role only |
| Sign-out | `apps/web/src/lib/platform/useSignOut.ts` | Ends 1.0's session, then goes to 1.0's sign-in |
| Local 1.0 stand-in | `scripts/portability/dev-platform.cjs` | Sign-in form, session refresh, profile, logout and a JWKS, issuing RS256 tokens shaped like Cognito's. Prints the env values 2.0 needs. Open both as `localhost` in the browser: Next rewrites loopback addresses in redirects to `localhost` |
| Tests | `apps/web/tests/platform-cognito.test.cjs`, `apps/web/tests/cognito-signin.spec.cjs` | Token checks against the stand-in (expiry, tampering, wrong issuer or client). The browser contract runs 2.0 in cognito mode and covers redirects, linking by email, new users, tenant separation and sign-out. Both run in CI; Supabase Auth receives no requests during the contract |

2.0 reads data with its service-role client and checks access in the app, as it does today, so no user token reaches PostgREST. Needed from 1.0 before phase 3:

- **Sign-in return.** 1.0's sign-in page should send people back to `next` (a same-origin path). Today it ignores it, so people land on 1.0's home after signing in.
- **Revocation.** 1.0 rejects tokens issued before a user's `sessions_revoked_at`. 2.0 cannot see that, so a revoked person keeps 2.0 access until their current access token expires (Cognito's default is one hour) unless 1.0's session cookie is also gone. Shorten the access-token lifetime, or have 2.0 ask 1.0 on each refresh.

## Phase 2 as built

2.0 runs and its browser suite passes with no Supabase at all, on a local stack shaped like its production home in 1.0's AWS. Run 2026-12-10.

| Piece | Where | What it does |
|---|---|---|
| Stack | `integration/aurora/stack/docker-compose.yml` | Plain Postgres 15 with pgvector 0.8.0 (`pgvector/pgvector:0.8.0-pg15`) for Aurora; PostgREST `public.ecr.aws/supabase/postgrest:v16.6` signed in as `forge2_authenticator`, serving only `forge2`, anon role `forge2_anon`, extra search path `forge2_ext`, `max_rows` 1000 like Supabase; the gateway; MinIO with a KMS key (built from its last source release, since MinIO publishes no images any more) |
| Gateway | `integration/aurora/rest-gateway.conf.template` | nginx. Strips supabase-js's `/rest/v1` prefix and turns the `Accept-Profile`/`Content-Profile: public` header supabase-js sends on every request into `forge2`. The same file is the ECS sidecar config (`FORGE2_POSTGREST_UPSTREAM`, `FORGE2_GATEWAY_PORT`) |
| Runner | `scripts/portability/aurora-stack.cjs` | `up` applies the shim and the translated migrations exactly as the rehearsal does (shared code in `scripts/portability/migrate.cjs`, which skips versions already in the ledger), then the translated seed, then starts PostgREST and the gateway and makes the buckets. `build` and `start` run 2.0 as a production build with `FORGE_AUTH_PROVIDER=cognito`, `FORGE_STORAGE_PROVIDER=s3` and `FORGE_S3_ENDPOINT` on MinIO, plus the Cognito stand-in. `test` runs Playwright specs against it. Keys are HS256 tokens for `forge2_anon` and `forge2_service` |
| Test-only pieces | `integration/aurora/stack/` | Never on Aurora. `seed-auth-columns.sql` adds Supabase Auth's other columns to `forge2_auth.users` so the seed loads. `spec-compat.sql` gives the specs that prepare fixtures with psql the names they use (`public.*` views and function wrappers over `forge2`, `auth.users`, a `supabase_admin` login, an empty `storage.objects`). `auth-admin.cjs` stands in for the part of Supabase's auth admin API a few specs use to make users. The Cognito stand-in gets `--login-path /auth/login --e2e-form`, a sign-in form shaped like 2.0's, so the specs' login helpers work unchanged |
| CI | `off-supabase` job in `.github/workflows/customer-support-validation.yml` | Brings the stack up, builds 2.0 in cognito + s3 mode and runs a cross-section of 12 specs (sign-in, tenant isolation, REST writes, S3 uploads and signed downloads, psql fixtures, the auth admin stand-in, crons) |

Result on a fresh stack, every spec run on its own: **89 of 93 spec files pass**. The other 4 fail the same way on Supabase (checked on an isolated local Supabase with the same specs), so none is a Supabase dependency in 2.0. They are listed below.

What the sweep found and fixed:

- **Sign-in return** (2.0): in cognito mode, `/auth/login?next=<path>` dropped `next` and sent everyone to `/dashboard` after 1.0's sign-in, so a signing link opened while signed out lost its place. `cognitoMiddleware` now passes a same-origin `next` through (`port-s9-form-signing`; contract added to `cognito-signin`).
- **Specs that assumed Supabase**, now storage- and sign-in-aware: signed download links are presigned S3 URLs off Supabase (`port-s12-library`, `port-s26-messaging`); an import's stored content type is read from S3 (`port-s23c-imports`); local MinIO credentials are not an SMS provider (`port-s26-messaging`); 2.0's own sign-in screens are skipped in cognito mode, because 1.0 owns sign-in there (`auth-signin`, `template-removal`); two specs no longer require `apps/web/.env.local`; `port-s26-messaging` cleans up tables in `forge2` as well as `public`; `nx02r-incident-finding-risk` no longer reloads over the reload the inspection page does itself after a finding is created (a race the faster production build lost every time).
- Nothing in the shim or the translator needed changing: all 138 migrations and the whole seed apply as translated.

Still failing (4), all stale specs that fail on Supabase too:

| Spec | Failing test | Cause |
|---|---|---|
| `port-s13-reporting` | admin runs, downloads, saves and schedules a report | Expects 12 report cards; the catalog has grown to 25 with slices 16, 27 and 28d |
| `port-s27-analytics` | the monthly safety statistics report runs in Reporting | No "Total incidents" cell in the report output |
| `s16-food-safety` | employee records a failed CCP check | The reading form has no `select[name="controlId"]` any more |
| `nx02h-jsa-lifecycle` | execution page has no horizontal overflow at 375x812 | The JSA execution page scrolls sideways at phone width. **Fixed since:** the crew panel's form and rows no longer widen the page (`ExecutionActions.tsx`) |

Run order matters for three more, on Supabase as well as off it, so the sweep runs them in this order:

- `port-s15-contractors` needs exactly one location in the shared seed company; `port-s1-osha` and `port-review-fixes` add locations and leave them. It passes run first.
- `nx02h-observation-lifecycle` and `nx02r2-closed-record-locks` need `apps/web/tests/setup-nx02r-playwright.mjs` run just before them; that setup adds a second location, so it cannot run before the rest (`aurora-stack.cjs start` leaves it out).
- `nx02h-jsa-lifecycle`'s "create JSA" passed on a fresh stack but found no workflow actions after the whole suite had run first. **Fixed since:** no earlier spec was to blame. A record page creates its workflow instance in its first render, and Next.js fetch memoization served that render a stale "no instance", so the page showed no actions, or failed with a duplicate key when loads raced. `getWorkflowInstance` now opts out of memoization; `apps/web/tests/workflow-instance-first-load.spec.cjs` covers it.


## Open items

- **Aurora extensions.** The stack runs pgvector 0.8.0, and every 2.0 migration (including the vector indexes) applies on it. Still confirm the production cluster's PostgreSQL 15.10 offers `vector` 0.8.0 or later before phase 3.
- **1.0 work in progress.** The same person develops both repositories. Phase 3 changes to the CDK and deploy scripts must be coordinated with in-flight 1.0 work, such as the AWS cutover. The production web build currently comes from the `forge-platform-industrial-recon` worktree, not master, so menu changes must land there too.
- **Phase 1 data layer.** PostgREST is a stopgap. Moving to a typed data layer is long-running work and should be planned module by module.
- **Standalone builds on Windows.** With `output: 'standalone'`, `.next/standalone/node_modules` holds directory links into the real `node_modules/.pnpm`; a second `next build` that cleans `.next` follows them and empties those packages (next, react, the AWS SDK and more), so every later build or dev server fails until `pnpm install` restores them. `aurora-stack.cjs build` deletes `.next` first; a plain `pnpm build` run twice on Windows does not.
- **Supabase leftovers.** Boilerplate pieces (JetShip billing, avatars, reviews, email templates) should be removed before the move, not ported.
