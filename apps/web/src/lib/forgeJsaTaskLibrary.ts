// Curated JSA task library for the JSA Generator.
//
// Forge-authored starting points for common industrial tasks. They are generic on purpose: the
// generator requires the crew to walk the job and adapt every step, hazard and control to the
// actual site, equipment and conditions before the JSA is reviewed and activated.
//
// Rules for editing this file:
// - Bump a template's `version` whenever its content changes. Generated drafts record the key and
//   version (forge_jsa_generations), so a draft can always be traced to the text it started from.
// - Risk keys use the Forge core 5x5 matrix (likelihood: rare..almost_certain, severity:
//   insignificant..catastrophic). Tenants with a custom matrix are asked to re-rate in the UI.
// - Controls are listed most effective first (hierarchy of controls). The generator re-sorts anyway.
// - Never put customer names, sites or people in here.
// Pure module (no imports), so Node tests can load it.

export type JsaControlType =
  | 'elimination'
  | 'substitution'
  | 'engineering'
  | 'administrative'
  | 'ppe'
  | 'other'

export type JsaLikelihoodKey = 'rare' | 'unlikely' | 'possible' | 'likely' | 'almost_certain'
export type JsaSeverityKey = 'insignificant' | 'minor' | 'moderate' | 'major' | 'catastrophic'

export type JsaLibraryControl = { type: JsaControlType; text: string }

export type JsaLibraryHazard = {
  description: string
  category: string
  likelihood: JsaLikelihoodKey
  severity: JsaSeverityKey
  residualLikelihood: JsaLikelihoodKey
  residualSeverity: JsaSeverityKey
  controls: JsaLibraryControl[]
}

export type JsaLibraryStep = { title: string; hazards: JsaLibraryHazard[] }

export type JsaTaskTemplate = {
  key: string
  version: number
  name: string
  summary: string
  jobTitle: string

  /** Standards a reviewer should check. Informational only; not a compliance claim. */
  references: string[]
  ppe: string[]
  steps: JsaLibraryStep[]
}

type RiskPair = [JsaLikelihoodKey, JsaSeverityKey]

const hazard = (
  description: string,
  category: string,
  initial: RiskPair,
  residual: RiskPair,
  controls: JsaLibraryControl[]
): JsaLibraryHazard => ({
  description,
  category,
  likelihood: initial[0],
  severity: initial[1],
  residualLikelihood: residual[0],
  residualSeverity: residual[1],
  controls
})

const el = (text: string): JsaLibraryControl => ({ type: 'elimination', text })
const sub = (text: string): JsaLibraryControl => ({ type: 'substitution', text })
const eng = (text: string): JsaLibraryControl => ({ type: 'engineering', text })
const adm = (text: string): JsaLibraryControl => ({ type: 'administrative', text })
const ppe = (text: string): JsaLibraryControl => ({ type: 'ppe', text })

