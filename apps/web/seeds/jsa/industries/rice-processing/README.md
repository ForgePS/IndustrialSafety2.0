# Rice Storage and Processing JSA package (`forge.rice-processing`)

**Status: transcribed and validated.** 70 templates (JSA-001 to JSA-070), 283 job steps, six categories. Each environment
still needs the import below.

Source: `Forge_Rice_JSA_Manual.docx` (FIS-RICE-JSA-MAN-001, Rev 00, 17 December 2026) and
`Forge_Rice_JSA_Master_Register.xlsx`. The two agree on every step, hazard, control and score. They are not in the repository.

`Forge_Rice_JSA_Seed_Package.json` (`forge-industrial-safety.rice-processing.jsa` 1.0.0) is the same source as one file. It is
here as the reference the templates are tested against, word for word and score for score. **Do not import it:** it has no
control types or PPE and permit types, which the module needs, and the templates here already carry its text. Its 283
controls are the 654 here before splitting, and its NFPA 660 references are cut short at "(2025".

## How the source was mapped

- **Verbatim:** steps, hazards, risk ratings, authorized personnel, emergency procedures and stop-work criteria.
- **Titles:** the manifest's title case. "If equipped" on JSA-068 is in its description.
- **Controls:** the source has one control paragraph per step, split here at its semicolons into 654 controls. All are
  mandatory and need verification, as the manual requires.
- **Control types: assigned, not in the source.** Administrative unless the wording names a physical safeguard
  (engineering), PPE, or removing the exposure (elimination). Lockout and isolation are administrative. Needs review.
- **PPE and permits:** split into the module's types. Wording such as "if", "as applicable" or "for jams" makes an item
  conditional. Each permit keeps the manual's full permit line. Permits with no type of their own, such as traffic
  control, are "Other site permit".
- **Training:** the authorized personnel / training line plus the manual's general training paragraph.
- **References:** a repeated 29 CFR 1910.132 in JSA-063 to JSA-068 is listed once. None is marked verified.
- **Left empty:** hazard category and consequence, which the source does not give.

## Validate and import

1. Validate:
   `node --experimental-strip-types apps/web/scripts/jsa/import-template-package.mjs --package=apps/web/seeds/jsa/industries/rice-processing`
2. Import (platform, global templates): the same command with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set, plus `--apply`.
3. `node --experimental-strip-types --test apps/web/tests/jsa-management-rules.test.cjs`

Imported templates are stored as Draft, Not Validated, Revision 00 and not authorized for field use. Re-running the
import is safe: unchanged templates are skipped and changed content becomes a new revision. A tenant copy of a
template is an independent JSA and is never changed by an import.

Regulatory references in templates are records to verify, not compliance determinations. 29 CFR 1910.272
applicability differs between grain elevators and rice mills and must be confirmed per facility.
