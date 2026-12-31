/**
 * Import Center rules (port slice 23), shared by the pages and the server adapters and mirrored by
 * supabase/migrations/20261130110000_s23_import_center.sql.
 *
 * A file is parsed (parseCsv), its headers mapped to an import type's fields (mapImportHeaders, with each field's
 * aliases, including 1.0's column names), each row cleaned and checked (mapImportRow), matched against existing records
 * by the type's match keys (importMatchKeys), then staged. The database keeps the job's state machine
 * (IMPORT_TRANSITIONS mirrors it) and the rollback window.
 */

import { parseCsv, parseDateText } from './forgeFleetImportRules.ts'
import { employeeNumberKey } from './forgeFormRules.ts'

export { parseCsv }

export const IMPORT_TYPES = ['personnel', 'locations', 'divisions', 'departments', 'positions', 'training_completions', 'vehicles', 'chemicals', 'chemical_containers', 'warehouse_racks', 'warehouse_docks', 'supply_items', 'supply_stock'] as const
export type ImportType = (typeof IMPORT_TYPES)[number]

export const IMPORT_TYPE_LABELS: Record<ImportType, string> = {
  personnel: 'Personnel',
  locations: 'Locations',
  divisions: 'Divisions',
  departments: 'Departments',
  positions: 'Positions',
  training_completions: 'Training records',
  vehicles: 'Fleet vehicles',
  chemicals: 'Chemicals (catalog)',
  chemical_containers: 'Chemical containers (inventory)',
  warehouse_racks: 'Storage racks (warehouse)',
  warehouse_docks: 'Dock doors (warehouse)',
  supply_items: 'Safety supply items (catalog)',
  supply_stock: 'Safety supply stock (opening stock)'
}

/**
 * The permission a person needs, company-wide, on the target records, on top of imports.run. These are the keys the
 * app's own forms check (forge_permission_registry): creating people, configuring the personnel structure (divisions,
 * departments and positions), company settings (locations have no permission of their own), recording training, adding vehicles,
 * managing the chemical catalog and keeping the inventory.
 */
export const IMPORT_TYPE_PERMISSION: Record<ImportType, string> = {
  personnel: 'personnel.create',
  locations: 'tenant.settings.manage',
  divisions: 'personnel.configure',
  departments: 'personnel.configure',
  positions: 'personnel.configure',
  training_completions: 'training.record_completion',
  vehicles: 'fleet.create',
  chemicals: 'chemicals.manage',
  chemical_containers: 'chemicals.inventory',
  warehouse_racks: 'warehouse.manage',
  warehouse_docks: 'warehouse.manage',
  supply_items: 'supplies.manage',
  supply_stock: 'supplies.stock'
}

/** Where updating existing records needs another permission than creating them (duplicate mode "update"). */
export const IMPORT_UPDATE_PERMISSION: Partial<Record<ImportType, string>> = {
  personnel: 'personnel.edit',
  vehicles: 'fleet.edit'
}

/** Private columns of a personnel file (date of birth, home address, emergency contacts...) need this company-wide too. */
export const PERSONAL_IMPORT_PERMISSION = 'personnel.edit_sensitive'

/** The table each import type writes. */
export const IMPORT_TARGET_TABLE: Record<ImportType, string> = {
  personnel: 'forge_personnel',
  locations: 'locations',
  divisions: 'divisions',
  departments: 'forge_departments',
  positions: 'forge_positions',
  training_completions: 'forge_training_completions',
  vehicles: 'forge_fleet_vehicles',
  chemicals: 'forge_chemicals',
  chemical_containers: 'forge_chemical_containers',
  warehouse_racks: 'forge_warehouse_racks',
  warehouse_docks: 'forge_warehouse_docks',
  supply_items: 'forge_supply_items',

  // An opening stock row is a receipt: its record is the receive movement.
  supply_stock: 'forge_supply_movements'
}

/** Import types that take a default location for rows that name none. */
export const DEFAULT_LOCATION_TYPES: readonly ImportType[] = ['personnel', 'departments', 'chemical_containers', 'warehouse_racks', 'warehouse_docks', 'supply_stock']

export type ImportFieldKind = 'text' | 'long' | 'date' | 'number' | 'bool' | 'email' | 'list' | 'enum'

export type ImportField = {
  key: string
  label: string
  kind: ImportFieldKind
  required?: boolean
  max?: number
  options?: readonly string[]

  /** Header spellings that map to this field (compared lower-case with spaces, dashes and underscores removed). */
  aliases?: string[]

  /** For an enum: other spellings of its options (for example the labels a CSV export writes), compared letters and digits only. */
  optionAliases?: Record<string, string>
  hint?: string

  /** Private personnel data: importing it needs personnel.edit_sensitive as well (PERSONAL_IMPORT_PERMISSION). */
  personal?: boolean
}

const f = (key: string, label: string, kind: ImportFieldKind, extra: Partial<ImportField> = {}): ImportField => ({ key, label, kind, max: kind === 'long' ? 4000 : 200, ...extra })

const personal = (key: string, label: string, kind: ImportFieldKind, extra: Partial<ImportField> = {}): ImportField => f(key, label, kind, { ...extra, personal: true })

