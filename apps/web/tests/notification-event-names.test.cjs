/**
 * Every notice a module writes to public.forge_notification_events must have a source_module and an event_type the
 * table's checks accept (small letters and underscores). A name with a dot is refused, the notice code only logs it, and
 * nobody is told: that is how every Sanitation notice was lost.
 *
 * Uses the TypeScript compiler to follow each insert's source_module and event_type back to the names it can hold,
 * through parameters, properties, conditions and templates. A name it can't follow fails too, so a new notice can't
 * slip past. Names in SQL functions are read from the migrations. No database needed.
 *
 * Run: node --experimental-strip-types --test apps/web/tests/notification-event-names.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const WEB = path.join(__dirname, '..')
const SRC = path.join(WEB, 'src')
const MIGRATIONS = path.join(WEB, 'supabase/migrations')
const TABLE = 'forge_notification_events'
const COLUMNS = ['source_module', 'event_type']

const sourceFiles = dir =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)

    if (entry.isDirectory()) return sourceFiles(full)

    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : []
  })

const migrations = fs
  .readdirSync(MIGRATIONS)
  .filter(name => name.endsWith('.sql'))
  .sort()
  .map(name => ({ name, sql: fs.readFileSync(path.join(MIGRATIONS, name), 'utf8') }))

const SOURCES = new Map(sourceFiles(SRC).map(file => [file, fs.readFileSync(file, 'utf8')]))

/** The checks as the migrations define them. */
const CHECKS = Object.fromEntries(
  COLUMNS.map(column => {
    const found = migrations.flatMap(({ sql }) => [...sql.matchAll(new RegExp(`${column} text not null check \\(${column} ~ '([^']+)'\\)`, 'g'))])

    return [column, found.length === 1 ? new RegExp(found[0][1]) : null]
  })
)

// ---------------------------------------------------------------------------------------------------------------------
// TypeScript
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Every name each insert can write: [{ column, name, at }], and the ones that can't be followed: [{ column, why, at }].
 * `files` maps a path to its text; anything else is read from disk.
 */
const parsedOnce = new Map()

