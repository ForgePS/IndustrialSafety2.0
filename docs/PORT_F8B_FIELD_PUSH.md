# Field slice F8b: Push notifications

The second half of slice F8 of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)): notifications on a person's phone, also when the Field app is closed. New in 2.0; 1.0 had none. The field/mobile validation pass, the other part of F8b, is recorded in the [parity matrix](INDUSTRIAL_1X_2X_PARITY_MATRIX.md).

**They are off until the server has a key pair.** See [Turning it on in production](#turning-it-on-in-production).

## What a person sees

- **Me → Notifications on this phone.** One switch, for this phone and the open company. The phone asks for permission the first time.
- **What arrives:** the same things as in the bell.

| Notification | When | Opens |
| --- | --- | --- |
| Emergency alert, update, all clear | At once | The alert |
| Someone needs help (to whoever sent the alert) | At once | The alert |
| New message, new announcement | At once | Messages; Alerts |
| New work for you (assigned to you; a cleaning task counts as an alert) | Within a few minutes | My Work |
| Other alerts and reminders | Within a few minutes; reminders from scheduled jobs make no sound | Alerts |

- **Nothing private is in it.** It says "New message. Open Forge Field to read it.", never who, what or where. The app shows the rest after its own checks. Drills start with "Drill:".
- **Several at once** of one kind make a single notification.
- **Signing out** turns them off on that phone.
- **When the switch can't be used**, it says why:
  - an iPhone or iPad where Forge Field isn't on the home screen, with the steps to add it (Apple allows web push only there)
  - notifications blocked in the phone's settings
  - a browser without push
  - a phone still running the app from before this slice, which needs **Update** first
  - a server without keys

Preferences: people get a push for what reaches their bell, so a muted conversation sends none. Email preferences don't apply. Emergency alerts always reach a phone that has notifications on.

## How it works

1. **Turning on.** The browser makes a subscription (an address at its maker's push service, and keys). `POST /field/push` saves it in `forge_push_subscriptions` for the person and company.
2. **A notice is written.** Every module already writes an in-app row to `forge_notification_deliveries`. A trigger (`forge_push_queue`) adds a `push` row beside it when the person has a phone on in that company. No module needed changing. If adding it fails, the notice still stands.
3. **Sending** (`lib/forgePush.ts`). Emergencies, messages and announcements are sent right after the request; `/api/notifications/push/cron` sends the rest, and retries.
   - **Claimed** (`forge_push_claim`), so two runs never send one twice. Emergencies go first.
   - **Left out:** already read in the app, over 24 hours old (2 for emergencies), or an emergency message with a newer one for the same alert.
   - **Access is checked at that moment:** an active member of an active company, with `field.access`. If the check itself fails, the notice waits for the next run.
   - **Results:** a phone the push service reports as gone (404 or 410) is removed. No answer means up to 5 tries. In an emergency, a phone that didn't answer is tried again even if another phone got it.
4. **The phone** (`lib/fieldOffline/serviceWorker.ts`, the same worker as offline). It shows the message and, on a tap, brings an open Field window to it or opens one. It opens only `/field` addresses of this app. A late "evacuate" doesn't replace an "all clear" already showing.

### Shared phones

- A phone's subscription belongs to one person at a time. Turning it on takes it from whoever had it.
- Signing out removes it on the server and ends it in the browser. Without a connection the browser's part still ends, and the server learns at the next send.
- If a session ended without signing out, the worker ends the subscription when it first meets the sign-in page, and the app does so when someone else signs in. Until then a push can still show, which is why it holds nothing private.

### Security

- **The address comes from the browser and the server calls it.** Only HTTPS on the default port at Google (`fcm.googleapis.com`), Apple (`*.push.apple.com`), Mozilla (`*.push.services.mozilla.com`) and Microsoft (`*.notify.windows.com`) is accepted. It is checked when saved and again before each send, and redirects aren't followed.
- The table and functions are for the server only. Addresses are never logged.
- Messages are encrypted for the one browser (RFC 8291) and signed with the server's key (RFC 8292), with Node's own crypto. The tests check it against the RFC's published example.
- The route takes requests from the app's own pages only, for the signed-in person and open company.

## Turning it on in production

You need to do this yourself: the private key must not pass through a chat, a ticket or the repository.

1. **Apply the migration** `20270223100000_f8b_field_push.sql` before deploying the code.
2. **Make a key pair**, once per environment, on your own computer from the repository's folder. Use an address someone reads; push services use it to report problems.

   ```powershell
   node apps/web/scripts/generate-push-keys.mjs mailto:someone@your-company.com
   ```

   It prints three lines and saves nothing.
3. **Store them** where the app's other secrets are. On 1.0's AWS that is the Secrets Manager secret `forge-<env>-secrets-forge2-app`: add `FORGE_PUSH_PUBLIC_KEY`, `FORGE_PUSH_PRIVATE_KEY` and `FORGE_PUSH_SUBJECT` as three more keys.
4. **Give them to the app:** add the three to the `web` container's `secrets` in the task definition, and deploy it. They are read when the server runs, so the image doesn't need rebuilding.
5. **Allow outgoing HTTPS** from the app to the four services above, if outgoing traffic is restricted.
6. **Schedule the job** `/api/notifications/push/cron`, every few minutes with `FORGE_CRON_SECRET`. It is in `forge-cron-jobs.json`, so schedules built from the manifest include it.
7. **Check it:** open Field → Me on an Android phone, turn notifications on, and send yourself a drill from Emergency Alerts.

| Variable | Value |
| --- | --- |
| `FORGE_PUSH_PUBLIC_KEY` | 87 characters. Not secret; browsers get it. |
| `FORGE_PUSH_PRIVATE_KEY` | 43 characters. **Secret.** Whoever has it and a phone's address can send to it. |
| `FORGE_PUSH_SUBJECT` | `mailto:` address or `https://` page |
| `FORGE_PUSH_CAPTURE_DIR` | Tests only: writes requests to files instead of sending. Never set it in a deployment. |

If one is missing or the two keys aren't a pair, notifications are off and the switch says they aren't set up.

**Don't change the keys without a reason.** Every phone must then renew, which happens when its owner next opens Forge Field. Until then it gets nothing. If they leak, change them.

## Limits

- **Not tested with a real push service or a real phone.** The tests stand in for the push service and use desktop Chromium. Step 7 above is the first real check; do it on an iPhone too.
- The text and email channels stay the main ones for emergencies. A push needs a charged phone with a connection, and the person's permission.
- **Several companies:** the switch is set per company. For someone in more than one, an emergency opens the list of alerts, because another company may be open on the phone.
- Forge staff notices from the Help Desk console aren't pushed.
- If the browser replaces a subscription, it is renewed when the person next opens the app.
- Assignments wait for the job, like their emails.
- For a very large audience the first run sends for up to 45 seconds; the job does the rest.

## Files

- **Database:** `20270223100000_f8b_field_push.sql`: `forge_push_subscriptions`, `forge_push_subscribe`, `forge_push_claim`, the `forge_push_queue` trigger, and `push` as a delivery channel
- **Rules (pure):** `lib/forgePushRules.ts`, `lib/forgeWebPush.ts`
- **Server:** `lib/forgePush.ts`, `app/field/push/route.ts`, `app/api/notifications/push/cron/route.ts`
- **Phone:** `lib/fieldOffline/push.ts`, `components/field/FieldPushSwitch.tsx`, and additions to `serviceWorker.ts`, `client.ts` (`forgetPerson`) and `FieldOfflineAgent.tsx`
- **Immediate sends:** `forgeEmergency.ts`, `emergency/actions.ts`, `forgeMessagingNotify.ts`, `messaging/announcements/actions.ts`

## Tests

| What | Run from `apps/web` |
| --- | --- |
| Rules, encryption and the service worker | `node --experimental-strip-types --test tests/field-f8b-push-rules.test.cjs` |
| Database | `node tests/field-f8b-push-db.cjs` |
| Browser | `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8b-push.spec.cjs --workers=4` against a production build. For a build with `BASEPATH=/v2`, end the URL with `/v2` |

The browser suite needs the server, and itself, to have `FORGE_PUSH_CAPTURE_DIR`, `FORGE_CRON_SECRET` and a throwaway key pair, for example in a git-ignored `.env.local`.
