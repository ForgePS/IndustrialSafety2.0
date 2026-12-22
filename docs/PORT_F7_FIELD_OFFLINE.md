# Field slice F7: Offline and install

The seventh slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It replaces 1.0's `src/lib/offline/` (cache, mutation queue, conflict policy, sync) and its service worker.

F7 is in two parts:

| Part | What | State |
| --- | --- | --- |
| **F7a** | Service worker, offline pages, saved copies to read, the queue and its sync, the unsent list, sign-out rules, online-only actions. Queued: **forms, inspection answers and completion, hazard and observation reports, and their photos** | This document |
| **F7b** | Queue four more writes on the same machinery: **DVIR, forklift checks, supply requests, equipment problem reports** | To come. Until then those screens say they need a connection |

**Why split:** F7a holds everything that is hard to change later (the store's layout, item ids, receipts, sign-out) and meets the plan's "Done when" by itself. Each F7b write needs its own server action to take an id from the phone, which touches four other modules. Push notifications are F8.

## What a worker sees

- **No connection:** a strip under the top bar says so. Reloading or opening any `/field` address shows the offline version of that screen, from what the phone saved, with the time it was saved.
- **Filling a form, an inspection or a hazard report** works as online. Submit says "Kept on this phone", and the strip counts what is waiting. It is sent when the connection returns and the app is open; there is no need to press anything.
- **Not accepted:** if the server refuses an item, it stays on the phone with the reason. `/field/unsent` (also under Me) offers **Open and fix**, **Try again**, **Use my answers** or **Delete**, as fits. Nothing is deleted unless the person says so.
- **Someone else answered the same inspection question** in the meantime: the question shows both answers, and the person picks **Use mine** or **Keep theirs**.
- **Online-only actions** are switched off with the reason:
  - applying, verifying and removing LOTO locks
  - permit approve, issue, resume, close, signing and entry
  - gas tests
  - out of service and return to service
  - incident, near miss and security reports (as in 1.0)
  - stop-work, signatures, alert answers, corrective action updates, starting an inspection
  - crane, rigging, machine, warehouse and production line checks (F8a). Losing the connection on an open screen keeps the answers there; reopening the screen without one doesn't
  - the F7b writes, for now
- **New version:** a strip offers **Update**. Nothing changes until it's tapped, and unsent work stays.

## What is saved to read

`GET /field/offline/data` returns what the person may see now, read the way each Field screen reads it (same permission, module and scope). It is fetched when the app opens and the copy is over 30 minutes old, when the chosen location changes, and with **Update now** on `/field/unsent`.

| Saved | Kept for | At most |
| --- | --- | --- |
| Forms (latest published version, assigned ones first), the person's open assignments | 7 days | 150 forms, 3 MB |
| Their open inspections with questions and answers | 7 days | 40, 2 MB |
| The hazard and observation form, with its locations and people | 7 days | 1 MB |
| Emergency numbers, procedures and response teams | 7 days | 100, 1 MB |
| SDS: hazards, PPE, first aid, precautions, emergency number | 7 days | 300 chemicals, 1.5 MB |
| Approved LOTO procedures for the chosen location | **24 hours** | 60, 2 MB |

- Text only. Photos and SDS PDFs need a connection, and the screens say so.
- Expired copies are deleted, not shown. A screen says how many records didn't fit.
- If the person loses access to something, the next refresh removes its copy.

## Shared phones

Everything is filed under one person in one company (`organization:user`) in IndexedDB (`forge-field-offline`).

- **Who the offline pages open for:** the last person the server confirmed on this phone, for 7 days since it last did. There is no offline sign-in.
- **Signing out** deletes the saved copies. **Unsent work is kept**, because deleting it could lose a safety report.
  - The Field app warns first: "2 items have not been sent", with **Send now** or **Sign out and keep them here**.
  - The next person is not shown the items, their number, or that they exist.
  - They are sent only when the same person signs in again on that phone, in the same company.
- **Signing out elsewhere** (1.0, or an expired session): the first Field page opened afterwards finds no session, and the service worker deletes the saved copies. Until a page is opened online, an already signed-out phone can still show them, for at most the 7 days.
- **Someone else signs in:** the previous person's saved copies are deleted at once.
- **Forge Support sessions** have no Field access (`field.access` isn't a view permission), so a customer's data is never saved on a support person's device.
- **Changing company:** items stay with the company they were written for, and wait until it is open again. The unsent list names it.
- **On the server:** each item names its person and company. If they aren't the ones signed in, the answer is `409 other_person` and nothing is done.

The store is not encrypted beyond what the phone does itself. Someone with the unlocked phone and developer tools could read unsent work.

## The queue

`lib/fieldOffline/`: `rules.ts` (pure), `queue.ts` (the engine), `db.ts` (Dexie), `client.ts` (browser), `serviceWorker.ts`.

1. An item is written to the phone, with an id chosen there, **before** it is sent. This is also so when online, which is what makes a lost answer safe.
2. Items are sent strictly in order, by one tab at a time (Web Locks). Sending starts when the app opens, comes to the front or comes back online, and every 15 seconds while something waits.
3. An item leaves only when the server says it is **done**. No answer, a gateway page or a deployment in progress means "send again". An item the server itself fails on (500) 20 times is set aside as not accepted, so it can't hold back the rest.
4. A **refused** item stays, and holds back only later items of the same record. A photo of a refused report waits; an unrelated form doesn't.
5. Inspection answers gather into one waiting item. Each carries the answer it replaces, so the server can tell a stale write from a change.
6. A changed item gets a new id, because the server may already know the old one.
7. Limits: 200 items and 150 MB of photos. A full phone refuses new work and says so. It never drops old work.

**On the server** (`POST /field/offline/sync` and `/field/offline/photos`; routes, because server action ids change with every deployment):

- **Checked again at send time.** Each item goes through the module's own server action, with the permissions, scope, module access and record status of that moment.
- **Done once.** `forge_field_sync_receipts` holds one row per item. The first request claims it. A repeat gets the first one's result, or "busy" while it runs. A claim whose request died can be taken over after two minutes.
- The records keep the phone's id too (form submission, observation, photo), so even without a receipt a repeat can't create a second one.
- A receipt's key is a hash of company, person, kind and item id. The person isn't stored, so a receipt can't tie an anonymous report to its reporter.
- **Forms:** a queued form is saved on the version the person filled, for up to 8 days after a newer one is published. After that it is refused, and opens on the new version.
- **Photos:** the person who filed a report may attach photos for a day afterwards (it was an hour), since queued photos follow the report.
- An item that waited over 5 minutes leaves an audit entry (`field_offline.sent_later`) with the time it was written on the phone. Not for anonymous reports.

**Save draft** on a form still needs a connection: it is for finishing on another device. The answers are on the phone either way.

## The service worker

`/field-sw.js`, registered for the scope `/field`. With `BASEPATH=/v2` both become `/v2/...`.

- **Keeps** the offline page (`/field-offline`, fetched without cookies, the same for everyone) and the app's own hashed scripts, styles and fonts. One cache per build, named with the base path.
- **Never keeps** a signed-in page or an API answer.
- **Answers for** navigations to `/field` and `/field/...`, checked in the code as well, because a scope is only a prefix (`/fieldwork` would match). 1.0's pages and the rest of 2.0 are left alone.
- **Shows the offline page** when a Field address can't be reached, takes over 12 seconds, or answers 502, 503 or 504. Other errors show as they are.
- **Updates** wait for the person. The script holds the build id, so each deployment is a new version. The queue is not the worker's to touch.
- Needs HTTPS (or localhost) and a production build. It isn't registered in development.
- Middleware skips both addresses, so they work signed out.

## For later changes

- **Queue another write (F7b):** give its action an id from the phone; add the kind to `QUEUE_KINDS`, to the receipts' `kind` check and to `sendQueued`; call `submitWork` from the screen; remove its `OnlineOnly`.
- **Never remove or renumber a Dexie version** in `db.ts`: a phone may hold unsent work from any earlier one. The worker opens the database by name, so `meta` and `cache` must keep their names.
- **Keep accepting `v: 1` items** on the sync route. A phone may send one weeks after it was written.
- Receipts can be deleted once no phone could still resend them; 90 days is ample. No job does this yet.
- **Add push notifications (F8):** use this worker, not a second one. Two workers can't share the `/field` scope; the later one replaces the first.
  - Add `push` and `notificationclick` listeners to the text in `serviceWorker.ts`. Leave `install`, `activate` and `fetch` as they are.
  - Subscribe with the registration the app already has (`navigator.serviceWorker.ready`, in production builds only).
  - `notificationclick` should open only addresses that pass `inField`, built with `BASE`: focus an open Field window or call `clients.openWindow`. On the same domain, an address without the base path is 1.0's.
  - A phone is shared. Tie each subscription to its person and company on the server, and remove it in `forgetPerson` (`client.ts`) and in the worker's `forgetIfSignedOut`. Until then a push can arrive for someone who has signed out, so put nothing private in the message: say that there is something to read, and let the app show it after its own checks.
  - Phones get the new listeners only after the person taps **Update**. Don't assume every phone has them.
  - iPhones deliver web push only to an app added to the home screen, and permission must be asked for from a tap.

## Limits

- Sending needs the app to be open. Browsers on iPhones have no background sync.
- iPhones may clear a website's storage after 7 days without use. Adding the app to the home screen avoids that, and the app asks the browser to keep its storage.
- A saved form draft from the server can't be opened offline. A new form, or one being filled on this phone, can.
- Incident reports keep what was typed on the phone, but not their photos.

## Tests

| What | Run from `apps/web` |
| --- | --- |
| Rules, queue and service worker | `node --experimental-strip-types --test tests/field-f7-rules.test.cjs` |
| Receipts and phone-chosen ids, in the database | `node tests/field-f7-offline-db.cjs` |
| Browser, really offline | `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f7-offline.spec.cjs --workers=4` against a production build. For a build with `BASEPATH=/v2`, end the URL with `/v2` |

The browser suite puts a small proxy in front of the server. It cuts the connection, or lets a request arrive and drops the answer.

Migration: `20270210100000_f7_field_offline.sql`.