const namesWritten = files => {
  const options = {
    allowJs: false,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    lib: ['lib.esnext.d.ts'],
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: []
  }

  const texts = new Map(Object.entries(files).map(([file, text]) => [path.resolve(file), text]))
  const host = ts.createCompilerHost(options)
  const own = file => texts.get(path.resolve(file))
  const { readFile, fileExists, getSourceFile } = host

  host.readFile = file => own(file) ?? readFile(file)
  host.fileExists = file => own(file) !== undefined || fileExists(file)
  host.getSourceFile = (file, target, ...rest) => {
    if (own(file) !== undefined) return ts.createSourceFile(file, own(file), target, true)
    if (!parsedOnce.has(file)) parsedOnce.set(file, getSourceFile(file, target, ...rest))

    return parsedOnce.get(file)
  }

  // Only the app's own code matters here: packages stay unresolved. Looking files up in the list, not on disk, saves seconds.
  host.resolveModuleNameLiterals = (literals, from) =>
    literals.map(({ text }) => {
      const base = text.startsWith('@/') ? path.join(SRC, text.slice(2)) : text.startsWith('.') ? path.resolve(path.dirname(from), text) : null
      const file = base && ['', '.ts', '.tsx', `${path.sep}index.ts`, `${path.sep}index.tsx`].map(end => base + end).find(name => /\.tsx?$/.test(name) && SOURCES.has(name))

      return { resolvedModule: file ? { resolvedFileName: file, extension: path.extname(file), isExternalLibraryImport: false } : undefined }
    })

  const program = ts.createProgram([...texts.keys()], options, host)
  const checker = program.getTypeChecker()
  const parsed = program.getSourceFiles().filter(file => own(file.fileName) !== undefined)
  const at = node => {
    const file = node.getSourceFile()

    return `${path.relative(WEB, file.fileName).replace(/\\/g, '/')}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  }

  const nodes = { calls: [], properties: [], spreads: [] }
  const visit = node => {
    if (ts.isCallExpression(node)) nodes.calls.push(node)
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) nodes.properties.push(node)
    if (ts.isSpreadAssignment(node)) nodes.spreads.push(node)
    ts.forEachChild(node, visit)
  }

  parsed.forEach(visit)

  const original = symbol => (symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)
  const follow = why => ({ names: [], lost: [why] })
  const join = parts => ({ names: parts.flatMap(part => part.names), lost: parts.flatMap(part => part.lost) })
  const named = values => ({ names: values, lost: [] })
  const pairs = (left, right) => ({ names: left.names.flatMap(a => right.names.map(b => ({ name: a.name + b.name, at: b.at }))), lost: [...left.lost, ...right.lost] })

  /** The strings a type allows, or null when it is a plain string (or anything else). */
  const literals = type => {
    const members = (type.isUnion() ? type.types : [type]).filter(member => !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)))

    return members.length && members.every(member => member.isStringLiteral()) ? members.map(member => member.value) : null
  }

  const active = new Set()
  const once = (key, work) => {
    if (active.has(key)) return named([])
    active.add(key)

    try {
      return work()
    } finally {
      active.delete(key)
    }
  }

  /** What callers pass for a parameter of a function. */
  const fromCallers = (parameter) => {
    const fn = parameter.parent
    const index = fn.parameters.indexOf(parameter)
    const name = (fn.name || fn.parent.name)?.getText()

    // By name first: resolving every call in the app takes half a minute.
    const calls = nodes.calls.filter(({ expression }) => name && (ts.isPropertyAccessExpression(expression) ? expression.name : expression).getText() === name).filter(call => checker.getResolvedSignature(call)?.declaration === fn)

    if (!calls.length) return follow(`nothing calls ${at(fn)}`)

    return join(calls.map(call => (call.arguments[index] ? names(call.arguments[index]) : parameter.initializer ? names(parameter.initializer) : named([]))))
  }

  const fromDeclaration = (declaration) =>
    once(declaration, () => {
      if (ts.isPropertyAssignment(declaration)) return names(declaration.initializer)
      if (ts.isShorthandPropertyAssignment(declaration)) return names(declaration.name, checker.getShorthandAssignmentValueSymbol(declaration))
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return names(declaration.initializer)
      if (ts.isParameter(declaration)) return fromCallers(declaration)

      if (ts.isBindingElement(declaration)) {
        const property = checker.getTypeAtLocation(declaration.parent).getProperty((declaration.propertyName || declaration.name).getText())

        return property ? fromSymbol(property) : follow(`${at(declaration)} takes apart an unknown object`)
      }

      // A property of a declared type: every object written as that type.
      if (ts.isPropertySignature(declaration)) {
        const key = declaration.name.getText()

        const written = nodes.properties.filter(property => {
          if (property.name.getText() !== key || !ts.isObjectLiteralExpression(property.parent)) return false
          const target = checker.getContextualType(property.parent)
          const known = (target ? (target.isUnion() ? target.types : [target]) : []).flatMap(member => member.getProperty(key)?.declarations || []).filter(item => item !== property)

          if (known.length) return known.includes(declaration)
          const type = checker.getTypeAtLocation(property.parent)

          // Built before it is given a type (inside a .map(), or as a const): any object that would fit it.
          return !(type.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(type, checker.getTypeAtLocation(declaration.parent))
        })

        // Or copied in from another object: { recipients, ...notice }.
        const copied = nodes.spreads
          .filter(({ parent }) => (checker.getContextualType(parent)?.getProperty(key)?.declarations || []).includes(declaration) && !parent.properties.some(item => item.name?.getText() === key))
          .map(({ expression }) => checker.getTypeAtLocation(expression).getProperty(key))
          .filter(Boolean)

        if (copied.length) return join([...written.map(property => fromDeclaration(property)), ...copied.map(fromSymbol)])

        return written.length ? join(written.map(property => fromDeclaration(property))) : follow(`nothing sets ${key} of ${at(declaration)}`)
      }

      return follow(`${at(declaration)} (${ts.SyntaxKind[declaration.kind]})`)
    })

  const fromSymbol = (symbol) => {
    const declarations = original(symbol)?.declarations || []

    return declarations.length ? join(declarations.map(declaration => fromDeclaration(declaration))) : follow('an unknown name')
  }

  /** `key` of an object whose type is lost (a condition on an untyped row makes the whole expression untyped). */
  const fromObject = (expression, key) => {
    if (ts.isParenthesizedExpression(expression)) return fromObject(expression.expression, key)
    if (ts.isConditionalExpression(expression)) return join([fromObject(expression.whenTrue, key), fromObject(expression.whenFalse, key)])
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return fromObject(expression.right, key)

    if (ts.isObjectLiteralExpression(expression)) {
      const property = expression.properties.find(item => item.name?.getText() === key)

      if (property) return fromDeclaration(property)
    }

    const declaration = ts.isIdentifier(expression) ? original(checker.getSymbolAtLocation(expression))?.valueDeclaration : null

    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return fromObject(declaration.initializer, key)

    return follow(`${at(expression)}: ${key} of ${expression.getText().slice(0, 80)}`)
  }

  const names = (expression, symbol) => {
    if (ts.isStringLiteralLike(expression)) return named([{ name: expression.text, at: at(expression) }])
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isNonNullExpression(expression)) return names(expression.expression)
    if (ts.isConditionalExpression(expression)) return join([names(expression.whenTrue), names(expression.whenFalse)])

    if (ts.isTemplateExpression(expression)) {
      const start = named([{ name: expression.head.text, at: at(expression) }])

      return expression.templateSpans.reduce((sofar, span) => pairs(pairs(sofar, names(span.expression)), named([{ name: span.literal.text, at: at(expression) }])), start)
    }

    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) return pairs(names(expression.left), names(expression.right))

    const values = literals(checker.getTypeAtLocation(expression))

    if (values) return named(values.map(name => ({ name, at: at(expression) })))
    const known = symbol || checker.getSymbolAtLocation(expression)

    if (known && (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression))) return fromSymbol(known)
    if (ts.isPropertyAccessExpression(expression)) return fromObject(expression.expression, expression.name.text)

    return follow(`${at(expression)}: ${expression.getText().slice(0, 80)}`)
  }

  const result = { inserts: 0, found: [], lost: [] }

  for (const call of nodes.calls) {
    if (!ts.isPropertyAccessExpression(call.expression) || !['insert', 'upsert'].includes(call.expression.name.text)) continue
    const from = call.expression.expression

    if (!ts.isCallExpression(from) || !ts.isStringLiteralLike(from.arguments[0] || from) || from.arguments[0].text !== TABLE) continue
    result.inserts += 1
    const row = call.arguments[0]

    for (const column of COLUMNS) {
      const property = row && ts.isObjectLiteralExpression(row) ? row.properties.find(item => item.name?.getText() === column) : null
      const { names: found, lost } = property ? fromDeclaration(property) : follow('not written as a plain object')

      result.found.push(...found.map(item => ({ column, ...item })))
      result.lost.push(...lost.map(why => ({ column, why, at: at(call) })))
      if (!found.length && !lost.length) result.lost.push({ column, why: 'no name found', at: at(call) })
    }
  }

  return result
}

const refused = found => [...new Set(found.filter(({ column, name }) => !CHECKS[column].test(name)).map(({ column, name, at }) => `${at} ${column} '${name}'`))].sort()

test('the table still has both checks', () => {
  for (const column of COLUMNS) assert.ok(CHECKS[column], `Can't find one check for ${column} in the migrations. Has it changed? Update this test.`)
  assert.equal(CHECKS.event_type.test('dust_alert'), true)
  assert.equal(CHECKS.event_type.test('sanitation.dust_alert'), false)
})

