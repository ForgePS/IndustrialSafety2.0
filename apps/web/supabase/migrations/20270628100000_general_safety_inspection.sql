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
    ('hazards_corrected', 'walking', 'Walking-Working Surfaces', 'Walking surface hazards are repaired, or guarded until repaired, before the surface is used.', 'OSHA 29 CFR 1910.22(d)(2).', 'yes_no_na', 40, true, array['no']),
    ('floor_loads', 'walking', 'Walking-Working Surfaces', 'Floors, platforms and mezzanines are not loaded beyond what they can support.', 'OSHA 29 CFR 1910.22(b). Look for sagging, cracking and overloaded storage mezzanines.', 'yes_no_na', 50, true, array['no']),
    ('fall_edges', 'walking', 'Walking-Working Surfaces', 'Open sides, edges and floor holes 4 ft or more above a lower level are guarded or covered.', 'OSHA 29 CFR 1910.28(b)(1)(i), (b)(3)(i).', 'yes_no_na', 60, true, array['no']),
    ('guardrail_height', 'walking', 'Walking-Working Surfaces', 'Guardrails are 42 in. high (plus or minus 3 in.) and have midrails or equivalent.', 'OSHA 29 CFR 1910.29(b)(1), (b)(2).', 'yes_no_na', 70, true, array['no']),
    ('falling_objects', 'walking', 'Walking-Working Surfaces', 'People below are protected from falling objects by toeboards, screens, canopies or barricades.', 'OSHA 29 CFR 1910.28(c).', 'yes_no_na', 80, true, array['no']),
    ('stairs_rails', 'walking', 'Walking-Working Surfaces', 'Stairs have the required handrails and stair rails.', 'OSHA 29 CFR 1910.28(b)(11)(ii). Applies to stairs with at least 3 treads and 4 risers.', 'yes_no_na', 90, true, array['no']),
    ('stairs_uniform', 'walking', 'Walking-Working Surfaces', 'Stair risers and treads are uniform, with at least 6 ft 8 in. of headroom.', 'OSHA 29 CFR 1910.25(b)(2), (b)(3).', 'yes_no_na', 100, true, array['no']),
    ('ladders', 'walking', 'Walking-Working Surfaces', 'Ladders are inspected before use each shift; defective ladders are tagged and removed from service.', 'OSHA 29 CFR 1910.23(b)(9), (b)(10).', 'yes_no_na', 110, true, array['no']),
    ('ladder_setup', 'walking', 'Walking-Working Surfaces', 'Portable ladders are on stable, level surfaces or secured, and extend 3 ft above an upper landing.', 'OSHA 29 CFR 1910.23(c)(4), (c)(11).', 'yes_no_na', 120, true, array['no']),
    ('fixed_ladders', 'walking', 'Walking-Working Surfaces', 'Fixed ladders over 24 ft have the required fall protection.', 'OSHA 29 CFR 1910.28(b)(9)(i). Ladders installed before November 19, 2018 may still use a cage or well under the transition rules.', 'yes_no_na', 130, true, array['no']),
    ('dockboards', 'walking', 'Walking-Working Surfaces', 'Dockboards are secured, and vehicles are kept from moving while dockboards are in use.', 'OSHA 29 CFR 1910.26(c), (d).', 'yes_no_na', 140, true, array['no']),
    ('exit_routes_clear', 'exits', 'Exit Routes & Emergency Planning', 'Exit routes are unobstructed, with nothing stored in them.', 'OSHA 29 CFR 1910.37(a)(3). Temporary storage counts.', 'yes_no_na', 150, true, array['no']),
    ('exit_number', 'exits', 'Exit Routes & Emergency Planning', 'At least two exit routes are available for prompt evacuation.', 'OSHA 29 CFR 1910.36(b)(1). A single route is allowed only under 1910.36(b)(3).', 'yes_no_na', 160, true, array['no']),
    ('exit_width', 'exits', 'Exit Routes & Emergency Planning', 'Exit access is at least 28 in. wide at all points.', 'OSHA 29 CFR 1910.36(g)(2).', 'yes_no_na', 170, true, array['no']),
    ('exit_doors', 'exits', 'Exit Routes & Emergency Planning', 'Exit doors open from the inside without keys, tools or special knowledge.', 'OSHA 29 CFR 1910.36(d)(1).', 'yes_no_na', 180, true, array['no']),
    ('exit_door_swing', 'exits', 'Exit Routes & Emergency Planning', 'Exit route doors swing out where the room holds more than 50 people or is a high hazard area.', 'OSHA 29 CFR 1910.36(e)(2).', 'yes_no_na', 190, true, array['no']),
    ('exit_door_visible', 'exits', 'Exit Routes & Emergency Planning', 'Exit doors are free of decorations or signs that hide them.', 'OSHA 29 CFR 1910.37(b)(3).', 'yes_no_na', 200, true, array['no']),
    ('exit_signs', 'exits', 'Exit Routes & Emergency Planning', 'Exits are marked with visible, illuminated EXIT signs.', 'OSHA 29 CFR 1910.37(b)(2), (b)(6).', 'yes_no_na', 210, true, array['no']),
    ('exit_direction', 'exits', 'Exit Routes & Emergency Planning', 'Directional exit signs are posted where the way out is not obvious.', 'OSHA 29 CFR 1910.37(b)(4).', 'yes_no_na', 220, true, array['no']),
    ('not_an_exit', 'exits', 'Exit Routes & Emergency Planning', 'Doors that could be mistaken for exits are marked "Not an Exit" or with their actual use.', 'OSHA 29 CFR 1910.37(b)(5).', 'yes_no_na', 230, true, array['no']),
    ('exit_lighting', 'exits', 'Exit Routes & Emergency Planning', 'Exit routes are adequately lighted.', 'OSHA 29 CFR 1910.37(b)(1).', 'yes_no_na', 240, true, array['no']),
    ('emergency_plan', 'exits', 'Exit Routes & Emergency Planning', 'A written emergency action plan is available for employees to review.', 'OSHA 29 CFR 1910.38(b). Mark N/A only if no OSHA standard requires a plan here. With 10 or fewer employees the plan may be communicated orally.', 'yes_no_na', 250, true, array['no']),
    ('emergency_plan_review', 'exits', 'Exit Routes & Emergency Planning', 'Employees have reviewed the emergency action plan, and evacuation helpers are trained.', 'OSHA 29 CFR 1910.38(e), (f). Review when first assigned, and when duties or the plan change.', 'yes_no_na', 260, true, array['no']),
    ('emergency_numbers', 'exits', 'Exit Routes & Emergency Planning', 'Employees know how to report emergencies, and emergency numbers are posted where phones are used.', 'OSHA 29 CFR 1910.165(b)(4).', 'yes_no_na', 270, true, array['no']),
    ('alarm_stations', 'exits', 'Exit Routes & Emergency Planning', 'Manual alarm stations are unobstructed, conspicuous and accessible.', 'OSHA 29 CFR 1910.165(e).', 'yes_no_na', 280, true, array['no']),
    ('alarm_tested', 'exits', 'Exit Routes & Emergency Planning', 'The employee alarm system works and is tested as required.', 'OSHA 29 CFR 1910.165(d)(1), (d)(2). Non-supervised systems: every two months.', 'yes_no_na', 290, true, array['no']),
    ('extinguisher_access', 'fire', 'Fire Protection', 'Fire extinguishers are mounted, identified and readily accessible.', 'OSHA 29 CFR 1910.157(c)(1).', 'yes_no_na', 300, true, array['no']),
    ('extinguisher_charged', 'fire', 'Fire Protection', 'Fire extinguishers are fully charged, operable and in their designated places.', 'OSHA 29 CFR 1910.157(c)(4).', 'yes_no_na', 310, true, array['no']),
    ('extinguisher_distance', 'fire', 'Fire Protection', 'Travel distance to an extinguisher is 75 ft or less for Class A and 50 ft or less for Class B hazards.', 'OSHA 29 CFR 1910.157(d)(2), (d)(4). Applies to extinguishers provided for employee use.', 'yes_no_na', 320, true, array['no']),
    ('extinguisher_monthly', 'fire', 'Fire Protection', 'Fire extinguishers have a current monthly visual inspection.', 'OSHA 29 CFR 1910.157(e)(2).', 'yes_no_na', 330, true, array['no']),
    ('extinguisher_annual', 'fire', 'Fire Protection', 'Fire extinguishers have a current annual maintenance check.', 'OSHA 29 CFR 1910.157(e)(3).', 'yes_no_na', 340, true, array['no']),
    ('extinguisher_training', 'fire', 'Fire Protection', 'Employees expected to use extinguishers are trained when hired and at least annually.', 'OSHA 29 CFR 1910.157(g)(1), (g)(2).', 'yes_no_na', 350, true, array['no']),
    ('sprinkler_clearance', 'fire', 'Fire Protection', 'At least 18 in. of clearance is kept below sprinklers.', 'OSHA 29 CFR 1910.159(c)(10).', 'yes_no_na', 360, true, array['no']),
    ('sprinkler_maintenance', 'fire', 'Fire Protection', 'The sprinkler system is maintained, with a main drain flow test every year.', 'OSHA 29 CFR 1910.159(c)(2).', 'yes_no_na', 370, true, array['no']),
    ('flammable_storage', 'fire', 'Fire Protection', 'Flammable liquids are in approved containers, and flammable storage cabinets are labeled.', 'OSHA 29 CFR 1910.106(d)(2)(i), (d)(3). Cabinet label: "Flammable - Keep Fire Away."', 'yes_no_na', 380, true, array['no']),
    ('flammable_covered', 'fire', 'Fire Protection', 'Containers of flammable liquids are covered when not in use.', 'OSHA 29 CFR 1910.106(e)(2)(iv)(a).', 'yes_no_na', 390, true, array['no']),
    ('ignition_sources', 'fire', 'Fire Protection', 'Ignition sources, including smoking, are controlled around flammable vapors.', 'OSHA 29 CFR 1910.106(e)(6)(i).', 'yes_no_na', 400, true, array['no']),
    ('combustible_waste', 'fire', 'Fire Protection', 'Combustible waste and oily rags are in covered metal containers and removed daily.', 'OSHA 29 CFR 1910.106(e)(9)(iii).', 'yes_no_na', 410, true, array['no']),
    ('hot_work', 'fire', 'Fire Protection', 'Hot work is authorized after an area inspection, with combustibles moved 35 ft away or protected.', 'OSHA 29 CFR 1910.252(a)(2)(iv), (a)(2)(vii).', 'yes_no_na', 420, true, array['no']),
    ('fire_watch', 'fire', 'Fire Protection', 'A fire watch is posted for hot work where required.', 'OSHA 29 CFR 1910.252(a)(2)(iii)(A).', 'yes_no_na', 430, true, array['no']),
    ('fire_prevention_plan', 'fire', 'Fire Protection', 'A written fire prevention plan is available where required.', 'OSHA 29 CFR 1910.39(b). With 10 or fewer employees the plan may be communicated orally.', 'yes_no_na', 440, true, array['no']),
    ('panel_clearance', 'electrical', 'Electrical', 'Working space in front of electrical panels is clear and not used for storage.', 'OSHA 29 CFR 1910.303(g)(1)(i), (g)(1)(ii). Usually at least 36 in. deep, and 30 in. or the width of the equipment, whichever is greater. Higher voltages can need more depth.', 'yes_no_na', 450, true, array['no']),
    ('circuits_labeled', 'electrical', 'Electrical', 'Breakers and disconnects are legibly marked to show what they control.', 'OSHA 29 CFR 1910.303(f)(1), (f)(2).', 'yes_no_na', 460, true, array['no']),
    ('live_parts', 'electrical', 'Electrical', 'Live parts at 50 volts or more are guarded against accidental contact.', 'OSHA 29 CFR 1910.303(g)(2)(i).', 'yes_no_na', 470, true, array['no']),
    ('electrical_damage', 'electrical', 'Electrical', 'Electrical equipment has no broken, corroded or overheated parts.', 'OSHA 29 CFR 1910.303(b)(7)(iv). Look for scorching, buzzing and loose fittings.', 'yes_no_na', 480, true, array['no']),
    ('electrical_covers', 'electrical', 'Electrical', 'Boxes, panels and outlets have covers, and unused openings are closed.', 'OSHA 29 CFR 1910.305(b)(1)(ii), (b)(2)(i).', 'yes_no_na', 490, true, array['no']),
    ('cords_condition', 'electrical', 'Electrical', 'Cords, plugs and portable equipment are free of damage; damaged items are out of service.', 'OSHA 29 CFR 1910.334(a)(2)(i), (a)(2)(ii).', 'yes_no_na', 500, true, array['no']),
    ('grounding_pins', 'electrical', 'Electrical', 'Plugs and receptacles are not altered, and grounding pins are intact.', 'OSHA 29 CFR 1910.334(a)(3)(ii).', 'yes_no_na', 510, true, array['no']),
    ('cord_strain_relief', 'electrical', 'Electrical', 'Cords have strain relief at plugs and equipment.', 'OSHA 29 CFR 1910.305(g)(2)(iii).', 'yes_no_na', 520, true, array['no']),
    ('cords_permanent', 'electrical', 'Electrical', 'Extension cords are not used in place of permanent wiring.', 'OSHA 29 CFR 1910.305(g)(1)(iv)(A).', 'yes_no_na', 530, true, array['no']),
    ('cords_openings', 'electrical', 'Electrical', 'Flexible cords are not run through walls, ceilings, floors, doorways or windows.', 'OSHA 29 CFR 1910.305(g)(1)(iv)(B), (g)(1)(iv)(C).', 'yes_no_na', 540, true, array['no']),
    ('gfci', 'electrical', 'Electrical', 'Bathroom and rooftop receptacles have GFCI protection.', 'OSHA 29 CFR 1910.304(b)(3)(i). 125-volt, single-phase, 15- and 20-amp receptacles. Temporary wiring for construction-like work has its own GFCI rules.', 'yes_no_na', 550, true, array['no']),
    ('qualified_electrical', 'electrical', 'Electrical', 'Only qualified persons work on or near energized parts.', 'OSHA 29 CFR 1910.333(c)(2).', 'yes_no_na', 560, true, array['no']),
    ('electrical_signs', 'electrical', 'Electrical', 'Warning signs or tags mark electrical hazards where needed.', 'OSHA 29 CFR 1910.335(b)(1).', 'yes_no_na', 570, true, array['no']),
    ('machine_guards', 'machines', 'Machine Guarding & Tools', 'Machine guards are in place and secured at points of operation, nip points and rotating parts.', 'OSHA 29 CFR 1910.212(a)(1), (a)(3)(ii).', 'yes_no_na', 580, true, array['no']),
    ('machines_anchored', 'machines', 'Machine Guarding & Tools', 'Machines designed for a fixed location are anchored.', 'OSHA 29 CFR 1910.212(b).', 'yes_no_na', 590, true, array['no']),
    ('fan_guards', 'machines', 'Machine Guarding & Tools', 'Fan blades less than 7 ft above the floor are guarded, with openings of 1/2 in. or less.', 'OSHA 29 CFR 1910.212(a)(5).', 'yes_no_na', 600, true, array['no']),
    ('power_transmission', 'machines', 'Machine Guarding & Tools', 'Belts, pulleys, chains, sprockets, gears and shafts are guarded.', 'OSHA 29 CFR 1910.219.', 'yes_no_na', 610, true, array['no']),
    ('bench_grinders', 'machines', 'Machine Guarding & Tools', 'Bench grinder work rests are within 1/8 in. and tongue guards within 1/4 in. of the wheel.', 'OSHA 29 CFR 1910.215(a)(4), (b)(9). Check with the wheel stopped.', 'yes_no_na', 620, true, array['no']),
    ('grinding_wheels', 'machines', 'Machine Guarding & Tools', 'Grinding wheels are inspected and ring tested before mounting, and match the machine''s speed.', 'OSHA 29 CFR 1910.215(d)(1).', 'yes_no_na', 630, true, array['no']),
    ('hand_tools', 'machines', 'Machine Guarding & Tools', 'Hand and power tools are in safe condition.', 'OSHA 29 CFR 1910.242(a).', 'yes_no_na', 640, true, array['no']),
    ('portable_tool_guards', 'machines', 'Machine Guarding & Tools', 'Portable circular saws and grinders have their guards in place.', 'OSHA 29 CFR 1910.243(a)(1)(i), (c)(1).', 'yes_no_na', 650, true, array['no']),
    ('compressed_air', 'machines', 'Machine Guarding & Tools', 'Compressed air used for cleaning is under 30 psi, with chip guarding and PPE.', 'OSHA 29 CFR 1910.242(b).', 'yes_no_na', 660, true, array['no']),
    ('air_receivers', 'machines', 'Machine Guarding & Tools', 'Air receivers have a working pressure gauge, a safety valve and a drain.', 'OSHA 29 CFR 1910.169(b)(2), (b)(3)(i).', 'yes_no_na', 670, true, array['no']),
    ('loto_procedures', 'loto', 'Lockout/Tagout', 'Written energy control procedures are available and used for servicing and maintenance.', 'OSHA 29 CFR 1910.147(c)(4)(i).', 'yes_no_na', 680, true, array['no']),
    ('loto_devices', 'loto', 'Lockout/Tagout', 'Locks, tags and isolation hardware are provided.', 'OSHA 29 CFR 1910.147(c)(5)(i).', 'yes_no_na', 690, true, array['no']),
    ('loto_identified', 'loto', 'Lockout/Tagout', 'Lockout and tagout devices are used only for energy control and show who applied them.', 'OSHA 29 CFR 1910.147(c)(5)(ii).', 'yes_no_na', 700, true, array['no']),
    ('loto_annual', 'loto', 'Lockout/Tagout', 'Energy control procedures are inspected at least annually, and the inspections are certified.', 'OSHA 29 CFR 1910.147(c)(6)(i), (c)(6)(ii).', 'yes_no_na', 710, true, array['no']),
    ('loto_training', 'loto', 'Lockout/Tagout', 'Authorized, affected and other employees are trained in lockout/tagout for their role.', 'OSHA 29 CFR 1910.147(c)(7)(i).', 'yes_no_na', 720, true, array['no']),
    ('containers_labeled', 'hazcom', 'Hazard Communication', 'Chemical containers, including secondary containers, are labeled.', 'OSHA 29 CFR 1910.1200(f)(6).', 'yes_no_na', 730, true, array['no']),
    ('labels_legible', 'hazcom', 'Hazard Communication', 'Chemical labels are legible, in English, and not removed or defaced.', 'OSHA 29 CFR 1910.1200(f)(9), (f)(10).', 'yes_no_na', 740, true, array['no']),
    ('sds_access', 'hazcom', 'Hazard Communication', 'Safety Data Sheets are readily accessible to employees during every shift.', 'OSHA 29 CFR 1910.1200(g)(8).', 'yes_no_na', 750, true, array['no']),
    ('hazcom_program', 'hazcom', 'Hazard Communication', 'The written hazard communication program and chemical list are available.', 'OSHA 29 CFR 1910.1200(e)(1).', 'yes_no_na', 760, true, array['no']),
    ('hazcom_training', 'hazcom', 'Hazard Communication', 'Employees are trained on hazardous chemicals when assigned and when a new hazard is introduced.', 'OSHA 29 CFR 1910.1200(h)(1).', 'yes_no_na', 770, true, array['no']),
    ('ppe_assessment', 'ppe', 'Personal Protective Equipment', 'A PPE hazard assessment is completed and certified in writing.', 'OSHA 29 CFR 1910.132(d)(1), (d)(2).', 'yes_no_na', 780, true, array['no']),
    ('ppe_used', 'ppe', 'Personal Protective Equipment', 'Required PPE is provided, worn and in good condition.', 'OSHA 29 CFR 1910.132(a). Eyes and face 1910.133, respirators 1910.134, head 1910.135, feet 1910.136, hands 1910.138.', 'yes_no_na', 790, true, array['no']),
    ('ppe_damaged', 'ppe', 'Personal Protective Equipment', 'Damaged or defective PPE is not in use.', 'OSHA 29 CFR 1910.132(e).', 'yes_no_na', 800, true, array['no']),
    ('ppe_training', 'ppe', 'Personal Protective Equipment', 'Employees are trained on when and how to use, adjust and care for their PPE.', 'OSHA 29 CFR 1910.132(f)(1).', 'yes_no_na', 810, true, array['no']),
    ('eye_face', 'ppe', 'Personal Protective Equipment', 'Eye and face protection is worn where there are flying particles, chemicals or other eye hazards.', 'OSHA 29 CFR 1910.133(a)(1).', 'yes_no_na', 820, true, array['no']),
    ('head_protection', 'ppe', 'Personal Protective Equipment', 'Hard hats are worn where objects could fall.', 'OSHA 29 CFR 1910.135(a)(1).', 'yes_no_na', 830, true, array['no']),
    ('foot_hand', 'ppe', 'Personal Protective Equipment', 'Protective footwear and gloves suit the hazards of the job.', 'OSHA 29 CFR 1910.136(a), 1910.138(a).', 'yes_no_na', 840, true, array['no']),
    ('fall_harness', 'ppe', 'Personal Protective Equipment', 'Harnesses, lanyards and anchors are inspected before use each shift; defective parts are removed.', 'OSHA 29 CFR 1910.140(c)(18).', 'yes_no_na', 850, true, array['no']),
    ('respirator_program', 'ppe', 'Personal Protective Equipment', 'A written respirator program is in place where respirators are required.', 'OSHA 29 CFR 1910.134(c)(1). Voluntary use has reduced requirements under 1910.134(c)(2).', 'yes_no_na', 860, true, array['no']),
    ('respirator_fit', 'ppe', 'Personal Protective Equipment', 'Respirator users are medically evaluated, and fit tested at least annually for tight-fitting facepieces.', 'OSHA 29 CFR 1910.134(e)(1), (f)(2).', 'yes_no_na', 870, true, array['no']),
    ('respirator_storage', 'ppe', 'Personal Protective Equipment', 'Respirators are stored clean and protected from damage and contamination.', 'OSHA 29 CFR 1910.134(h)(2)(i).', 'yes_no_na', 880, true, array['no']),
    ('hearing_protection', 'ppe', 'Personal Protective Equipment', 'Hearing protection is provided and worn where required.', 'OSHA 29 CFR 1910.95(i)(1), (i)(2). Must be provided at an 8-hour average of 85 dBA or more.', 'yes_no_na', 890, true, array['no']),
    ('hearing_program', 'ppe', 'Personal Protective Equipment', 'Employees exposed to 85 dBA or more get annual audiograms and noise training.', 'OSHA 29 CFR 1910.95(g)(6), (k)(1). Based on an 8-hour average.', 'yes_no_na', 900, true, array['no']),
    ('storage_stable', 'materials', 'Material Handling & Storage', 'Stored materials are stacked, blocked or limited in height so they are stable.', 'OSHA 29 CFR 1910.176(b).', 'yes_no_na', 910, true, array['no']),
    ('storage_housekeeping', 'materials', 'Material Handling & Storage', 'Storage areas are free of trip, fire and pest hazards.', 'OSHA 29 CFR 1910.176(c).', 'yes_no_na', 920, true, array['no']),
    ('clearance_signs', 'materials', 'Material Handling & Storage', 'Clearance limit signs are posted where needed.', 'OSHA 29 CFR 1910.176(e).', 'yes_no_na', 930, true, array['no']),
    ('aisles_clear', 'materials', 'Material Handling & Storage', 'Aisles used by mechanical handling equipment are clear and marked.', 'OSHA 29 CFR 1910.176(a).', 'yes_no_na', 940, true, array['no']),
    ('forklift_exam', 'materials', 'Material Handling & Storage', 'Forklifts are examined at least daily before use; unsafe trucks are out of service.', 'OSHA 29 CFR 1910.178(q)(7), (p)(1).', 'yes_no_na', 950, true, array['no']),
    ('forklift_plate', 'materials', 'Material Handling & Storage', 'Forklift nameplates are legible, and loads stay within rated capacity.', 'OSHA 29 CFR 1910.178(a)(6), (o)(2).', 'yes_no_na', 960, true, array['no']),
    ('forklift_parked', 'materials', 'Material Handling & Storage', 'Unattended forklifts have forks lowered, controls neutral, power off and brakes set.', 'OSHA 29 CFR 1910.178(m)(5)(i).', 'yes_no_na', 970, true, array['no']),
    ('forklift_visibility', 'materials', 'Material Handling & Storage', 'Forklift drivers slow down and sound the horn at cross aisles and blind spots.', 'OSHA 29 CFR 1910.178(n)(4).', 'yes_no_na', 980, true, array['no']),
    ('forklift_operators', 'materials', 'Material Handling & Storage', 'Forklift operators are trained, and evaluated at least every 3 years.', 'OSHA 29 CFR 1910.178(l)(1)(i), (l)(4)(iii).', 'yes_no_na', 990, true, array['no']),
    ('trailers_chocked', 'materials', 'Material Handling & Storage', 'Trailers have brakes set and wheels chocked before a forklift enters.', 'OSHA 29 CFR 1910.178(k)(1). Vehicle restraints may be used where they give equal protection.', 'yes_no_na', 1000, true, array['no']),
    ('battery_charging', 'materials', 'Material Handling & Storage', 'Battery charging areas are ventilated, with no smoking and with flushing and neutralizing supplies.', 'OSHA 29 CFR 1910.178(g)(2), (g)(10).', 'yes_no_na', 1010, true, array['no']),
    ('cranes', 'materials', 'Material Handling & Storage', 'Overhead cranes show their rated load; hooks and chains are inspected daily and monthly.', 'OSHA 29 CFR 1910.179(b)(5), (j)(2)(iii), (j)(2)(iv).', 'yes_no_na', 1020, true, array['no']),
    ('slings', 'materials', 'Material Handling & Storage', 'Slings and attachments are inspected each day before use; damaged ones are removed from service.', 'OSHA 29 CFR 1910.184(d).', 'yes_no_na', 1030, true, array['no']),
    ('sling_marking', 'materials', 'Material Handling & Storage', 'Chain and synthetic web slings are marked with their rated capacity.', 'OSHA 29 CFR 1910.184(e)(1), (i)(1).', 'yes_no_na', 1040, true, array['no']),
    ('gas_cylinders', 'materials', 'Material Handling & Storage', 'Compressed gas cylinders are secured with valve caps on when not in use; stored oxygen is separated from fuel gas.', 'OSHA 29 CFR 1910.101(b), 1910.253(b)(2), (b)(4)(iii). Oxygen and fuel gas: 20 ft apart, or a 5 ft barrier with a half-hour fire rating.', 'yes_no_na', 1050, true, array['no']),
    ('first_aid', 'medical', 'First Aid, Sanitation & Postings', 'First aid supplies are adequate and readily available.', 'OSHA 29 CFR 1910.151(b).', 'yes_no_na', 1060, true, array['no']),
    ('first_aid_trained', 'medical', 'First Aid, Sanitation & Postings', 'A trained first aid provider is available if no clinic or hospital is nearby.', 'OSHA 29 CFR 1910.151(b).', 'yes_no_na', 1070, true, array['no']),
    ('bloodborne', 'medical', 'First Aid, Sanitation & Postings', 'A written exposure control plan is in place where employees may be exposed to blood.', 'OSHA 29 CFR 1910.1030(c)(1)(i). Includes employees assigned to give first aid.', 'yes_no_na', 1080, true, array['no']),
    ('eyewash', 'medical', 'First Aid, Sanitation & Postings', 'Eyewash and shower are available for immediate use where employees may be exposed to corrosives.', 'OSHA 29 CFR 1910.151(c).', 'yes_no_na', 1090, true, array['no']),
    ('restrooms_water', 'medical', 'First Aid, Sanitation & Postings', 'Restrooms and wash facilities are sanitary, and drinking water is provided.', 'OSHA 29 CFR 1910.141(b)(1)(i), (c)(1)(i), (d)(1).', 'yes_no_na', 1100, true, array['no']),
    ('eating_areas', 'medical', 'First Aid, Sanitation & Postings', 'No one eats or drinks in areas exposed to toxic materials.', 'OSHA 29 CFR 1910.141(g)(2).', 'yes_no_na', 1110, true, array['no']),
    ('waste_removed', 'medical', 'First Aid, Sanitation & Postings', 'Trash is removed often enough to stay sanitary, and pests are controlled.', 'OSHA 29 CFR 1910.141(a)(4)(ii), (a)(5).', 'yes_no_na', 1120, true, array['no']),
    ('confined_spaces', 'medical', 'First Aid, Sanitation & Postings', 'Permit-required confined spaces are identified with signs or equally effective means.', 'OSHA 29 CFR 1910.146(c)(2).', 'yes_no_na', 1130, true, array['no']),
    ('confined_program', 'medical', 'First Aid, Sanitation & Postings', 'A written permit space program and completed entry permits are used for permit space entries.', 'OSHA 29 CFR 1910.146(c)(4), (e)(1).', 'yes_no_na', 1140, true, array['no']),
    ('osha_poster', 'medical', 'First Aid, Sanitation & Postings', 'The OSHA "Job Safety and Health" poster is displayed where employees can see it.', 'OSHA 29 CFR 1903.2(a)(1). State-plan states may require their own poster.', 'yes_no_na', 1150, true, array['no']),
    ('osha_300a', 'medical', 'First Aid, Sanitation & Postings', 'The OSHA 300A annual summary is posted from February 1 to April 30.', 'OSHA 29 CFR 1904.32(b)(5), (b)(6). Mark N/A outside those dates or if the site is exempt from recordkeeping.', 'yes_no_na', 1160, true, array['no']),
    ('osha_300_log', 'medical', 'First Aid, Sanitation & Postings', 'Recordable injuries and illnesses are entered on the OSHA 300 log within 7 calendar days.', 'OSHA 29 CFR 1904.29(b)(3).', 'yes_no_na', 1170, true, array['no']),
    ('other_hazards', 'other', 'Other', 'Other hazards or comments.', 'Optional. A recognized serious hazard with no specific standard falls under OSH Act Section 5(a)(1).', 'text', 1180, false, array[]::text[])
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
