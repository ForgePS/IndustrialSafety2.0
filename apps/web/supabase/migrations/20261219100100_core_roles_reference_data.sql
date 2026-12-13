-- The three core roles every 2.0 database needs, as reference data rather than development seed.
--
-- Creating a user writes a public.users row, and the trigger on it (handle_new_user_role) gives that user role id 2,
-- the 'user' role. Until now these rows came only from supabase/seed.sql, which runs on local and test databases. A
-- database set up by migrations alone, such as 2.0's on 1.0's Aurora (scripts/aurora/migrate-aurora.cjs), had none,
-- so the first Cognito sign-in, and the 1.0 copy's users, failed on the user_roles foreign key.
--
-- Same ids and hierarchy as the seed, which still runs after this and finds them in place. A database that already has
-- the roles is left as it is.

insert into public.roles (id, role, hierarchy)
values
  (1, 'admin', 1),
  (2, 'user', 3),
  (3, 'editor', 2)
on conflict do nothing;

-- Later inserts without an id must not collide with these.
select setval(pg_get_serial_sequence('public.roles', 'id'), greatest((select max(id) from public.roles), 1));
