// Every local file the tools image's scripts load must be in the image: copied by scripts/aurora/Dockerfile and
// let through by its .dockerignore. The other tests run the scripts from the repo, where every file is present, so a
// file missing from the image only shows when the task starts (evidence-store.cjs did, on 2026-12-15).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '../..')
const ENTRY_POINTS = ['scripts/aurora/migrate-aurora.cjs', 'scripts/legacy-migration/migrate-tenant.cjs']

// Relative requires, and relative imports in the .ts files they load (`import ... from './x.ts'`, `import './x.ts'`).
// Type-only imports are erased when the .ts file runs, so they need no file; forgeMedicalRefusalRules.ts, which
// forge1xMap.ts imports, was missing from the image on 2026-12-16 because only requires were followed.
const LOCAL_LOAD = /(?:require\(\s*|^\s*import\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?)['"](\.{1,2}\/[^'"]+)['"]/gm

/** The repo files an entry point loads with relative requires or imports, itself included, as repo-relative paths. */
const localFiles = entry => {
  const seen = new Set()

  const visit = file => {
    if (seen.has(file)) return
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')

    for (const [, request] of source.matchAll(LOCAL_LOAD)) {
      const base = path.resolve(path.dirname(file), request)
      const resolved = [base, `${base}.cjs`, `${base}.js`, `${base}.ts`].find(
        candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      )

      assert.ok(resolved, `${path.relative(root, file)} requires ${request}, which does not exist`)
      visit(resolved)
    }
  }

  visit(path.join(root, entry))

  return [...seen].map(file => path.relative(root, file).split(path.sep).join('/'))
}

/** Paths the Dockerfile's COPY lines bring in (files, or directories that hold them). */
const copiedPaths = () =>
  fs
    .readFileSync(path.join(__dirname, 'Dockerfile'), 'utf8')
    .split('\n')
    .filter(line => /^COPY\s/.test(line) && !line.includes('--from'))
    .flatMap(line => line.trim().split(/\s+/).slice(1, -1))

/** Paths the .dockerignore lets through (it ignores everything, then re-includes with "!"). */
const allowedPaths = () =>
  fs
    .readFileSync(path.join(__dirname, 'Dockerfile.dockerignore'), 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('!'))
    .map(line => line.slice(1))

// An entry is a file, a directory that holds it, or a pattern whose `*` matches within one path segment (the
// Dockerfile copies apps/web/src/lib/forge*Rules.ts, so a new rules file is in the image without a Dockerfile change).
const matches = (entry, file) =>
  entry.includes('*')
    ? new RegExp(`^${entry.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(file)
    : file === entry || file.startsWith(`${entry.replace(/\/$/, '')}/`)

const covers = (paths, file) => paths.some(entry => matches(entry, file))

for (const entry of ENTRY_POINTS) {
  test(`the tools image holds every file ${entry} loads`, () => {
    const copied = copiedPaths()
    const allowed = allowedPaths()

    for (const file of localFiles(entry)) {
      assert.ok(covers(copied, file), `scripts/aurora/Dockerfile does not COPY ${file}`)
      assert.ok(covers(allowed, file), `scripts/aurora/Dockerfile.dockerignore does not let ${file} through`)
    }
  })
}