const CONFINED_SPACE_ENTRY: JsaTaskTemplate = {
  key: 'confined-space-entry',
  version: 1,
  name: 'Confined space entry',
  summary: 'Permit-required entry into a tank, bin, pit, vessel or similar space with limited access.',
  jobTitle: 'Entrant / attendant / entry supervisor',
  references: ['29 CFR 1910.146'],
  ppe: ['Full-body harness with retrieval line', 'Hard hat', 'Safety glasses', 'Gloves suited to the residue', 'Four-gas monitor (personal)'],
  steps: [
    {
      title: 'Decide whether entry is needed and issue the entry permit',
      hazards: [
        hazard('Entering when the work could be done from outside the space', 'physical', ['possible', 'catastrophic'], ['rare', 'catastrophic'], [
          el('Use cameras, extended tools or cleaning from an opening so nobody goes inside'),
          adm('Entry supervisor completes and signs the permit, listing hazards, isolations, tests and rescue plan'),
          adm('Confirm every entrant and attendant is trained for their role on this permit')
        ])
      ]
    },
    {
      title: 'Isolate energy and process lines feeding the space',
      hazards: [
        hazard('Material, steam, product or moving parts released into the space during entry', 'physical', ['possible', 'catastrophic'], ['rare', 'major'], [
          eng('Blank, blind or disconnect lines; double block and bleed where blanking is not possible'),
          eng('Lock out agitators, augers, conveyors and feed gates with personal locks'),
          adm('Verify zero energy by try-start and record each isolation point on the permit')
        ])
      ]
    },
    {
      title: 'Ventilate and test the atmosphere before entry',
      hazards: [
        hazard('Oxygen deficiency, toxic gas or flammable vapor inside the space', 'chemical', ['likely', 'catastrophic'], ['unlikely', 'major'], [
          eng('Run forced-air ventilation from a clean air source for the planned purge time'),
          adm('Test oxygen, flammables, then toxics in that order, at top, middle and bottom of the space'),
          adm('Record readings on the permit; do not enter outside acceptable limits'),
          ppe('Entrants wear calibrated personal gas monitors with alarms set')
        ])
      ]
    },
    {
      title: 'Set up access, attendant and rescue equipment',
      hazards: [
        hazard('Entrant cannot be retrieved quickly after collapse or injury', 'physical', ['possible', 'catastrophic'], ['unlikely', 'major'], [
          eng('Rig a tripod or davit with a mechanical retrieval winch over the opening'),
          adm('Attendant stays outside, keeps count of entrants and has no other duties'),
          adm('Confirm rescue service is available and a non-entry rescue is planned before work starts')
        ]),
        hazard('Falling through the opening or into the space while setting up', 'physical', ['possible', 'major'], ['unlikely', 'moderate'], [
          eng('Guard or cover the opening when no one is entering or exiting'),
          ppe('Wear harness attached to the retrieval line while at the opening')
        ])
      ]
    },
    {
      title: 'Enter and carry out the work',
      hazards: [
        hazard('Atmosphere changes during work (residue disturbed, hot work, cleaning chemicals)', 'chemical', ['possible', 'catastrophic'], ['unlikely', 'major'], [
          sub('Use the least hazardous cleaning method and product that will do the job'),
          eng('Keep ventilation running for the whole entry'),
          adm('Monitor continuously; everyone exits immediately on any alarm or attendant order')
        ]),
        hazard('Engulfment by shifting grain, sand or other loose material', 'physical', ['possible', 'catastrophic'], ['rare', 'catastrophic'], [
          el('Do not enter while material is bridged, hung up on walls or being drawn out'),
          eng('Lock out all unloading equipment before entry'),
          ppe('Body harness attached to a lifeline at all times while inside')
        ])
      ]
    },
    {
      title: 'Exit, account for everyone and close the permit',
      hazards: [
        hazard('Space returned to service with a person, tool or isolation still in place', 'physical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Attendant confirms every entrant is out and accounted for'),
          adm('Remove tools and equipment, then remove blanks and locks in the order recorded'),
          adm('Entry supervisor cancels the permit and notes any problems for the next entry')
        ])
      ]
    }
  ]
}