test('every module names its notices with names the table accepts', () => {
  const all = [...SOURCES]
  const writers = all.filter(([, text]) => text.includes(TABLE)).map(([file]) => path.basename(file).replace(/\.tsx?$/, ''))

  // Server code, and any component that uses a file that writes notices. Every component would take half a minute.
  const files = Object.fromEntries(all.filter(([file, text]) => file.endsWith('.ts') || writers.some(name => text.includes(`/${name}'`) || text.includes(`from('${TABLE}')`))))
  const mentions = Object.values(files).reduce((count, text) => count + [...text.matchAll(new RegExp(`from\\('${TABLE}'\\)\\s*\\.(insert|upsert)\\(`, 'g'))].length, 0)
  const { inserts, found, lost } = namesWritten(files)

  assert.ok(inserts >= 20, `Only ${inserts} inserts found`)
  assert.equal(inserts, mentions, 'an insert was not read')
  assert.deepEqual(lost.map(({ at, column, why }) => `${at} ${column}: ${why}`), [], 'These names can’t be followed. Write them as text, or give them a type that lists them.')
  assert.deepEqual(refused(found), [], 'The database refuses these names, so nobody would get the notice.')

  // The names this was written for, so the search can't quietly stop seeing them.
  const events = new Set(found.filter(item => item.column === 'event_type').map(item => item.name))

  for (const name of ['dust_alert', 'critical_finding', 'air_denied', 'task_assigned', 'forklift_operator_expired', 'moc_approved', 'document_to_read', 'mfg_line_hold_open', 'permit_expired', 'emp_positive', 'change_submitted', 'watch_alert']) assert.ok(events.has(name), name)
})

