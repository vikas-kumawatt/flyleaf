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
  - No new empty-state copy was written: every new empty state is listed under DECISION NEEDED.
- **Header check (LA-02 note).** Every route file is registered in `app/_layout.tsx`; the check compared the files under `app/` with the `Stack.Screen` names and found none missing. No screen sets `headerShown: true`, and the stack's default is `false`. The `app/profile/*` screens are registered: commit 9c2ce59 (1 Nov 2026, "double headers") added them after the LA-02 note of 24 Oct. No doubled header is possible from the stack. **A look on a phone is still worth doing.**

## Matrix

Legend:
- **ok:** matches the PRD, or is sensible where the PRD is silent.
- **FIXED:** changed in this task, with a test in `load-states.test.ts`.
- **DECISION:** see the list below.
- **FOLLOW-UP:** a real gap not fixed here, see the list below.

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

## DECISION NEEDED

The fix in each case depends on copy or behaviour the PRD does not give. A recommendation follows each.

1. **D1: Home, Popular with nothing in it.** §6.13 assumes Popular is never empty, but before launch it can be. Today the screen is blank. *Recommend:* an EmptyState, e.g. "Nothing here yet" / "Readers' finishes and reviews show up here as people join", with a Discover button.
2. **D2: Series with no entries.** The screen shows "0 of 0 read · 0%". *Recommend:* hide the progress line and show "No books in this series yet".
3. **D3: Editions, empty with the filter already on All.** The screen says "Choose All". *Recommend:* "No editions listed for this book".
4. **D4: Deleted review.** §6.26 asks for a tombstone ("This review was removed"). The 404 now shows RemoteStatus's "This review isn’t available / It may have been removed, or the link is out of date." Accept that wording, or add the tombstone?
5. **D5: Finish / DNF when the read is not on this phone, or there is no user.** The skeleton never ends today. Ending it would show a form that either does nothing (no user) or queues a write the server will refuse (no read). *Recommend:* an EmptyState "This book isn’t in your reading" with a button to the book, and a repository-level check that the `UPDATE` touched a row.
6. **D6: Fresh install, offline, empty Reading tab.** The PRD says "never block". Should "Nothing on the go" carry a caption saying the library has not synced yet? (Diary and Wall now show an error in that case.)
7. **D7: Copy drift.** Want to read says "Your queue is clear"; §6.19 says "Nothing saved yet" + Discover shortcut. Which wins?
8. **D8: Profile Wall threshold.** It shows from 1 book; §6.37a says hide it under 4.
9. **D9: Mute state on Book detail.** `isMuted` is never loaded, so a muted book shows "Mute". This needs the API to return it on `Work` (not verified whether it does).
10. **D10: Another reader's profile after you block them.** It says "Reader not found". *Recommend:* "You blocked @name" with Unblock.
11. **D11: Third-person empty copy.** Another reader's empty Wall and Stats say "you" / "your".
12. **D12: Follow request accept / decline failure.** It is silent and the request reappears. *Recommend:* the house action-failure Alert ("Couldn’t accept. Try again.").

## FOLLOW-UP (real gaps, not fixed here)

None of these needs a product decision. Each was left out to keep this change to one concern per screen.

- **F1:** `ImportProgressBanner`: show the polling error as a caption; stop polling on a 404 (`importPolling.ts`).
- **F2:** Discover: show cached recents beside the search outage (§6.22).
- **F3:** Load-more failures are silent or Alert-only: Shelves Saved, author bibliography, comments, followers, following.
- **F4:** Profile stats strip shows "0 pages tracked" when stats failed; should be "—".
- **F5:** Book detail: draw the cover and title from the navigation payload while loading (§6.24); needs route params.
- **F6:** Review composer (`review/compose/[id]`), the largest one left:
  - lock the form while prefilling
  - show a prefill failure inline with Retry, and block Post until it succeeds, so an offline edit cannot replace a published review with a blank start
  - move the post failure inline (§6.27)
- **F7:** Log search has no request sequencing; reuse `latestOnly` from `searchState.ts`.
- **F8:** Scanner: after camera permission is permanently denied, offer Settings.
- **F9:**
  - Shelf detail first load, Edit shelf and Reorder: Alert-then-back with a raw `err.message`; should be RemoteStatus noun "shelf".
  - `u/[username]/shelves/[slug]`: a raw message, and no retry.
- **F10:** Another reader's profile (`user/[id]`): use RemoteStatus so offline and 5xx are not "Reader not found".
- **F11:** Notifications:
  - an inline retry footer for load more
  - the focus refresh reads a stale `loading` and never runs (inferred)
- **F12:** Share card: a Try again control, and the device-share error visible.
- **F13:** Sync issues: a loading state before claiming "Everything is synced", and catches on load, retry and discard.
- **F14:** Auth:
  - clear the old notice on resend failure
  - a busy guard on verify-email's "Send a new link"
- **F15:** Search inside the favourites sheet and the unmatched rows: an error state and a "no results" line.
- **F16:** Your reports: a failed notices load looks like "no decisions".
- **F17:** Content settings and Delete account: a success followed by a failing refresh or sign-out reads as failure (inferred, not checked).
- **F18:** `settings/account` for a guest reached by link: show "Not signed in" instead of a blank screen.

## Not verified

- No phone or emulator run: every state above was read in code, and the fixes are checked by source-wiring tests and typecheck only.
- Items marked *inferred* were reasoned from code, not reproduced. The data-loss paths (favourites, Profile edit) and the stuck skeleton in Current read were re-read by hand before fixing.
- Both themes and 200% type were not looked at (LA-10).