const HOT_WORK: JsaTaskTemplate = {
  key: 'hot-work',
  version: 1,
  name: 'Hot work (welding, cutting, grinding)',
  summary: 'Welding, torch cutting, brazing or grinding outside a designated hot work area.',
  jobTitle: 'Welder / fire watch',
  references: ['29 CFR 1910.252', 'NFPA 51B'],
  ppe: ['Welding helmet with correct shade', 'Flame-resistant clothing', 'Leather welding gloves', 'Safety glasses', 'Hearing protection', 'Safety footwear'],
  steps: [
    {
      title: 'Decide whether hot work can be avoided and issue the hot work permit',
      hazards: [
        hazard('Ignition of combustibles because hot work was done where it did not need to be', 'fire_explosion', ['possible', 'major'], ['unlikely', 'major'], [
          el('Move the part to a designated hot work shop when possible'),
          sub('Use cold methods instead (bolting, mechanical cutting, crimping) where suitable'),
          adm('Supervisor inspects the area and signs the hot work permit before work starts')
        ])
      ]
    },
    {
      title: 'Prepare the area within 35 feet of the work',
      hazards: [
        hazard('Sparks or slag reach combustible dust, material or flammable liquids', 'fire_explosion', ['likely', 'major'], ['unlikely', 'moderate'], [
          eng('Cover floor and wall openings, cracks and drains where sparks could travel'),
          adm('Remove combustibles or cover them with fire-resistant blankets'),
          adm('Clean up accumulated dust on beams, ledges and equipment in the area'),
          adm('Shut down dust-producing equipment nearby during the work')
        ]),
        hazard('Flammable atmosphere present in or near the work', 'fire_explosion', ['possible', 'catastrophic'], ['rare', 'major'], [
          eng('Purge, isolate and clean containers that held flammables before cutting or welding on them'),
          adm('Test with a combustible gas meter before and during work near tanks, lines or pits')
        ])
      ]
    },
    {
      title: 'Set up and inspect equipment',
      hazards: [
        hazard('Leaking gas cylinders, hoses or damaged welding leads', 'fire_explosion', ['possible', 'major'], ['unlikely', 'moderate'], [
          eng('Secure cylinders upright; fit flashback arrestors on torch sets'),
          adm('Inspect hoses, regulators, leads and ground clamps; tag out anything damaged'),
          adm('Leak-test connections with approved solution before lighting')
        ]),
        hazard('Electric shock from welding circuit', 'electrical', ['unlikely', 'major'], ['rare', 'major'], [
          eng('Attach the ground clamp close to the weld on clean metal'),
          ppe('Wear dry gloves and keep clothing dry; do not stand in water')
        ])
      ]
    },
    {
      title: 'Perform the hot work',
      hazards: [
        hazard('Welding fumes and gases inhaled', 'chemical', ['likely', 'moderate'], ['possible', 'minor'], [
          eng('Use local exhaust ventilation or a fume extractor at the arc'),
          adm('Position yourself out of the fume plume'),
          ppe('Wear a respirator where ventilation cannot keep exposure low (coated, galvanized or stainless metals)')
        ]),
        hazard('Arc flash or UV burns to eyes and skin of the welder and bystanders', 'physical', ['likely', 'moderate'], ['unlikely', 'minor'], [
          eng('Set up welding screens to protect people nearby'),
          ppe('Helmet with correct shade lens; cover all exposed skin')
        ]),
        hazard('Burns from hot metal, slag or sparks', 'physical', ['likely', 'moderate'], ['possible', 'minor'], [
          adm('Mark or cool hot parts; never leave hot metal unattended where others may touch it'),
          ppe('Flame-resistant clothing, leather gloves and boots with pant legs over the top')
        ])
      ]
    },
    {
      title: 'Fire watch during and after the work',
      hazards: [
        hazard('Smoldering fire starts after the welder leaves', 'fire_explosion', ['possible', 'major'], ['rare', 'moderate'], [
          adm('Assign a trained fire watch with an extinguisher for the whole job'),
          adm('Fire watch stays at least 30 minutes after work ends, then the area is re-checked'),
          adm('Check the far side of walls, floors and ceilings that sparks could reach')
        ])
      ]
    }
  ]
}

const LOCKOUT_TAGOUT: JsaTaskTemplate = {
  key: 'lockout-tagout',
  version: 1,
  name: 'Lockout / tagout for servicing',
  summary: 'Servicing or maintenance on machinery where unexpected start-up or release of energy could injure workers.',
  jobTitle: 'Authorized employee',
  references: ['29 CFR 1910.147', '29 CFR 1910.333'],
  ppe: ['Safety glasses', 'Gloves suited to the task', 'Safety footwear', 'Arc-rated PPE when verifying electrical isolation'],
  steps: [
    {
      title: 'Prepare: identify every energy source using the machine procedure',
      hazards: [
        hazard('A hidden energy source is missed (second feed, air, hydraulic, gravity, stored)', 'physical', ['possible', 'catastrophic'], ['rare', 'major'], [
          adm('Use the machine-specific LOTO procedure; walk down each isolation point'),
          adm('Stop and get the procedure updated if the machine does not match it')
        ])
      ]
    },
    {
      title: 'Notify affected employees and shut the machine down normally',
      hazards: [
        hazard('Someone restarts or works on the machine without knowing it is being serviced', 'physical', ['possible', 'major'], ['rare', 'moderate'], [
          adm('Tell operators and affected employees before shutdown and why'),
          adm('Use the normal stop controls before isolating')
        ])
      ]
    },
    {
      title: 'Isolate and apply personal locks and tags',
      hazards: [
        hazard('Isolation device can be re-energized by someone else', 'physical', ['possible', 'catastrophic'], ['rare', 'major'], [
          eng('Use lockable disconnects and valves; fit lockout devices where needed'),
          adm('Each worker applies their own lock and tag; use a group lock box for crews')
        ]),
        hazard('Arc flash or shock while operating electrical disconnects', 'electrical', ['unlikely', 'major'], ['rare', 'major'], [
          adm('Stand to the side of the disconnect when operating it'),
          ppe('Wear arc-rated PPE suited to the equipment label')
        ])
      ]
    },
    {
      title: 'Release or restrain stored energy',
      hazards: [
        hazard('Stored pressure, springs, flywheels or raised parts move during work', 'physical', ['possible', 'major'], ['unlikely', 'moderate'], [
          eng('Bleed air and hydraulic pressure; block or pin raised parts; let moving parts stop'),
          eng('Discharge capacitors and ground conductors where needed')
        ])
      ]
    },
    {
      title: 'Verify zero energy before starting work',
      hazards: [
        hazard('Machine is still energized because isolation failed or the wrong point was locked', 'electrical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Clear people from the machine, then try the start controls'),
          adm('Test electrical isolation with a meter checked on a known live source before and after'),
          adm('Return start controls to off after the try-start')
        ])
      ]
    },
    {
      title: 'Complete the work and restore the machine to service',
      hazards: [
        hazard('Machine started with a person or tool still in the danger zone', 'physical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Remove tools, reinstall guards and check the area is clear'),
          adm('Notify affected employees before removing locks'),
          adm('Each worker removes only their own lock')
        ])
      ]
    }
  ]
}