test('a refused name is caught however it is passed along', () => {
  const file = path.join(SRC, 'lib/notificationNamesFixture.ts')

  const check = code => {
    const { found, lost } = namesWritten({ [file]: `declare const db: any\nconst SOURCE = 'fixture'\nconst put = (event_type: string) => db.from('${TABLE}').insert({ source_module: SOURCE, event_type })\n${code}` })

    return { refused: refused(found).map(line => line.split(' ').slice(1).join(' ')), lost: lost.length }
  }

  assert.deepEqual(check(`put('fine')`), { refused: [], lost: 0 })
  assert.deepEqual(check(`put('fixture.bad')`), { refused: ["event_type 'fixture.bad'"], lost: 0 })
  assert.deepEqual(check(`const move = (yes: boolean) => put('fixture.' + (yes ? 'on' : 'off'))`), { refused: ["event_type 'fixture.off'", "event_type 'fixture.on'"], lost: 0 })
  assert.deepEqual(check(`type Item = { stage: 'late' | 'day_30' }\nconst each = (item: Item) => put(\`thing_\${item.stage}\`)`), { refused: ["event_type 'thing_day_30'"], lost: 0 })
  assert.deepEqual(check(`type Notice = { kind: string }\nconst send = ({ kind }: Notice) => put(kind)\nconst notice: Notice = { kind: 'Not-this' }\nsend(notice)`), { refused: ["event_type 'Not-this'"], lost: 0 })
  assert.equal(check(`declare const anything: any\nput(anything.name)`).lost, 1, 'a name nobody can follow')
})

// ---------------------------------------------------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------------------------------------------------

/** Splits on commas outside quotes and parentheses; stops at the closing parenthesis or `end`. */
const splitArguments = (text, end) => {
  const parts = ['']
  let depth = 0
  let quoted = false

  for (let index = 0; index < text.length; index++) {
    const char = text[index]

    if (char === "'") quoted = !quoted
    if (!quoted) {
      if (char === '(') depth += 1
      if (char === ')' && depth-- === 0) break
      if (!depth && (char === ';' || (end && end.test(text.slice(index))))) break

      if (char === ',' && !depth) {
        parts.push('')
        continue
      }
    }

    parts[parts.length - 1] += char
  }

  return parts.map(part => part.trim())
}

test('the notices written by SQL functions use accepted names', () => {
  const bad = []
  let inserts = 0
  let calls = 0

  // Text inside the expression only: 'supply_' || lower(v_level) is checked as 'supply_'.
  const check = (name, column, expression) => {
    for (const [, text] of (expression || '').matchAll(/'([^']*)'/g)) if (!CHECKS[column].test(text)) bad.push(`${name}: ${column} ${expression}`)
  }

  for (const { name, sql } of migrations) {
    for (const match of sql.matchAll(new RegExp(`insert into public\\.${TABLE}\\s*\\(([^)]*)\\)\\s*(values\\s*\\(|select\\s)`, 'gi'))) {
      const columns = match[1].split(',').map(column => column.trim())
      const values = splitArguments(sql.slice(match.index + match[0].length), /select/i.test(match[2]) ? /^\sfrom\s/i : null)

      inserts += 1
      for (const column of COLUMNS) check(name, column, values[columns.indexOf(column)])
    }

    // The help desk's helpers take the event name as an argument.
    for (const [helper, position] of [['forge_support_notify', 1], ['forge_support_staff_notify', 0]]) {
      for (const match of sql.matchAll(new RegExp(`perform public\\.${helper}\\(`, 'g'))) {
        calls += 1
        const expression = splitArguments(sql.slice(match.index + match[0].length))[position]

        // Of a case, only the names it gives, not what it compares.
        for (const part of /\bthen\b/i.test(expression) ? [...expression.matchAll(/\b(?:then|else)\s+('[^']*')/gi)].map(item => item[1]) : [expression]) check(name, 'event_type', part)
      }
    }
  }

  assert.ok(inserts >= 8 && calls >= 10, `Only ${inserts} inserts and ${calls} calls found`)
  assert.deepEqual(bad, [])
})
