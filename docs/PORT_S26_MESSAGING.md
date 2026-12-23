# Port slice 26: Messaging

1.0 had **direct and group conversations** (`industrial-messaging.service.ts`) with replies, links, attachments and read state, plus a separate **signed SMS consent** for emergency alerts, sent through AWS End User Messaging. The parity matrix also asks for announcements, targeted groups, delivery history, templates, preferences and the emergency integration. This slice covers all of these except the items under [Remaining](#remaining).

Menu: **System Tools** → Messaging (`/messaging`), plus a Messages icon with an unread badge in the header.

## Before turning texts on

1. **Have the announcement consent wording reviewed by legal counsel.** The emergency wording is 1.0's, unchanged (version `2026-09-v1`). The announcement wording (`2026-12-announcements-v1`) is new. Both are in `SMS_CONSENTS` in `forgeMessagingRules.ts`. Change the version whenever the wording changes.
2. Set up the AWS sender (see [Environment](#environment)), including its registration, and test it with `FORGE_SMS_DRY_RUN=true` first. **The AWS request hasn't been tried against a live account.** The signing matches AWS's published Signature Version 4 test example.
3. Make sure the `frequent` jobs are running: they retry texts and send scheduled announcements.
4. Turn texts on for the company in Messaging → Settings. They are off by default, and turning them on sends nothing by itself.

## What it does

### Conversations

- **Direct:** two people share one direct conversation. **Group:** 2 to 200 active members, with a name. 1.0's channels aren't a separate type; a group does the same job.
- **Private to their members.** No permission, role or platform account opens one. Pages, the poll, uploads and downloads all check membership each time, and anyone else gets a 404. Someone added to a group sees its earlier messages, as in 1.0.
- **Only a group's owner** can change or close it. (In 1.0 any member could.) When the owner leaves, the longest-standing active member takes over.
- **Messages** can have up to 8,000 characters, 5 http(s) links, 10 files and a reply. Open conversations update about every 5 seconds while the tab is visible.
- **Order and read state** use a number per conversation, not a clock. Each message has a client key, so sending it again after a lost connection doesn't post it twice.
- **Removing** your own message hides its text, links and files everywhere, including replies. The text stays in the database as a record.
- **Files** can be up to 25 MB. The type comes from the file name and must match the file's first bytes. SVG and HTML aren't allowed. Only images and PDFs open in the browser. Links last 60 seconds.
- **Malware scan:** with `FORGE_CLAMAV_HOST` set, every file is scanned, and refused if the scan fails. **Without it, only the standard anti-virus test file is blocked.**
- **Notices:** in-app, and by email if the person asks for it. People get one notice until they next read the conversation. It never includes the message's text. Muted conversations send none and don't count in the badge.

### Announcements

- **Numbers:** `AN-2026-00001`, yearly. Status: draft, scheduled, sent or canceled. A sent or canceled announcement can't be changed.
- **Audience:** the whole company, or any mix of locations, departments, people and saved groups. Saved groups are looked up when it is sent. An archived group is shown as a problem, never skipped.
- **Scope:** someone who can announce only at their locations can't send company-wide, or to departments, people or groups that reach beyond those locations.
- **Sending is all or nothing, and happens once.** The preview and both kinds of sending use the same audience code. Recipients, notices, emails and texts are saved together. If someone changed the announcement after it was loaded, sending is refused.
- **Scheduled** announcements go out as the person who scheduled them, with their rights at that moment. If that person is no longer active or allowed to send, it goes back to draft with the reason, and they are told. An outage leaves it scheduled for the next run.
- **Acknowledgment:** when required, it is emailed whatever the person's email preference, and one reminder goes out before it is due (24 hours by default). The reminder and the record that it was sent are saved together, so a failure loses neither.
- **Delivery history** shows, for each person, whether they read and acknowledged it and what happened to their email and text. "Handed to the provider" doesn't mean delivered. Numbers are masked. It can be exported to CSV.
- **Templates and saved groups** are kept by people with `messaging.manage`.

### Preferences

- Email for new messages (off by default) and for announcements (on by default).
- Required-acknowledgment announcements and emergency alerts always come through.

### Text messages and consent

| Rule | How it works |
|---|---|
| Consent is per purpose | Emergency consent never allows announcement texts, or the reverse. |
| Consent belongs to a number | If the number on the employee record changes, texts stop until the person consents again. The signer must have seen the current number. |
| Who can consent | The person, signed in, or an administrator who records where the signed paper form is kept. The server adds the wording and version. |
| Records are append-only | Each one keeps the wording, version, number, signature, method and who recorded it. The latest one counts. |
| STOP | Ends every consent for that number, for both purposes and in every company. After that, an administrator can't record consent for it; each person has to sign again. |
| STOP and consent at the same moment | Both lock the number and the employee, so the STOP always wins, including for people who share a phone. |
| Checked again before each send | Expiry, the company setting, consent and number, and the time of day for announcements. |
| Announcement hours | 8:00 to 20:00 company time. Emergency texts go at any hour. |
| Late texts | Emergency alerts and updates expire after 2 hours, all-clears after 12 and announcements after 24 (or when the announcement expires). AWS gets the same limit (`TimeToLive`). |
| A send that is cut off | An emergency text is sent again, because twice is better than never. An announcement text is marked uncertain and never resent. |
| Shared phones | Each number gets one text per message. |

**After a STOP, signing again in Forge isn't enough.** AWS keeps blocking the number until it is taken off its opt-out list. Forge doesn't receive the reply itself. It learns about a STOP only when AWS refuses the next text, so until then the person can still show as consenting.

### Emergency alerts by text

Alerts, updates and all-clears are also texted to employees whose emergency consent is current, **with or without a Forge account**. An alert can go out even if texts are the only way to reach the audience.

- Texts are queued before the in-app and email notices, and sending starts right away. The scheduled job picks up anything left.
- A text problem never blocks or undoes the alert. The sender sees a warning.
- The send screen shows how many phones will be texted. Drills start with `[DRILL]`.
- An update or all-clear cancels earlier texts that haven't gone out. A text already being sent can't be called back, but it is never retried. This keeps an old "evacuate" from being resent after the all-clear.
- Follow-ups also go to everyone already texted about the alert, because people without an account aren't in its recipient list.

Emergency texts don't depend on the Messaging feature, only on the company's text setting.

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `messaging.use` | Take part in conversations | Employee and up |
| `messaging.announce` | Write and send announcements, for the company or their locations | Supervisor and location administrator (their locations), company administrator and owner (company) |
| `messaging.manage` | Manage groups, templates, consents and settings (company-wide grants only). Opens no conversations. | Company administrator and owner |

Anyone in the company can open the announcements sent to them, and set their own preferences and consents.

Each table changes only through `forge_msg_*` and `forge_sms_*` functions, which only the server can run. Row-level security is on, with no browser access. Audit entries never include message text, announcement text, phone numbers or signatures. Conversation messages aren't audited.

## Scheduled job

`/api/messaging/cron` runs every few minutes (`frequent`) with `Authorization: Bearer $FORGE_CRON_SECRET`. It sends waiting texts, then due announcements, then reminders, then any new texts. A failure in one part doesn't stop the others, but the job returns 500 so the scheduler shows it. Overlapping runs don't send twice. `/api/helpdesk/cron` sends the emails.

## Environment

| Variable | Use |
|---|---|
| `FORGE_SMS_ORIGINATION_IDENTITY` | The AWS phone number, pool or sender ID. Turns on the AWS sender. |
| `FORGE_SMS_REGION` (or `AWS_REGION`) | Required for AWS |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Required for AWS. `AWS_SESSION_TOKEN` is optional. |
| `FORGE_SMS_CONFIGURATION_SET`, `FORGE_SMS_PROTECT_CONFIGURATION_ID`, `FORGE_SMS_MAX_PRICE` | Optional |
| `FORGE_SMS_DRY_RUN=true` | AWS checks each text but doesn't send it. **Forge still shows it as handed to the provider.** |
| `FORGE_SMS_CAPTURE_DIR` | Tests only: saves texts as files, and is used only when no origination identity is set. Never set it in a deployment. |
| `FORGE_CLAMAV_HOST` | Malware scanner, shared with the Import Center |

With no provider, or only part of the AWS setup, nothing is sent and waiting texts expire. Credentials come only from these variables, not from an AWS task or instance role (1.0 used a task role). All of them except `FORGE_CLAMAV_HOST` were added to `globalEnv` in `turbo.json` for this slice. Sending is one AWS sender for all companies, unlike 1.0's per-company settings.

## Files

- **Database:** `20261205100000_s26_messaging.sql` and `20261205110000_s26b_messaging_ui.sql`. Apply both, in order: the second replaces some functions from the first.
- **Rules and sending (`src/lib/`):** `forgeMessagingRules.ts`, `forgeSmsAws.ts` (AWS request and signing, without the AWS SDK), `forgeSms.ts`, `forgeEmergencySms.ts`
- **Server (`src/lib/`):** `forgeMessagingAccess.ts`, `forgeMessagingServer.ts`, `forgeMessagingAnnounce.ts`, `forgeMessagingNotify.ts`
- **Pages:** `src/app/(back)/messaging/`, `src/components/messaging/`, the header icon, and the emergency actions and send form
- **Shared code:** `getEffectiveTenantAccess` and `getTenantScopeAssignments` have a `strict` option that throws on a database error. The scheduled job uses it so an outage can't look like a lost permission. `(back)/layout.tsx` loads access once for both Forge AI and the badge, and the header's gaps are smaller below 1024px to make room for the icon.

## Tests

From `apps/web`:

- **Rules and AWS signing:** `node --experimental-strip-types --test tests/port-s26-messaging-rules.test.cjs` (13)
- **Database:** `node --experimental-strip-types tests/port-s26-messaging-db.test.cjs` (43). The publish, claim and STOP versus consent races each use two real connections.
- **Scheduled job:** `node tests/port-s26-messaging-cron.cjs` (11)
- **Browser:** `tests/port-s26-messaging.spec.cjs` (12)

The database, scheduled-job and browser tests need the local database; the last two also need a dev server in capture mode. Set `FORGE_SMS_CAPTURE_DIR` and `FORGE_EMAIL_CAPTURE_DIR` for the server, for example in a git-ignored `.env.development.local`, with no email or text provider set. Tests that can send refuse to run unless everything is local, capture is set, and no provider is. The database and scheduled-job tests also stop if another company has texts or announcements waiting.

Not tested: live AWS, email or ClamAV; a real database outage during the job; the header icon's effect on search (checked by hand at nine widths from 360 to 1280, with no saved test); and the preferences page for someone with several employee records, no valid number or an inactive record.

## Conversations from 1.0 (slice 42)

`DATA_MIGRATION_1X.md` says what is copied, along with 1.0's text consents. `20270405100000_s42_messaging_1x_copy.sql` adds:

- `forge_msg_messages.legacy_sender_name`: who wrote a message, when they have no login.
- `forge_msg_attachments.storage_bucket`: a copied file is opened where 1.0 stored it, after the same membership check.
- Longer stored messages and more links than 2.0 sends. `forge_msg_send` keeps the limits of 8,000 characters and 5 links.
- A direct conversation can't be written to when the other person isn't in it.
- Message numbers below 1, for 1.0 history that goes before a conversation started in 2.0.

Tests: `port-s42-messaging-copy-db.cjs`, `port-s42-messaging-copy.spec.cjs` (3), and the copy itself in `scripts/legacy-migration/legacy-migration-db.cjs`.

## Remaining

**From 1.0**

- **QR self-signup for emergency texts.** A public link would need to prove that the person owns the number, for example with a texted code. Until then, people without an account need a signed paper form.
- **Carrier delivery receipts**, and receiving STOP replies directly (AWS events).
- Online status and last seen, per-company sender settings, and AWS role credentials.

**Known limits**

- Files that are uploaded but never sent aren't cleaned up.
- Someone without `messaging.use` can be added to a conversation and notified but can't open it.
- If a group's owner is deactivated, nobody can edit or close it. Ownership passes on only when the owner leaves or, if their account was deleted, when any member leaves.
- Someone linked to several employee records is texted through the first match only.
- Saving a draft doesn't check for someone else's changes, so the last save wins. Sending, scheduling and canceling do check.
- If Messaging is turned off and later back on, overdue scheduled announcements go out unless their dates have passed. Cancel them first if they are out of date.
- If an acknowledgment is already due within the reminder period when the announcement is sent, the reminder goes out on the next run.
- If the notice that a scheduled announcement wasn't sent fails, it isn't tried again. The draft still shows the reason.
- A location-scoped sender can see a sent announcement that used a saved group only if they created it.
- Each poll of an open conversation looks up the person's permissions again (about 8 queries). Check this before rolling out to a large company.
- Search covers conversation titles and the latest message only.
