-- Port slice 46: 1.0's closed lockouts join the 1.0 records kept to read (slices 44 and 45). Switching LOTO is already allowed.

alter table public.forge_legacy_records drop constraint if exists forge_legacy_records_module_check;
alter table public.forge_legacy_records add constraint forge_legacy_records_module_check check (module in (
  'forklifts', 'cranes', 'machines', 'hot_work', 'confined_space', 'heights', 'electrical', 'chemicals', 'warehouse',
  'manufacturing', 'contractors', 'process_safety', 'environmental', 'emergency_response', 'loto'
));
