# LA-04: every loading, empty and error state

2026-12-13 · mobile only (`apps/mobile`), no API, spec or api-client change · tests **mobile 399 → 442** (441 pass; the one failure is `build-config` › "EAS file variable first, then a local file", which fails identically on `main`) · `tsc --noEmit` clean before and after · secure-design: offered and declined (UI state handling only).

## How this was done

- **Read, not run.** Every route under `apps/mobile/app/` was read: the tabs, stacks, modals, settings, onboarding, import, shelves, social and stats. For each data load, the trace runs from `api.*` / `OfflineRepository` / SecureStore to what renders while loading, when empty and when it fails. Four read-only passes split the 60 files. Every high-risk finding (anything that invites a wrong action or never ends) was then re-read by hand before it was fixed.
- **Not checked on a phone.** Nothing here was checked on a phone or emulator. The tests read screen source and assert on wiring (the house style, as in `settings.test.ts`), plus the pure `stateForError` / `loadErrorSubtitle`.
- **Failure kinds:**
  - **offline:** no answer; `FlyleafApiError` has no `status`.
  - **server:** any other status, 5xx included.
  - **missing:** a 404.
  - A **401** is refreshed by the interceptor (`api.ts`), and only a refused refresh ends the session, which sends tabs to their guest branch. A **403** `email_unverified` opens the verify prompt. No screen below handles either itself.
- **Compared against** PRD §6 "Empty/Loading" and "Error" fields where they exist (many screens have none), §4.1 / §6.13 (Home never empty), and design.md §5 (skeletons, never a full-screen spinner). **No screen uses a full-screen spinner.**

## What was built

- **`loadErrorSubtitle(kind)`** in `src/lib/useRemote.ts`, next to `stateForError`. It holds the two sentences `RemoteStatus` already used: "Check your connection and try again." for *offline*, and "Something went wrong on our side. Try again in a moment." otherwise. `RemoteStatus` now calls it. No new UI component: every fix is the existing `EmptyState` + `Button label="Try again"`, as in `onboarding/follow.tsx`, or `RemoteStatus` where a screen shows one resource.
- **New copy:**
  - Error titles follow the existing "Couldn’t load …" pattern (`RemoteStatus`, the feed, notifications).
  - "Search isn’t working right now" for Discover search.
  - "Couldn’t search right now." for Log and Current read.
  - First pass: no new empty-state copy; each one was raised as a decision. Second pass: the copy chosen for D1–D12 is listed under Decisions.
- **Header check (LA-02 note).** Every route file is registered in `app/_layout.tsx`; the check compared the files under `app/` with the `Stack.Screen` names and found none missing. No screen sets `headerShown: true`, and the stack's default is `false`. The `app/profile/*` screens are registered: commit 9c2ce59 (1 Nov 2026, "double headers") added them after the LA-02 note of 24 Oct. No doubled header is possible from the stack. **A look on a phone is still worth doing.**

## Matrix

Legend:
- **ok:** matches the PRD, or is sensible where the PRD is silent.
- **FIXED:** changed in this task, with a test in `load-states.test.ts`.
- **DECISION:** see the list below.
- **FOLLOW-UP:** a real gap the first pass left, see the list below.

The table is the first-pass audit. Every DECISION and FOLLOW-UP in it was closed in the second pass on 13 Dec 2026 (D8 by keeping the current behaviour); the lists below say how.

### Tabs

