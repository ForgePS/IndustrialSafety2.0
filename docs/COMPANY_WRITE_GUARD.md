# Company write guard

A person in several companies has one open at a time. The open company is a cookie, checked against their memberships on every request (`getTenantContext`). Every page and save uses it. A page can still show another company: the company was changed in another tab, a slow change is still going through, or the answer to a change was lost. Without the guard, a save from that page would go to the company that is open, not the one the person sees.

## How it works

1. **The page says which company it shows.** `CompanyGuard` (in the full site's layout and the Field app's frame) marks the page with its company. It wraps the browser's `fetch`, so every write to the app carries `x-forge-company`. Server actions, uploads and API calls all use `fetch`.
2. **The server compares, before anything runs.** The middleware works out the open company with the same code as `getTenantContext` (`lib/forgeTenantCompanies.ts`). If the header names another one, it answers 409 and no action or route starts, so nothing is written.
3. **The person decides.** The refused write waits in the page and a dialog names the open company.
   - **Go back and save** opens the page's company again and sends the same write again.
   - **Go to the open company** reloads the page. What was typed is lost, and the dialog says so first.

The header only ever leads to a refusal. It never chooses a company or gives access.

Other tabs also hear of a change through a `BroadcastChannel` and show the same dialog before anything is saved. That is a courtesy; the check in step 2 is the protection.

## A write without the header

| Who | Answer | Why |
| --- | --- | --- |
| A person in one company | Allowed | It can't go to the wrong one |
| A person in several companies | Refused | The server can't tell what the page showed |
| Not a browser (no `Sec-Fetch-Site`) | Allowed | There is no page |
| Signed out | Allowed | Nothing is saved for a company; the route checks who may use it |

In a browser this happens on a page that was open before the guard was deployed. Such a page can't change company either, until it is reloaded. A form sent before the page's code has loaded would also lack the header, so a small inline script keeps it until the code is there and then sends it.

## Writes that aren't checked

`EXEMPT_WRITES` in `lib/companyWriteRules.ts` lists them with the reason: signing in, public and emailed links, QR pages, devices, Forge support access, changing company, and the Field app's offline queue and push, which check their own company. Scheduled jobs carry no signed-in person, so they pass.

## Adding a page or a write

- Use `fetch` or a server action from a page under `(back)` or `/field`, and there is nothing to do.
- `tests/company-write-guard.test.cjs` fails if browser code writes another way, if the middleware doesn't see a route that takes writes, if an exempt address uses the open company, or if a new top-level folder is neither marked nor exempt.
- `tests/company-write-guard.spec.cjs` checks the whole path in a browser and in the database.
- `tests/company-write-guard-cognito.spec.cjs` checks a refusal when people sign in through 1.0, including when the access cookie is renewed in the refused request. CI runs it in the `off-supabase` job.

## Not covered

- A save made of several requests, when the company changes between them and the page has already been redrawn for the new one.
- `GET` requests, which must not save anything.
