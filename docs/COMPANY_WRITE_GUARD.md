# Company write guard

A person in several companies has one open at a time. The open company is a cookie, checked against their memberships on every request (`getTenantContext`). Every page and save uses it. A page can still show another company: the company was changed in another tab, a slow change is still going through, or the answer to a change was lost. Without the guard, a save from that page would go to the company that is open, not the one the person sees.

## How it works

1. **A page belongs to the company it was opened for.** `CompanyGuard` (in the full site's layout and the Field app's frame) marks the page with its company. The browser keeps the first mark for as long as the page is loaded, even if the page is redrawn for another company. It wraps the browser's `fetch`, so every write to the app carries that company as `x-forge-company`. Server actions, uploads and API calls all use `fetch`.
2. **The server compares, before anything runs.** The middleware works out the open company with the same code as `getTenantContext` (`lib/forgeTenantCompanies.ts`). If the header names another one, it answers 409 and no action or route starts, so nothing is written.
3. **The person decides.** The refused write waits in the page and a dialog names the open company. The dialog is in the root layout, so it is there even when the page has become "Page not found".
   - **Go back and save** opens the page's company again and sends the refused write again. What had already gone through isn't sent twice.
   - **Go to the open company** loads a new page. What was typed is lost, and the dialog says so first.

The header only ever leads to a refusal. It never chooses a company or gives access.

Other tabs also hear of a change through a `BroadcastChannel` and show the same dialog before anything is saved. That is a courtesy; the check in step 2 is the protection.

## Changing company loads a new page

A save can take several requests, such as a ticket and then its files. After a redraw, the rest of it can't be told from a new save, so another company never gets the old page. `useCompanySwitch` does the change for the header and the Field app's Me page:

1. If something was typed or chosen, or is still being saved, the person is warned. Nothing has changed yet, and staying leaves everything as it was.
2. The company is changed with a plain request, and the page is covered until the new one is there.
3. `leaveForOpenCompany` loads the same address again. It opens the start page instead when the address names a record of the company before, or has no page in the new company. It fetches the new page first, so a lost connection leaves the old page in place.

A page redrawn for another company, for example after a change in another tab, is also replaced, or asked about when something was typed. Here the address may well name a record of the open company, so it is tried first, and the start page opens only when it isn't there. That is what happens after **Start** on a QR code of another company: the inspection opens that company, and the person stays on the inspection.

Only two places set the open company: `setActiveOrganization` and the QR code's Start (`beginScanInspection`). Signing in always loads a new page.

If the new page can't be reached, this page stays, and a save that was refused in the meantime is put to the person.

The dialog is on every page, QR pages included, and can change the order in which the parts of a server action's answer arrive. Next.js clears its saved pages only in one order. So "Done" after a form signed on a shared phone (`KioskFormFill`) is a plain link that loads the page again: the saved copy could still name the person before.

**When it warns.** The browser can't tell whether what was typed has been saved, so the warning errs towards one too many. It counts typing, choosing, dropping and pasting on the current address, clicks on custom checkboxes, lists and signatures, and clicks on any button in the page that isn't a form's submit button. It warns although nothing would be lost after typing that was saved without leaving the page, after filtering a list, and after a click on a button that only shows something. The header, the menus, the tabs and the search boxes don't count. The Field app's queue and push don't count as saving: that work stays on the phone.

## A write without the header

| Who | Answer | Why |
| --- | --- | --- |
| A person in one company | Allowed | It can't go to the wrong one |
| A person in several companies | Refused | The server can't tell what the page showed |
| Not a browser (no `Sec-Fetch-Site`) | Allowed | There is no page |
| Signed out | Allowed | Nothing is saved for a company; the route checks who may use it |

In a browser this happens on a page that was open before the guard was deployed. Such a page has to be reloaded before it can change company too. A form sent before the page's code has loaded would also lack the header, so a small inline script keeps it until the code is there and then sends it.

## Writes that aren't checked

`EXEMPT_WRITES` in `lib/companyWriteRules.ts` lists them with the reason: signing in, public and emailed links, QR pages, devices, Forge support access, changing company, and the Field app's offline queue and push, which check their own company. Scheduled jobs carry no signed-in person, so they pass.

## Adding a page or a write

- Use `fetch` or a server action from a page under `(back)` or `/field`, and there is nothing to do.
- `tests/company-write-guard.test.cjs` fails if browser code writes another way, if the middleware doesn't see a route that takes writes, if an exempt address uses the open company, or if a new top-level folder is neither marked nor exempt.
- `tests/company-write-guard.spec.cjs` checks the whole path in a browser and in the database.
- `tests/company-write-guard-cognito.spec.cjs` checks a refusal when people sign in through 1.0, including when the access cookie is renewed in the refused request. CI runs it in the `off-supabase` job.
- `tests/company-change-reload.spec.cjs` checks saves made of several requests, the warning, and the new page.

## Not covered

- A save that was cut off stays half done: its first part is in the page's company. The person is told, but nothing finishes or removes it.
- A save that pauses between two requests, for example to shrink a photo, isn't seen as "still being saved" during the pause. If the company is changed exactly then, there may be no warning, and the rest can be dropped without a word. It never goes to the other company.
- Going back in the browser's history after a change can open an address of the company before, which then says "Page not found".
- A connection lost in the moment between fetching the new page and loading it ends on the browser's error page. Loading again opens the new company.
- `GET` requests, which must not save anything.