const WORKING_AT_HEIGHTS: JsaTaskTemplate = {
  key: 'working-at-heights',
  version: 1,
  name: 'Working at heights',
  summary: 'Work on roofs, platforms, structures or from an aerial lift with a fall hazard of 4 feet or more.',
  jobTitle: 'Worker at height / spotter',
  references: ['29 CFR 1910.28', '29 CFR 1910.140', '29 CFR 1910.67'],
  ppe: ['Full-body harness', 'Shock-absorbing lanyard or self-retracting lifeline', 'Hard hat with chin strap', 'Safety glasses', 'Gloves', 'Safety footwear'],
  steps: [
    {
      title: 'Plan the job and decide how to reach the work',
      hazards: [
        hazard('Working at height when the task could be done from the ground', 'physical', ['possible', 'major'], ['unlikely', 'major'], [
          el('Lower the equipment, use extension tools or pre-assemble on the ground'),
          sub('Use a scissor lift or work platform with guardrails instead of a ladder'),
          adm('Identify anchor points rated for fall arrest before work starts')
        ])
      ]
    },
    {
      title: 'Inspect fall protection equipment',
      hazards: [
        hazard('Harness, lanyard or anchor fails in a fall', 'physical', ['unlikely', 'catastrophic'], ['rare', 'catastrophic'], [
          adm('Inspect harness webbing, stitching, D-rings and lanyard before each use'),
          adm('Remove from service any equipment that has arrested a fall or is damaged'),
          adm('Check the fall clearance below the anchor is enough for the system used')
        ])
      ]
    },
    {
      title: 'Set up the work area and access',
      hazards: [
        hazard('Tools or materials fall onto people below', 'physical', ['possible', 'major'], ['unlikely', 'moderate'], [
          eng('Barricade and sign the area below; use toe boards and debris netting'),
          eng('Tether tools used at height')
        ]),
        hazard('Aerial lift tips over or contacts overhead lines', 'electrical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Check ground conditions, slope and outriggers before raising'),
          adm('Keep minimum approach distance from overhead power lines; use a spotter near lines')
        ])
      ]
    },
    {
      title: 'Perform the work at height',
      hazards: [
        hazard('Fall from an unprotected edge, opening or lift platform', 'physical', ['possible', 'catastrophic'], ['rare', 'major'], [
          eng('Use guardrails, covers on floor holes and the lift’s own rails'),
          adm('Do not climb on or lean over guardrails; keep both feet on the platform'),
          ppe('Stay tied off 100% of the time to an approved anchor')
        ]),
        hazard('Weather or poor footing (wind, ice, wet surfaces)', 'environmental', ['possible', 'major'], ['unlikely', 'moderate'], [
          adm('Stop work in high wind, lightning, ice or heavy rain'),
          ppe('Wear slip-resistant footwear')
        ])
      ]
    },
    {
      title: 'Rescue plan and descent',
      hazards: [
        hazard('Suspension trauma while waiting for rescue after a fall', 'physical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Write a rescue plan that can reach a suspended worker quickly'),
          adm('Never work at height alone'),
          ppe('Use harnesses with suspension relief straps')
        ])
      ]
    }
  ]
}

