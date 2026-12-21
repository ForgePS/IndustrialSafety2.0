/**
 * An app URL with the deployment's base path in front. 2.0 runs under `/v2` on AWS (BASEPATH, next.config.js), and
 * Next adds it to <Link> and router navigation but not to `fetch`, `<a href>` or `window.location`. A root-relative URL
 * fetched there reaches 1.0's CloudFront behaviour instead of 2.0, so every client `fetch`, plain anchor and
 * `window.location` navigation to an app route goes through this (tests/app-path.test.cjs).
 * NEXT_PUBLIC_FORGE_BASEPATH is set from BASEPATH at build time (next.config.js). No "@/" imports.
 */
export const appPath = (path: string) => `${process.env.NEXT_PUBLIC_FORGE_BASEPATH || ''}${path}`