export const IMPORT_FIELDS: Record<Exclude<ImportType, 'vehicles'>, ImportField[]> = {
  personnel: [
    f('first_name', 'First name', 'text', { required: true, max: 100, aliases: ['first', 'firstname', 'givenname', 'fname'] }),
    f('middle_name', 'Middle name', 'text', { max: 100, aliases: ['middle', 'middleinit', 'middleinitial', 'mi'], hint: 'A name or an initial.' }),
    f('last_name', 'Last name', 'text', { required: true, max: 100, aliases: ['last', 'lastname', 'surname', 'familyname', 'lname'] }),
    f('suffix', 'Suffix', 'text', { max: 20, aliases: ['namesuffix'], hint: 'Jr, Sr, III.' }),
    f('employee_number', 'Employee number', 'text', { max: 64, aliases: ['employeeid', 'employeeno', 'empno', 'empid', 'badge', 'badgenumber', 'employeenumber', 'payrollid'] }),
    f('email', 'Email', 'email', { max: 254, aliases: ['emailaddress', 'mail', 'email1', 'primaryemail', 'personalemail'] }),
    f('work_email', 'Work email', 'email', { max: 254, aliases: ['workemail', 'companyemail', 'businessemail'], hint: 'The address the company gave them. Reports are sent here first.' }),
    f('phone', 'Phone', 'text', { max: 40, aliases: ['phonenumber', 'mobile', 'cell', 'telephone'] }),
    f('secondary_email', 'Second email', 'email', { max: 254, aliases: ['email2', 'secondaryemail', 'alternateemail', 'otheremail'] }),
    f('work_phone', 'Company phone', 'text', { max: 60, aliases: ['workphone', 'officephone', 'extension', 'ext'], hint: 'A number or an extension.' }),
    f('job_title', 'Job title', 'text', { max: 150, aliases: ['title', 'jobtitle', 'role', 'titleposition', 'jobposition'] }),
    f('employment_status', 'Employment status', 'enum', { options: ['active', 'inactive', 'leave', 'terminated'], aliases: ['status', 'employmentstatus'] }),
    f('employment_type', 'Employment type', 'text', { max: 64, aliases: ['employmenttype', 'type', 'worktype'], hint: 'For example full-time, part-time or seasonal.' }),
    f('hire_date', 'Hire date', 'date', { aliases: ['hired', 'hiredate', 'startdate', 'datehired'] }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitename', 'sitecode', 'location', 'locationcode', 'facility', 'plant'], hint: 'Location name or code.' }),
    f('division', 'Division', 'text', { aliases: ['division', 'divisionname'], hint: 'Division name or code. It also tells departments apart (MILL in PARBOIL vs MILL in WHITE RICE MILL).' }),
    f('department', 'Department', 'text', { aliases: ['department', 'dept', 'departmentname'] }),
    f('position', 'Position', 'text', { aliases: ['position', 'positionname'] }),
    f('supervisor', 'Supervisor', 'text', { aliases: ['supervisor', 'supervisorname', 'manager', 'managername', 'reportsto'], hint: 'Email, employee number or name (Last, First or First Last).' }),
    f('supervisor_email', 'Supervisor email', 'email', { aliases: ['supervisoremail', 'manageremail'] }),
    personal('date_of_birth', 'Date of birth', 'date', { aliases: ['dob', 'birthdate', 'birthday'] }),
    personal('sex', 'Sex', 'enum', { options: ['male', 'female', 'not_specified'], aliases: ['gender'], optionAliases: { m: 'male', f: 'female' } }),
    personal('address_line1', 'Home address', 'text', { max: 300, aliases: ['address', 'address1', 'street', 'streetaddress'] }),
    personal('address_line2', 'Home address line 2', 'text', { max: 300, aliases: ['address2', 'addressline2', 'apartment', 'apt'] }),
    personal('city', 'Home city', 'text', { max: 100, aliases: ['city'] }),
    personal('state_region', 'Home state', 'text', { max: 100, aliases: ['state', 'province', 'stateprovince'] }),
    personal('postal_code', 'Home ZIP', 'text', { max: 20, aliases: ['zip', 'zipcode', 'postalcode', 'postcode'] }),
    personal('emergency_1_name', 'Emergency contact 1 name', 'text', { max: 300, aliases: ['emergencycontact', 'emergencycontactname'] }),
    personal('emergency_1_relationship', 'Emergency contact 1 relationship', 'text', { max: 120, aliases: ['emergencycontactrelationship', 'emergencyrelationship'] }),
    personal('emergency_1_phone', 'Emergency contact 1 phone', 'text', { max: 40, aliases: ['emergencycontactphone', 'emergencyphone', 'emergencycontactnumber'] }),
    personal('emergency_1_alternate_phone', 'Emergency contact 1 other phone', 'text', { max: 40, aliases: ['emergencycontactalternatephone'] }),
    personal('emergency_2_name', 'Emergency contact 2 name', 'text', { max: 300, aliases: ['emergencycontactname2', 'emergencycontact2'] }),
    personal('emergency_2_relationship', 'Emergency contact 2 relationship', 'text', { max: 120, aliases: ['emergencycontactrelationship2'] }),
    personal('emergency_2_phone', 'Emergency contact 2 phone', 'text', { max: 40, aliases: ['emergencycontactphone2', 'emergencycontactnumber2'] }),
    personal('emergency_2_alternate_phone', 'Emergency contact 2 other phone', 'text', { max: 40 })
  ],
  locations: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['sitename', 'locationname', 'site', 'facility'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['sitecode', 'locationcode', 'shortcode'] }),
    f('address', 'Address', 'text', { max: 300, aliases: ['street', 'address1', 'streetaddress'] }),
    f('city', 'City', 'text', { max: 100 }),
    f('region', 'State or region', 'text', { max: 100, aliases: ['state', 'province', 'stateprovince'] }),
    f('postal_code', 'Postal code', 'text', { max: 20, aliases: ['zip', 'zipcode', 'postcode'] }),
    f('country_code', 'Country', 'text', { max: 100, aliases: ['country'], hint: 'Two-letter code, for example US.' })
  ],
  divisions: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['division', 'divisionname'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['divisioncode', 'shortcode'] })
  ],
  departments: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['department', 'departmentname'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['departmentcode'] }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitecode', 'locationcode'], hint: 'Leave blank for a company-wide department.' })
  ],
  positions: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['position', 'positionname', 'title'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['positioncode'] }),
    f('department', 'Department', 'text', { aliases: ['dept', 'departmentname'] })
  ],
  training_completions: [
    f('employee_number', 'Employee number', 'text', { aliases: ['employeeid', 'employeeno', 'empno', 'badge'] }),
    f('email', 'Email', 'email', { aliases: ['emailaddress', 'employeeemail'] }),
    f('course', 'Course', 'text', { required: true, aliases: ['coursename', 'coursecode', 'training', 'trainingname', 'class'] }),
    f('completed_at', 'Completed on', 'date', { required: true, aliases: ['completed', 'completiondate', 'completedon', 'date', 'trainingdate'] }),
    f('expires_at', 'Expires on', 'date', { aliases: ['expires', 'expiration', 'expirationdate', 'expiry', 'expirydate', 'due', 'duedate'] }),
    f('hours', 'Hours', 'number', { aliases: ['duration', 'credithours'] }),
    f('score', 'Score', 'number', { aliases: ['grade', 'percent'] }),
    f('result', 'Result', 'enum', { options: ['passed', 'failed', 'attended'], aliases: ['outcome', 'passfail'] }),
    f('instructor', 'Instructor', 'text', { max: 150, aliases: ['trainer', 'taughtby'] }),
    f('certificate_number', 'Certificate number', 'text', { max: 100, aliases: ['certificate', 'certno', 'cardnumber'] })
  ],
  chemicals: [
    f('product_name', 'Product name', 'text', { required: true, max: 300, aliases: ['name', 'product', 'chemical', 'chemicalname', 'productname', 'tradename'] }),
    f('manufacturer', 'Manufacturer', 'text', { max: 200, aliases: ['supplier', 'vendor', 'mfr', 'maker'] }),
    f('product_code', 'Product code', 'text', { max: 100, aliases: ['productcode', 'sku', 'partnumber', 'itemnumber'] }),
    f('intended_use', 'Intended use', 'long', { aliases: ['use', 'intendeduse', 'purpose', 'applicationmethod'] }),
    f('signal_word', 'Signal word', 'enum', { options: ['danger', 'warning', 'none'], aliases: ['signalword', 'signal'] }),
    f('ppe', 'PPE', 'list', { aliases: ['ppe', 'pperequired', 'ppe_required', 'protectiveequipment'], hint: 'Separate items with ; or |.' }),
    f('conditions', 'Conditions of use', 'long', { aliases: ['concentration', 'contacttime', 'conditions', 'restrictions', 'restrictedareas'], hint: '1.0 concentration, contact time and restricted areas land here.' }),
    f('approved_locations', 'Approved locations', 'list', { aliases: ['approvedareas', 'approvedlocations', 'approvedsites'], hint: 'Location names or codes; the chemical is restricted to them.' }),
    f('sds_url', 'SDS link', 'text', { max: 2000, aliases: ['sds', 'sdsurl', 'sdslink', 'msds'] }),
    f('sds_revision_date', 'SDS revision date', 'date', { aliases: ['sdsdate', 'sdsrevision', 'revisiondate'] }),
    f('status', 'Status', 'enum', { options: ['approved', 'restricted', 'requested', 'discontinued'], aliases: ['status', 'approvalstatus'] })
  ],
  chemical_containers: [
    f('product_name', 'Product name', 'text', { required: true, aliases: ['name', 'product', 'chemical', 'chemicalname'] }),
    f('manufacturer', 'Manufacturer', 'text', { aliases: ['supplier', 'vendor'] }),
    f('location', 'Location', 'text', { required: true, aliases: ['site', 'sitecode', 'locationcode'] }),
    f('area', 'Storage area', 'text', { required: true, max: 200, aliases: ['storagelocation', 'storagearea', 'room', 'area'] }),
    f('storage_type', 'Storage type', 'enum', {
      options: ['flammable_cabinet', 'corrosive_cabinet', 'general_cabinet', 'shelf', 'inside_storage_room', 'outdoor', 'gas_cage', 'other'],
      aliases: ['storagetype', 'cabinet']
    }),
    f('container_count', 'Count', 'number', { aliases: ['count', 'qty', 'quantity', 'containers', 'onhand'] }),
    f('size', 'Size', 'number', { required: true, aliases: ['containersize', 'volume'] }),
    f('unit', 'Unit', 'enum', { required: true, options: ['ml', 'l', 'fl_oz', 'qt', 'gal', 'g', 'kg', 'oz', 'lb'], aliases: ['uom', 'units'] }),
    f('lot_number', 'Lot', 'text', { max: 120, aliases: ['lot', 'lotnumber', 'batch'] }),
    f('expires_on', 'Expires on', 'date', { aliases: ['expirationdate', 'expiration', 'expiry', 'expires'] }),
    f('received_on', 'Received on', 'date', { aliases: ['received', 'receiveddate', 'datereceived'] })
  ],

  // Port slice 24c. The headers of the rack CSV export (/warehouse/racks/export) map too, so an export can be imported again.
  warehouse_racks: [
    f('rack_number', 'Rack number', 'text', { max: 40, aliases: ['racknumber', 'rackno', 'rackid', 'number'], hint: 'RK-0001; it only matches an existing rack (new racks are numbered for you).' }),
    f('label', 'Label', 'text', { required: true, max: 120, aliases: ['rack', 'rackname', 'name', 'position', 'aislerow', 'where'], hint: 'Where the rack is, for example Aisle 4, Row A.' }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitecode', 'locationcode', 'facility', 'warehouse'], hint: 'Location name or code.' }),
    f('zone', 'Zone', 'text', { max: 120, aliases: ['zonename', 'area'], hint: 'A zone already set up at that location.' }),
    f('rack_type', 'Rack type', 'enum', {
      options: ['selective', 'drive_in', 'push_back', 'pallet_flow', 'carton_flow', 'cantilever', 'mezzanine', 'other'],
      aliases: ['type', 'racktype', 'style'],
      optionAliases: {
        selectivepalletrack: 'selective',
        pallet: 'selective',
        palletrack: 'selective',
        driveindrivethrough: 'drive_in',
        drivethrough: 'drive_in',
        pushback: 'push_back',
        palletflow: 'pallet_flow',
        cartonflow: 'carton_flow',
        racksupportedmezzanine: 'mezzanine'
      }
    }),
    f('manufacturer', 'Manufacturer', 'text', { max: 200, aliases: ['make', 'mfr', 'brand'] }),
    f('bays', 'Bays', 'number', { aliases: ['baycount', 'numberofbays'] }),
    f('levels', 'Levels', 'number', { aliases: ['levelcount', 'beamlevels', 'numberoflevels'] }),
    f('beam_capacity_lb', 'Beam capacity (lb)', 'number', { aliases: ['beamcapacity', 'levelcapacity', 'capacityperlevel', 'beamcapacitylbs'] }),
    f('bay_capacity_lb', 'Bay capacity (lb)', 'number', { aliases: ['baycapacity', 'capacityperbay', 'baycapacitylbs'] }),
    f('top_of_storage_in', 'Top of storage (in)', 'number', { aliases: ['topofstorage', 'storageheight', 'height'] }),
    f('flue_space_in', 'Flue space (in)', 'number', { aliases: ['flue', 'fluespace'] }),
    f('load_plaque_posted', 'Plaque posted', 'bool', { aliases: ['loadplaque', 'plaque', 'loadplaqueposted', 'capacityplaque'] }),
    f('anchored', 'Anchored', 'bool', { aliases: ['anchors', 'flooranchored'] }),
    f('column_protection', 'Column protection', 'bool', { aliases: ['columnprotectors', 'uprightprotection', 'columnguards'] }),
    f('end_of_aisle_guards', 'End-of-aisle guards', 'bool', { aliases: ['endofaisle', 'endguards', 'endofaisleprotection'] }),
    f('installed_on', 'Installed on', 'date', { aliases: ['installed', 'installdate', 'installationdate'] }),
    f('last_internal_on', 'Last internal', 'date', { aliases: ['lastinternalinspection', 'lastinspected', 'lastinspection'], hint: 'Only for new racks; an existing rack moves on with its inspections.' }),
    f('last_expert_on', 'Last expert', 'date', { aliases: ['lastexpertinspection', 'lastannualinspection'], hint: 'Only for new racks.' }),
    f('notes', 'Notes', 'long', { aliases: ['comments', 'remarks'] })
  ],
  warehouse_docks: [
    f('door_number', 'Door number', 'text', { required: true, max: 40, aliases: ['door', 'dock', 'docknumber', 'dockdoor', 'doorno', 'name'] }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitecode', 'locationcode', 'facility', 'warehouse'], hint: 'Location name or code.' }),
    f('zone', 'Zone', 'text', { max: 120, aliases: ['zonename', 'area'], hint: 'A zone already set up at that location.' }),
    f('leveler_type', 'Leveler type', 'enum', {
      options: ['none', 'mechanical', 'hydraulic', 'air_powered', 'edge_of_dock', 'portable_plate'],
      aliases: ['leveler', 'levelertype', 'dockleveler', 'docktype'],
      optionAliases: {
        air: 'air_powered',
        airbag: 'air_powered',
        edge: 'edge_of_dock',
        edgeofdockleveler: 'edge_of_dock',
        portable: 'portable_plate',
        dockplate: 'portable_plate',
        dockboard: 'portable_plate',
        portabledockplateorboard: 'portable_plate',
        mechanicalleveler: 'mechanical',
        hydraulicleveler: 'hydraulic',
        airpoweredleveler: 'air_powered',
        noleveler: 'none'
      }
    }),
    f('plate_capacity_lb', 'Plate capacity (lb)', 'number', { aliases: ['capacity', 'ratedcapacity', 'levelercapacity', 'platecapacity'] }),
    f('restraint', 'Restraint', 'enum', {
      options: ['vehicle_restraint', 'wheel_chocks', 'both'],
      aliases: ['trailerrestraint', 'restraints'],
      optionAliases: { restraint: 'vehicle_restraint', hook: 'vehicle_restraint', chocks: 'wheel_chocks', wheelchock: 'wheel_chocks', chock: 'wheel_chocks', vehiclerestraintandwheelchocks: 'both' }
    }),
    f('has_lights', 'Dock lights', 'bool', { aliases: ['lights', 'docklight', 'haslights', 'trailerlight'] }),
    f('has_signal_light', 'Signal light', 'bool', { aliases: ['signal', 'driversignal', 'communicationlight', 'hassignallight', 'trafficlight'] }),
    f('status', 'Status', 'enum', { options: ['in_service', 'out_of_service'], aliases: ['doorstatus'], optionAliases: { active: 'in_service', open: 'in_service', closed: 'out_of_service', inactive: 'out_of_service' } }),
    f('notes', 'Notes', 'long', { aliases: ['comments', 'remarks'] })
  ],

  // Port slice 28d. 1.0 had no supply imports; these load a catalog and the stock on the shelves when a company starts.
  supply_items: [
    f('item_number', 'Item number', 'text', { max: 40, aliases: ['itemnumber', 'itemno', 'itemid', 'number'], hint: 'SSI-0001; it matches an existing item, and a new item keeps it (or gets the next number).' }),
    f('name', 'Name', 'text', { required: true, max: 200, aliases: ['item', 'itemname', 'description1', 'product'] }),
    f('description', 'Description', 'long', { aliases: ['details', 'longdescription'] }),
    f('category', 'Category', 'text', { max: 120, aliases: ['categoryname', 'categorycode', 'group', 'type1'], hint: 'A category already set up in Safety Supplies (name or code).' }),
    f('inventory_type', 'Tracking', 'enum', {
      options: ['consumable', 'reusable', 'serialized', 'lot_controlled', 'employee_assigned'],
      aliases: ['inventorytype', 'tracking', 'itemtype', 'trackingtype'],
      optionAliases: { lot: 'lot_controlled', lots: 'lot_controlled', lotcontrolled: 'lot_controlled', serial: 'serialized', serialnumber: 'serialized', ppe: 'employee_assigned', assigned: 'employee_assigned', assignedtoemployee: 'employee_assigned', employeeassigned: 'employee_assigned' }
    }),
    f('expiration_tracking', 'Tracks expiry', 'bool', { aliases: ['expires', 'expirationtracking', 'tracksexpiry', 'hasexpiration'], hint: 'Only for lot-controlled items: each lot carries its expiry date.' }),
    f('unit_of_measure', 'Unit', 'text', { max: 20, aliases: ['uom', 'unit', 'units', 'unitofmeasure'] }),
    f('package_quantity', 'Pack size', 'number', { aliases: ['packagequantity', 'packsize', 'perpack', 'casequantity'] }),
    f('sku', 'SKU', 'text', { max: 100, aliases: ['partnumber', 'part', 'catalognumber'] }),
    f('barcode', 'Barcode', 'text', { max: 100, aliases: ['barcodevalue', 'scancode'] }),
    f('upc', 'UPC', 'text', { max: 40, aliases: ['upccode', 'gtin', 'ean'] }),
    f('manufacturer', 'Manufacturer', 'text', { max: 200, aliases: ['make', 'mfr', 'brand', 'maker'] }),
    f('model', 'Model', 'text', { max: 200, aliases: ['modelnumber'] }),
    f('ppe_category', 'PPE category', 'text', { max: 120, aliases: ['ppecategory', 'ppetype'] }),
    f('standards', 'Standards', 'text', { max: 300, aliases: ['standard', 'certification', 'ansi', 'rating'] }),
    f('min_quantity', 'Minimum', 'number', { aliases: ['min', 'minimum', 'minquantity', 'minqty'] }),
    f('max_quantity', 'Maximum', 'number', { aliases: ['max', 'maximum', 'maxquantity', 'maxqty', 'par'] }),
    f('reorder_point', 'Reorder point', 'number', { aliases: ['reorderpoint', 'reorderat', 'reorderlevel'] }),
    f('reorder_quantity', 'Reorder quantity', 'number', { aliases: ['reorderquantity', 'reorderqty', 'orderquantity'] }),
    f('lead_time_days', 'Lead time (days)', 'number', { aliases: ['leadtime', 'leadtimedays'] }),
    f('standard_cost', 'Standard cost', 'number', { aliases: ['cost', 'unitcost', 'price', 'standardcost'] }),
    f('replace_after_days', 'Replace after (days)', 'number', { aliases: ['replaceafter', 'replacementdays', 'servicelifedays', 'replaceafterdays'] }),
    f('inspection_interval_days', 'Inspect every (days)', 'number', { aliases: ['inspectioninterval', 'inspectionintervaldays', 'inspectevery'] }),
    f('allow_requests', 'Requestable', 'bool', { aliases: ['allowrequests', 'requestable', 'canrequest'] }),
    f('max_per_request', 'Most per request', 'number', { aliases: ['maxperrequest', 'requestlimit'] }),
    f('notes', 'Notes', 'long', { aliases: ['comments', 'remarks'] })
  ],
  supply_stock: [
    f('item', 'Item', 'text', { required: true, max: 200, aliases: ['itemnumber', 'itemno', 'itemname', 'name', 'barcode', 'sku', 'product'], hint: 'Item number, barcode, SKU or exact name.' }),
    f('size', 'Size', 'text', { max: 120, aliases: ['variant', 'sizename', 'sizecode'], hint: 'Needed when the item comes in sizes.' }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitecode', 'locationcode', 'facility'], hint: 'Location name or code; helps find the supply room.' }),
    f('supply_room', 'Supply room', 'text', { required: true, max: 200, aliases: ['room', 'supplyroom', 'storagelocation', 'store', 'storeroom', 'cabinet', 'bin'], hint: 'Supply room code or name.' }),
    f('quantity', 'Quantity', 'number', { required: true, aliases: ['qty', 'onhand', 'quantityonhand', 'count'] }),
    f('unit_cost', 'Unit cost', 'number', { aliases: ['cost', 'price', 'unitprice', 'averagecost'] }),
    f('lot_number', 'Lot', 'text', { max: 120, aliases: ['lot', 'lotnumber', 'batch'] }),
    f('manufacturer_lot', 'Maker lot', 'text', { max: 120, aliases: ['manufacturerlot', 'mfrlot', 'makerlot'] }),
    f('expires_on', 'Expires on', 'date', { aliases: ['expirationdate', 'expiration', 'expiry', 'expires'] }),
    f('received_on', 'Received on', 'date', { aliases: ['received', 'receiveddate', 'datereceived'] })
  ]
}

/** A type's fields; `personalData: false` leaves out the private ones, for someone who may not import them. */
export const fieldsFor = (type: ImportType, { personalData = true }: { personalData?: boolean } = {}): ImportField[] =>
  type === 'vehicles' ? [] : personalData ? IMPORT_FIELDS[type] : IMPORT_FIELDS[type].filter(field => !field.personal)

export const headerToken = (header: string) =>
  header
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-./()#'’]+/g, '')

/**
 * Headings made unique (slice 23f): HR exports repeat a heading (two "Emergency contact name" columns); the second
 * becomes "Emergency contact name (2)". Each heading keys its column's values, so two can't share one.
 */
export const uniqueHeaders = (headers: string[]) => {
  const taken = new Set<string>()

  return headers.map(header => {
    let name = header

    for (let copy = 2; name && taken.has(name.toLowerCase()); copy += 1) name = `${header} (${copy})`
    if (name) taken.add(name.toLowerCase())

    return name
  })
}

/**
 * Map headers to field keys. A saved mapping (profile) wins, then an exact key or label, then an alias. A field is
 * mapped from one column only; later duplicates are left unmapped.
 */
export const mapImportHeaders = (type: ImportType, headers: string[], saved: Record<string, string | null> = {}, access: { personalData?: boolean } = {}) => {
  const fields = fieldsFor(type, access)
  const byToken = new Map<string, string>()

  for (const field of fields) {
    for (const token of [field.key, field.label, ...(field.aliases ?? [])].map(headerToken)) {
      if (!byToken.has(token)) byToken.set(token, field.key)
    }
  }

  const used = new Set<string>()
  const mapping: Record<string, string | null> = {}

  for (const header of headers) {
    const fromSaved = Object.prototype.hasOwnProperty.call(saved, header) ? saved[header] : undefined
    const key = fromSaved !== undefined ? fromSaved : (byToken.get(headerToken(header)) ?? null)

    mapping[header] = key && fields.some(field => field.key === key) && !used.has(key) ? key : null
    if (mapping[header]) used.add(mapping[header] as string)
  }

  // An "Emergency contact cell phone" is the second contact's phone when the file names one without a phone of its own,
  // else the first contact's (their other phone when they already have one).
  const cell = headers.find(header => headerToken(header) === 'emergencycontactcellphone' && !mapping[header] && !Object.prototype.hasOwnProperty.call(saved, header))

  if (cell && fields.some(field => field.key === 'emergency_1_phone')) {
    const key = used.has('emergency_2_name') && !used.has('emergency_2_phone') ? 'emergency_2_phone' : !used.has('emergency_1_phone') ? 'emergency_1_phone' : 'emergency_1_alternate_phone'

    if (!used.has(key)) {
      mapping[cell] = key
      used.add(key)
    }
  }

  const missing = fields.filter(field => field.required && !used.has(field.key)).map(field => field.label)

  return { mapping, missing, unmapped: headers.filter(header => header.trim() && !mapping[header]) }
}

/** Whether a mapping brings in private personnel data. */
export const mapsPersonalData = (type: ImportType, mapping: Record<string, string | null>) => {
  const keys = new Set(fieldsFor(type).filter(field => field.personal).map(field => field.key))

  return Object.values(mapping).some(key => Boolean(key) && keys.has(key as string))
}

/** The columns that hold private personnel data, by their mapping or their heading, for hiding their values. */
export const personalHeaders = (type: ImportType, headers: string[], mapping: Record<string, string | null> = {}) => {
  const keys = new Set(fieldsFor(type).filter(field => field.personal).map(field => field.key))
  const recognised = mapImportHeaders(type, headers).mapping

  return new Set(headers.filter(header => keys.has(mapping[header] || '') || keys.has(recognised[header] || '')))
}

/** Problems with a mapping as a whole (before any row is read). */
export const mappingProblems = (type: ImportType, mapping: Record<string, string | null>) => {
  const fields = fieldsFor(type)
  const keys = Object.values(mapping).filter(Boolean) as string[]
  const problems: string[] = []

  for (const field of fields) {
    if (field.required && !keys.includes(field.key)) problems.push(`Map a column to ${field.label}.`)
  }

  const seen = new Set<string>()

  for (const key of keys) {
    const label = fields.find(field => field.key === key)?.label ?? key

    if (seen.has(key)) problems.push(`${label} is mapped from more than one column.`)
    seen.add(key)
  }

  if (type === 'training_completions' && !keys.includes('employee_number') && !keys.includes('email')) {
    problems.push('Map a column to Employee number or Email so each record finds its person.')
  }

  if (type === 'personnel' && keys.includes('supervisor') && keys.includes('supervisor_email')) {
    problems.push('Map Supervisor or Supervisor email, not both.')
  }

  return problems
}

// ---------------------------------------------------------------------------
// Value matching (slice 23f): what the file's location, department and position values stand for, when they aren't
// spelled like the records already set up (an HR export's "STUTTGART" for "Stuttgart AR", "MILL" in division
// "PARBOIL" for "Parboil Mill - Stuttgart"). Kept in the job's options (and a saved mapping's) as value_maps.
// ---------------------------------------------------------------------------

export const VALUE_MATCH_FIELDS = ['location', 'division', 'department', 'position'] as const
export type ValueMatchField = (typeof VALUE_MATCH_FIELDS)[number]

/** Field → the file value's key (valueMatchKey) → the chosen record's id, or '' for "leave it blank". */
export type ValueMaps = Partial<Record<ValueMatchField, Record<string, string>>>

export const VALUE_MAP_LIMIT = 2000

const valueToken = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')

/**
 * The key of a file value in its context: a location by its own text; a division by location and its own text; a
 * department by location, division and
 * department (MILL means a different department in each division); a position by those and its own text.
 */
export const valueMatchKey = (...parts: unknown[]) => parts.map(valueToken).join('|')

export const VALUE_MATCH_PARTS: Record<ValueMatchField, readonly string[]> = {
  location: ['location'],
  division: ['location', 'division'],
  department: ['location', 'division', 'department'],
  position: ['location', 'division', 'department', 'position']
}

/** The key of a mapped row's value for a field (or null when the row has none). */
export const rowValueKey = (field: ValueMatchField, mapped: Record<string, unknown>) =>
  valueToken(mapped[field]) ? valueMatchKey(...VALUE_MATCH_PARTS[field].map(part => mapped[part])) : null

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Only known fields, string keys and record ids (or '' for blank), at most VALUE_MAP_LIMIT per field. */
export const cleanValueMaps = (input: unknown): ValueMaps => {
  const out: ValueMaps = {}

  if (!input || typeof input !== 'object' || Array.isArray(input)) return out

  for (const field of VALUE_MATCH_FIELDS) {
    const entries = (input as Record<string, unknown>)[field]

    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue
    const clean: Record<string, string> = {}

    for (const [key, value] of Object.entries(entries as Record<string, unknown>).slice(0, VALUE_MAP_LIMIT)) {
      if (!key || key.length > 600 || typeof value !== 'string' || (value !== '' && !ID.test(value))) continue
      clean[key] = value
    }

    if (Object.keys(clean).length) out[field] = clean
  }

  return out
}

/** The chosen match for a key: undefined when none was chosen, null for "leave it blank", else the record id. */
export const valueMatchFor = (maps: ValueMaps | null | undefined, field: ValueMatchField, key: string | null) => {
  if (key === null) return undefined
  const entries = maps?.[field]

  if (!entries || !Object.prototype.hasOwnProperty.call(entries, key)) return undefined

  return entries[key] || null
}

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])