const FORKLIFT_OPERATION: JsaTaskTemplate = {
  key: 'forklift-operation',
  version: 1,
  name: 'Forklift operation',
  summary: 'Operating a powered industrial truck to move, stack or load material.',
  jobTitle: 'Forklift operator',
  references: ['29 CFR 1910.178'],
  ppe: ['High-visibility vest', 'Safety footwear', 'Hard hat where overhead hazards exist', 'Seat belt (always)'],
  steps: [
    {
      title: 'Pre-shift inspection',
      hazards: [
        hazard('Defective brakes, steering, forks, chains or horn cause loss of control', 'physical', ['possible', 'major'], ['unlikely', 'moderate'], [
          adm('Complete the pre-use checklist before the shift'),
          adm('Tag out and report any truck with a safety defect; do not operate it')
        ]),
        hazard('Battery charging or propane change exposes operator to acid, hydrogen or fire', 'chemical', ['unlikely', 'major'], ['rare', 'moderate'], [
          eng('Charge only in the ventilated charging area with eyewash available'),
          ppe('Wear face shield and gloves when watering batteries or changing cylinders')
        ])
      ]
    },
    {
      title: 'Travel through the facility',
      hazards: [
        hazard('Striking a pedestrian', 'physical', ['possible', 'catastrophic'], ['unlikely', 'major'], [
          eng('Use marked pedestrian walkways, barriers and blue spot or warning lights'),
          adm('Keep to speed limits, sound the horn at intersections and blind corners'),
          adm('Travel in reverse when a load blocks forward vision')
        ]),
        hazard('Tip-over on ramps, turns or uneven floors', 'physical', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          adm('Travel with forks low and the load tilted back; slow down before turning'),
          adm('Drive loaded trucks with the load uphill on ramps'),
          ppe('Wear the seat belt; if tipping, stay in the seat and lean away from the fall')
        ])
      ]
    },
    {
      title: 'Pick up, stack and place loads',
      hazards: [
        hazard('Load falls from forks or racking', 'physical', ['possible', 'major'], ['unlikely', 'moderate'], [
          eng('Use load backrest extensions for tall loads'),
          adm('Check load weight against the data plate capacity'),
          adm('Center the load, insert forks fully and stack only stable, banded loads')
        ])
      ]
    },
    {
      title: 'Load and unload trailers at the dock',
      hazards: [
        hazard('Trailer creeps or pulls away from the dock during loading', 'physical', ['possible', 'catastrophic'], ['rare', 'major'], [
          eng('Engage the dock lock or chock wheels before entering the trailer'),
          adm('Confirm trailer floor condition and use a trailer jack on dropped trailers')
        ])
      ]
    },
    {
      title: 'Park and shut down',
      hazards: [
        hazard('Unattended truck rolls or is used by an unauthorized person', 'physical', ['unlikely', 'major'], ['rare', 'moderate'], [
          adm('Lower forks to the floor, set the brake, neutral controls and remove the key'),
          adm('Park only in designated areas, away from exits and fire equipment')
        ])
      ]
    }
  ]
}

const MANUAL_MATERIAL_HANDLING: JsaTaskTemplate = {
  key: 'manual-material-handling',
  version: 1,
  name: 'Manual material handling',
  summary: 'Lifting, carrying, bagging, palletizing or moving material by hand.',
  jobTitle: 'Material handler',
  references: ['NIOSH Lifting Equation (guidance)'],
  ppe: ['Cut-resistant gloves', 'Safety footwear', 'Safety glasses'],
  steps: [
    {
      title: 'Plan the move and check the load',
      hazards: [
        hazard('Load is too heavy, bulky or unstable for one person', 'ergonomic', ['likely', 'moderate'], ['possible', 'minor'], [
          el('Use conveyors or redesign the task so manual lifting is not needed'),
          eng('Use lift tables, vacuum lifters, carts or pallet jacks'),
          adm('Use a two-person lift for loads over the site limit')
        ])
      ]
    },
    {
      title: 'Lift and lower',
      hazards: [
        hazard('Back or shoulder strain from bending, twisting or reaching', 'ergonomic', ['likely', 'moderate'], ['possible', 'minor'], [
          eng('Keep frequently lifted items between knee and shoulder height'),
          adm('Keep the load close, bend the knees and turn with the feet rather than twisting'),
          adm('Rotate tasks and build in breaks for repetitive lifting')
        ]),
        hazard('Cuts or pinched hands from edges, banding or pallets', 'physical', ['possible', 'minor'], ['unlikely', 'minor'], [
          adm('Check for sharp edges and nails before gripping'),
          ppe('Wear cut-resistant gloves')
        ])
      ]
    },
    {
      title: 'Carry and move the load',
      hazards: [
        hazard('Slip or trip while vision is blocked by the load', 'physical', ['possible', 'moderate'], ['unlikely', 'minor'], [
          adm('Clear the route of cords, spills and debris before carrying'),
          adm('Use a cart for any load that blocks the view ahead'),
          ppe('Wear slip-resistant safety footwear')
        ])
      ]
    },
    {
      title: 'Stack and stage the material',
      hazards: [
        hazard('Stacks collapse onto people', 'physical', ['unlikely', 'major'], ['rare', 'moderate'], [
          eng('Use racking, stretch wrap or banding for tall stacks'),
          adm('Stack heaviest items on the bottom and keep to height limits')
        ])
      ]
    }
  ]
}

