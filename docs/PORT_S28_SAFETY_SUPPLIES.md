# Port slice 28: Safety Supplies

1.0's Safety Supplies program (`industrial_supply_*`, `/safety-supplies`) tracked PPE and safety supplies: a catalog, supply rooms and their stock, lots and serial numbers, issues to employees, PPE assignments, requests, purchasing, counts, kits and inspections. It is coming to 2.0 in four parts. **This is part 28a**: the catalog, supply rooms, stock, receiving, issuing with training checks and signatures, returns, transfers, adjustments, PPE assignments and the movement record.

Menu: **Equipment & Operations** → Safety Supplies (`/supplies`).

## What changed from 1.0

- **Stock can't be counted twice.** In 1.0, two people issuing from the same stock at the same moment could both succeed. Each change now locks the stock row and checks the new on-hand and available amounts together, so stock never goes below zero unless the company setting allows it.
- **Every change is a movement.** Receiving, issuing, returns, transfers, adjustments and PPE returns each write a movement row: what, how many, where from and to, the lot or unit, the cost, who did it and why. Movements and issues can't be edited or deleted.
- **First-expiring lot first.** An issue takes stock from the lot that expires first, unless a lot is chosen. Expired and quarantined lots are never issued.
- **Training is checked before issuing.** An item can need training courses. Issuing it to someone without current completions is refused, unless the settings allow an override and the person issuing has `supplies.manage` at that location. The override reason is kept on the issue.
- **Returned PPE is scrapped unless it is fit.** PPE returned in good or fair condition can go back to stock. PPE returned damaged or unsafe is scrapped, and a serialized unit goes out of service. Lost PPE is recorded as lost.
- **Rights per location.** 1.0 gave anyone with supply access every supply room. 2.0 checks each right (view, issue, stock, manage) against the location of the supply room.

## Catalog

- **Items** have a number (made for you if left blank), a category, a unit, a package quantity, identification (manufacturer, model, SKU, barcode, UPC, PPE type, standards), stocking levels (minimum, maximum, reorder point, order quantity, lead time, standard cost), a usual supply room and notes.
- **Kind of item** sets the tracking: consumable, reusable, serialized (each unit gets an FAS- asset number), lot-controlled (stock is kept per lot, optionally with expiry dates) or assigned to the person it is issued to. Serial and lot tracking can't both be on, and expiry needs lot tracking. Tracking can't change once the item has stock movements.
- **Sizes (variants)** keep their own stock.
- **Safety:** how long until assigned PPE should be replaced, how often serialized units are inspected, and the training courses needed before the item is issued.
- **Employee requests:** whether employees may request the item and how many at once. The request screens come in 28b.
- **Categories:** 1.0's 11 standard categories (personal protective equipment, respiratory protection, fall protection, first aid, emergency response, lockout/tagout, confined space, welding and hot work, traffic and work zone, general safety, other), plus any the company adds.

## Supply rooms and stock

- A **supply room** is a room, warehouse, cabinet, vehicle or job box at a company location. Rooms can sit inside other rooms and have a custodian.
- Each room can set its own minimum, maximum and reorder point for an item.
- **Stock** shows on hand, reserved and available per item, size and room. The overview shows stock value, items at or under their reorder point (with a suggested order quantity), lots expired or expiring within the warning window, assigned PPE due for replacement, units out of service and the latest movements.

## Workflows

| Workflow | What it does |
|---|---|
| Receive | Adds stock to a room, with unit cost (keeps a weighted average cost), a lot number and expiry date for lot-controlled items, or a serial number for each unit of a serialized item |
| Issue | Gives items to a person in personnel or to a named contractor or visitor, from one room: sizes, quantities, lots (first to expire by default) and units, training checks, assignment to the person, and a signature (required unless the settings turn it off). The receipt is printable. |
| Return | Unused stock back to a room |
| Return PPE | An assignment comes back in good, fair, damaged or unsafe condition, or is lost |
| Transfer | Stock moved between rooms. Lots keep their numbers and expiry dates. |
| Adjust | A count or correction, with a reason |
| Quarantine | Takes a lot out of use, or puts it back |
| Unit status | Puts a serialized unit out of service, marks it lost or retires it |

## Settings

Allow negative stock (off by default), require a signature on issues (on), allow training overrides (off), and the expiry warning window (30 days).

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `supplies.view` | See the catalog, rooms, stock, issues, assignments and movements | Supervisor, location administrator, company administrator, owner, read-only |
| `supplies.issue` | Issue supplies and take returns | Supervisor, location administrator, company administrator, owner |
| `supplies.stock` | Receive, transfer, adjust, quarantine lots and change unit status | Location administrator, company administrator, owner |
| `supplies.manage` | Edit supply rooms and their levels, and override training checks. At company-wide scope, also the catalog, categories and settings. | Location administrator, company administrator, owner |

Supervisors and location administrators are granted these rights at location scope. Company administrators and owners have them organization-wide. Employees have none. The feature key is `safety_supplies`.

## Files

- **Database:** `20261213100000_s28_safety_supplies.sql`, which creates:
  - Tables: settings, counters, categories, supply rooms, items, variants, stock, lots, serial units, issues, transfers, assignments, movements and activity.
  - 31 `forge_supply_*` functions.
  - Guards: changes only through the workflow, issues and movements kept as recorded, and records stay within one company.
  - RLS on every table, plus permissions, grants and the menu entry.
- **Rules:** `src/lib/forgeSupplyRules.ts`, covering tracking, stock state, suggested order, expiry, first-expiring-lot order, the issue cart and PPE return disposition.
- **Server:** `src/lib/forgeSupplyAccess.ts` (rights per location, loaders) and `src/lib/forgeSupplyServer.ts` (page session).
- **Pages and components:** `src/app/(back)/supplies/` (overview, items, rooms, receive, issue, issues, transfer, adjust, return, assignments, movements, settings) and `src/components/supplies/`.

## Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s28-supplies-rules.test.cjs` (12 tests).
- **Database:** `node tests/port-s28-supplies-db.cjs` (12 groups). Covers:
  - Settings, the catalog and tracking rules.
  - Receiving lots and units, and issuing first-expiring-lot first while skipping expired and quarantined lots.
  - Stock that can't go below zero, and two issues at once.
  - Training checks and overrides, PPE returns and transfers with lots.
  - Adjustments, the guards, other companies refused, and permissions, grants and the menu.
- **Browser:** `tests/port-s28-supplies.spec.cjs` (6 tests). Covers:
  - A supply room, plus a lot-controlled and a serialized item.
  - Receiving two lots and two units.
  - An issue refused for missing training, then made with an override and a signature, with the lots and unit checked in the database.
  - The harness returned damaged and scrapped.
  - A counted adjustment in the movements.
  - An employee refused access.

## Remaining

- **28b:** employee requests and QR request stations (approve, pick and issue).
- **28c:** vendors, purchase requests and orders with receipts, cycle counts, kits, inspections of serialized units, and recalls.
- **28d:**
  - Reports in Reporting, and the monthly department usage email.
  - Reminders for low stock, expiring lots, PPE replacement and inspections.
  - Catalog and stock imports through the Import Center.
  - Copying 1.0's supply data.
  - A supplies card on the personnel profile.