/** A lowercased name with its suffix words dropped: "ponder jr" → "ponder". */
export const withoutNameSuffix = (name: string) =>
  name
    .split(' ')
    .filter(word => word && !NAME_SUFFIXES.has(word))
    .join(' ')

/**
 * "Last, First M", "Last,First", "Last,Jr,First" or "First Last" → the spellings a person's name can be compared
 * on. A suffix (Jr, Sr, II, III, IV) is dropped wherever it stands.
 */
export const personNameKeys = (text: unknown): string[] => {
  const value = valueToken(text).replace(/\./g, '')

  if (!value) return []

  if (value.includes(',')) {
    const [last, ...rest] = value.split(',').map(part => withoutNameSuffix(part.trim()))
    const first = rest.join(' ').split(' ').filter(Boolean)

    if (!last || !first.length) return []

    return [`${first[0]} ${last}`, `${first.join(' ')} ${last}`]
  }

  const words = withoutNameSuffix(value).split(' ').filter(Boolean)

  if (words.length < 2) return []

  return [`${words[0]} ${words[words.length - 1]}`, words.join(' ')]
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const truthy = new Set(['y', 'yes', 'true', '1', 'x'])
const falsy = new Set(['n', 'no', 'false', '0', ''])

const letters = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const enumValue = (value: string, options: readonly string[], optionAliases: Record<string, string> = {}) => {
  const token = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  const aliases: Record<string, string> = { pass: 'passed', fail: 'failed', complete: 'passed', completed: 'passed', loa: 'leave', on_leave: 'leave', term: 'terminated', 'fl.oz': 'fl_oz', floz: 'fl_oz', liter: 'l', liters: 'l', litre: 'l', gallon: 'gal', gallons: 'gal', quart: 'qt', quarts: 'qt', pound: 'lb', pounds: 'lb', lbs: 'lb', milliliter: 'ml', milliliters: 'ml', kilogram: 'kg', kilograms: 'kg', gram: 'g', grams: 'g', ounce: 'oz', ounces: 'oz', flammable: 'flammable_cabinet', corrosive: 'corrosive_cabinet', cabinet: 'general_cabinet', room: 'inside_storage_room', storage_room: 'inside_storage_room', shelf_storage: 'shelf', active: 'active', inactive: 'inactive' }
  const resolved = options.includes(token) ? token : aliases[token]

  if (resolved && options.includes(resolved)) return resolved

  // The option, or the field's own spelling of it, letters and digits only ("Drive-in / drive-through", "Wheel chocks").
  const plain = letters(value)
  const option = options.find(item => letters(item) === plain) || Object.entries(optionAliases).find(([alias]) => letters(alias) === plain)?.[1]

  return option && options.includes(option) ? option : null
}

/** A 1.0 JSON array cell ('["Goggles","Gloves"]') or a ; | , separated list. */
export const parseListCell = (value: string): string[] => {
  const text = value.trim()

  if (!text) return []

  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)

      if (Array.isArray(parsed)) return parsed.map(item => String(item).trim()).filter(Boolean)
    } catch {
      // fall through to the separators
    }
  }

  return text
    .split(/[;|]|,(?=\s*\S)/)
    .map(item => item.trim())
    .filter(Boolean)
}

