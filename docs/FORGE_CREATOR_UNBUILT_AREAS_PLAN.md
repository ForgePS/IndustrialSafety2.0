# Forge Creator — plan for the five unbuilt areas

Status: plan, 2026-12-17. Follows PR #105, which labelled these five Creator cards "Not built yet".

Rule applied: 2.0 is a superset of 1.0. Anything 1.0's Creator Console offered is a gap to close, not a scope question.
Where 1.0 only stored something that nothing read (navigation JSON, for example), 2.0 does not have to copy the dead part.

1.0 references are under `legacy/forge-platform/`. The platform-owner app there is `apps/creator-console` (Next.js),
backed by `apps/platform-api` (NestJS). Its menu is `apps/creator-console/src/lib/navigation.ts`.
2.0 references are under `apps/web/`.

## Summary

| Area | 1.0 had | 2.0 data today | Decision | Priority |
| --- | --- | --- | --- | --- |
| Audit & Security | Per-tenant audit log viewer + export; AI audit page; no session, login or impersonation screens | `forge_creator_audit_log`, written by ~40 server actions and read by none | **Built in this PR:** read-only audit log viewer. Export and security views follow | P1 |
| Permission Registry | Read-only catalogue (Code, Name, Category, Description), searchable | `forge_permission_registry`, seeded by ~56 migrations, read only by Roles & Access | **Built in this PR:** read-only catalogue. Editing flags follows, low priority | P3 |
| Billing & Usage | Manual billing: billing contacts, contracts, implementation fees, invoices, AI usage page. Stripe stubbed; no metering | `forge_plans`, `forge_subscriptions` (usage_limits / overage_rules jsonb, unused), `forge_ai_usage_events`, `forge_sms_outbox` | Build: billing records (contacts, contracts, fees, invoices) + usage summary. New tables needed | P1 |
| Configuration Engine | Config Studio: versioned per-tenant JSON in ~27 namespaces; read-only tenant settings table; feature flags with tenant overrides | `forge_configuration_definitions` / `_values`: empty, nothing reads them. Features & Entitlements and Experience already cover feature flags and labels | Build a settings registry + per-company values over the existing tables, starting with a read-only "effective settings" view. Versioning is P3 | P2 |
| Navigation Builder | Config Studio "navigation" JSON per tenant. **Nothing in 1.0 read it**; real menus were hard-coded | Menus already run from `forge_experience_elements` (`element_type = 'menu'`), with per-company overrides through Experience. `forge_navigation_items` is unused. A platform-wide editor (`creator/experience/ExperienceManager.tsx`) exists but no page mounts it | Mount the existing editor as the Navigation Builder, filtered to menu entries. Drop `forge_navigation_items` later | P2 |

P1 = needed before 1.0 customers move (1.0 had a working screen). P2 = 1.0 had it in partial or unused form, so it is not
a cutover blocker. P3 = beyond 1.0.

---

## 1. Audit & Security — `/admin/creator/audit`

**1.0:**
- `creator-console/src/app/audit/page.tsx`, per tenant. Columns: Occurred, Action, Resource, Result, Risk, Actor, Correlation. Previous/next paging.
- API in `platform-api/src/modules/audit/audit.controller.ts`:
  - `GET tenants/:id/audit-events` (filter by actor)
  - `GET …/:auditEventId`
  - `POST …/export` (`platform.audit.export`)
- Table: `audit_events`, which also keeps IP, user agent, risk level and result.
- AI audit page: `app/ai/audit`.
- Not in 1.0:
  - The security hub was only link cards.
  - The support-session (impersonation) form was a `ComingLater` placeholder.
  - Nothing listed `auth_browser_sessions` or `authorization_decision_log`.

**2.0 data:**
- `forge_creator_audit_log`, from the control-plane migration `20260923020000`. Columns: actor, organization, action, entity type and id, before and after JSON, reason, request id, created_at. Index on (organization_id, created_at).
- Writers: Creator tenant, feature, experience and access actions, and tenant-admin actions in forms, lookups, settings, QR, AI, manufacturing and warehouse.
- `forge_ai_audit_events` covers AI actions.

**Built in this PR (read-only):**
- An audit log list, newest first, 50 per page.
- Filters: company (or "Platform"), record type and action text.
- Each row shows the actor's name from `users` and expandable before/after JSON.