| Screen | Loading | Empty | Error | Gap | Fix |
|---|---|---|---|---|---|
| Home `(tabs)/index` · first page | Skeleton feed entries | Friends: "Your feed is quiet" + Find readers. **Popular: blank (`return null`)** | "We couldn't load the feed" + Try again | 5xx said "check your connection". Popular empty is blank, against §6.13 "never truly empty" | FIXED copy by kind. Popular empty: DECISION D1 |
| Home · refresh | Pull spinner | n/a | Notice "You are offline. Showing what was loaded before." | A 5xx was called "offline" | FIXED: "Something went wrong on our side. Showing what was loaded before." unless offline |
| Home · next page | Footer spinner | "You're all caught up" | "Could not load more." + Try again | none | ok (§6.13 inline retry row) |
| Home · import banner (`ImportProgressBanner`) | "Connecting…" only without data | no banner | Polling error stored, never shown; polls every 2 s forever, also after a 404 | Stale progress with no sign | FOLLOW-UP F1 |
| Discover · Popular row | Hidden until loaded | Hidden | Omitted | none | ok (§6.21 "a failed row is omitted") |
| Discover · Featured lists | SkeletonList | "No community lists yet" | **Same as empty** | Error read as empty, no retry | FIXED |
| Discover · book / list / author search | SkeletonList | "No results for …" (+ Did you mean, Scan) | **Same as empty** | A search outage read as "no such book" (§6.22) | FIXED: "Search isn’t working right now" + Try again. Authors keep a 404 as empty, on purpose (older server). Recents beside the message: FOLLOW-UP F2 |
| Reading `(tabs)/reading` | **None:** "Nothing on the go" while SQLite loads | "Nothing on the go" + suggestions; "Your queue is clear"; DiaryView empty | Server sync failure silent; the phone's data stays | No skeleton (§6.15 "Skeleton cards") | FIXED: SkeletonList until the first local read. Fresh install, offline and empty: DECISION D6. Copy drift "Your queue is clear" vs §6.19 "Nothing saved yet": DECISION D7 |
| Shelves · Mine | ShelfSkeletons, but `loading` started false | Starter shelves (§6.33) | **Starter shelves** | **A reader with shelves, offline, was offered starter shelves to create again** | FIXED: error state; `loading` starts true so the starters cannot flash |
| Shelves · Saved | ShelfSkeletons | "No saved shelves yet" | Same as empty | Error read as empty | FIXED |
| Shelves · Saved, load more | "Loading…" | n/a | Silent; button stays | Minor | FOLLOW-UP F3 |
| Shelves · Curated | ShelfSkeletons | "No curated shelves yet" / "No shelves found for …" | Same as empty | Error read as empty | FIXED |
| Profile `(tabs)/profile` · header | From session user | "No bio yet · Edit profile…" | **"0 followers · 0 following", "No bio yet"**; Edit profile pre-filled blank | **Saving Edit after a failed load would have sent `null` name and bio** | FIXED: counts "—" until loaded, no bio prompt, Edit profile disabled until the profile is in |
| Profile · favourites / stats | Skeleton | Four "+" slots; fallbacks | **Four empty slots** | Error read as a new account | FIXED: "Couldn’t load your profile" + Try again in place of both sections |
| Profile · goal ring | Skeleton | "Set goal" | **"Set goal"** | Invited to set a goal that may exist | FIXED: ring hidden when the goal request failed (a reader with no goal gets 200 + `goal: null`, so "Set goal" still shows for them) |
| Profile · stats strip when stats failed | Skeleton | — | "0 pages tracked" | False zero, low | FOLLOW-UP F4 |
| Profile · Wall section | Local | Hidden at 0 | Hidden | Shown from 1 book; §6.37a says hide under 4 | DECISION D8 |

### Book and reading

