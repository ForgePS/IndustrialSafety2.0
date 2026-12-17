-- Field slice F1 (docs/PORT_F1_FIELD_SHELL.md): the Field app, a phone-first front end at /field.
--
-- - The Field app is a feature every company has (no entitlement): it adds screens over the modules a company already
--   has, and each screen checks that module's own permission.
-- - One permission, field.access, decides whether the Field app shows at all. Every role gets it; a company can take
--   it away from a role or a person. It has no scope: it opens no records.

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('field_app', 'Field App', 'Phone-first screens for people on the floor: home, my work, scan, report and me, over the modules the company already has.', 'Platform', 'module', 'enabled', false, false, false, false, false, 5)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, category = excluded.category, platform_state = excluded.platform_state,
    requires_entitlement = excluded.requires_entitlement, updated_at = now();

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('field.access', 'field_app', 'Use the Field App', 'Open the Field app on a phone or tablet. What it shows still depends on each module''s own permissions.', 'Field App', 'access', true, false, 'organization', false, false, false, 'normal', 10)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

-- Every role template and every company role.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from public.forge_role_templates rt
cross join public.forge_permission_registry p
where p.permission_key = 'field.access'
  and rt.template_key in ('read-only', 'standard-user', 'supervisor', 'safety-manager', 'company-admin')
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from public.forge_tenant_roles r
cross join public.forge_permission_registry p
where p.permission_key = 'field.access'
  and r.role_key in ('employee', 'supervisor', 'location-administrator', 'company-administrator', 'company-owner', 'read-only')
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