const allCapitals = (value: unknown) => typeof value === 'string' && /\p{L}/u.test(value) && value === value.toUpperCase()

const nameWord = (word: string) => {
  if (/^(ii|iii|iv)$/i.test(word)) return word.toUpperCase()

  // Initials used as a name: "JD", "TJ", "AJ" (no vowel, or ending in J).
  if (/^[a-z]{2}$/i.test(word) && (!/[aeiouy]/i.test(word) || /j$/i.test(word)) && !/^(jr|sr)$/i.test(word)) return word.toUpperCase()

  return word
    .toLowerCase()
    .replace(/(^|[^\p{L}'’])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase())
    .replace(/^(o|d)(['’])(\p{L})/iu, (_, first, mark, letter) => first.toUpperCase() + mark + letter.toUpperCase())
    .replace(/(^|-)Mc(\p{L})/gu, (_, before, letter) => `${before}Mc${letter.toUpperCase()}`)
}

/** A name written in capitals, in normal case: "MARY-ANN O'NEAL" → "Mary-Ann O'Neal". Any other name is kept as written. */
export const nameCase = (value: string) => (allCapitals(value) ? value.split(' ').map(nameWord).join(' ') : value)

export type MappedImportRow = {
  rowNumber: number
  raw: Record<string, string>
  mapped: Record<string, unknown>
  problems: string[]
  warnings: string[]
}

/** Clean one data row with the mapping. rowNumber is the line in the file (the header is line 1). */
export const mapImportRow = (type: ImportType, headers: string[], cells: string[], mapping: Record<string, string | null>, rowNumber: number): MappedImportRow => {
  const fields = fieldsFor(type)
  const raw: Record<string, string> = {}
  const mapped: Record<string, unknown> = {}
  const problems: string[] = []
  const warnings: string[] = []

  headers.forEach((header, index) => {
    raw[header] = (cells[index] ?? '').trim()
  })

  for (const [header, key] of Object.entries(mapping)) {
    if (!key) continue
    const field = fields.find(item => item.key === key)

    if (!field) continue
    const value = raw[header] ?? ''

    if (!value) continue

    if (field.kind === 'date') {
      const iso = parseDateText(value)

      if (iso) mapped[key] = iso
      else problems.push(`${field.label} "${value}" isn't a date.`)
    } else if (field.kind === 'number') {
      const number = Number(value.replace(/,/g, ''))

      if (Number.isFinite(number) && number >= 0) mapped[key] = number
      else problems.push(`${field.label} "${value}" isn't a number.`)
    } else if (field.kind === 'bool') {
      const token = value.toLowerCase()

      if (truthy.has(token)) mapped[key] = true
      else if (falsy.has(token)) mapped[key] = false
      else problems.push(`${field.label} "${value}" should be yes or no.`)
    } else if (field.kind === 'email') {
      if (EMAIL.test(value)) mapped[key] = value.toLowerCase()
      else problems.push(`${field.label} "${value}" isn't an email address.`)
    } else if (field.kind === 'enum') {
      const resolved = enumValue(value, field.options ?? [], field.optionAliases)

      if (resolved) mapped[key] = resolved
      else problems.push(`${field.label} "${value}" isn't one of: ${(field.options ?? []).join(', ')}.`)
    } else if (field.kind === 'list') {
      mapped[key] = parseListCell(value)
    } else {
      if (field.max && value.length > field.max) problems.push(`${field.label} is longer than ${field.max} characters.`)
      else mapped[key] = value
    }
  }

  for (const field of fields) {
    if (field.required && (mapped[field.key] === undefined || mapped[field.key] === '')) {
      if (!problems.some(problem => problem.startsWith(field.label + ' '))) problems.push(`${field.label} is required.`)
    }
  }

  if (type === 'training_completions') {
    if (!mapped.employee_number && !mapped.email) problems.push('Give the employee number or email of the person trained.')
    if (mapped.expires_at && mapped.completed_at && String(mapped.expires_at) < String(mapped.completed_at)) problems.push('Expires on is before Completed on.')
    if (typeof mapped.score === 'number' && mapped.score > 100) problems.push('Score is a percentage (0–100).')
  }

  if (type === 'locations' && mapped.country_code) {
    const code = String(mapped.country_code).toUpperCase()

    if (/^[A-Z]{2}$/.test(code)) mapped.country_code = code
    else problems.push('Country should be a two-letter code, for example US.')
  }

  if (type === 'chemical_containers') {
    if (mapped.container_count === undefined) mapped.container_count = 1
    else if (!Number.isInteger(mapped.container_count)) problems.push('Count must be a whole number.')
    if (mapped.size === 0) problems.push('Size must be more than 0.')
    if (mapped.expires_on && mapped.received_on && String(mapped.expires_on) < String(mapped.received_on)) warnings.push('Expires on is before Received on.')
  }

  if (type === 'chemicals') {
    if (mapped.sds_url && !/^https?:\/\//i.test(String(mapped.sds_url))) {
      warnings.push('The SDS link isn\'t a web address, so no SDS is added; attach the sheet on the chemical page.')
      delete mapped.sds_url
    }

    if (mapped.sds_url && !mapped.sds_revision_date) warnings.push('The SDS link has no revision date; today is used.')
  }

  if (type === 'warehouse_racks' || type === 'warehouse_docks') problems.push(...warehouseRowProblems(type, mapped))
  if (type === 'supply_items' || type === 'supply_stock') problems.push(...supplyRowProblems(type, mapped))

  if (type === 'personnel') {
    // HR exports write names in capitals. Only when the whole name is: "JD Smith" keeps its initials.
    if (allCapitals(mapped.first_name) && allCapitals(mapped.last_name)) {
      for (const key of ['first_name', 'middle_name', 'last_name', 'suffix', ...EMERGENCY_SLOTS.map(slot => `emergency_${slot}_name`)]) {
        if (typeof mapped[key] === 'string') mapped[key] = nameCase(mapped[key] as string)
      }
    }

    if (mapped.date_of_birth && (String(mapped.date_of_birth) < '1900-01-01' || String(mapped.date_of_birth) > new Date().toISOString().slice(0, 10))) {
      problems.push('Date of birth must be between 1900-01-01 and today.')
    }

    // HR exports leave the comma that stood before an apartment: "12 MAIN ST,".
    if (mapped.address_line1) mapped.address_line1 = String(mapped.address_line1).replace(/[\s,]+$/, '')

    for (const slot of EMERGENCY_SLOTS) {
      const relationship = mapped[`emergency_${slot}_relationship`]

      if (typeof relationship === 'string') {
        mapped[`emergency_${slot}_relationship`] = relationshipName(relationship)
        if (unknownRelationshipCode(relationship)) warnings.push(`Emergency contact ${slot} relationship "${relationship}" isn't a known code, so it is kept as written.`)
      }

      const details = ['relationship', 'phone', 'alternate_phone'].some(part => mapped[`emergency_${slot}_${part}`])

      if (!mapped[`emergency_${slot}_name`]) {
        if (details) warnings.push(`Emergency contact ${slot} has no name, so it is not saved.`)
      } else if (!mapped[`emergency_${slot}_phone`] && !mapped[`emergency_${slot}_alternate_phone`]) warnings.push(`Emergency contact ${slot} has no phone number.`)
    }
  }

  if (type === 'personnel' && !mapped.employee_number && !mapped.email) {
    warnings.push('No employee number or email, so this person can\'t be matched to an existing record and is always created.')
  }

  return { rowNumber, raw, mapped, problems, warnings }
}

const norm = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')

/**
 * The keys a row is matched on, most specific first; an existing record matches when it shares any key.
 * Empty parts drop the key.
 */
export const importMatchKeys = (type: ImportType, row: Record<string, unknown>): string[] => {
  const keys: (string | null)[] = []

  switch (type) {
    case 'personnel': {
      // Employee numbers compare by key, as the database does: "EMP-1002" and "1002" are the same person.
      const emp = employeeNumberKey(row.employee_number == null ? null : String(row.employee_number))

      keys.push(emp ? `emp:${emp}` : null, row.email ? `email:${norm(row.email)}` : null)
      if (row.work_email && norm(row.work_email) !== norm(row.email)) keys.push(`email:${norm(row.work_email)}`)
      break
    }

    case 'locations':
    case 'divisions':
      keys.push(row.code ? `code:${norm(row.code)}` : null, row.name ? `name:${norm(row.name)}` : null)
      break
    case 'departments':
      keys.push(row.name ? `name:${norm(row.name)}@${norm(row.location_id ?? row.location)}` : null)
      break
    case 'positions':
      keys.push(row.name ? `name:${norm(row.name)}@${norm(row.department_id ?? row.department)}` : null)
      break
    case 'training_completions':
      keys.push(row.personnel_id && row.course_id && row.completed_at ? `tc:${row.personnel_id}:${row.course_id}:${String(row.completed_at).slice(0, 10)}` : null)
      break
    case 'chemicals':

    case 'chemical_containers': {
      const product = row.product_name ? `chem:${norm(row.product_name)}|${norm(row.manufacturer)}` : null

      keys.push(type === 'chemicals' ? product : product && row.location_id && row.area ? `${product}@${row.location_id}/${norm(row.area)}/${norm(row.lot_number)}` : null)
      break
    }

    case 'vehicles':
      keys.push(row.vin ? `vin:${norm(row.vin)}` : null, row.unit_number ? `unit:${norm(row.unit_number)}` : null)
      break
    case 'warehouse_racks':
      // The rack number is company-wide; the label is per location.
      keys.push(row.rack_number ? `rack:${norm(row.rack_number)}` : null, row.label && row.location_id ? `label:${norm(row.label)}@${row.location_id}` : null)
      break
    case 'warehouse_docks':
      keys.push(row.door_number && row.location_id ? `door:${norm(row.door_number)}@${row.location_id}` : null)
      break
    case 'supply_items':
      keys.push(row.item_number ? `item:${norm(row.item_number)}` : null, row.barcode ? `barcode:${norm(row.barcode)}` : null, row.name ? `name:${norm(row.name)}` : null)
      break

    // Every opening stock row is a receipt of its own, so none is matched (the same item may be on several rows).
    case 'supply_stock':
      break
  }

  return keys.filter(Boolean) as string[]
}

/** Rows later in the file that repeat an earlier row's key are problems (the file disagrees with itself). */
export const inFileDuplicates = (type: ImportType, rows: { rowNumber: number; mapped: Record<string, unknown> }[]) => {
  const firstSeen = new Map<string, number>()
  const result = new Map<number, string>()

  for (const row of rows) {
    for (const key of importMatchKeys(type, row.mapped)) {
      const earlier = firstSeen.get(key)

      if (earlier !== undefined && !result.has(row.rowNumber)) result.set(row.rowNumber, `Repeats row ${earlier} of the file.`)
      if (earlier === undefined) firstSeen.set(key, row.rowNumber)
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Private personnel data: forge_personnel_sensitive and the emergency contacts
// ---------------------------------------------------------------------------

export const SENSITIVE_IMPORT_KEYS = ['date_of_birth', 'sex', 'address_line1', 'address_line2', 'city', 'state_region', 'postal_code'] as const

export const EMERGENCY_SLOTS = [1, 2] as const

/** A person's fields that an update leaves alone when only the capitals differ. */
export const PERSON_KEEP_CASE = ['first_name', 'middle_name', 'last_name', 'suffix', 'address_line1', 'address_line2', 'city', 'state_region'] as const

export const MAX_EMERGENCY_CONTACTS = 5

/** The relationship codes the HR export writes for emergency contacts, in words (F and OR as HR uses them, not Oracle's list). */
export const RELATIONSHIP_CODES: Record<string, string> = {
  S: 'Spouse',
  DP: 'Domestic Partner',
  C: 'Child',
  A: 'Adopted Child',
  F: 'Friend',
  SC: 'Stepchild',
  P: 'Parent',
  B: 'Brother',
  SI: 'Sister',
  O: 'Other',
  OR: 'Other Relative',
  EC: 'Emergency Contact'
}

/** A relationship in words: a known code is spelled out; anything else is kept as written. */
export const relationshipName = (value: string) => RELATIONSHIP_CODES[value.trim().toUpperCase()] ?? value.trim()

/** One or two letters that aren't a known code (for example "XX"). */
const unknownRelationshipCode = (value: string) => /^[a-z]{1,2}$/i.test(value.trim()) && !(value.trim().toUpperCase() in RELATIONSHIP_CODES)

export type EmergencyContact = { name: string; relationship: string | null; phone: string | null; alternate_phone: string | null; email: string | null }

const cell = (value: unknown) => String(value ?? '').trim() || null

/** A stored or imported contact with only its own fields, blanks as null. */
export const plainContact = (contact: Record<string, unknown>): EmergencyContact => ({
  name: String(contact.name ?? '').trim(),
  relationship: cell(contact.relationship),
  phone: cell(contact.phone),
  alternate_phone: cell(contact.alternate_phone),
  email: cell(contact.email)
})

/** The emergency contacts a row names, in order. The same person given twice is one contact with both numbers. */
export const rowContacts = (mapped: Record<string, unknown>): EmergencyContact[] => {
  const contacts = EMERGENCY_SLOTS.map(slot =>
    plainContact({
      name: mapped[`emergency_${slot}_name`],
      relationship: mapped[`emergency_${slot}_relationship`],
      phone: mapped[`emergency_${slot}_phone`],
      alternate_phone: mapped[`emergency_${slot}_alternate_phone`]
    })
  ).filter(contact => contact.name)

  const [first, second] = contacts

  if (!second || norm(first.name) !== norm(second.name)) return contacts
  const numbers = [...new Set([first.phone, first.alternate_phone, second.phone, second.alternate_phone].filter(Boolean))]

  return [{ ...first, relationship: first.relationship || second.relationship, phone: numbers[0] ?? null, alternate_phone: numbers[1] ?? null }]
}

/** Two contact lists the same, field by field (jsonb doesn't keep the order of a contact's fields). */
export const sameContacts = (a: Record<string, unknown>[], b: Record<string, unknown>[]) => JSON.stringify(a.map(plainContact)) === JSON.stringify(b.map(plainContact))

/**
 * A person's emergency contacts with the file's on top. A contact already listed by that name is updated in place
 * (empty cells never clear a value); otherwise the file's first contact takes the first place and its second the
 * second, unless that person is named in the file too. Everyone else stays.
 */
export const mergeContacts = (existing: EmergencyContact[], incoming: EmergencyContact[]): EmergencyContact[] => {
  const result = existing.map(contact => ({ ...contact }))
  const named = new Set(incoming.map(contact => norm(contact.name)))

  incoming.forEach((contact, slot) => {
    const at = result.findIndex(item => norm(item.name) === norm(contact.name))

    if (at >= 0) {
      Object.assign(result[at], Object.fromEntries(Object.entries(contact).filter(([key, value]) => key !== 'name' && value)))
    } else if (slot < result.length && !named.has(norm(result[slot].name))) result[slot] = { ...contact }
    else if (result.length < MAX_EMERGENCY_CONTACTS) result.push({ ...contact })
  })

  return result
}

export type DuplicateMode = 'skip' | 'update'

/** The planned operation for a valid row given whether it matched an existing record. */
export const plannedOperation = (matched: boolean, mode: DuplicateMode, type: ImportType): 'create' | 'update' | 'skip' => {
  if (!matched) return 'create'
  if (type === 'training_completions') return 'skip' // a completion is a fact; the same one twice is not an update

  return mode === 'update' ? 'update' : 'skip'
}

/** Only the fields the row actually gives are written on update; empty cells never clear a value. */
export const updatePatch = (existing: Record<string, unknown>, incoming: Record<string, unknown>, keepCase: readonly string[] = []) => {
  const patch: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue

    // "1002" in the file is the same number as "EMP-1002" on file: keep the number as written there.
    if (key === 'employee_number' && employeeNumberKey(String(value)) === employeeNumberKey(existing[key] == null ? null : String(existing[key]))) continue

    // The same text in other capitals is no change ("SMITH" never replaces "Smith").
    if (keepCase.includes(key) && norm(existing[key]) === norm(value)) continue
    if (JSON.stringify(existing[key] ?? null) !== JSON.stringify(value)) patch[key] = value
  }

  return patch
}

// ---------------------------------------------------------------------------
// Job state machine (mirror of forge_import_transition and friends)
// ---------------------------------------------------------------------------

export const IMPORT_STATUSES = [
  'uploaded',
  'validated',
  'awaiting_approval',
  'approved',
  'running',
  'completed',
  'completed_with_errors',
  'failed',
  'rolling_back',
  'rolled_back',
  'partially_rolled_back',
  'canceled',
  'quarantined'
] as const
export type ImportStatus = (typeof IMPORT_STATUSES)[number]

export const IMPORT_STATUS_LABELS: Record<ImportStatus, string> = {
  uploaded: 'Uploaded',
  validated: 'Ready to run',
  awaiting_approval: 'Waiting for approval',
  approved: 'Approved',
  running: 'Running',
  completed: 'Completed',
  completed_with_errors: 'Completed with errors',
  failed: 'Failed',
  rolling_back: 'Rolling back',
  rolled_back: 'Rolled back',
  partially_rolled_back: 'Partly rolled back',
  canceled: 'Canceled',
  quarantined: 'Quarantined'
}

/** Port slice 23c: the malware scan verdict kept on the job. 'overridden' is a 'failed' scan a manager released. */
export const SCAN_VERDICTS = ['clean', 'infected', 'suspicious', 'failed', 'overridden'] as const
export type ScanVerdictLabel = (typeof SCAN_VERDICTS)[number]

export const SCAN_VERDICT_LABELS: Record<ScanVerdictLabel, string> = {
  clean: 'Clean',
  infected: 'Infected',
  suspicious: 'Suspicious',
  failed: 'Waiting for a scan review',
  overridden: 'Released after review'
}

/** A job whose file may be mapped and run (the database refuses the rest). */
export const scanPassed = (verdict: string | null | undefined) => verdict === 'clean' || verdict === 'overridden'

export type ImportAction = 'validate' | 'submit' | 'approve' | 'reject' | 'start' | 'finish' | 'fail' | 'cancel' | 'rollback'

export const IMPORT_TRANSITIONS: Record<ImportAction, readonly ImportStatus[]> = {
  validate: ['uploaded', 'validated', 'awaiting_approval'],
  submit: ['validated'],
  approve: ['awaiting_approval'],
  reject: ['awaiting_approval'],
  start: ['validated', 'approved', 'running'],
  finish: ['running'],
  fail: ['running'],
  cancel: ['uploaded', 'validated', 'awaiting_approval', 'approved'],
  rollback: ['completed', 'completed_with_errors']
}

export type ImportJobLike = {
  status: ImportStatus
  needs_approval?: boolean
  created_by?: string | null
  completed_at?: string | null
  to_create?: number
  to_update?: number
}

export type ImportSettings = {
  approval_row_threshold: number
  rollback_days: number
  max_rows: number

  /** Given to people who have no email of their own when a personnel file is imported. Never used to match anyone. */
  default_personnel_email: string | null
}

export const DEFAULT_IMPORT_SETTINGS: ImportSettings = { approval_row_threshold: 100, rollback_days: 30, max_rows: 5000, default_personnel_email: null }

export const needsApproval = (toApply: number, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS) => toApply >= settings.approval_row_threshold

export const rollbackOpen = (job: Pick<ImportJobLike, 'status' | 'completed_at'>, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS, now = new Date()) => {
  if (!IMPORT_TRANSITIONS.rollback.includes(job.status) || !job.completed_at) return false

  return now.getTime() - Date.parse(job.completed_at) <= settings.rollback_days * 86400_000
}

/** Why an action can't be taken right now (null when it can), in the database's words. */
export const importActionProblem = (job: ImportJobLike, action: ImportAction, actorId: string | null, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS, now = new Date()): string | null => {
  if (!IMPORT_TRANSITIONS[action].includes(job.status)) return `This import is ${IMPORT_STATUS_LABELS[job.status].toLowerCase()}.`
  if (action === 'submit' && !job.needs_approval) return 'This import is small enough to run without approval.'
  if (action === 'approve' && actorId && job.created_by === actorId) return 'Someone other than the person who uploaded the file must approve it.'
  if (action === 'start' && job.status === 'validated' && job.needs_approval) return 'This import needs approval before it runs.'
  if (action === 'start' && job.status !== 'running' && (job.to_create ?? 0) + (job.to_update ?? 0) === 0) return 'There is nothing to import: every row has problems or is skipped.'
  if (action === 'rollback' && !rollbackOpen(job, settings, now)) return `This import finished more than ${settings.rollback_days} days ago; it can no longer be rolled back.`

  return null
}

export const importSettingsProblems = (settings: Partial<ImportSettings>) => {
  const problems: string[] = []

  const check = (value: unknown, min: number, max: number, label: string) => {
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) problems.push(`${label} must be a whole number from ${min} to ${max}.`)
  }

  check(settings.approval_row_threshold, 1, 100000, 'Approval threshold')
  check(settings.rollback_days, 0, 365, 'Rollback window')
  check(settings.max_rows, 1, 50000, 'Largest file')
  if (settings.default_personnel_email && (settings.default_personnel_email.length > 254 || !EMAIL.test(settings.default_personnel_email))) problems.push("Email for people without one isn't an email address.")

  return problems
}

/** A CSV template for a type: the field labels as headers. */
export const importTemplateHeaders = (type: ImportType) => fieldsFor(type).map(field => field.label)

/** "1 row", "3 rows". */
export const rowsLabel = (count: number) => `${count} ${count === 1 ? 'row' : 'rows'}`

// ---------------------------------------------------------------------------
// Adapter helpers (pure)
// ---------------------------------------------------------------------------

const PPE_WORDS: [RegExp, string][] = [
  [/scba|self.?contained/, 'scba'],
  [/respirat|mask|n95|papr/, 'respirator'],
  [/goggle/, 'goggles'],
  [/face.?shield|faceshield/, 'face_shield'],
  [/glass|spectacle/, 'safety_glasses'],
  [/(chemical|nitrile|neoprene|butyl|pvc|rubber|viton).*glove|glove.*(chemical|nitrile|neoprene|butyl|pvc|rubber|viton)/, 'chemical_gloves'],
  [/glove/, 'gloves'],
  [/apron/, 'apron'],
  [/coverall|tyvek|suit/, 'coveralls'],
  [/boot/, 'boots'],
  [/hearing|ear.?(plug|muff)/, 'hearing']
]

/** 1.0 free-text PPE ("Nitrile gloves", "Goggles") → the catalog's PPE keys; what isn't recognised is returned too. */
export const ppeKeys = (items: string[]) => {
  const keys: string[] = []
  const unknown: string[] = []

  for (const item of items) {
    const text = item.trim().toLowerCase()
    const match = PPE_WORDS.find(([pattern]) => pattern.test(text))

    if (!match) unknown.push(item)
    else if (!keys.includes(match[1])) keys.push(match[1])
  }

  return { keys, unknown }
}

/** The container units as the database spells them. */
export const containerUnit = (unit: string) => (unit === 'ml' ? 'mL' : unit === 'l' ? 'L' : unit)

/** A short name for a row, for the preview and results. */
export const importRowLabel = (type: ImportType, mapped: Record<string, unknown>, rowNumber: number) => {
  const text = (value: unknown) => (value === undefined || value === null ? '' : String(value).trim())
  let label = ''

  switch (type) {
    case 'personnel':
      label = [`${text(mapped.first_name)} ${text(mapped.last_name)}`.trim(), text(mapped.employee_number) || text(mapped.email)].filter(Boolean).join(' · ')
      break
    case 'training_completions':
      label = [text(mapped.employee_number) || text(mapped.email), text(mapped.course), text(mapped.completed_at)].filter(Boolean).join(' · ')
      break
    case 'chemicals':
      label = [text(mapped.product_name), text(mapped.manufacturer)].filter(Boolean).join(' · ')
      break
    case 'chemical_containers':
      label = [text(mapped.product_name), text(mapped.location), text(mapped.area)].filter(Boolean).join(' · ')
      break
    case 'warehouse_racks':
      label = [text(mapped.rack_number), text(mapped.label), text(mapped.location)].filter(Boolean).join(' · ')
      break
    case 'warehouse_docks':
      label = [text(mapped.door_number) && `Door ${text(mapped.door_number)}`, text(mapped.location)].filter(Boolean).join(' · ')
      break
    case 'supply_items':
      label = [text(mapped.item_number), text(mapped.name)].filter(Boolean).join(' · ')
      break
    case 'supply_stock':
      label = [text(mapped.item), text(mapped.size), text(mapped.supply_room), text(mapped.quantity) && `× ${text(mapped.quantity)}`].filter(Boolean).join(' · ')
      break
    case 'vehicles':
      label = [text(mapped.unit_number) && `Unit ${text(mapped.unit_number)}`, text(mapped.vin), [text(mapped.year), text(mapped.make), text(mapped.model)].filter(Boolean).join(' ')].filter(Boolean).join(' · ')
      break
    default:
      label = [text(mapped.name), text(mapped.code)].filter(Boolean).join(' · ')
  }

  return label || `Row ${rowNumber}`
}

export const ROW_STATUS_LABELS: Record<string, string> = {
  staged: 'Ready',
  invalid: 'Has problems',
  pending: 'Waiting',
  created: 'Created',
  updated: 'Updated',
  skipped: 'Skipped',
  failed: 'Failed',
  rolled_back: 'Rolled back',
  rollback_refused: 'Kept'
}

export const OPERATION_LABELS: Record<string, string> = { create: 'Create', update: 'Update', skip: 'Skip' }

/** Two values the same for rollback purposes (dates, numbers and arrays as the database returns them). */
export const sameValue = (a: unknown, b: unknown) => {
  const norm = (value: unknown): string => {
    if (value === undefined || value === null || value === '') return 'null'
    if (Array.isArray(value)) return JSON.stringify(value.map(item => String(item)))
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (typeof value === 'object') return JSON.stringify(value)
    const textValue = String(value)

    if (/^-?\d+(\.\d+)?$/.test(textValue)) return String(Number(textValue))

    return textValue
  }

  return norm(a) === norm(b)
}

/** The fields of a record that changed since an import wrote it (rollback refuses to overwrite them). */
export const changedSince = (current: Record<string, unknown>, after: Record<string, unknown>, keys: string[]) => keys.filter(key => !sameValue(current[key], after[key]))

// ---------------------------------------------------------------------------
// Warehouse racks and dock doors (port slice 24c)
// ---------------------------------------------------------------------------

/** The rack fields an import writes (forge_warehouse_rack_save's p_data), less the location and zone. */
export const RACK_IMPORT_KEYS = [
  'label',
  'rack_type',
  'manufacturer',
  'bays',
  'levels',
  'beam_capacity_lb',
  'bay_capacity_lb',
  'top_of_storage_in',
  'flue_space_in',
  'load_plaque_posted',
  'anchored',
  'column_protection',
  'end_of_aisle_guards',
  'installed_on',
  'last_internal_on',
  'last_expert_on',
  'notes'
] as const

/**
 * The rack fields an update may change. The last inspection dates only move forward (forge_warehouse_rack_save keeps
 * the later date), so a rollback could not put them back: an existing rack's dates move on when it is inspected.
 */
export const RACK_UPDATE_KEYS: string[] = ['location_id', 'zone_id', ...RACK_IMPORT_KEYS.filter(key => key !== 'last_internal_on' && key !== 'last_expert_on')]

export const DOCK_IMPORT_KEYS = ['door_number', 'leveler_type', 'plate_capacity_lb', 'restraint', 'has_lights', 'has_signal_light', 'status', 'notes'] as const

export const DOCK_UPDATE_KEYS: string[] = ['location_id', 'zone_id', ...DOCK_IMPORT_KEYS]

const RACK_LIMITS: [string, string, number, number, boolean][] = [
  ['bays', 'Bays', 1, 1000, true],
  ['levels', 'Levels', 1, 50, true],
  ['beam_capacity_lb', 'Beam capacity', 1, 100000, false],
  ['bay_capacity_lb', 'Bay capacity', 1, 500000, false],
  ['top_of_storage_in', 'Top of storage', 1, 1800, false],
  ['flue_space_in', 'Flue space', 0, 48, false]
]

/** A rack or dock row's own problems (the database's ranges and rules), before it is matched with an existing record. */
export const warehouseRowProblems = (type: 'warehouse_racks' | 'warehouse_docks', mapped: Record<string, unknown>) => {
  const problems: string[] = []
  const num = (key: string) => (typeof mapped[key] === 'number' ? (mapped[key] as number) : null)

  if (type === 'warehouse_racks') {
    for (const [key, label, min, max, whole] of RACK_LIMITS) {
      const value = num(key)

      if (value === null) continue
      if (whole && !Number.isInteger(value)) problems.push(`${label} must be a whole number.`)
      else if (value < min || value > max) problems.push(`${label} must be from ${min} to ${max.toLocaleString('en-US')}.`)
    }
  } else {
    const capacity = num('plate_capacity_lb')

    if (capacity !== null && (capacity <= 0 || capacity > 200000)) problems.push('Plate capacity must be from 1 to 200,000 lb.')
  }

  return problems
}

/**
 * The problems of a rack or dock row once its existing record is known. An update writes only the cells the row gives,
 * so the record as it will be is the existing one with the row on top. today is the company's calendar day.
 */
export const warehouseRecordProblems = (type: 'warehouse_racks' | 'warehouse_docks', mapped: Record<string, unknown>, existing: Record<string, unknown> | null, today: string) => {
  const problems: string[] = []
  const value = (key: string) => (mapped[key] !== undefined && mapped[key] !== null && mapped[key] !== '' ? mapped[key] : (existing?.[key] ?? null))

  if (type === 'warehouse_racks') {
    const beam = value('beam_capacity_lb')
    const bay = value('bay_capacity_lb')

    if (beam !== null && bay !== null && Number(bay) < Number(beam)) problems.push("The bay capacity can't be less than one beam level's capacity.")

    if (!existing) {
      for (const [key, label] of [
        ['last_internal_on', 'Last internal'],
        ['last_expert_on', 'Last expert']
      ]) {
        if (mapped[key] && String(mapped[key]) > today) problems.push(`${label} can't be in the future.`)
      }
    }
  } else if ((value('leveler_type') ?? 'hydraulic') !== 'none' && value('plate_capacity_lb') === null) {
    problems.push("Give the leveler or dock plate's rated capacity (it is on its label), or the leveler type none.")
  }

  return problems
}

// ---------------------------------------------------------------------------
// Safety supplies (port slice 28d)
// ---------------------------------------------------------------------------

/** The item fields forge_supply_item_save takes (it writes them all, so an update sends the whole item). */
export const SUPPLY_ITEM_SAVE_KEYS = [
  'item_number',
  'name',
  'description',
  'category_id',
  'inventory_type',
  'lot_tracking',
  'expiration_tracking',
  'serial_tracking',
  'assign_to_employee',
  'unit_of_measure',
  'package_quantity',
  'sku',
  'barcode',
  'upc',
  'manufacturer',
  'model',
  'ppe_category',
  'standards',
  'min_quantity',
  'max_quantity',
  'reorder_point',
  'reorder_quantity',
  'lead_time_days',
  'standard_cost',
  'replace_after_days',
  'inspection_interval_days',
  'required_course_ids',
  'allow_requests',
  'max_per_request',
  'primary_supply_location_id',
  'notes'
] as const

/** The item fields a file may change on an existing item (tracking follows the type; numbers stay). */
export const SUPPLY_ITEM_UPDATE_KEYS: string[] = SUPPLY_ITEM_SAVE_KEYS.filter(key => !['item_number', 'required_course_ids', 'primary_supply_location_id'].includes(key))

const WHOLE_SUPPLY_KEYS: [string, string][] = [
  ['lead_time_days', 'Lead time'],
  ['replace_after_days', 'Replace after'],
  ['inspection_interval_days', 'Inspect every']
]

/** A supply row's own problems (the database's ranges and rules), before references are looked up. */
export const supplyRowProblems = (type: 'supply_items' | 'supply_stock', mapped: Record<string, unknown>) => {
  const problems: string[] = []
  const num = (key: string) => (typeof mapped[key] === 'number' ? (mapped[key] as number) : null)

  if (type === 'supply_items') {
    for (const key of ['package_quantity', 'min_quantity', 'max_quantity', 'reorder_point', 'reorder_quantity', 'standard_cost', 'max_per_request']) {
      const value = num(key)

      if (value !== null && value < 0) problems.push(`${key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} can't be negative.`)
    }

    for (const [key, label] of WHOLE_SUPPLY_KEYS) {
      const value = num(key)

      if (value !== null && (!Number.isInteger(value) || value < (key === 'lead_time_days' ? 0 : 1))) problems.push(`${label} must be a whole number of days${key === 'lead_time_days' ? '' : ' over zero'}.`)
    }

    if ((num('package_quantity') ?? 1) === 0) problems.push('Pack size must be more than 0.')
    if ((num('max_per_request') ?? 1) === 0) problems.push('Most per request must be more than 0.')
    const min = num('min_quantity')
    const max = num('max_quantity')

    if (min !== null && max !== null && max < min) problems.push("The maximum can't be less than the minimum.")
    if (mapped.expiration_tracking === true && mapped.inventory_type && mapped.inventory_type !== 'lot_controlled') problems.push('Expiry is kept per lot: make the tracking lot_controlled.')
  } else {
    const quantity = num('quantity')

    if (quantity !== null && quantity <= 0) problems.push('Quantity must be more than 0.')
    if ((num('unit_cost') ?? 0) < 0) problems.push("Unit cost can't be negative.")
    if (mapped.expires_on && mapped.received_on && String(mapped.expires_on) < String(mapped.received_on)) problems.push('Expires on is before Received on.')
  }

  return problems
}

/** Tracking flags for an item type, as forge_supply_item_save sets them by default. */
export const supplyTracking = (inventoryType: string) => ({
  serial_tracking: inventoryType === 'serialized',
  lot_tracking: inventoryType === 'lot_controlled',
  assign_to_employee: inventoryType === 'employee_assigned'
})
