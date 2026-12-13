// Module hooks that let a plain `node --experimental-strip-types` script import the app's server code: resolves the
// `@/` alias (tsconfig paths) to apps/web/src, adds the .ts / .tsx / index.ts a TypeScript import leaves off (and the .js a CommonJS package subpath needs), and
// swaps `server-only` (which throws outside Next) for an empty module. Used by scale-db.cjs.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src')
const EMPTY = 'data:text/javascript,export default {}'

const withExtension = base => {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return pathToFileURL(candidate).href
  }

  return null
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'server-only') return { url: EMPTY, shortCircuit: true }

  if (specifier.startsWith('@/')) {
    const url = withExtension(path.join(SRC, specifier.slice(2)))

    if (url) return { url, shortCircuit: true }
  }

  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:') && !path.extname(specifier)) {
    const url = withExtension(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier))

    if (url) return { url, shortCircuit: true }
  }

  try {
    return await nextResolve(specifier, context)
  } catch (error) {
    // CommonJS packages without an exports map (next/headers, next/navigation) need the .js in ESM.
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && /^[@a-z][^:]*\/[^.]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context)
    throw error
  }
}