**Still to build:**
1. CSV export of the filtered list (1.0 parity: `platform.audit.export`). Write an audit row for the export itself. P1.
2. IP / user agent. 1.0 recorded them and 2.0 does not. Add nullable `ip`, `user_agent` columns and fill them in a shared `writeCreatorAudit()` helper that replaces the ~40 inline inserts. P2.
3. An AI audit tab over `forge_ai_audit_events`, as in 1.0's `ai/audit`. P2.
4. Security views beyond 1.0: recent sign-ins (Supabase `auth.audit_log_entries` / `auth.sessions` through a service-role RPC), and a support-access log once support impersonation exists. P3.
5. Restrict before/after JSON to `forge_owner` / `forge_creator` if it turns out to carry personal data. Today every platform role can read it. P2, after checking.

## 2. Permission Registry — `/admin/creator/permissions`

**1.0:**
- `creator-console/src/app/permissions/page.tsx`: read-only table with Code, Name, Category and Description. Searchable and sortable, 15 rows per page.
- The `permissions` table also had `risk_level` and `is_sensitive`, but no screen showed or edited them.
- Definitions came from seeds.

**2.0 data:**
- `forge_permission_registry`: key, feature_key, name, description, group, action, scope_options, tenant_assignable, requires_confirmation, audit_use, is_sensitive.
- Each module's migration seeds its own rows.
- Roles & Access (`tenants/[id]/access`) and `lib/forgeEffectiveAccess.ts` read it.

**Built in this PR (read-only):**
- All permissions grouped by permission group, with search.
- Filters: All / Sensitive / Forge only.
- Columns: name and description, key, module, scopes, and flags (Sensitive, Confirm, Audited, Forge only).
- This already goes beyond 1.0, which never showed sensitivity.

**Still to build (beyond 1.0):**
1. Edit the flags (`is_sensitive`, `requires_confirmation`, `audit_use`, `tenant_assignable`) and descriptions, audited. Keys stay migration-owned, because code checks them. P3.
2. A "used by" column showing which role templates and how many company roles grant each permission. P3.

## 3. Billing & Usage — `/admin/creator/billing`

**1.0:**
- `creator-console/src/app/billing/page.tsx`, per tenant:
  - Overview: status, plan and billing contact.
  - Invoices: status DRAFT/OPEN/PAID/VOID/UNCOLLECTIBLE, due date, paid date, hosted link, edit.
  - Implementation and migration fees.
  - Forms for the billing contact and for manual enterprise contracts.
- Also `app/contracts`, `app/renewals` and `app/plans`.
- API: `platform-api/src/modules/billing/billing.controller.ts`, covering customers, contracts, fees, orders and invoices.
- Stripe was a stub: "live Stripe deferred" (`billing.service.ts`).
- Tables (migrations 0030/0031): `billing_customers`, `billing_contracts`, `billing_fee_lines`, `billing_invoices`, `billing_orders`, `subscription_events`, plus `subscriptions.seat_quantity`.
- Usage: only AI usage (`app/ai/usage`). Nothing metered storage, email or SMS. `tenant_module_entitlements.quantity_limit` was never enforced.

**2.0 data:**
- `forge_plans`, which includes allowances: storage, emails, SMS, users and locations.
- `forge_subscriptions`: one current row per company, with custom price, term dates, escalation, `billing_provider` / `billing_external_id`, and `usage_limits` / `overage_rules` jsonb. Tenant create/edit sets these.
- `forge_ai_usage_events` + RPC `forge_ai_usage_summary`.
- `forge_sms_outbox`.
- The `packages/billing` Stripe checkout is the boilerplate's and is not wired to Forge plans.
- There are no billing contact, contract, fee or invoice tables.

**What to build:**
1. Migration with `forge_billing_contacts`, `forge_billing_contracts`, `forge_billing_fees` and `forge_billing_invoices`. Each is organization-scoped and service-role only, and mirrors 1.0's columns. Invoices are recorded manually, with a hosted link, as in 1.0; no payment provider. Data migration of 1.0's billing rows goes in `DATA_MIGRATION_1X.md`. P1.
2. `/admin/creator/billing`: a company list showing plan, status, term end, open invoice total and next renewal. A per-company tab on `tenants/[id]` holds contact, contracts, fees and invoices, each create/edit audited. Gate edits to `forge_owner` / `forge_billing`. P1.
3. A usage panel per company, read-only: AI requests and tokens this month (`forge_ai_usage_summary`), SMS sent this month (`forge_sms_outbox`), users and locations against the plan allowance. Storage is S3 and needs a size rollup, so it is P2. Showing usage goes beyond 1.0. P2.
4. Overage calculation and enforcement from `usage_limits` / `overage_rules`. Beyond 1.0. P3.
5. Live Stripe. Out of scope until the business asks for it; 1.0 never had it.

