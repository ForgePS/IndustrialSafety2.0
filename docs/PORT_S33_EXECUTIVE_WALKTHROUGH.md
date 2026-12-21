# Port slice 33: Executive Walkthrough

1.0 presented the whole platform to leadership as a narrated walkthrough. The code is in `legacy/forge-platform`:

- **Tables:** `industrial_executive_walkthrough_settings`, `_narration` and `_render_tokens`, plus Walkthrough Studio's `walkthrough_*` tables.
- **Pages:** `/presentation/executive-walkthrough`, `/settings/presentation`, `/settings/presentation-logo`, `/admin/walkthrough-studio`, the share viewer `/w/[token]` and the render page `/walkthrough/[token]`.
- **Script:** `packages/contracts/src/walkthrough-studio.ts`.

The walkthrough moves through the modules scene by scene. A captioned narration explains each one, between opening and closing title cards that carry the company logo.

It comes to 2.0 in two parts:

- **33a (this slice):** the script, presentation settings, scene narration changes, the player in the app, the company logo on the title cards, share links that play the walkthrough to people without an account, and the studio's counts.
- **33b:** recorded narration with 1.0's Polly voices, cached in S3, and MP4 export. MP4 export renders the walkthrough with headless Chromium and ffmpeg, so it brings 1.0's short-lived render tokens with it. 33b also brings the 1.0 copy of each company's settings.

Menu: **System Tools** → Executive Walkthrough (`/presentation`).

## Permissions

| Permission | 1.0 | Allows |
| --- | --- | --- |
| `presentation.view` | `industrial.presentation.executive.view`, `industrial.walkthrough.view` | Play the walkthrough in the app. |
| `presentation.manage` | `…executive.manage`, `industrial.walkthrough.manage`, `narration.edit`, `voices.manage`, `analytics.view` | Settings, voice and scene narration, and the studio's counts. |
| `presentation.share` | `industrial.walkthrough.share.manage` | Make and revoke public share links. Marked sensitive: a link shows the walkthrough to people outside the company. |

All three are company-wide. Company administrators and owners get all three. The safety manager role template gets `presentation.view`; 1.0 gave these permissions only to its admin roles.

## The script

`apps/web/src/lib/forgeWalkthroughScript.ts` is 1.0's *Forge Industrial Safety – Complete Platform Overview*: 22 chapters of one scene each, with 1.0's narration and timing.

- **Routes.** Each scene points at its 2.0 page: `/analytics`, `/personnel`, `/assets` for 1.0's `/modules/equipment/`, and so on.
- **Permissions.** Each scene names the permission its page needs, taken from the page's menu entry. In the app, a scene the viewer can't open is skipped, as 1.0 skipped modules that weren't available. Calendar and Reminders appear once the Calendar slice (S31) is in.
- **Runtime.** A scene stays for its own length, or for its narration if that runs longer (150 words a minute at the chosen speed). The studio shows the full runtime against 1.0's runtime monitor: green to 9:15, yellow to 9:30, orange to 9:45, red beyond.

## Settings and narration (the studio)

`/presentation/studio` covers 1.0's `/settings/presentation` and Walkthrough Studio's scene editor. It has these settings:

- On or off for the company.
- Narration voice: 1.0's six professional voices.
- Narration speed: 90–115%.
- Captions on at the start.
- The opening and closing cards.
- Closing text.

Each scene's narration can be rewritten (up to 2,000 characters) and its length set (5–120 seconds). A module scene can also be left out.

- **Saving.** `forge_walkthrough_save_settings` saves everything in one step.
- **Limits in the database.** The database checks the voice, the speed and the shape of the scene changes, whoever writes.
- **Unchanged narration.** Narration left as the script has it is not stored as a change, so later script updates still reach that scene.

## The player

`/presentation/play` covers the play page; the start page (`/presentation`) lists the chapters and the runtime.

