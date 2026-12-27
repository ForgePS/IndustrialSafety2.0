# Deploying 2.0 to production

Status: plan, 2026-12-07. Nothing here has been built or changed in AWS yet.

**Decided 2026-12-07:** 2.0 uses the same database as 1.0 (Aurora, `forge2` schema).

## Where things stand

- **2.0 has no production environment and no deploy pipeline.** The only deploy workflow in this repo (`deploy-demos.yml`) is a leftover Vercel template. The Supabase project is empty.
- **Production is 1.0's AWS** (account 511343547817, us-east-1), where Producers Rice Mill runs today. 2.0 is the update to that platform, so it goes there, not to a separate host.
- **1.0's production isn't deployed from its CDK.** Production releases are about 100 hand-run `legacy/forge-platform/scripts/deploy-production-*.mjs` scripts. 1.0's CDK deploy guard only allows the Network, Security, Identity, Data, Alerting and Observability stacks. The Compute, Messaging and Frontend stacks have drifted from what is live, and Frontend is stuck in `UPDATE_ROLLBACK_COMPLETE`. **Nothing in this plan redeploys those three stacks.**
- **The design already exists** in [INTEGRATION_2X_INTO_1X_PLAN.md](INTEGRATION_2X_INTO_1X_PLAN.md). Its direction was superseded, but its infrastructure design still holds:
  - a `forge2` schema on Aurora, set up by [00_platform_shim.sql](../integration/aurora/00_platform_shim.sql);
  - a PostgREST container;
  - Cognito sign-in through 1.0's session;
  - S3 storage;
  - the app served under `/v2`.