const CHEMICAL_TRANSFER: JsaTaskTemplate = {
  key: 'chemical-transfer',
  version: 1,
  name: 'Chemical transfer',
  summary: 'Transferring liquid chemicals from drums, totes or bulk tanks into smaller containers or process equipment.',
  jobTitle: 'Chemical handler',
  references: ['29 CFR 1910.1200', '29 CFR 1910.106', 'Product SDS'],
  ppe: ['Chemical splash goggles', 'Face shield', 'Chemical-resistant gloves (per SDS)', 'Chemical-resistant apron', 'Safety footwear'],
  steps: [
    {
      title: 'Review the SDS and prepare the transfer area',
      hazards: [
        hazard('Worker unaware of the chemical hazards or incompatibilities', 'chemical', ['possible', 'major'], ['unlikely', 'moderate'], [
          sub('Use a less hazardous product or a pre-diluted form where possible'),
          adm('Read the SDS for PPE, incompatibles and first aid before starting'),
          adm('Confirm eyewash and safety shower are within 10 seconds and working')
        ])
      ]
    },
    {
      title: 'Set up containers and transfer equipment',
      hazards: [
        hazard('Static spark ignites flammable vapor during transfer', 'fire_explosion', ['unlikely', 'catastrophic'], ['rare', 'major'], [
          eng('Bond and ground drums, receiving containers and pumps'),
          eng('Use approved safety cans and transfer pumps; no open-top pouring of flammables')
        ]),
        hazard('Wrong or unlabeled container is used', 'chemical', ['possible', 'moderate'], ['rare', 'moderate'], [
          adm('Label every secondary container with product name and hazards before filling'),
          adm('Use only containers compatible with the chemical')
        ])
      ]
    },
    {
      title: 'Transfer the chemical',
      hazards: [
        hazard('Splash to eyes or skin', 'chemical', ['possible', 'major'], ['unlikely', 'minor'], [
          eng('Use a closed transfer system or drum pump instead of pouring'),
          adm('Fill slowly and never above the container fill line'),
          ppe('Wear splash goggles, face shield, gloves and apron per SDS')
        ]),
        hazard('Inhaling vapors or mist', 'chemical', ['possible', 'moderate'], ['unlikely', 'minor'], [
          eng('Transfer in a ventilated area or under local exhaust'),
          ppe('Wear the respirator specified by the SDS when ventilation is not enough')
        ])
      ]
    },
    {
      title: 'Clean up, store and dispose',
      hazards: [
        hazard('Spill or leak reaches drains or mixes with incompatible chemicals', 'environmental', ['possible', 'moderate'], ['unlikely', 'minor'], [
          eng('Work over secondary containment and keep a spill kit at the transfer point'),
          adm('Close containers, return them to compatible storage and dispose of waste per the SDS')
        ])
      ]
    }
  ]
}

export const JSA_TASK_LIBRARY: readonly JsaTaskTemplate[] = [
  CONFINED_SPACE_ENTRY,
  HOT_WORK,
  LOCKOUT_TAGOUT,
  WORKING_AT_HEIGHTS,
  FORKLIFT_OPERATION,
  MANUAL_MATERIAL_HANDLING,
  CHEMICAL_TRANSFER
]

export const getJsaTaskTemplate = (key: string | null | undefined) =>
  JSA_TASK_LIBRARY.find(template => template.key === key) || null

export const listJsaTaskTemplates = () =>
  JSA_TASK_LIBRARY.map(template => ({
    key: template.key,
    version: template.version,
    name: template.name,
    summary: template.summary,
    stepCount: template.steps.length,
    hazardCount: template.steps.reduce((total, step) => total + step.hazards.length, 0)
  }))