- **Scenes.** Each module scene shows its real 2.0 page in a frame, behind a caption with the narration. The page can't be clicked while the walkthrough plays, as in 1.0's presentation mode.
- **Title cards.** The opening and closing scenes are title cards with the company logo, read from `lib/forgeCompanyLogo.ts` (1.0's presentation logo page set the tenant's branding logo; in 2.0 that's the company logo in company settings), the company name, 1.0's taglines and the closing text.
- **Controls.** Play and pause, back and next, a chapter list, captions on or off, narration on or off, and Exit. Keys: space, the arrows, C and Escape.
- **Moving on.** A scene moves on when its time is up and its narration has finished.
- **Framing.** The frames are same-origin, so the CDN in front of 2.0 must not send `X-Frame-Options: DENY` or `frame-ancestors 'none'` for `/v2`. `SAMEORIGIN` and `'self'` are fine. 1.0's static-site CloudFront policy denies framing. If a page can't be framed, the player shows that scene as a slide instead.
- **Counts.** Starting and finishing are recorded for the studio's counts.

## Share links

A share link plays the walkthrough to anyone who has it, without signing in, at `/walkthrough/[token]`. Someone with `presentation.share` makes links in the studio:

- **Name:** who the link is for.
- **Expiry:** 1, 7, 30 or 90 days.
- **PIN:** optional, 4–12 digits.
- **Chapter list:** whether the visitor can jump between chapters.

The studio lists each link with its status, views and last view, and can revoke it.

**What a link shows.** Only the presentation: the script with the company's changes, the company name and logo, and the closing text. Scenes are slides, not app pages, so no records, people or other company data reach the visitor. A link with a PIN shows nothing of the company until the PIN is entered.

### Security

1.0's share links had an 8-character public code, an unsalted SHA-256 PIN, no limit on guesses and an optional expiry. 2.0's are stricter:

- **Unguessable tokens.** A link's token is 256 random bits (43 base64url characters). Only its SHA-256 is stored. The address is shown once, when the link is made.
- **Expiry and revocation.** Every link expires, within 90 days at most. A revoked link stays revoked. Links are never deleted on their own, and their token, PIN and company never change; the database enforces this. A company has at most 25 open links. A link stops opening while the walkthrough is turned off for the company.
- **Rate limits.** Opening links is limited to 60 per address per 10 minutes, whether the token is real or not. Wrong PINs are limited to 5 per address and link per 15 minutes, followed by a 15-minute wait. Limits are counted in the database against a SHA-256 of the address; no address is stored.
- **PINs.** PINs are kept as salted scrypt hashes and compared in constant time. A correct PIN sets an httpOnly cookie for that link's path only, for up to 12 hours.
- **The page.** It is `noindex` and sends no referrer, so the token doesn't leak to other sites.
- **Database access.** Every table is service-role only. Anon and signed-in users can read none of them and can't call the functions.

## What changed from 1.0

- **Narration in 33a comes from the browser.** The browser's Web Speech voices read the narration, using the closest voice to the chosen profile at the chosen speed. 1.0's recorded Polly narration and MP4 export come in 33b.
- **No element highlights.** 1.0 moved a cursor to and highlighted elements marked `data-walkthrough` on its pages. 2.0's pages don't carry those marks, so a scene shows the whole page.
- **No demo tenant controls.** 1.0's studio could switch a tenant to demo mode and reseed it. 2.0 keeps demo data out of this slice.
- **Stricter share links.** See Security above.

## Where it lives

- Migration: `apps/web/supabase/migrations/20270150100000_s33_executive_walkthrough.sql`. It adds:
  - the tables: `forge_walkthrough_settings`, `forge_walkthrough_share_links`, `forge_walkthrough_events` and `forge_walkthrough_rate_limits`;
  - their rules;
  - the functions: `forge_walkthrough_save_settings`, `forge_walkthrough_create_share_link`, `forge_walkthrough_revoke_share_link`, `forge_walkthrough_open_share` and the rate-limit functions;
  - the permissions and the menu entry.
- Script and rules (pure): `apps/web/src/lib/forgeWalkthroughScript.ts`. Server: `forgeWalkthrough.ts`.
- Pages: `apps/web/src/app/(back)/presentation` (start page, `/play`, `/studio`, and `actions.ts`) and `apps/web/src/app/walkthrough/[token]` (public page, PIN form and action).
- Components: `apps/web/src/components/walkthrough`.

## Tests

- `node --experimental-strip-types --test apps/web/tests/port-s33-walkthrough-rules.test.cjs`: the script, played scenes, runtime, settings input, share link input, tokens and PINs.
- `node apps/web/tests/port-s33-walkthrough-db.cjs`: settings limits, link expiry and the 25-link limit, fixed tokens and PINs, revocation, opening states and view counts, rate limits, append-only events, closed tables and functions, permissions and the menu.
- `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s33-walkthrough.spec.cjs --reporter=line --workers=1` (from `apps/web`): the studio, the player, share links for a signed-out visitor, a PIN link, revoked and made-up links, and access.
