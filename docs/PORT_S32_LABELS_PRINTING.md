# Port slice 32: Labels & Printing

1.0's print service (`legacy/forge-platform`: `industrial_label_templates*`, `industrial_printer*`, `industrial_print_*`, `industrial_bridge_pairing_codes`, `/modules/print-manager`, and the Windows `forge-printer-bridge`) designs labels, renders them and sends them to label printers. Companies print asset, LOTO, supply, inspection, training, DOT, sanitation, OSHA and emergency labels from those modules.

It comes to 2.0 in five parts:

- **32a (this part):** media profiles, label templates with draft and published versions, a designer with a live preview, ZPL export, and printing a label from the browser at its real size.
- **32b:** printers, printer bridges and print jobs. The bridge pairs with a code. 2.0 serves the same bridge protocol as 1.0 (`/api/v1/printer-bridge/v1/...`), so the existing Windows bridge works against 2.0 once it is paired again. The protocol covers pair, heartbeat, printers, jobs, job status and connect info. Also in 32b: PNG rendering for the bridge, the print queue and history (cancel, retry and reprint with a reason), and printer health and test prints.
- **32c:** the print dialog in the modules that print labels, with each module's label fields, plus print batches.
- **32d:** printer groups and routing rules (with failover), print supplies (ribbons and label stock), print analytics, direct Bluetooth printing to Brady printers from the browser, and HTML label templates.
- **32e:** the 1.0 copy of templates, media profiles, printers and print history. Bridges pair again: 1.0 kept only hashes of their tokens.

Menu: **System Tools** → Labels & Printing (`/printing`).

## Permissions

| Permission | 1.0 | Allows |
| --- | --- | --- |
| `printing.view` | `industrial.printer.view`, `view_logs` | See templates, media, printers, bridges and print jobs. |
| `printing.print` | `print`, `quick_print`, `reprint`, `cancel` | Print labels, and reprint or cancel their own jobs. |
| `printing.templates` | `manage_templates`, `manage_media` | Write label templates and media profiles. |
| `printing.manage` (32b) | `manage`, `manage_defaults`, `manage_bridge`, `pair_bluetooth`, `run_diagnostics` | Printers, bridges, pairing, routing and supplies, and any job. |

Templates and media profiles are company-wide. Printers and bridges (32b) belong to a location, and `printing.manage` is scoped by location.

## 32a: templates, media and the renderer

### Media profiles

Media profiles are label stock: manufacturer, printer model, part number, size, continuous or die-cut, printable area and orientation. A company starts with 1.0's four Brady i4311 profiles: Asset Label 4×4, 4×2 and 2×1, and Supply Label 3×2.

### Label templates

- **Fields.** A template has a code (unique in the company), a name, a category, a description and an on/off switch.
- **Versions.** Each version holds the size, DPI (300 for the Brady i4311), the layout and the template's fields. A template has at most one draft and one published version.
  - Publishing the draft archives the version that was published before.
  - A published or archived version never changes.
  - A new draft starts as a copy of the latest version.
- **Layouts.** There are two:
  - **Elements:** text, field text, QR code, Code 128 barcode, rectangle and line, placed in inches.
  - **Standard:** brand, title, subtitle, lines, QR code, caption and footer lines. Text shrinks and lines drop until everything fits, as in 1.0.

  Content can hold `{{field}}` placeholders, filled from the template's fields or from the record being printed.
- **ZPL.** Export writes ZPL II for Zebra printers, as 1.0 did.

### Rendering

- Labels render to SVG on the server at the label's DPI, in plain TypeScript.
- QR codes and barcodes are drawn as shapes, not embedded images, so the preview is sharp at any zoom. The SVG prints at the label's exact size in inches.
- **Browser printing.** It prints one label per page, at the label's size. 32a prints a template with values typed in. 32c prints from records.

### What changed from 1.0

- **HTML layouts come later.** 1.0 also had HTML templates, which it rendered with a headless browser. They come in 32d with the other rendering that needs a browser. Until then, a copied HTML template keeps its layout and shows that it can't print yet.
- **Rules in the database.** Publishing and archiving are checked by the database, not only by the server code that calls it.
- **Tested barcodes.** Code 128 switches between code sets B and C, and its check digit is tested against known encodings.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270120100000_s32a_label_templates.sql`. It adds the tables, the version rules, `forge_label_new_draft`, `forge_label_publish`, `forge_label_media_defaults`, the permissions and the menu entry.
- Renderer (pure): `apps/web/src/lib/forgeLabelRender.ts`. Input checks: `forgeLabelRules.ts`. Data: `forgeLabels.ts`.
- Pages: `apps/web/src/app/(back)/printing`. That covers the template list, new template, template, designer (`/design`), print (`/print`), the ZPL download (`/zpl`), and media. Components are in `apps/web/src/components/printing`.

### Tests

- `node --experimental-strip-types --test apps/web/tests/port-s32-labels-rules.test.cjs`: placeholders, Code 128, wrapping, both layouts, ZPL and input checks.
- `node apps/web/tests/port-s32-labels-db.cjs`: template codes, the version rules, media defaults, closed tables and functions, permissions and the menu.
- `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-labels.spec.cjs --reporter=line --workers=1` (from `apps/web`): designing, publishing, ZPL, printing, the next draft, media, and access.