- **The design is now tested off Supabase** (2026-12-10). Its phase 2 ran the full browser suite on plain Postgres 15 + PostgREST + MinIO with the Cognito stand-in: 89 of 93 spec files pass, and the other 4 are stale specs that fail on Supabase too (details in the [integration plan](INTEGRATION_2X_INTO_1X_PLAN.md#phase-2-as-built)). CI runs a cross-section of it on every pull request.

## Recommendation

Run 2.0 inside 1.0's AWS, on 1.0's Aurora in the `forge2` schema, at `https://industrial.forgepublicsafety.com/v2`.

**Why the same hostname.** 1.0's session cookie `__Host-forge-session` is host-only and SameSite=Strict. 2.0 only sees the signed-in user if it is served from that same host, so it has to be a path (`/v2/*`) on the existing industrial CloudFront distribution (E364CHF9M9794T), not a subdomain.

**Why Aurora rather than Supabase.**
- PRM's data, documents and sign-ins already live in that account. Keeping 2.0 there avoids a second database vendor, a second compliance boundary, and cross-cloud copies during the cutover.
- The copy tool then reads 1.0 and writes 2.0 inside one VPC.

The cost of this choice is the phase-2 work below: 2.0 has to be proven off Supabase first. **Decided:** Aurora, the same database as 1.0.

## What gets built

All new AWS resources go in a **new CDK stack**, `Forge-<Env>-V2`, deployed on its own, plus small scripted changes where an existing resource has to be touched. It never touches the drifted stacks.

### Runtime (new stack)

- **ECR repository** `forge2-web`.
- **ECS Fargate service** `forge2-web` on the existing cluster `forge-<env>-ecs-platform`:
  - **Container `web`:** Next.js standalone build with `BASEPATH=/v2`, `FORGE_AUTH_PROVIDER=cognito` and `FORGE_STORAGE_PROVIDER=s3`.
  - **Container `postgrest`:** `public.ecr.aws/supabase/postgrest:v16.6`, sidecar on localhost, connecting as `forge2_authenticator`, `PGRST_DB_SCHEMAS=forge2`, `PGRST_DB_ANON_ROLE=forge2_anon`, `PGRST_DB_EXTRA_SEARCH_PATH=forge2_ext`, `PGRST_DB_MAX_ROWS=1000`.
  - **Container `gateway`:** `nginx` with [rest-gateway.conf.template](../integration/aurora/rest-gateway.conf.template), in front of PostgREST on localhost. 2.0's `NEXT_PUBLIC_SUPABASE_URL` points at it.
  - Two tasks, in private subnets.
- **Load balancer.** Either a new listener rule on the existing ALB keyed on `/v2/*` (it forwards everything to platform-api today), or a dedicated ALB. Only CloudFront can reach it: an origin-secret header checked by the listener rule, plus the CloudFront prefix list on the security group.
- **Security group** `forge2-web`. A new ingress rule on the database security group for it goes in the **Network stack**, which is safe to deploy.
- **Log groups and alarms:**
  - logs under `/forge/<env>/forge2-*`;
  - alarms `forge-<env>-alarm-forge2-*` for 5xx rate, unhealthy targets and task restarts, wired to the existing alerting topic.
- **Health route** `/v2/api/health` ([route](../apps/web/src/app/api/health/route.ts)). It answers 200 when the database answers through PostgREST within 3 seconds, and 503 otherwise. It skips sign-in, and doesn't check S3, so a storage blip can't take every task out of service.

### Database (one-off, scripted)

1. Run `00_platform_shim.sql` once on production Aurora as `forge_admin`. It creates:
   - the `forge2` and `forge2_auth` schemas;
   - the roles `forge2_migrator`, `forge2_authenticator` and `forge2_service`;
   - the `forge2.schema_migrations` ledger.
2. **Migrations.** [`scripts/aurora/migrate-aurora.cjs`](../scripts/aurora/migrate-aurora.cjs) applies the translated migrations as `forge2_migrator`.
   - It runs as an ECS one-off task from the tools image ([scripts/aurora/Dockerfile](../scripts/aurora/Dockerfile)), the same way 1.0 runs its own migrations (`scripts/run-ecs-migrate.mjs`). There is no bastion. Its connection comes from `FORGE_2X_DATABASE_SECRET_ARN`, read with the AWS SDK.
   - It refuses to run until the shim is in place, and refuses a login that isn't `forge2_migrator` (or a member of it).
   - It is idempotent: it skips every migration already in `forge2.schema_migrations`.
   - Each migration runs in its own transaction together with its ledger row. It stops at the first failure: that migration rolls back, and the ones before it stay applied.
   - An advisory lock keeps two runs from overlapping. `--dry-run` lists what would run.
3. **The 1.0 copy** runs from the same image and task definition, with `FORGE_2X_LAYOUT=aurora`. Its command, environment, logins and IAM are in [DATA_MIGRATION_1X.md, "Running it on Aurora"](DATA_MIGRATION_1X.md#running-it-on-aurora).

### Secrets (Secrets Manager, KMS)

| Secret | What it holds |
| --- | --- |
| `forge-<env>-secrets-forge2-app` | `SESSION_SECRET`, `FORGE_CRON_SECRET`, `HELPDESK_CRON_SECRET`, `FORGE_AI_CRON_SECRET`; for push notifications, `FORGE_PUSH_PUBLIC_KEY`, `FORGE_PUSH_PRIVATE_KEY` and `FORGE_PUSH_SUBJECT` ([how to make them](PORT_F8B_FIELD_PUSH.md#turning-it-on-in-production)) |
| `forge-<env>-secrets-forge2-postgrest` | JWT secret, service key, `forge2_authenticator` password |
| `forge-<env>-secrets-forge2-openai` | `OPENAI_API_KEY` |
| `forge-<env>-secrets-forge2-migrator` | the `forge2_migrator` login (migrations and the 1.0 copy's writes) |
| `forge-<env>-secrets-forge2-copy-reader` | a read-only 1.0 login for the copy (no `BYPASSRLS`) |
| reuse `forge-<env>-secrets-resend-api-key` | Resend, from `noreply@forgepublicsafety.com` |

Cognito values aren't secret: pool `forge-<env>-cognito-users`, the industrial client id, and the platform origins. They go in task environment variables.

### Storage

- **2.0's files:** the existing documents bucket `forge-production-documents-511343547817-us-east-1`, under the `forge2/` prefix, with the same KMS key.
- **1.0's documents:** the task role gets read-only access to them (`FORGE_1X_DOCUMENT_BUCKET`), so moved records keep their files.

### Routing (scripted change to the live distribution)

- Add a `/v2/*` behavior to E364CHF9M9794T, pointing at the ALB origin with the origin secret:
  - caching off, all cookies, query strings and headers forwarded;
  - **without** the SPA viewer-request function the other behaviors use.
- It sits next to the existing `/api/*` behavior. The script prints the before/after config and keeps the previous ETag, so it can be reverted.

### Scheduled jobs

- 2.0 has **17** cron routes under `apps/web/src/app/api/*/cron`. The manifest's `scheduledJobs` lists only 4, so that has to be corrected first.
- Each route gets an **EventBridge Scheduler** schedule: an API destination calling `https://industrial.forgepublicsafety.com/v2/api/<module>/cron` with the cron secret header, on the same cadence as `.github/workflows/forge-crons.yml`.
- That GitHub workflow stays off for production.

### Pipeline (GitHub Actions)

New workflow `deploy-2x.yml`, using GitHub OIDC to a deploy role scoped to the V2 stack, the ECR repo, the ECS service and the migrator task. It runs in two environments:

- **`development`:** runs automatically on merge to main.
- **`production`:** needs a reviewer's approval.

**Steps:** build the image → build the integration manifest (`node scripts/portability/build-manifest.cjs` against a database with the release's migrations applied) and store it with the release, tagged with the git sha → push the image to ECR, tagged with the git sha → run the migrator task → update the service → wait until it is stable → smoke test `/v2/api/health` and the sign-in redirect.

## Work in this repo before any of it

1. **Container image** — done: [apps/web/Dockerfile](../apps/web/Dockerfile), with Next.js `output: 'standalone'`. Build it from the repo root (`docker build -f apps/web/Dockerfile --build-arg BASEPATH=/v2 .`). `BASEPATH` and the `NEXT_PUBLIC_*` values are baked in at build time, so each environment gets its own image; secrets stay in the task environment. The PostgREST side is settled:
   - PostgREST is pinned to `public.ecr.aws/supabase/postgrest:v16.6`, the version the local Supabase stack and the tests run against;
   - **decided: an nginx sidecar** in front of it, configured by [rest-gateway.conf.template](../integration/aurora/rest-gateway.conf.template). supabase-js calls `<url>/rest/v1/...` (Supabase's gateway strips that) and sends `Accept-Profile`/`Content-Profile: public` on every request, while 2.0's tables are in `forge2`. The sidecar strips the prefix and maps `public` to `forge2`, so 2.0's code is unchanged. A rewrite inside the web container was ruled out: server-side supabase-js calls never pass through Next's rewrites, and the profile header would still need changing. The local stack runs this exact file.
2. **Phase 2 test sweep** — done 2026-12-10: [integration/aurora/stack](../integration/aurora/stack), run with `node scripts/portability/aurora-stack.cjs up | build | start | test`. 89 of 93 spec files pass on a fresh stack; the 4 others fail on Supabase too and are listed with their cause in the [integration plan](INTEGRATION_2X_INTO_1X_PLAN.md#phase-2-as-built). The sweep fixed one real bug (sign-in links lost their `next` in cognito mode). CI job `off-supabase` keeps a cross-section of 12 specs proven on every pull request. Not covered by the sweep: the app under `BASEPATH=/v2` and the container image itself (the stack runs `next start` at `/`), the 64 database regression suites (`*-db.cjs`, which still use Supabase's container), and 2.0's own sign-in screens, which 1.0 replaces.
3. **`migrate-aurora` command** — done: [scripts/aurora/migrate-aurora.cjs](../scripts/aurora/migrate-aurora.cjs) (see Database above), in the tools image [scripts/aurora/Dockerfile](../scripts/aurora/Dockerfile). The CI rehearsal and the off-Supabase stack apply migrations through it too ([scripts/portability/migrate.cjs](../scripts/portability/migrate.cjs)), so there is one code path.
4. **Copy tool on Aurora** — done: `FORGE_2X_LAYOUT=aurora` writes `forge2.*` and `forge2_auth.users`. Connections come from Secrets Manager, and the mapping file and reports go to S3. CI runs both tools against a plain Postgres 15 with 1.0 and 2.0 in one database ([scripts/aurora/aurora-tools-db.cjs](../scripts/aurora/aurora-tools-db.cjs)). Building it turned up three things that only worked on Supabase, all fixed:
   - **1.0 forces row level security** (`app.current_tenant_id`), and on Aurora no login is a true superuser. The copy now reads as the company it is copying, so a read-only login without `BYPASSRLS` sees exactly that company.
   - **The core `roles` rows came only from `seed.sql`.** On a database built by migrations alone, creating any user failed on `user_roles`: both Cognito sign-in and the copy's users. Migration `20261219100100_core_roles_reference_data.sql` adds them.
   - **`forge2_auth.users.cognito_sub` was never filled in.** Migration `20261219100000_identity_link_cognito_sub.sql` records the Cognito subject on users that sign-in or the copy creates or links.
5. **Manifest** — done: `scheduledJobs` is built from `apps/web/scripts/forge-cron-jobs.json`, the same list GitHub's cron runner uses (19 jobs on 18 routes, with EventBridge schedules matching `forge-crons.yml`). The build fails if a cron route has no job.
6. **Real company sizes.** A local copy of Producers' data (1,177 people) turned up problems our test data never reached:
   - A filter on a list of ids (`.in('personnel_id', ids)`) puts every id in the request URL, which fails with "URI too long" at about a thousand ids. `selectInChunks` (`apps/web/src/lib/forgeInChunks.ts`) splits the list. Training and DOT use it now, but about 300 other such filters need checking.
   - A request returns at most 1,000 rows (`max_rows`) without saying it stopped. `selectAllPages` reads page by page. The shared personnel query uses it now, and other lists that can pass 1,000 rows need the same.
   - The copy left out 85 of Producers' 142 OSHA cases: in 1.0 they have no division or site, only free-text "establishment" values at most (84 are PENDING recordability drafts, 1 is recordable). The copy now places a case by its incident, its employee's site, or an establishment naming one mapped site or division, and the mapping file's `oshaUnplaced` says where the rest go (default: skipped, with a note) — see [DATA_MIGRATION_1X.md](DATA_MIGRATION_1X.md#the-mapping-file). Plan re-run on the local PRM copy (2026-12-13): 70 of the unplaced cases name their incident in `awsIncidentId`, which the copy now reads. With those links, 82 of the 85 would be copied and 3 left out (2 pending drafts and the 1 recordable case). Still to do: **map the 10 OSHA divisions those incidents add** (Parboil, PRI, White Rice, WR Old shipping, Construction, Greenville, Bran Stabilizer, Specialty Brand, Truck Driver, central maintenance: each to a location, a site or `new`; plan refuses to run until they're mapped), and **choose the location for the recordable case** (`oshaUnplaced.recordable`). `switch --module osha` is refused until that's set. Decided: pending drafts that are still unplaced stay out. Their incidents are copied, and the OSHA decision is made from them in 2.0.
6. **Real company sizes** — swept. A local copy of Producers' data (1,177 people) turned up two PostgREST limits that our test data never reached:
   - A filter on a list of ids (`.in('personnel_id', ids)`) puts every id in the request URL, which fails with "URI too long" at about a thousand ids.
   - A request returns at most 1,000 rows (`max_rows`) without saying it stopped.

   Both are handled by the helpers in [forgeInChunks.ts](../apps/web/src/lib/forgeInChunks.ts):
   - `selectInChunks` / `fetchInChunks` send 150 ids per request (about 6 KB of URL), at most 6 at a time, and page any slice that passes 1,000 rows.
   - `selectAllPages` / `selectAll` read a whole list page by page.

   Every `.in(` in `apps/web/src` was checked. The ones that grow with company size go through these helpers, and so do the registers, reports, crons and pickers that must see every row. The rest take small lists: statuses, permission keys, one form's ids, one record's children, or one user's assigned locations. The PR lists each of them with its reason. The sweep also fixed silent cut-offs:
   - `.limit(5000)` / `.limit(100000)` quietly returned 1,000 rows. Because of that, the notification crons skipped whole companies, the fleet driver picker was missing people, and AI Watch auto-resolved alerts it never saw.
   - A user's role permissions past 1,000 rows were dropped.
   - Machine status lost its latest change.

   [tests/scale-db.cjs](../apps/web/tests/scale-db.cjs) seeds a company with 1,200 people, 1,100 incidents, 8,400 training assignments and 1,100 documents. It then calls the real server functions behind the personnel list, incident list, training, document library and dashboard, and checks that every row comes back, including the SDS document and incident link pickers. [tests/forge-in-chunks.test.cjs](../apps/web/tests/forge-in-chunks.test.cjs) covers the helpers.

   The fixed caps in the UI (`.limit(N)`) were swept as well:
   - Pickers and lookups now read every row: the form-signing supervisors, the workers' comp staff and injury-incident pickers, the JSA crew picker, the incident link pickers (cranes, forklifts, manufacturing stops), the permit link picker (procedures and documents), the SDS document picker, the food safety asset and procedure pickers, Waypoint areas and their assignable equipment, the fleet import's vehicle and driver lookups (`.limit(20000)` had returned 1,000), the AI usage month totals and the AI Watch alert lists.
   - The SDS and permit link pickers, which can hold thousands of documents, got a filter box. It shows the first 200 matches and keeps the current choice ([optionFilter.ts](../apps/web/src/components/common/optionFilter.ts)).
   - Registers that show "the newest N" with filters (form submissions 500, food safety lots, deviations and changes 500, supply requests 200, imports 500) keep their limit, but say so when a list is full ([ListCapNote.tsx](../apps/web/src/components/common/ListCapNote.tsx)).
   - Activity feeds, one record's children, one user's own items and search results keep their limits.

   Known limits left as they are:
   - the "newest N" registers above, and fleet maintenance (the 1,000 due soonest);
   - the manufacturing machine and warehouse forklift pickers stop at 2,000 (paged, per location);
   - RPC results are capped at 1,000 rows too. All 26 set-returning functions were checked: the three that return a row per person, rack or chemical (`forge_chemical_training_gaps`, `forge_warehouse_rack_standing`, `forge_chemical_tier2`) are read page by page on a unique key; the rest return one row or at most 20 (AI knowledge search);
   - a user assigned to several hundred locations would still put them all in one URL;
   - `forge_tenant_role_permissions` is read with no company filter (now paged).
7. **Health route** — done (see above).
7a. **No database calls from the browser inside 1.0** — done. 2.0's database API is reachable only from its own server there. The shared sign-in hook (`packages/auth/src/hooks/useAuth.ts`) no longer touches Supabase in cognito mode. My Profile shows the name and email read-only and links to 1.0, which owns them.
8. **Finish the migration work that has to come before switching PRM's modules:**
   - merge PR #50 (forms);
   - photos 1.0 kept inside CAPAs and form answers — done: stored as evidence on the copied records (data URLs uploaded to `forge-evidence`, 1.0 storage keys recorded where 1.0 keeps them). For the ECS task, add `FORGE_2X_EVIDENCE_STORE` (or 2.0's `FORGE_S3_BUCKET` / `FORGE_S3_KEY_PREFIX`) and `s3:PutObject` / `s3:GetObject` on `<2.0 bucket>/<prefix>forge-evidence/*` with the bucket key (DATA_MIGRATION_1X.md, "Running it on Aurora");
   - training — done: LMS courses, assignments and graded completions, and training records with their completion dates, scores, certificate numbers, expiry and certificate files, as a `training` module the copy can verify and switch. The copy's 1.0 read-only login needs `SELECT` on the five `industrial_training_*` tables it reads. Not copied: course content (sections, quizzes, materials), quiz attempts, progress, groups and kiosk links; rebuild PRM's course content in 2.0 before assigning those courses again;
   - re-run the PRM trial (plan → apply → verify on the local copy) with these, and review the new training and photo notes;
   - add PRM's MVR consent policy text;
   - Scan — done: QR codes, their scan log, equipment status changes made from a scan and issue reports, as a `scan` module the copy can verify and switch. 1.0 stickers keep working through the hash of their token. Migration `20261222100000_legacy_scan_migration.sql` adds that hash to `forge_qr_codes`. The copy's read-only login needs `SELECT` on the scan tables listed in DATA_MIGRATION_1X.md. Two company decisions are in the mapping file: `scanUnplaced` and `scanEmployeeReturnToService`. QRs on vehicles wait until that module is copied;
   - Equipment — done: 1.0's equipment as 2.0 assets (tag as asset number, type, make, model, serial number, condition, status, location, area and division), as an `equipment` module the copy can verify and switch, copied before scan so QRs on equipment are placed in the same run. Migration `20261223100000_legacy_equipment_migration.sql` adds it to the switchable modules. One company decision is in the mapping file: `equipmentTypes` (the draft suggests a 2.0 type for each 1.0 type). Forklifts, cranes and machines are then enrolled in their 2.0 programs by hand;
   - the remaining modules next: vehicles (for their QRs), then LOTO procedures, which 2.0 opens from the equipment's QR.

## Needed in 1.0

- **Sign-in must honour `next`,** so `/v2` links survive the login redirect.
- **Token revocation:** signing out of 1.0 must end the 2.0 session too.
- **Sticker links, once a company's scan is switched:** 1.0 printed QR stickers as `<1.0 app>/scan/<token>`. Those requests must go to `/v2/scan/<token>` (a redirect in the industrial web app or at the load balancer, for that company's host). A safety supply request station's sticker is `<1.0 app>/safety-supplies/request/q/<token>`: it goes to `/v2/scan/<token>?next=supply-request`. A DVIR sticker is `<1.0 app>/dvir/<token>` (or `/dvir/?token=`): it goes to `/v2/scan/<token>?next=dvir-pre_trip`, or `?next=dvir-post_trip` when the link says post-trip. 2.0 finds the copied QR by the token's hash (DATA_MIGRATION_1X.md, "Scan").
- **Training kiosk links, once a company's training is switched:** 1.0 printed `<1.0 app>/training/access/<token>` (shared kiosks) and `<1.0 app>/training/?token=<token>` (one assignment; `/training/<token>` too). All of them must go to `/v2/training-portal/<token>`. 2.0 finds the copied link by the token's hash, so nothing is reprinted.

All of these are small changes to platform-api and the industrial web app. They ship through 1.0's existing production scripts.

## Rollout

Each step needs your go-ahead before it touches AWS.

1. **Development first.** Use the same account and the `development` environment: the V2 stack, shim, migrations, `/v2` on the dev distribution, and crons. Run the full smoke test and a rehearsal copy of PRM's data from a production snapshot restored into dev.
2. **Production infrastructure:**
   - the Network stack security group rule;
   - the V2 stack;
   - secrets;
   - the shim, then migrations;
   - the `/v2` CloudFront behavior last.
3. **First production release with no tenant switched.** 2.0 is reachable at `/v2`, but PRM keeps using 1.0 for everything.
4. **PRM cutover, module by module:**
   - `migrate-tenant` runs plan → apply → verify;
   - spot-check in 2.0;
   - `switch` each module (people, incidents, OSHA, corrective actions, forms, …) in a maintenance window you choose.
   - **`scan`, `fleet` and `dot` go together** for a company with DVIR stickers. Once scan is switched its stickers file DVIRs in 2.0, so the office and mechanics must be working in 2.0 too, or they'd go on looking in 1.0. For the same reason, switch `supplies` with scan if it has supply request stations, and `sanitation` if it has sanitation labels.
5. **Rollback:**
   - Until a module is switched, removing the `/v2` behavior takes 2.0 offline with no effect on 1.0.
   - After a module is switched, switching it back points PRM at 1.0 again. Changes made in 2.0 since the switch stay in 2.0 only.

## Open questions

1. **ALB:** a new listener rule on 1.0's ALB, or a dedicated ALB? Dedicated costs about $20/month more but keeps 2.0 changes away from 1.0's listener.
2. **Dev first:** OK to build it all in `development` before production?
3. **Maintenance windows** for PRM's module switches.
4. **AWS access:** the AWS connector in this app needs reconnecting so live state (drift, the distribution config, security groups) can be checked before any change.
