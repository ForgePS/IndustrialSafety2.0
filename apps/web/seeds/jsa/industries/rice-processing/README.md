# Rice Storage and Processing JSA package (`forge.rice-processing`)

**Status: BLOCKED — awaiting source documents.**

The package is defined by `manifest.json`: 70 templates (JSA-001 … JSA-070) in six categories, 283 authored job
steps in total. The authored content must come from:

| File | Provides |
| --- | --- |
| `Forge_Rice_JSA_Manual.docx` | Steps, hazards, controls, PPE, permits, emergency procedures, stop-work criteria, site-validation requirements and regulatory references for every template |
| `Forge_Rice_JSA_Master_Register.xlsx` | Template identifiers, step counts and initial / residual risk ratings |

Neither file was in the repository or supplied with the sprint request. `templates/` is therefore empty. No template
content has been invented: the importer refuses title-only templates and generic boilerplate, and refuses a package
that does not hold all 70 templates with exactly 283 steps.

## Completing the import

1. Convert each template from the manual into `templates/JSA-0NN.json` (format: `TemplateDocument` in
   `src/lib/forgeJsaTemplateRules.ts`). `registerRowsToSteps` converts register rows into steps, hazards and controls.
   Its default column layout (`DEFAULT_REGISTER_COLUMNS`) is an assumption and must be checked against the real
   register. Header sections (PPE, permits, emergency, stop-work, references) come from the manual.
2. Validate:
   `node --experimental-strip-types apps/web/scripts/jsa/import-template-package.mjs --package=apps/web/seeds/jsa/industries/rice-processing`
3. Import (platform, global templates):
   `SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node --experimental-strip-types apps/web/scripts/jsa/import-template-package.mjs --package=apps/web/seeds/jsa/industries/rice-processing --apply`
4. `node --experimental-strip-types --test apps/web/tests/jsa-management-rules.test.cjs`: the three rice content
   acceptance tests stop skipping and must pass.

Imported templates are stored as Draft, Not Validated, Revision 00 and not authorized for field use. Re-running the
import is safe: unchanged templates are skipped and changed content becomes a new revision. A tenant copy of a
template is an independent JSA and is never changed by an import.

Regulatory references in templates are records to verify, not compliance determinations. 29 CFR 1910.272
applicability differs between grain elevators and rice mills and must be confirmed per facility.