| Screen | Loading | Empty | Error | Gap | Fix |
|---|---|---|---|---|---|
| `work/[id]` | RemoteStatus skeleton | n/a | RemoteStatus (404 / server / offline) | Cover and title not drawn from the navigation payload (§6.24) | ok; payload: FOLLOW-UP F5 |
| `work/[id]` · Reviews tab | SkeletonList | "No reviews yet" + Write | **Same as empty** | Error read as empty | FIXED |
| `work/[id]` · Mute | — | — | `isMuted` never loaded | Shows "Mute" for a muted book | DECISION D9 (needs a field on `Work`) |
| `work/[id]/editions` | Shape-matched skeleton | "No editions found in this format / Choose All" | **Skeleton for ever** (`.catch(() => {})`) | Never ends; no retry | FIXED: RemoteStatus. Empty with the filter already on All: DECISION D3 |
| `author/[id]` | RemoteStatus | "No books by this author…"; bio hidden | RemoteStatus | Load more fails silently | ok; FOLLOW-UP F3 |
| `series/[id]` | RemoteStatus | **None:** "0 of 0 read · 0%" over nothing | RemoteStatus | No empty message | DECISION D2 |
| `review/[id]` | Skeleton | n/a | **Alert "Not found" then back, for every failure** | Offline / 5xx called "removed"; Alert where inline belongs; no retry | FIXED: RemoteStatus noun "review". Tombstone wording (§6.26): DECISION D4 |
| `review/compose/[id]` | No UI; form editable during prefill | Red banner "Log this book…" | **Prefill errors swallowed** | Offline while editing a published review: blank body, "Write a review"; posting would replace it (inferred). Text typed during prefill is overwritten. Post failure is an Alert, not inline (§6.27) | FOLLOW-UP F6 |
| `read/[id]/comments` | SkeletonList | "No comments yet" / "Comments are closed." | **Every failure "This read is no longer available."** | Offline / 5xx called gone, no retry | FIXED: 404 keeps "Not available"; otherwise error + Try again. Load more silent: F3 |
| `finish/[id]`, `dnf/[id]` | Title skeleton | n/a | Submit: Alert with raw message, input kept | **Skeleton for ever with no user** (early return before `try`); a read not on this phone shows "This book" and queues a write the server will refuse (inferred) | DECISION D5 |
| `log` | SkeletonList | "Type a title…" / "No books match that search" | **Same as no results** | Error read as no results | FIXED. No request sequencing (a slow answer can overwrite a later one): FOLLOW-UP F7 |
| `scanner` | Shutter spinner / "Searching…" | n/a | 404 not in catalog; 422 invalid ISBN; else "check your connection" | 5xx blamed the connection | FIXED. Live lookup and "suggest this book" (§6.23): out of scope. "Enable camera access" after permanent denial: FOLLOW-UP F8 |
| `diary` | SkeletonList | DiaryView "Your diary starts with the first book you finish." (§6.20) | Server refresh silent | **Skeleton for ever with no user**; fresh install offline looks like no finishes | FIXED both: no user ends loading; sync failed with nothing on the phone shows the error + Try again |

### Shelves, people, stats

