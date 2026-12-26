/**
 * An app URL with the deployment's base path in front. 2.0 runs under `/v2` on AWS (BASEPATH, next.config.js), and
 * Next adds it to <Link> and router navigation but not to `fetch`, `<a href>`, `window.location`, a native
 * `<form action>` or `<img src>`. A root-relative URL used there reaches 1.0's CloudFront behaviour instead of 2.0, so
 * every one of those that points at an app URL goes through this (tests/app-path.test.cjs).
 * A cookie limited to some pages needs it too: Next writes the path as given, and the browser compares it with the
 * address, base path included. With '/scan/x' instead of '/v2/scan/x' the browser never sends the cookie back.
 * NEXT_PUBLIC_FORGE_BASEPATH is set from BASEPATH at build time (next.config.js). No "@/" imports.
 */
export const appPath = (path: string) => `${process.env.NEXT_PUBLIC_FORGE_BASEPATH || ''}${path}`

/**
 * The full address of an app page or route, for a redirect from a route handler or a link in an email.
 * `new URL(path, origin)` drops the base path even when the origin ends with it, redirect() in a route handler does not
 * add it, and request.url names the server's own host (http://0.0.0.0:3000 in the container), not the one in the
 * browser. NEXT_PUBLIC_APP_URL may end with the base path or not: only its origin is used. `fallback` is for a
 * deployment that does not set it.
 */
export const appUrl = (path: string, fallback: string) => `${new URL(process.env.NEXT_PUBLIC_APP_URL || fallback).origin}${appPath(path)}`
