-- General Workplace Safety Inspection: a ready-to-use Inspections template for every company. Each question is answered
-- Yes / No / N/A, cites its OSHA standard in the guidance, and raises a finding on No, so No needs a written reason
-- (forgeScanInspectionRules, submitInspection). Companies may edit it or turn it off; it is never re-added or overwritten.

create or replace function public.forge_general_inspection_ensure_template(p_organization_id uuid, p_actor_user_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template uuid;
begin
  insert into public.forge_inspection_templates (organization_id, template_key, name, description, inspection_type, version, is_active, settings, created_by, updated_by)
  values (p_organization_id, 'general_workplace_safety', 'General Workplace Safety Inspection',
    'General-use OSHA inspection for any work area. Answer Yes, No or N/A; every No needs a reason.',
    'general', 1, true, jsonb_build_object('source', 'forge_standard'), p_actor_user_id, p_actor_user_id)
  on conflict (organization_id, template_key) where template_key is not null do nothing
  returning id into v_template;
  if v_template is null then
    return 0;
  end if;

  insert into public.forge_inspection_template_items (organization_id, template_id, item_key, section_key, section_label, prompt, guidance, response_type, sort_order, is_required, finding_on)
  select p_organization_id, v_template, i.item_key, i.section_key, i.section_label, i.prompt, i.guidance, i.response_type, i.sort_order, i.is_required, i.finding_on
  from (values
    ('floors_clean', 'walking', 'Walking-Working Surfaces', 'Floors, aisles, storerooms and work areas are clean and orderly.', 'OSHA 29 CFR 1910.22(a)(1).', 'yes_no_na', 10, true, array['no']),
    ('floors_dry', 'walking', 'Walking-Working Surfaces', 'Workroom floors are clean and, where feasible, dry.', 'OSHA 29 CFR 1910.22(a)(2). Wet processes need drainage and dry standing places, mats or platforms where feasible.', 'yes_no_na', 20, true, array['no']),
    ('surfaces_hazards', 'walking', 'Walking-Working Surfaces', 'Walking surfaces are free of holes, loose boards, spills, leaks, ice and protruding objects.', 'OSHA 29 CFR 1910.22(a)(3).', 'yes_no_na', 30, true, array['no']),
    ('fall_edges', 'walking', 'Walking-Working Surfaces', 'Open sides, edges and floor holes 4 ft or more above a lower level are guarded or covered.', 'OSHA 29 CFR 1910.28(b)(1)(i), (b)(3)(i).', 'yes_no_na', 40, true, array['no']),
    ('stairs_rails', 'walking', 'Walking-Working Surfaces', 'Stairs have the required handrails and stair rails.', 'OSHA 29 CFR 1910.28(b)(11)(ii). Applies to stairs with at least 3 treads and 4 risers.', 'yes_no_na', 50, true, array['no']),
    ('ladders', 'walking', 'Walking-Working Surfaces', 'Ladders are inspected before use each shift; defective ladders are tagged and removed from service.', 'OSHA 29 CFR 1910.23(b)(9), (b)(10).', 'yes_no_na', 60, true, array['no']),
    ('exit_routes_clear', 'exits', 'Exit Routes & Emergency Planning', 'Exit routes are unobstructed, with nothing stored in them.', 'OSHA 29 CFR 1910.37(a)(3). Temporary storage counts.', 'yes_no_na', 70, true, array['no']),
    ('exit_doors', 'exits', 'Exit Routes & Emergency Planning', 'Exit doors open from the inside without keys, tools or special knowledge.', 'OSHA 29 CFR 1910.36(d)(1).', 'yes_no_na', 80, true, array['no']),
    ('exit_signs', 'exits', 'Exit Routes & Emergency Planning', 'Exits are marked with visible, illuminated EXIT signs.', 'OSHA 29 CFR 1910.37(b)(2), (b)(6).', 'yes_no_na', 90, true, array['no']),
    ('exit_lighting', 'exits', 'Exit Routes & Emergency Planning', 'Exit routes are adequately lighted.', 'OSHA 29 CFR 1910.37(b)(1).', 'yes_no_na', 100, true, array['no']),
    ('emergency_plan', 'exits', 'Exit Routes & Emergency Planning', 'A written emergency action plan is available for employees to review.', 'OSHA 29 CFR 1910.38(b). Mark N/A only if no OSHA standard requires a plan here. With 10 or fewer employees the plan may be communicated orally.', 'yes_no_na', 110, true, array['no']),
    ('alarm_stations', 'exits', 'Exit Routes & Emergency Planning', 'Manual alarm stations are unobstructed, conspicuous and accessible.', 'OSHA 29 CFR 1910.165(e).', 'yes_no_na', 120, true, array['no']),
    ('extinguisher_access', 'fire', 'Fire Protection', 'Fire extinguishers are mounted, identified and readily accessible.', 'OSHA 29 CFR 1910.157(c)(1).', 'yes_no_na', 130, true, array['no']),
    ('extinguisher_monthly', 'fire', 'Fire Protection', 'Fire extinguishers have a current monthly visual inspection.', 'OSHA 29 CFR 1910.157(e)(2).', 'yes_no_na', 140, true, array['no']),
    ('extinguisher_annual', 'fire', 'Fire Protection', 'Fire extinguishers have a current annual maintenance check.', 'OSHA 29 CFR 1910.157(e)(3).', 'yes_no_na', 150, true, array['no']),
    ('sprinkler_clearance', 'fire', 'Fire Protection', 'At least 18 in. of clearance is kept below sprinklers.', 'OSHA 29 CFR 1910.159(c)(10).', 'yes_no_na', 160, true, array['no']),
    ('flammable_storage', 'fire', 'Fire Protection', 'Flammable liquids are in approved containers, and flammable storage cabinets are labeled.', 'OSHA 29 CFR 1910.106(d)(2)(i), (d)(3). Cabinet label: "Flammable - Keep Fire Away."', 'yes_no_na', 170, true, array['no']),
    ('panel_clearance', 'electrical', 'Electrical', 'Working space in front of electrical panels is clear and not used for storage.', 'OSHA 29 CFR 1910.303(g)(1)(i), (g)(1)(ii). Usually at least 36 in. deep, and 30 in. or the width of the equipment, whichever is greater. Higher voltages can need more depth.', 'yes_no_na', 180, true, array['no']),
    ('circuits_labeled', 'electrical', 'Electrical', 'Breakers and disconnects are legibly marked to show what they control.', 'OSHA 29 CFR 1910.303(f)(1), (f)(2).', 'yes_no_na', 190, true, array['no']),
    ('electrical_covers', 'electrical', 'Electrical', 'Boxes, panels and outlets have covers, and unused openings are closed.', 'OSHA 29 CFR 1910.305(b)(1)(ii), (b)(2)(i).', 'yes_no_na', 200, true, array['no']),
    ('cords_condition', 'electrical', 'Electrical', 'Cords, plugs and portable equipment are free of damage; damaged items are out of service.', 'OSHA 29 CFR 1910.334(a)(2)(i), (a)(2)(ii).', 'yes_no_na', 210, true, array['no']),
    ('cords_permanent', 'electrical', 'Electrical', 'Extension cords are not used in place of permanent wiring.', 'OSHA 29 CFR 1910.305(g)(1)(iv)(A).', 'yes_no_na', 220, true, array['no']),
    ('machine_guards', 'machines', 'Machine Guarding & Tools', 'Machine guards are in place and secured at points of operation, nip points and rotating parts.', 'OSHA 29 CFR 1910.212(a)(1), (a)(3)(ii).', 'yes_no_na', 230, true, array['no']),
    ('power_transmission', 'machines', 'Machine Guarding & Tools', 'Belts, pulleys, chains, sprockets, gears and shafts are guarded.', 'OSHA 29 CFR 1910.219.', 'yes_no_na', 240, true, array['no']),
    ('bench_grinders', 'machines', 'Machine Guarding & Tools', 'Bench grinder work rests are within 1/8 in. and tongue guards within 1/4 in. of the wheel.', 'OSHA 29 CFR 1910.215(a)(4), (b)(9). Check with the wheel stopped.', 'yes_no_na', 250, true, array['no']),
    ('hand_tools', 'machines', 'Machine Guarding & Tools', 'Hand and power tools are in safe condition.', 'OSHA 29 CFR 1910.242(a).', 'yes_no_na', 260, true, array['no']),
    ('compressed_air', 'machines', 'Machine Guarding & Tools', 'Compressed air used for cleaning is under 30 psi, with chip guarding and PPE.', 'OSHA 29 CFR 1910.242(b).', 'yes_no_na', 270, true, array['no']),
    ('loto_procedures', 'loto', 'Lockout/Tagout', 'Written energy control procedures are available and used for servicing and maintenance.', 'OSHA 29 CFR 1910.147(c)(4)(i).', 'yes_no_na', 280, true, array['no']),
    ('loto_devices', 'loto', 'Lockout/Tagout', 'Locks, tags and isolation hardware are provided.', 'OSHA 29 CFR 1910.147(c)(5)(i).', 'yes_no_na', 290, true, array['no']),
    ('containers_labeled', 'hazcom', 'Hazard Communication', 'Chemical containers, including secondary containers, are labeled.', 'OSHA 29 CFR 1910.1200(f)(6).', 'yes_no_na', 300, true, array['no']),
    ('sds_access', 'hazcom', 'Hazard Communication', 'Safety Data Sheets are readily accessible to employees during every shift.', 'OSHA 29 CFR 1910.1200(g)(8).', 'yes_no_na', 310, true, array['no']),
    ('hazcom_program', 'hazcom', 'Hazard Communication', 'The written hazard communication program and chemical list are available.', 'OSHA 29 CFR 1910.1200(e)(1).', 'yes_no_na', 320, true, array['no']),
    ('ppe_assessment', 'ppe', 'Personal Protective Equipment', 'A PPE hazard assessment is completed and certified in writing.', 'OSHA 29 CFR 1910.132(d)(1), (d)(2).', 'yes_no_na', 330, true, array['no']),
    ('ppe_used', 'ppe', 'Personal Protective Equipment', 'Required PPE is provided, worn and in good condition.', 'OSHA 29 CFR 1910.132(a). Eyes and face 1910.133, respirators 1910.134, head 1910.135, feet 1910.136, hands 1910.138.', 'yes_no_na', 340, true, array['no']),
    ('hearing_protection', 'ppe', 'Personal Protective Equipment', 'Hearing protection is provided and worn where required.', 'OSHA 29 CFR 1910.95(i)(1), (i)(2). Must be provided at an 8-hour average of 85 dBA or more.', 'yes_no_na', 350, true, array['no']),
    ('storage_stable', 'materials', 'Material Handling & Storage', 'Stored materials are stacked, blocked or limited in height so they are stable.', 'OSHA 29 CFR 1910.176(b).', 'yes_no_na', 360, true, array['no']),
    ('aisles_clear', 'materials', 'Material Handling & Storage', 'Aisles used by mechanical handling equipment are clear and marked.', 'OSHA 29 CFR 1910.176(a).', 'yes_no_na', 370, true, array['no']),
    ('forklift_exam', 'materials', 'Material Handling & Storage', 'Forklifts are examined at least daily before use; unsafe trucks are out of service.', 'OSHA 29 CFR 1910.178(q)(7), (p)(1).', 'yes_no_na', 380, true, array['no']),
    ('forklift_operators', 'materials', 'Material Handling & Storage', 'Forklift operators are trained, and evaluated at least every 3 years.', 'OSHA 29 CFR 1910.178(l)(1)(i), (l)(4)(iii).', 'yes_no_na', 390, true, array['no']),
    ('slings', 'materials', 'Material Handling & Storage', 'Slings and attachments are inspected each day before use; damaged ones are removed from service.', 'OSHA 29 CFR 1910.184(d).', 'yes_no_na', 400, true, array['no']),
    ('gas_cylinders', 'materials', 'Material Handling & Storage', 'Compressed gas cylinders are secured with valve caps on when not in use; stored oxygen is separated from fuel gas.', 'OSHA 29 CFR 1910.101(b), 1910.253(b)(2), (b)(4)(iii). Oxygen and fuel gas: 20 ft apart, or a 5 ft barrier with a half-hour fire rating.', 'yes_no_na', 410, true, array['no']),
    ('first_aid', 'medical', 'First Aid, Sanitation & Postings', 'First aid supplies are adequate and readily available.', 'OSHA 29 CFR 1910.151(b).', 'yes_no_na', 420, true, array['no']),
    ('eyewash', 'medical', 'First Aid, Sanitation & Postings', 'Eyewash and shower are available for immediate use where employees may be exposed to corrosives.', 'OSHA 29 CFR 1910.151(c).', 'yes_no_na', 430, true, array['no']),
    ('restrooms_water', 'medical', 'First Aid, Sanitation & Postings', 'Restrooms and wash facilities are sanitary, and drinking water is provided.', 'OSHA 29 CFR 1910.141(b)(1)(i), (c)(1)(i), (d)(1).', 'yes_no_na', 440, true, array['no']),
    ('confined_spaces', 'medical', 'First Aid, Sanitation & Postings', 'Permit-required confined spaces are identified with signs or equally effective means.', 'OSHA 29 CFR 1910.146(c)(2).', 'yes_no_na', 450, true, array['no']),
    ('osha_poster', 'medical', 'First Aid, Sanitation & Postings', 'The OSHA "Job Safety and Health" poster is displayed where employees can see it.', 'OSHA 29 CFR 1903.2(a)(1). State-plan states may require their own poster.', 'yes_no_na', 460, true, array['no']),
    ('other_hazards', 'other', 'Other', 'Other hazards or comments.', 'Optional. A recognized serious hazard with no specific standard falls under OSH Act Section 5(a)(1).', 'text', 470, false, array[]::text[])
  ) as i(item_key, section_key, section_label, prompt, guidance, response_type, sort_order, is_required, finding_on);
  return 1;
end;
$$;

revoke all on function public.forge_general_inspection_ensure_template(uuid, uuid) from public, anon, authenticated;
grant execute on function public.forge_general_inspection_ensure_template(uuid, uuid) to service_role;

-- New companies start with it.
create or replace function public.forge_general_inspection_on_organization()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.forge_general_inspection_ensure_template(new.id);
  return new;
end;
$$;

revoke all on function public.forge_general_inspection_on_organization() from public, anon, authenticated;

drop trigger if exists forge_general_inspection_on_organization on public.organizations;
create trigger forge_general_inspection_on_organization
after insert on public.organizations
for each row execute function public.forge_general_inspection_on_organization();

-- Companies that already exist.
select public.forge_general_inspection_ensure_template(id) from public.organizations;