## 4. Configuration Engine — `/admin/creator/configuration`

**1.0:**
- Config Studio (`creator-console/src/app/studio/*`, `components/config-studio.tsx`):
  - Per-tenant versioned JSON documents in ~27 namespaces (branding, terminology, modules, features, dropdowns, custom fields, forms, workflows, roles, security, retention, business hours, …).
  - Draft → publish / schedule → archive / rollback, with compare. The API also has `/effective`, plus config export and import.
  - Tables: `config_objects`, `config_versions`.
- `app/configuration/page.tsx`: read-only tenant settings table (Namespace, Key, Value, Sensitive) over `tenant_settings`.
- Feature flags (`app/features`) with tenant overrides (`feature_definitions`, `feature_overrides`).
- 1.0 had no locked-on / configurable / locked-off model.

**2.0 coverage:**
Most of 1.0's namespaces already have dedicated 2.0 screens, so they do not belong in a generic engine:

| 1.0 namespace | Where it lives in 2.0 |
| --- | --- |
| features, modules | Features & Entitlements |
| dropdowns | Dropdowns & Lookups |
| forms, custom fields | `tenants/[id]/forms` |
| roles, permissions | Roles & Access |
| workflows | Workflows |
| labels, menus, terminology | Experience |
| branding (logo) | Company settings |

`forge_configuration_definitions` / `forge_configuration_values` model exactly the locked / configurable / inherit design in
`FORGE_CREATOR_2_0.md`, but they have no rows and no reader.

**What to build:**
1. List every 1.0 `tenant_settings` key and the remaining Config Studio namespaces (security, retention, business hours, notification defaults). Any not already covered by a 2.0 screen becomes a `forge_configuration_definitions` row, seeded by migration. P2.
2. `lib/forgeConfiguration.ts`: `getEffectiveSetting(key, {organizationId, locationId, userId})`, resolving creator_control, then values by scope, then the default. Without a reader the screen is decoration, so a module must consume the first settings. P2.
3. `/admin/creator/configuration`:
   - A definitions list: key, type, Locked On / Configurable / Locked Off, and which layers may override.
   - A per-company "effective settings" view; read-only first, like 1.0's settings table.
   - Then editing values, audited. P2.
4. Versioned drafts, publish, rollback and config export/import, to match Config Studio. P3: 2.0's dedicated screens already save directly, and 1.0's versioning wrapped documents nothing read.

## 5. Navigation Builder — `/admin/creator/navigation`

**1.0:**
- `creator-console/src/app/studio/navigation/page.tsx`: the Config Studio JSON editor for `{groups:[{label, items:[…]}]}`, per tenant.
- No code in `industrial-web` read that config. 1.0's real menus were hard-coded (`industrial-web/src/lib/navigation.ts`).
- So 1.0 had no working navigation builder.

**2.0 data:**
- The sidebar is already data-driven from `forge_experience_elements` rows with `element_type = 'menu'`. Each row has label, route, category (= sidebar group, see migration `20261115160000_forge_menu_groups.sql`), sort order, platform_enabled, can_hide / can_rename / can_reorder, and `settings.required_permission`.
- Per-company overrides: `forge_tenant_experience_overrides`, edited at `/admin/creator/tenants/[id]/experience` and by company admins in Company settings.
- `creator/experience/ExperienceManager.tsx` + `actions.ts` edit the platform-wide defaults and write the audit log, but no page renders that component.
- `forge_navigation_items` / `forge_tenant_navigation_overrides` from the control-plane migration are unused duplicates.

**What to build:**
1. `/admin/creator/navigation`: mount `ExperienceManager` limited to menu elements, grouped by category in sidebar order. Edits cover default label, group, order, platform on/off and whether companies may hide, rename or reorder. Add a link to each company's Experience page for overrides. Mostly reuse, so it is small, but it writes, so it is not built in this PR. P2.
2. Check that ExperienceManager's save path still matches the current `forge_experience_elements` columns. It has not been on a page since September.
3. A later migration drops `forge_navigation_items` and `forge_tenant_navigation_overrides`, so nobody builds on them. P3.

---

## Order of work

1. This PR: Audit log viewer and Permission Registry catalogue (read-only).
2. Billing records + Billing & Usage page (P1, 1.0 parity, new tables).
3. Audit export and the shared audit writer (P1/P2).
4. Navigation Builder by mounting ExperienceManager (P2, small).
5. Configuration Engine: inventory, resolver, then screen (P2).
6. P3 items as wanted.