| Screen | Loading | Empty | Error | Gap | Fix |
|---|---|---|---|---|---|
| `shelf/[id]` | Skeleton | "This shelf is empty" (owner / visitor) | Alert (raw message) then back | **A failed refocus or pull-to-refresh threw the reader off a shelf already on screen** | FIXED: a loaded shelf stays. First-load failure still Alert-then-back, raw message: FOLLOW-UP F9 |
| `shelf/[id]/edit`, `reorder` | Skeletons | "No books to reorder" | Alert then back | Alert where inline belongs | FOLLOW-UP F9 |
| `shelf/create` | — | — | Duplicate-name list fails silently | §6.35 warning skipped offline | ok (documented) |
| `shelf/deleted` | SkeletonList | "Nothing deleted recently" | **Alert over "Nothing deleted recently"** | Error read as empty | FIXED |
| `u/[username]` (link) | Skeleton | n/a | **Every failure "This account could not be found"** | Offline / 5xx called not found, no retry | FIXED: 404 keeps the copy; otherwise "Couldn’t open this profile" + Try again |
| `u/[username]/shelves/[slug]` | Skeleton | n/a | 404 "does not exist, or it is private"; else raw message | No retry; raw text | FOLLOW-UP F9 |
| `user/[id]` | SkeletonHeader + grid | Sections hidden | **Every failure "Reader not found"**; after Block, also "Reader not found" | No retry; post-block copy | FOLLOW-UP F10; post-block state DECISION D10 |
| `user/[id]/followers`, `following` | SkeletonList | "No followers yet" / "Not following anyone yet" | 404 "private or unavailable"; else "check your connection" + Try again | 5xx blamed the connection | FIXED copy by kind. Load more Alert-only: F3 |
| `wall` (own) | SkeletonCoverGrid | "Every book you finish adds its cover here" | Server refresh silent | Fresh install offline looks empty | FIXED: error + Try again when nothing is on the phone |
| `wall` (another reader's) | SkeletonCoverGrid | Same, says "you" | **Same as empty**; no user leaves the skeleton | Error read as empty; skeleton for ever | FIXED both. Third-person empty copy: DECISION D11 |
| `stats` | Card skeletons | "Finish a few books and your stats will appear" (§6.40) | **Same as empty**; a failed year change kept last year's figures under the new chip | Error read as empty; mislabelled figures; no user leaves the skeleton | FIXED all three. Another reader's copy says "your": DECISION D11 |
| `year-in-review` | Story skeleton | `yirEmptyCopy` | "We couldn't load your year in review" | No retry | FIXED: Try again |
| `notifications` | SkeletonList | "Nothing yet…" (§6.14) | "Couldn't load notifications" + Try again | 5xx blamed the connection | FIXED copy. Load more silent and can stall; focus refresh never runs (stale `loading`, inferred): FOLLOW-UP F11 |
| `share` | Card skeleton | n/a | `shareErrorMessage` (good) | Says "Try again" with no control; device-share error hidden behind the image | FOLLOW-UP F12 |
| `sync-issues` (local only) | **None** | "Everything is synced" | DB error unhandled | Claims "synced" before it has looked | FOLLOW-UP F13 |
| `moderation/[id]` | Text skeleton | n/a | **Every failure "Not found"**; no id leaves the skeleton | Offline / 5xx called gone | FIXED: 404 keeps "Not found"; otherwise error + Try again; no id is "Not found" |
| `licences` | Bundled | — | — | none | ok |

### Account, onboarding, import, settings

| Screen | Loading | Empty | Error | Gap | Fix |
|---|---|---|---|---|---|
| `auth` (log in / sign up / forgot) | Button spinner, form kept | n/a | Inline notices by kind (`authErrors.ts`) | Resend failure always says "wait"; old success notice can sit beside the error | ok (§6.3/6.4 met); minor: FOLLOW-UP F14 |
| `verify-email` | "Verifying…" | n/a | 400 → expired + new link; else "Check your connection, then open the link again." | 5xx blamed the connection; no retry; resend has no busy guard | FIXED copy + Try again. Busy guard: F14 |
| `reset-password` | Button spinner | n/a | 400 → expired (§6.5); 422 inline; else "unreachable" | Minor copy | ok |
| `onboarding/import` | Button spinner + upload % | n/a | Alert; file kept | Alert where inline fits; column mapping (§6.8) not built | ok for LA-04; mapping is product scope |
| `onboarding/follow` | SkeletonList | "No suggestions yet" | "Could not load suggestions" + Try again | Copy says "check your connection" for every kind; kept on purpose (it also offers the skip), allowed by the test | ok (reference pattern) |
| `onboarding/current` | SkeletonList | "No books match …" | **Same as no results** | **Typing "ab" then deleting to "a" left the skeleton for ever** | FIXED both |
| `profile/favourites` | SkeletonList | Four slots | **Four empty slots** | **Save after a failed load sent `[]` and erased the reader's favourites** | FIXED: error + Try again; Save off until loaded. Search sheet: error shows nothing and no "no results" text: FOLLOW-UP F15 |
| `import/index` · history | SkeletonSettings | "No imports yet" | **Same as empty**; exports vanish | Error read as empty | FIXED. Upload / export errors are Alerts with input kept: ok |
| `import/unmatched` | SkeletonList | "Every book is sorted" | **Alert, then "Every book is sorted"**; no id leaves the skeleton | A failed load read as success | FIXED: 404 / no id "This import isn’t available"; otherwise error + Try again. Per-row search: F15 |
| `profile/blocked`, `muted` | SkeletonList | EmptyState | EmptyState + Try again | 5xx blamed the connection; failed refresh of a non-empty list silent | FIXED copy; refresh: ok |
| `profile/requests` | SkeletonList | EmptyState | EmptyState + Try again | 5xx copy; accept/decline failure silent, the request just reappears | FIXED copy; silent action: DECISION D12 |
| `profile/reports` | SkeletonList | EmptyState | EmptyState + Try again; notices failure hides the section | 5xx copy; hidden notices look like none | FIXED copy; notices: FOLLOW-UP F16 |
| `profile/content` | Session user | "No content settings" | Inline save error | Save ok but `refreshUser()` failing says "not saved" (inferred) | FOLLOW-UP F17 |
| `profile/delete-account` | Button spinner | — | Inline, by kind; password kept | `signOut()` throwing after a delete would say "Nothing was deleted" (inferred, not checked) | FOLLOW-UP F17 |
| `settings/index`, `appearance`, `about` | No remote data | — | — | none | ok |
| `settings/account` · devices | SkeletonSettings | "No other devices" | Row "Could not load your devices / Tap to try again" | Guest by deep link gets `return null` (blank) | FOLLOW-UP F18 |
| `settings/privacy`, `settings/notifications` | SkeletonSettings | n/a | EmptyState + Try again; inline save error | 5xx blamed the connection | FIXED copy |
| `+native-intent` | — | — | Bad link falls back | none | ok |

## Decisions (resolved 13 Dec 2026)

Each needed copy or behaviour the PRD did not give. The owner chose D6, D7, D8 and D11; the rest follow the recommendation that was written here.

1. **D1: Home, Popular with nothing in it.** Was a blank screen. **Done:** EmptyState "Nothing here yet" / "Readers’ finishes and reviews show up here as people join." with Discover books, shown only once a tab has been served (`feed.servedTab !== null`).
2. **D2: Series with no entries.** Was "0 of 0 read · 0%". **Done:** the progress card is hidden and "No books in this series yet" shows under the list heading.
3. **D3: Editions, empty with the filter on All.** **Done:** "No editions listed for this book"; a narrower filter keeps the old copy.
4. **D4: Deleted review.** **Done:** the §6.26 tombstone, "This review was removed" with Go back, on a 404. Other failures keep RemoteStatus.
5. **D5: Finish / DNF when the read is not on this phone, or there is no user.**
   - **Done (screens):** no user ends the skeleton. A read that is not on the phone shows "This book isn’t in your reading" / "Start it from the book’s page, then come back here." with Go back.
   - **Done (repository):** `finishRead` and `dnfRead` throw `ReadNotFoundError` when the `UPDATE` touches no row, before anything is queued.
   - *Not changed, and seen while testing:* the `UPDATE` is `WHERE id = ?`, not scoped to the user, so a second account on the same phone could finish another account's read by id. This was already the case and is outside LA-04: **FOLLOW-UP F19**.
6. **D6: Fresh install, offline, empty Reading tab (owner: add a caption).** **Done:** if the background sync failed and there are no reads, "Your library hasn’t synced yet. Pull down to try again." under "Nothing on the go".
7. **D7: Copy drift (owner: PRD wins).** **Done:** "Nothing saved yet" (§6.19).
8. **D8: Profile Wall threshold (owner: keep showing from 1 book).** No change. This is a deliberate departure from §6.37a's "hide under 4".
9. **D9: Mute state on Book detail.** No API change was needed: `api.getMutes()` already lists muted works. **Done:** Book detail loads it per book and user, and a failure leaves "Mute" as before.
10. **D10: Another reader's profile after you block them.** **Done:** "You blocked @name" / "They can’t see your profile or content, and you won’t see theirs." with Unblock. A failed unblock shows the house Alert "Not unblocked".
11. **D11: Third-person empty copy (owner: proposed copy).** **Done:**
    - Wall: "No finished books to show yet".
    - Stats: "No stats to show yet" / "Stats appear once they have finished three books", with no button.
12. **D12: Follow request accept / decline failure.** **Done:** Alert "Couldn’t accept" or "Couldn’t decline" / "Try again.", then the list reloads.

## Follow-ups (done 13 Dec 2026)

- **F1:** Import banner.
  - The polling error shows by kind: "This import is no longer available.", or "Couldn’t refresh the import status." followed by "Check your connection." or "Trying again.".
  - A 404 stops polling, through the new `stopOn` in `importPolling.ts`.
- **F2:** Discover: up to five recent searches as chips beside every search outage, plus Try again.
- **F3:** A failed load-more is a caption beside the button, not silent and not an Alert: Shelves Saved, author bibliography, comments (with its own Try again), followers, following.
- **F4:** Profile pages figure: "—" until stats load.
- **F5:** Book detail draws the cover, title and author it was opened with while it loads.
  - `workHref(id, work)` in `src/lib/workPreview.ts` adds them as route params; `RemoteStatus` takes an optional `preview`.
  - Callers that already hold the data use it: Discover, Profile, Reading, Shelves, author, series, shelf detail, another reader's profile, the Wall.
  - Other callers (FeedCard, DiaryView, stats, scanner, log, review) still pass the bare id and get the skeleton as before.
- **F6:** Review composer.
  - The body is not editable while the prefill runs.
  - If the book or the published review fails to load, an inline message offers Try again and Post stays off (the button and the handler both check). An offline edit can no longer replace a published review with a blank start.
  - A failed post is a caption on screen ("Couldn’t post your review. Your draft is kept." plus the reason by kind), not an Alert with the raw message.
- **F7:** Log search shows only the latest query's answer (`latestOnly`).
- **F8:** Scanner: once the camera is denied for good (`canAskAgain` false), the button opens Settings.
- **F9:**
  - Shelf detail (first load), Edit shelf and Reorder show RemoteStatus noun "shelf" with Try again, instead of Alert-then-back.
  - The `/u/name/shelves/slug` link uses the house copy instead of the raw message, and offers Try again unless the shelf is gone.
- **F10:** Another reader's profile: a failure that is not a 404 shows "Couldn’t load this profile" with Try again; a 404 shows "This account no longer exists".
- **F11:** Notifications.
  - Load more has a "Could not load more." footer with Try again.
  - The focus refresh now runs; it used to read a `loading` that was captured as true at mount.
  - A guest gets a Sign in button.
- **F12:** Share card: Try again when the card fails, and the "sharing not available" message shows even with a card on screen.
- **F13:** Sync issues: a skeleton until the queue is read, an error state if reading it fails, and Alerts when retry or discard fail.
- **F14:** Auth.
  - Resend clears the old notice first, and an offline or 5xx failure says so instead of "please wait".
  - Verify-email's "Send a new link" ignores a second tap while sending.
- **F15:** Favourites sheet and unmatched rows: "Couldn’t search right now" with Try again, and a no-matches line. The favourites sheet is sequenced, and an unmatched row drops answers to a query it no longer shows.
- **F16:** Your reports: a failed decisions load shows "Couldn’t load decisions about your content" with Try again.
- **F17:**
  - Content settings: a save that succeeded stays saved even if the refresh after it fails.
  - Delete account: once the delete call succeeds, nothing after it can show "Nothing was deleted". `signOut` already caught its own steps (`sessionFlow.ts`), so this second case was never reachable; the split guards against it anyway.
- **F18:** Account settings for a guest: "Not signed in" / "Sign in to manage your account".
- **F19:** One account on a shared phone can no longer change another account's local read. Found while testing D5 and fixed separately.
  - The `UPDATE reads` in `finishRead`, `dnfRead`, `saveProgress` and `saveReview` add `AND user_id = ?`. Finish and DNF on another account's read now throw `ReadNotFoundError` and queue nothing.
  - `saveProgress`, `saveReview` and `deleteRead` throw `ReadNotFoundError` before writing or queueing when the id is another account's local read. `progress_events` has no `user_id`, so this also covers its insert and delete. A read this phone has not cached is handled as before.
  - Five repository tests on a real SQLite driver cover finish, DNF, progress, review and delete.

## Not verified

- No phone or emulator run: every state above was read in code, and the fixes are checked by source-wiring tests, two repository tests on a real SQLite driver, two polling tests and typecheck only. In particular the F5 preview header, the F6 composer lock and the F8 Settings link have not been seen on a device.
- Items marked *inferred* were reasoned from code, not reproduced. The data-loss paths (favourites, Profile edit) and the stuck skeleton in Current read were re-read by hand before fixing.
- Both themes and 200% type were not looked at (LA-10).
