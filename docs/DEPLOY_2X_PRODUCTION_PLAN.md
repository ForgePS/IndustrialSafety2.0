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
- **Health route** `/v2/api/health`. It checks the database through PostgREST and S3 reachability.

### Database (one-off, scripted)

1. Run `00_platform_shim.sql` once on production Aurora as `forge_admin`. It creates:
   - the `forge2` and `forge2_auth` schemas;
   - the roles `forge2_migrator`, `forge2_authenticator` and `forge2_service`;
   - the `forge2.schema_migrations` ledger.
2. **Migrations.** A real `migrate-aurora` command, built from the CI rehearsal (`scripts/portability/`), applies the translated migrations as `forge2_migrator`.
   - It runs as an ECS one-off task, the same way 1.0 runs its own migrations (`scripts/run-ecs-migrate.mjs`). There is no bastion.
   - It is idempotent: it reads the ledger.

### Secrets (Secrets Manager, KMS)

| Secret | What it holds |
| --- | --- |
| `forge-<env>-secrets-forge2-app` | `SESSION_SECRET`, `FORGE_CRON_SECRET`, `HELPDESK_CRON_SECRET`, `FORGE_AI_CRON_SECRET` |
| `forge-<env>-secrets-forge2-postgrest` | JWT secret, service key, `forge2_authenticator` password |
| `forge-<env>-secrets-forge2-openai` | `OPENAI_API_KEY` |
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

**Steps:** build the image → push it to ECR, tagged with the git sha → run the migrator task → update the service → wait until it is stable → smoke test `/v2/api/health` and the sign-in redirect.

## Work in this repo before any of it

1. **Container image** — done: [apps/web/Dockerfile](../apps/web/Dockerfile), with Next.js `output: 'standalone'`. Build it from the repo root (`docker build -f apps/web/Dockerfile --build-arg BASEPATH=/v2 .`). `BASEPATH` and the `NEXT_PUBLIC_*` values are baked in at build time, so each environment gets its own image; secrets stay in the task environment. The PostgREST side is settled:
   - PostgREST is pinned to `public.ecr.aws/supabase/postgrest:v16.6`, the version the local Supabase stack and the tests run against;
   - **decided: an nginx sidecar** in front of it, configured by [rest-gateway.conf.template](../integration/aurora/rest-gateway.conf.template). supabase-js calls `<url>/rest/v1/...` (Supabase's gateway strips that) and sends `Accept-Profile`/`Content-Profile: public` on every request, while 2.0's tables are in `forge2`. The sidecar strips the prefix and maps `public` to `forge2`, so 2.0's code is unchanged. A rewrite inside the web container was ruled out: server-side supabase-js calls never pass through Next's rewrites, and the profile header would still need changing. The local stack runs this exact file.
2. **Phase 2 test sweep** — done 2026-12-10: [integration/aurora/stack](../integration/aurora/stack), run with `node scripts/portability/aurora-stack.cjs up | build | start | test`. 89 of 93 spec files pass on a fresh stack; the 4 others fail on Supabase too and are listed with their cause in the [integration plan](INTEGRATION_2X_INTO_1X_PLAN.md#phase-2-as-built). The sweep fixed one real bug (sign-in links lost their `next` in cognito mode). CI job `off-supabase` keeps a cross-section of 12 specs proven on every pull request. Not covered by the sweep: the app under `BASEPATH=/v2` and the container image itself (the stack runs `next start` at `/`), the 64 database regression suites (`*-db.cjs`, which still use Supabase's container), and 2.0's own sign-in screens, which 1.0 replaces.
3. **`migrate-aurora` command** built from the rehearsal, with a dry-run mode.
4. **Copy tool on Aurora.** `scripts/legacy-migration/migrate-tenant.cjs` writes `public.*` and `auth.users`. It has to target `forge2` and `forge2_auth`, and run as an ECS one-off task inside the VPC.
5. **Manifest:** list all 17 scheduled jobs.
6. **Health route.**
7. **Finish the migration work that has to come before switching PRM's modules:**
   - merge PR #50 (forms);
   - store the photos 1.0 kept inside CAPAs and form answers as evidence files;
   - add PRM's MVR consent policy text;
   - the remaining modules, Scan next.

## Needed in 1.0

- **Sign-in must honour `next`,** so `/v2` links survive the login redirect.
- **Token revocation:** signing out of 1.0 must end the 2.0 session too.

Both are small changes to platform-api and the industrial web app. They ship through 1.0's existing production scripts.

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
5. **Rollback:**
   - Until a module is switched, removing the `/v2` behavior takes 2.0 offline with no effect on 1.0.
   - After a module is switched, switching it back points PRM at 1.0 again. Changes made in 2.0 since the switch stay in 2.0 only.

## Open questions

1. **ALB:** a new listener rule on 1.0's ALB, or a dedicated ALB? Dedicated costs about $20/month more but keeps 2.0 changes away from 1.0's listener.
2. **Dev first:** OK to build it all in `development` before production?
3. **Maintenance windows** for PRM's module switches.
4. **AWS access:** the AWS connector in this app needs reconnecting so live state (drift, the distribution config, security groups) can be checked before any change.
