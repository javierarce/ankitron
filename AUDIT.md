# Ankitron audit

21 December 2026 · macOS arm64 · v0.66.0 · `ad4fa206`

## 1. Executive summary

**Fix deck rename and move before shipping another release.** In an isolated Anki 26.11 profile, the actual rename function returned success after deleting the only note in a deck named `Q" "q`. Renaming `Star*` also moved an unrelated deck's card. The same search construction affects browse, export and counts. Until fixed, avoid renaming or moving paths containing search metacharacters, including paths in their descendants.

The next priorities are preventing cross-deck import overwrites, accidental grades and misleading success states. I reproduced an import into Audit changing a note in Starling, a held key grading a card, a failed sync with no retry shown, and a failed count showing “You're all caught up.” All 768 frontend tests and seven Rust tests passed. Several tests explicitly accept behavior that disagrees with real Anki.

**Keep the existing stack and Anki's scheduler.** The most visible measured frontend cost was rebuilding 5,000 rows after clearing search, a median 247 ms. The latest batching change fixed a real flag-read failure, but a backlog of 60 media requests delayed a foreground read by 1.53 seconds. Fix the producers of excess work before changing the concurrency cap. There is no evidence here for replacing React, moving scheduling into Rust, or building a second collection database.

Only this report is proposed for the repository. No application source, dependency versions or tests were changed. All Anki writes and review experiments used synthetic data. No personal collection, review history or sync state was modified.

## 2. Ten highest-impact improvements

Rank balances observed impact, reach, reversibility and cost. Effort is one engineer's estimate including tests. For larger tasks the first step is the smallest useful safeguard. IDs refer to the detailed findings.

| Rank | First change to ship | Severity | Effort | Payoff |
|---:|---|---|---|---|
| 1 | D1 · Block unsafe deck paths and verify membership independently before deletion | Critical | ½ day guard, 2–4 days full fix | Prevent silent loss and unrelated card moves |
| 2 | R1 · Ignore repeated keys and respect focused controls | High | ½ day | One deliberate press per reveal or grade |
| 3 | D2 · Require target membership for import updates and restrict overwrite retries | High | 2–3 days | Protect unrelated and newly edited notes |
| 4 | R2 · Fix session sync completion and retry | High | ½–1 day | Make failed sync visible and recoverable |
| 5 | R3 · Check reviewer outcomes and distinguish errors from exhaustion | High | 1–2 days | Prevent false completion and stuck grades |
| 6 | R4 · Invalidate unsafe undo and verify the grade disappeared | High | 1–2 days | Keep progress and review history consistent |
| 7 | D3 · Use the same visible selection for every bulk action | High | 1 day | Prevent hidden rows being changed or deleted |
| 8 | D4 · Separate unavailable counts from zero | High | 1 day | Trustworthy Study and Delete decisions |
| 9 | N1 · Bound requests, stop queuing obsolete background work | High | 2–3 days | Preserve responsiveness through bursts and stalls |
| 10 | N2 · Serialize Anki launch and prove ownership before shutdown | High | 3–5 days | Avoid losing a child or terminating a different process |

The first larger performance project is P1. Its value rises for users who routinely browse thousands of notes. D5 and U1 are inexpensive enough to include alongside the first safeguards.

### Architecture and strengths worth preserving

- **Startup.** Tauri starts the headless launcher in parallel with the webview. Layout gates page mounting on readiness. SyncProvider handles launch, manual and stale refreshes, while the updater checks in the background. The provider cleans up focus listeners, late native subscriptions and its minute timer. Preserve the separation between a refresh attempt and successful sync. See `src-tauri/src/main.rs:204-266`, `src/layout.tsx:79-143`, `src/components/sync-provider.tsx:98-156,182-252` and `src/components/update-provider.tsx:25-45`.
- **Transport.** Domain functions call a single v6 transport via Tauri IPC and Rust HTTP, Vite's development proxy, or a compile-time demo branch. Preserve the concurrency bound, per-action `multi` envelopes, explicit mutation invalidation and absence of automatic write retries. The demo chunk was absent from the production build. See `src/lib/anki-fetch.ts:21-149` and `vite.config.ts:29-55`.
- **Browse and edit.** Home batches due counts and lets today's footer load independently. Deck detail uses lightweight card metadata. Plain search folds text once per note object, operator searches debounce, and memoized rows defer media probes until interaction. TipTap stores collection filenames separately from display URLs. Preserve these choices. See `src/pages/home.tsx:49-89`, `src/pages/deck-detail.tsx:30-78`, `src/hooks/use-note-search.ts:24-57`, `src/components/card-list-note-row.tsx:59-71,115-150` and `src/components/card-editor.tsx:17-52`.
- **Study and stats.** Anki remains responsible for scheduling and autoplay. The session layer checks deck ancestry and retries a stale queue once. The UI provides immediate local summary data with a fixed trend slot. Stats centralizes review parsing, handles calendar days across DST, checks generations before caching, and resolves only 24 trouble-spot candidates. See `src/lib/review-session.ts:59-93`, `src/components/study-card.tsx:233-236`, `src/components/session-summary.tsx:53-70`, `src/lib/stats/activity.ts:16-47`, `src/lib/stats/index.ts:61-99` and `src/lib/stats/hardest.ts:44-54`.

## 3. Evidence and benchmarks

### Scope and method

`HEAD` and `origin/main` both resolved to `ad4fa206`. The branch diff was empty. I compared that commit with `530bf296` and reviewed the recent leech, sync and streak changes. The review covered the runtime modules, demo, tests, build and release configuration, dependencies, and deck format. Generated schemas, artwork and third-party packages were outside the application code review.

I copied just the installed AnkiConnect add-on code and default configuration into new workspaces under `.context/tmp`, with fresh Audit profiles, no account, automatic sync off, separate base directories and loopback ports 18765 and 18766. No personal profile or add-on preferences were copied. The fixture began with empty Default, four Basic notes in Audit and 5,000 single-card Basic notes in Large, with short text and one HTML tag. Later cases added throwaway decks. Write probes verified the active test profile. The two test servers were stopped and their ports checked. The production Tauri executable was built without launching it because its launcher uses the default profile and the UI automatically syncs.

**Evidence labels** used below are **Live** for isolated real Anki, **Browser** for the production frontend in headless Chrome with intercepted requests, **Code** for directly traced logic, and **Risk** for a plausible outcome that was not observed. Browser fault injection is identified explicitly. Timing estimates are local samples, not service guarantees.

| Check | Result |
|---|---|
| Node 26.14.0, pnpm 10.32.1, Cargo 1.96.0 | macOS arm64, Darwin 27 |
| `pnpm lint` and `pnpm exec tsc --noEmit` | Both passed |
| `pnpm test` | 63 files, 768 passed in 7.63 s. Node emitted module registration and localStorage warnings |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 7 passed. See T2 for test isolation |
| `cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets` | Passed with one needless return warning at `src-tauri/src/main.rs:162` |
| `pnpm build` and `pnpm build:demo` | Both passed, 364 and 211 ms reported by Vite. Both warned about chunks over 500 kB |
| `pnpm build:tauri --no-bundle` and local `--bundles app` with updater artifacts disabled | Both passed. Release binary 17,496,688 bytes, .app 17 MiB on disk rounded. No signed release, DMG, notarization or updater installation tested |
| `pnpm outdated --format json` | Registry snapshot used for maintenance triage in T3 |

### Compatibility and request cost

Both installations used the same installed AnkiConnect code, add-on 2055492159, API v6. The test covered the 26.11 bundled executable and 25.09.5 launcher virtual environment. Both completed deck, search, metadata, batch, media, reveal, Good, history, flag and immediate undo checks. Both refused grading before reveal, errored on inactive review, returned false for a missing review deck and created a missing deck on a subsequent stats lookup. Flagging between grading and undo left the review row in place on both. This is a two-version sample. Other add-on revisions, localized models, a credentialed AnkiWeb round trip and audible playback remain unverified. Offscreen logs included deprecated add-on calls and some reviewer JavaScript errors on 26.11. The tested grades still appeared in the review log.

Median milliseconds for Python loopback HTTP through JSON parsing, five sequential calls per case except three for full `cardsInfo`. Bytes are representative 26.11 JSON responses including the envelope. These exclude Rust, IPC, browser rendering and media decoding.

| Action | Anki 26.11 | Anki 25.09.5 | Bytes |
|---|---:|---:|---:|
| version | 24.8 | 24.0 | 28 |
| findNotes, Large | 24.5 | 25.0 | 75,027 |
| notesInfo, 5,000 | 75.1 | 77.8 | 1,252,807 |
| getDecks, 5,000 | 24.9 | 36.0 | 75,038 |
| areSuspended, 5,000 | 24.0 | 24.8 | 35,027 |
| cardsInfo, 5,000 | 265.3 | 261.9 | 5,403,382 |
| getDeckStats, three decks | 24.3 | 24.7 | 301 |
| multi, seven empty flag searches | 25.3 | 24.7 | 244 |
| multi, 30 forecast queries after review experiments | 25.5 | 26.9 | 983 |
| retrieveMediaFile, 64 KiB | 25.1 | 24.6 | 87,413 |
| retrieveMediaFile, 1 MiB | 74.8 | 74.7 | 1,398,133 |

Media used synthetic zero bytes to measure transport only. Full card rendering produced about 72 times the response bytes of `getDecks`. This directly supports E1. Fresh offscreen processes against prepared profiles reached the Audit endpoint in 0.92–1.08 s on six 26.11 launches and 0.74 s on one 25.09.5 launch, polling at about 75 ms. One 26.11 idle run sampled the main Anki process at 4, 7 and 10 seconds. RSS was about 277 MiB and CPU 0.1–0.3%. These short samples exclude child processes, Ankitron and its watchdog. They cannot establish sustained native CPU use or a leak.

### Frontend and computation

Chrome 159.0.8154.110, 1200 × 800, production dist, fresh document per route. Playwright fulfilled local assets and forwarded browser API requests through Node to isolated 26.11. Remote requests were blocked. Sync failures were simulated, with no AnkiWeb traffic. Route timings include navigation, selector detection and two animation frames. Search timings run from dispatching an input event through two frames. Three runs each, with medians and ranges below. These are proxies for readiness, **not native WKWebView time to interaction**.

| Operation | Median | Range | Observation |
|---|---:|---:|---|
| Home to known deck text | 232 ms | 232–286 | Five requests including today's history |
| Detail, four notes | 331 ms | 314–331 | 116 elements, eight requests |
| Detail, 5,000 notes | 601 ms | 598–615 | 60,068 elements, same eight requests, 108–135 ms long tasks |
| Filter to q4999 | 61 ms | 58–79 | One row, no request |
| Clear filter | 247 ms | 231–248 | Rebuild 5,000 rows, 99–108 ms long tasks |
| Filter again to q4000 | 36 ms | 33–36 | One row, no request |

A single first study question was detected at 237 ms. Two Space-to-Pass-button observations took 279 and 283 ms. Selector polling and animation affect these observations. The code guarantees a 180 ms wait before starting reveal and another before sending a grade. One ordinary reveal through next card issued six requests. The production entry was 986.24 kB minified, 300.70 kB gzip, plus 63.16 kB CSS, 11.13 kB gzip. Gzip is a comparison metric, not native startup cost.

For stats I loaded the real `fetchCollectionStats` through Vite in Node, seeded the parsed cache with 5,000 cycling card IDs, rows two minutes apart, 10% Again and the rest Good, and stubbed forecast and card detail responses. Median of seven calls after one warm-up was **4 ms at 10k, 36 ms at 100k and 104 ms at 500k**. This isolates repeated aggregation, excluding real history transfer, parsing and chart paint. The production Stats page on the small history issued two `deckNames` and two `multi` calls.

### Latest change and regression check

- **Improvement confirmed.** I loaded the parent and current `flags.ts` and `anki-fetch.ts` through Vite with Node fetch pointed at the same isolated 26.11 server. Five parent calls each dispatched seven concurrent searches and all five batches had a fetch failure. All five current calls succeeded using one request in 21–27 ms. Keep `multi`. The bundled executable also correctly takes precedence over the installed 25.09.5 environment. See `src/lib/flags.ts:67-85` and `src-tauri/src/anki.rs:148-171,365-379`.
- **New trade-off reproduced.** Against identical 25 ms simulated responses, a `deckNames` requested immediately after 60 media reads completed in 27 ms on the parent and 548 ms on HEAD. On real 26.11 the current implementation took 1,526 ms in one trial with 60 missing SVGs. This measures queue delay. The parent could overload a real server. See N1.
- **Preserve the two pull-based count workers and cancellation.** Only two counts start before a foreground request in the existing test. No evidence that this change broke count totals. The reserve applies only to counts. The older failure-to-zero policy persists. See `src/pages/decks.tsx:23-75` and `src/lib/anki-fetch.test.ts:366-393`.
- **Earlier changes.** Scoped leech counts now use segment notes and the banner clears selection. The streak code distinguishes current and longest. Keep both. The recent sync error copy is useful, but the study effect already cancelled its own result before that change. The rename, import and undo defects below also predate HEAD. See `src/components/card-list.tsx:348-379`, `src/lib/stats/activity.ts:151-166` and R2.

## 4. Findings by category

Paths below are relative to the repository root. Tests that modify data belong in disposable profiles only.

### Data integrity, decks and selection

#### D1 · A rename can delete notes or move unrelated cards — Critical · Live · ½ day guard, 2–4 days full fix

`src/lib/deck.ts:284-370`, `src/pages/deck-detail.tsx:30-43,327-349`, `src/components/deck-header-menu.tsx:67-87`, `src/lib/import-export.ts:483-495`, `src/hooks/use-note-search.ts:163-195`, `src/lib/stats/forecast.ts:62-68`.

Rename creates targets, moves IDs returned by interpolated Anki searches, checks emptiness with the same syntax, then deletes the originals with `cardsToo: true`. For a one-note deck literally named `Q" "q`, the generated `deck:"Q" "q"` matched nothing. The actual function returned a mapping to QQ2 and `notesInfo` for the original ID returned `[{}]`. With Star*, Star*::Kid and Starling, the parent search included Starling. Renaming Star* to Wildcard left Starling empty. Ordinary browse and export also use this syntax.

**Fix and benefit.** Immediately block affected rename/move plans before any write. Centralize literal path encoding, including quotes, backslashes and wildcards. Verify actual card-to-deck membership independently, for example by grouping a complete card ID inventory with `getDecks` for these rare destructive operations. Require distinct target IDs, verify every destination and recheck all source decks before deletion. Abort on uncertainty, including failed preset transfer. Keep the existing collision and self-subtree guards.

**Risk and tests.** Extra reads add latency and cannot make several calls atomic. Serialize app writers, retain a recovery mapping on interruption, and prefer leaving an empty original to destructive cleanup when verification fails. Test both examples, nested special names, empty decks, case collisions, partial moves and insertion between checks. Assert every original note and card ID survives in the expected deck.

#### D2 · Imports can overwrite notes outside the target — High · Live and Code · 2–3 days

`src/hooks/use-deck-import.tsx:58-95`, `src/lib/import-export.ts:278-320,364-429`, `src/components/import-target-dialog.tsx:39-61`.

Matching the file's root name enables collection-wide ID updates. I supplied Audit as file and target, a real Starling note ID, changed Front and no mod. The result was one update, zero errors, and the changed text was searchable in Starling. A missing mod bypasses the stale check. “Overwrite anyway” reruns **every** row with that check disabled. Even a note edited after the first pass can be overwritten.

**Fix and benefit.** Resolve actual IDs, model, field names and target membership before writes. Surface moved, conflicting, split-deck or unverifiable notes for explicit resolution. Keep add-only for another target. Retain the stale subset with observed versions and retry just those IDs after rechecking. This confines writes to the approved set.

**Risk and tests.** Some legitimate round trips follow a move. Offer skip or explicit remap. Test a foreign ID, a stale row mixed with a successful row edited between passes, missing mod, same-second changes, duplicate IDs and reversed siblings.

#### D3 · Hidden selections remain destructive — High · Browser · 1 day

`src/components/card-list.tsx:240-257,549-570,757-769`, `src/hooks/use-note-selection.ts:121-133`, `src/hooks/use-bulk-actions.ts:262-275`.

Select one note, then search for q9 in the four-note fixture. “No notes match” appeared beside “1 note selected” with Forget and Delete available. Edit and keyboard actions use visible IDs while toolbar deletion uses the entire selection. The confirmation shows a count, which does not identify hidden targets.

**Fix and benefit.** Derive one ordered actionable selection from filtered IDs. Clear or explicitly expose hidden selection when changing scope. Freeze the confirmed IDs until completion. This makes shortcuts and buttons agree.

**Risk and tests.** Users may intentionally select across searches. Preserve that only with an explicit hidden count and review step. Test zero results, subdeck switching, delayed operator results, shift ranges and a refresh while confirming delete.

#### D4 · Failed counts become authoritative zeros — High · Browser and Code · 1 day

`src/lib/anki-fetch.ts:247-255,284-331`, `src/pages/home.tsx:55-95`, `src/pages/deck-detail.tsx:199-205,424-425,496-506`, `src/components/delete-deck-dialog.tsx:43-73`, `src/lib/deck.ts:91-114`.

Injecting a failed `getDeckStats` with healthy deck names produced “Nothing due. You're all caught up.” Detail can disable Study. A failed `findNotes` becomes zero in deletion copy, and a rejected delete silently re-enables the button. A previous list count can also remain during refresh.

**Fix and benefit.** Use the existing strict due-count option for decisions. Retain last good badges marked stale or show unavailable with retry. Represent unknown note counts explicitly and revalidate the destructive target on opening. Say what failed. This preserves trustworthy empty states and warnings.

**Risk and tests.** Keep first-use onboarding and genuinely empty Default distinct from offline. Test one failed subrequest, no due cards with notes, deleting the last note, slow count refresh, retry and real zero. Replace the consumer assumptions behind `src/lib/anki-fetch.test.ts:337-353,413-425`.

#### D5 · Invalid JSON can blank the whole app before import — High · Browser · ½–1 day

`src/lib/import-export.ts:215-230`, `src/lib/card-preview.ts:47-67`, `src/components/card-preview.tsx:20-22`, `src/hooks/use-deck-import.tsx:38-55`.

A Basic note with `fields: {Front: "test", Back: 23}` and empty tags passed validation. Preview called trim on the number, threw and left an empty document. Arrays also pass the fields object test. Optional deck paths and card placement arrays lack element validation.

**Fix and benefit.** Check the full supported shape before rendering or creating a deck. Require a nonempty root, a string map, string arrays, valid optional IDs and timestamps and consistent placement. Report the row and field. Contain unexpected preview errors locally.

**Risk and tests.** Preserve hand-written files omitting optional metadata. Exercise nulls, numeric Back, invalid cloze values, malformed placement, missing tags, empty notes and valid custom fields. Assert no writes and a usable page after rejection.

### Review, scheduling and synchronization

#### R1 · Holding a key can submit a grade — High · Browser and Live · ½ day

`src/components/study-card.tsx:263-317`, `src/pages/study.tsx:371-404,551-570,667-709`.

Sending a second Space keydown before keyup after reveal caused `guiAnswerCard` with ease 3. The next learning step accepted the same sequence and the isolated review log contained two Good grades. The transition lock covers only the fade and request. The keyboard handler ignores neither repeats nor focused buttons. The page-level shortcuts also lack the card's global overlay check.

**Fix and benefit.** Ignore repeated or already-handled action events, respect interactive controls, input composition and overlays, and gate all mutating shortcuts during transitions. This keeps every grade deliberate.

**Risk and tests.** Preserve rapid distinct presses and typed-cloze Enter. Test held Space, 1, 2, S and Cmd+Z through delayed renders, focused Fail plus Space, modal focus and a fresh keydown after release.

#### R2 · End-of-session sync suppresses its own result — High · Browser and Code · ½–1 day

`src/pages/study.tsx:406-453,774-791`, `src/components/sync-provider.tsx:98-156,178-205,318-321`.

The effect depends on syncStatus, sets it to syncing, and on that render its cleanup marks the original request cancelled. A delayed result can no longer set ok or error. With a one-card deck graded to completion, the browser sent one sync. I intercepted it and returned `sync: auth not configured` after 250 ms. The summary showed neither failure nor retry. The finally block still advanced the staleness clock. Session sync also bypasses the provider's in-flight guard and successful-sync counter.

**Fix and benefit.** Key the attempt on completion and an explicit retry number, with cancellation only on replacement or unmount. Prefer one provider operation returning an outcome and allowing inline-only presentation. Keep completion immediate. This restores retry and avoids duplicate syncs and stale caches. Limit first-install suppression to known unconfigured accounts.

**Risk and tests.** Avoid a retry loop, duplicate indicators or mid-session refresh. Mount the actual route, delay success and failure, leave during sync, reconnect, retry once, and verify one counter advance per success. Simulate full-sync-required without selecting a sync direction.

#### R3 · Reviewer failures can look like completion or a dead button — High · Live and Code · 1–2 days

`src/lib/review.ts:17-43,52-62,76-78`, `src/lib/review-session.ts:59-111`, `src/pages/study.tsx:551-570,606-632,667-709`.

Both versions returned false before reveal and for a missing deck. Start, timer and reveal discard booleans. Reveal catches exceptions and shows the answer anyway. A false grade has no error path. Any current-card error plus a successful deckNames probe becomes completion, even if a template failed while the reviewer remained active. A foreign card surviving one rebuild also falls through. When an edit replaces the displayed card, the code can reveal the replacement automatically.

**Fix and benefit.** Validate action-specific results. Use the installed add-on's `guiReviewActive` where available to distinguish inactive review from failed rendering. Treat unresolved state as recoverable. Only restore reveal for the same card. Serialize reviewer changes and recheck identity after editing, reconnecting or returning from another reviewer. On ambiguous grade delivery reconcile current card and history before allowing another grade.

**Risk and tests.** A separate identity check cannot make the global reviewer atomic. Avoid automatically repeating writes. Test false, thrown and lost responses, a foreign same-deck card, inactive exhaustion, an unsupported probe, a missing deck and replacing a revealed note. The current test at `src/lib/review-session.test.ts:234-246` explicitly accepts arbitrary errors as completion.

#### R4 · Global undo can leave the grade recorded — High · Live · 1–2 days

`src/lib/review-session.ts:183-194`, `src/lib/review.ts:65-72`, `src/pages/study.tsx:255-304,323-342,691-701`.

On both versions, grade A, flag B through setSpecificValueOfCard, then call guiUndo. The response was true, but A's review row was still present after 500 ms. As a control, a second grade with no intervening write was removed by undo after 600 ms. The add-on calls global window undo and returns true. The page unconditionally pops its log and reveals whatever comes back. Even the post-grade flag reassertion is a write.

**Fix and benefit.** Invalidate review undo after any intervening mutation and while writes are pending. Track the expected card and review, verify removal and reviewer identity before decrementing the summary or revealing an answer. Disable uncertain undo when sharing a reviewer. This avoids claiming an unrelated operation reversed a grade.

**Risk and tests.** Undo can be asynchronous and the same card can recur. Use bounded reconciliation. Verify grade-only, grade then flag/edit/suspend/add, repeated card IDs, rapid Cmd+Z, external edits and a true response with unchanged history.

#### R5 · Study serializes avoidable work before displaying each card — Medium · Browser and Code · 1–2 days

`src/pages/study.tsx:48-50,177-201,223-243,551-569,679-691`, `src/lib/review-session.ts:70-86`, `src/lib/flags.ts:60-85`, `src/lib/cards.ts:41-54`.

Reveal waits 180 ms before the request. Grading repeats that wait, then awaits answer, current card, timer, and two badge reads. Flag lookup still searches the entire collection seven times inside one batch. The timer starts before badge reads and paint. This adds invisible time to recorded responses.

**Fix and benefit.** Start protocol work alongside the fade, keep controls locked until acknowledged, and measure visible-to-visible time. Fetch ancillary metadata without delaying content where practical. Bind responses to a serve generation so a late flag cannot overwrite a user action. Try a card-scoped flag query for single cards after compatibility tests. Avoid prefetching another question by advancing Anki.

**Risk and tests.** Preserve autoplay timing, the first visible flag and reduced-motion behavior. Test slow/erroring metadata, repeated cards, edits and a user flag change during load. Benchmark 30 consecutive transitions in WKWebView before more batching.

#### R6 · Summary attributes all extra reviews to Again — Low · Browser and Live · 2–4 hours

`src/pages/study.tsx:716-735`, `src/components/session-summary.tsx:185-198`.

One new card received Good twice on successive learning steps. The summary correctly reported 100% accuracy and incorrectly explained the repeat as an Again. Subtracting initial due count also miscounts repeats when cards are added or suspended.

**Fix and benefit.** Count repeats from answer count minus distinct card IDs and use neutral learning-step copy. Keep initial due as an estimate for progress only. **Risk and tests.** Preserve answer totals after undo. Cover Good twice, Again, newly added cards, suspension and unavailable initial totals.

### Native lifecycle and transport

#### N1 · The new FIFO can starve foreground work indefinitely — High · Live comparison and Code · 2–3 days

`src/lib/anki-fetch.ts:35-63,80-104,223-239`, `src/components/card-html.tsx:32-50`, `src/lib/flags.ts:97-110`, `src-tauri/src/main.rs:53-68`.

The queue holds unlimited waiters. Images and bulk flags enqueue their entire input. Leaving a card suppresses DOM updates but still sends queued requests. The 60-read experiment above delayed navigation by 1.53 s. Rust creates a fresh reqwest client for every call with no explicit request deadline. The installed reqwest 0.12 source defaults to no timeout. Three stalled responses can occupy all slots. Dev fetch also lacks a deadline.

**Fix and benefit.** Keep the three-slot cap. Bound image and bulk producers like the existing deck workers. Drop obsolete reads before dispatch, retain shared consumers and preserve write ordering. Reuse a managed client, check HTTP status, and add separate deadlines for small reads, transfers and sync. Report unknown write outcomes without blind retry. Measure queue wait separately from service time.

**Risk and tests.** Short deadlines can interrupt legitimate sync or import. Use a stalled fake server, 60 cancelled images, concurrent flag writes, rejected requests and a navigation probe. Assert bounded wait, no starvation, no duplicate writes and slot recovery. Client reuse alone cannot guarantee socket reuse.

#### N2 · Process ownership can be lost or falsely claimed — High · Code and Risk · 3–5 days

`src-tauri/src/anki.rs:39-112,205-262,270-359`, `src-tauri/src/main.rs:70-108,261-266,293-319`, `src/components/update-prompt.tsx:83-95`.

One failed 500 ms probe can spawn another process even with a live recorded child. Startup and reconnect can overlap. Spawning replaces the old child and watchdog before proving the new process owns the listener. A second Anki launch was observed to exit after reporting reuse of an existing instance. Orphan adoption accepts any live PID whose command contains “anki”. No listener identity, start time or owner lock ties it to this app. Shutdown and the watchdog signal stored numbers. Cleanup removes the shared pidfile even without ownership. No unrelated process was signalled in testing.

**Fix and benefit.** Serialize ensure/stop, hold one ownership record and keep the child's handle until reaped. Distinguish unhealthy from exited with try_wait. Treat existing listeners as borrowed by default. Require verifiable process identity and exclusive ownership for adoption, otherwise leave it alone. Compare ownership before pidfile removal. Drain active writes on quit/update and use child-aware waiting before escalation. This protects other sessions and reduces lockouts.

**Risk and tests.** Conservative adoption can leave an orphan. Provide recovery instructions. Use injected fake process operations for stale or reused PID, matching substring, two owners, slow startup, duplicate reconnect, immediate child exit, crash cleanup, quit and relaunch. Never test signals on a normal desktop instance.

#### N3 · Startup has two pollers and ambiguous recovery — Medium · Code · 1 day after N2

`src-tauri/src/main.rs:20-50,261-266`, `src-tauri/src/anki.rs:123-145,339-359`, `src/layout.tsx:79-102`, `src/components/anki-connection-error.tsx:33-40,64-68`.

The launcher polls for 15 seconds and the webview command for 20, both at 500 ms intervals using fresh clients. A failed launch, blocked profile dialog, incompatible response or slow port can all become “no-addon”, which hides Retry. A rejected startup invoke never leaves pending. A numeric version alone passes readiness.

**Fix and benefit.** Share one launch result, surface early exit, validate the v6 response and required capabilities, catch IPC failures, and distinguish unreachable from evidence of a missing add-on. Offer retry without another full reload. This eliminates duplicate probes and misleading installation advice.

**Risk and tests.** Keep fast attach to a user's running instance and the bundled-first resolver. Test slow, missing, old, malformed, denied and late-ready endpoints plus a rejected invoke. Record launch-to-first-action timing on a dedicated native test account.

#### N4 · Successful HTTP responses can hide failed writes — High · Live and Code · 1–2 days

`src/lib/flags.ts:97-110`, `src/hooks/use-bulk-actions.ts:176-209`, `src/lib/audio.ts:380-391`, `src/components/deck-settings.tsx:180-222`, `src/lib/deck.ts:324-348`.

A nonexistent card on both versions returned a nested failure array with “Card was not found” and no envelope error. The real setNoteFlag helper resolved successfully. If one transport call rejects, the bulk UI reverts everything while other writes can still finish. The installed saveDeckConfig and setDeckConfigId can return false. Two independent audio toggles also read and replace the same shared preset, risking a lost update.

**Fix and benefit.** Decode each action's documented or observed shape in the domain wrapper. Reconcile partially successful flag batches against Anki. Serialize preset changes per configuration, check results, reread on conflict and expose the existing shared-preset warning before saving. Avoid an optimistic success that diverges from storage.

**Risk and tests.** Valid void results exist, including unsuspend. Avoid blanket truthiness checks. Test false, nested error, mixed success, rapid opposite flags, overlapping preset edits and missing preset during rename.

### Browse, search and performance

#### P1 · Deck detail mounts every row and recounts every segment — Medium · Browser and Code · ½ day for counts, 3–5 days for rendering

`src/components/card-list.tsx:478-486,589-612,700-705`, `src/components/card-list-note-row.tsx:115-150,246-300`, `src/hooks/use-note-selection.ts:16-23,121-133`, `src/hooks/use-card-list-shortcuts.ts:94-100,140-159`.

The measured 247 ms clear operation did no I/O. Every result mounts a full row. With subdecks, every render also checks every note against every segment, including unrelated changes. At 5,000 notes and 100 segments that is 500,000 ancestry checks per render. The benchmark used no subdecks. The paged stats selection resolves each ID with a linear find.

**Fix and benefit.** Memoize counts on membership changes and aggregate once along ancestor paths. Index selected stats notes by ID. Then prototype bounded rendering for large lists only. First move selection order and keyboard targets to the filtered data so unmounted rows remain addressable. This targets DOM and layout cost while keeping small decks simple.

**Risk and tests.** Variable row height, scroll restoration, accessibility, pinned menus, drag, Cmd+A and Shift+J/K can regress. Test 5k and 20k rows with rich media, deep links, keyboard focus across boundaries and hidden selection. Compare long tasks and clear time against the baseline. Retain the current implementation for small lists if the prototype adds overhead.

#### P2 · Operator results outlive the mutations they describe — Medium · Browser and Live · 1 day

`src/hooks/use-note-search.ts:45-57,163-195,216-239`, `src/components/card-list.tsx:224-233,363-379`, `src/hooks/use-bulk-actions.ts:180-209`.

Filter by flag:2 and clear the only match with Ctrl+0. The backend returned no matches while one row remained. Only the flag write was sent. Effects depend on query and deck, with no mutation revision. A pending operator shows the entire scope and errors become empty results. The same issue affects tag:leech and is:suspended.

**Fix and benefit.** Requery active operators and suggestion context after relevant successful writes and refreshes. Key results by deck, query and revision. Keep a pending indicator and distinguish errors from no matches. Block select-all against unresolved fallback data.

**Risk and tests.** Debounce bursts once per batch. Test a slow prior response, mutation while filtering, query syntax errors, clearing a leech tag, and focus moves when a row disappears.

#### P3 · A late refresh can replace a different deck's data — High · Code and Risk · 1–2 days

`src/pages/deck-detail.tsx:199-248,256-312,361-392`, `src/components/card-list.tsx:174-183,262-273`.

The mount load has a cancelled flag. The independent refresh path and nested due fetch commit without a deck or generation check. Delay an A refresh, navigate to B, resolve B then A. The route component can show A's actionable IDs under B. An older response can also undo a local patch. Drag updates the list's private deck map, while the parent computes its delete count from a separate older map.

**Fix and benefit.** Use one deck-scoped load generation across mount, refresh, writes and due requests. Commit a coherent snapshot only if current. Share the membership update with the parent. Show nonblocking refresh failure. This prevents stale actionable data under a new title.

**Risk and tests.** Preserve self-rename and deep-link behavior. Use deferred promises to reverse A/B responses, race sync with editing and verify a drag followed immediately by scoped deletion copy.

#### P4 · Subdeck membership is reduced to the first card — Medium · Code · 1–2 days

`src/pages/deck-detail.tsx:45-75,413-424`, `src/components/card-list.tsx:205-222,478-486`, `src/lib/notes.ts:90-111`, `src/lib/import-export.ts:107-126`.

For a reversed note with one card in A and another in B, opening their parent assigns the note to the first mapped card. B's chip can show zero even when B has a due card. A note-level move or delete can affect siblings outside the chosen view. Export already recognizes split siblings.

**Fix and benefit.** Derive membership from all card decks, counting unique note IDs per subtree. Keep a primary deck only where a default is needed. State when a note action includes siblings elsewhere. This aligns scope, leech counts and warnings with Anki.

**Risk and tests.** Avoid double-counting parents. Cover reversed and cloze siblings, nested chips, partial suspension and a card outside the opened subtree.

#### P5 · Repeated list reads delay useful content — Medium · Browser and Code · 1–2 days

`src/pages/decks.tsx:28-62`, `src/lib/anki-fetch.ts:223-237,284-312`, `src/pages/deck-detail.tsx:30-58,282-307`, `src/pages/stats.tsx:46-81`, `src/hooks/use-deck-names.ts:11-29`.

Detail waits for flags, mapping, suspension and due counts before removing the spinner. A failed flag subquery can fail the entire page. The deck list publishes counts only when the last worker finishes. Stats asks for names twice. The installed add-on also resolves missing names by creating decks in getDeckStats, as observed with Missing on both versions. Study calls stats even after an unchecked start.

**Fix and benefit.** Share one in-flight deck inventory per refresh, reuse the name/ID map for due counts, and validate stale targets first. Render safe note text before optional badges, publish counts in small groups, and disable actions that need unresolved metadata. This improves useful first paint without persisting another collection cache.

**Risk and tests.** Avoid layout shifts, stale inventory and one render per deck. Test a failed flag batch, stale URL, deleted deck, slow final count and navigation cancellation. A precheck cannot eliminate concurrent external renames.

### Editing, interchange and media

#### E1 · Export renders every card just to learn its deck — Medium · Live timing and Code · 1 day

`src/lib/import-export.ts:143-173,441-469,479-496`, `src/lib/cards.ts:54-60`, `src-tauri/src/main.rs:110-116`, `TODO.md:10-22`.

Export reads full notes and full rendered cards, retaining only cardId and deckName from the latter. The measured metadata step could drop from 5.40 MB to 75 kB and from 265 to 25 ms on 5k Basic cards by using getDecks. Missing mappings are filtered out, which can shift sibling positions. JSON includes media references only. The native save truncates the selected file directly, so an interrupted overwrite risks the prior export.

**Fix and benefit.** Reuse the lightweight deck map, reconstruct in original card order and fail explicitly on gaps. State the media limitation in export and format documentation. Write to a sibling temporary file and replace after success, off the async executor. This makes exports smaller in memory, faster to prepare and safer to overwrite.

**Risk and tests.** Preserve card order, chosen file permissions and cancel behavior. Compare exported JSON for split siblings and custom models, omit a middle mapping, simulate a failed write and verify the previous file survives. Consider package sharing separately.

#### E2 · Large imports repeat reads and obscure partial writes — Medium · Code · 2–3 days

`src/lib/import-export.ts:239-264,278-319,364-429`, `src/hooks/use-deck-import.tsx:58-109`, `src/components/import-result-modal.tsx:49-74`.

For N matched unchanged-tag rows, the happy path sends one bulk notesInfo plus N individual notesInfo and N updateNoteFields calls. At a 25 ms baseline, 1,000 matches imply about 50 seconds of round trips alone, an estimate rather than a timed import. A tag failure after a field write reports an update error without counting the committed fields. Placement failures can leave siblings in the primary deck. Subdeck creation failures are ignored.

**Fix and benefit.** Preflight in bounded chunks near write time, retain versions for D2, skip identical rows and batch independent operations with indexed outcomes. Show progress and report exactly what committed. Resume only verified missing steps. Avoid treating multi as a transaction.

**Risk and tests.** Large batches monopolize Anki's event loop. Tune chunk size on a test profile. Inject disconnects after fields, tags and placement, then verify idempotence, stale checks and truthful totals on retry.

#### E3 · Saving can overwrite a concurrent edit or leave stale card IDs — High · Code and Risk · 2–3 days

`src/components/card-form.tsx:155-185,262-337,353-385,552-565`, `src/pages/deck-detail.tsx:230-248`, `src/components/card-list.tsx:644-663`, `src/lib/notes.ts:47-53`.

Changing only Front resends Back. Editing a snapshot while sync changes Back can silently restore the old value. Tag replacement has a similar conflict. Same-type cloze edits copy the original cards and invent a client timestamp. Adding a cloze ordinal can create a card absent from subsequent note-level actions. Type conversion explicitly warns of history reset but uses add, redundant addTags and delete. Failure between calls leaves two notes.

**Fix and benefit.** Send only changed fields, compare the edited baseline to fresh data on conflicts, and reload that note's authoritative mod and cards after structural edits. Reconcile related due counts. Verify a replacement before retiring the original and report partial conversion. Preserve the existing history warning and custom-field restrictions.

**Risk and tests.** A read-before-write narrows the race without providing atomicity. Test concurrent tag and Back edits, adding c2 then suspending, a split reversed note, and failure after each conversion step. Verify the addNote tag round trip before removing the second write.

#### E4 · Editor dismissal and repeated save can race writes — Medium · Code · ½–1 day

`src/components/card-form.tsx:213-245,458-466,558-565,692-705`, `src/components/modal-dialog.tsx:130-140`, `src/components/card-list.tsx:644-650`, `src/components/card-editor.tsx:295-312`.

Buttons disable during saving, but Cmd+Enter calls requestSubmit without an in-flight guard and the dialog omits busy. Escape can dismiss during a delayed save. Moving a dirty note out of scope closes the editor. An attachment can still be uploading when the note is submitted.

**Fix and benefit.** Guard submission synchronously, propagate busy to the shell, surface pending attachments, and offer save or discard before a dirty move closes the form. This avoids duplicate requests and lost drafts.

**Risk and tests.** Keep clean close and sequential editing lightweight. Test held Cmd+Enter, Escape and backdrop while pending, rejected upload, dirty move and a save returning after a different editor opens.

#### M1 · Media accumulates for the lifetime of the webview — Medium · Code · 1–2 days

`src/lib/audio.ts:219-247,250-288,319-351`, `src/components/card-html.tsx:28-51`, `src/components/tts-dialog.tsx:128-150,192-197`.

The filename maps retain every successful object URL and positive existence probe. There is no eviction, sync invalidation or URL revocation in this cache. One thousand distinct 1 MiB blobs represent about 1 GiB of referenced payload, not a measured RSS increase. A replaced file can stay stale. TTS revokes committed previews, but a response after closing during generation can create an unowned URL.

**Fix and benefit.** Keep promise deduplication and retryable misses. Bound completed blobs by bytes, pin active views/playback, revoke on last release after eviction, and invalidate stale filenames on collection changes. Discard late TTS results before allocating URLs. Resolve visible media first. Consider warming only the current answer's assets when foreground capacity is free.

**Risk and tests.** Early revocation breaks shared images or playback. Instrument created/revoked URLs across 1,000 unique files, shared consumers, a sync replacement, failed decode and close during generation. Measure native memory before choosing a budget.

#### M2 · Unusual templates can play the wrong clip or affect the surrounding UI — Medium · Code and Risk · 1–3 days

`src/lib/audio.ts:14-29,100-135,202-217`, `src/components/card-html.tsx:21-50`, `src/components/study-card.tsx:182-185,233-236`, `src-tauri/tauri.conf.json:27-29`.

Manual audio assumes template order follows field order. For Front audio A and Back audio B with Back rendered first, q:0 maps to A. Card HTML is inserted in the application document. Template styles can affect surrounding controls, and a corrupt image can remain transparent because only onload restores opacity when a URL exists. Remote image URLs left intact by preparation are restricted by the desktop CSP.

**Fix and benefit.** Prefer verified side mappings, fall back to reviewer replay when individual clips cannot be identified, and expose decode failures. Isolate template styling and limit imported preview markup while preserving supported content and CSP. This keeps card controls readable and replay predictable.

**Risk and tests.** Overly restrictive rendering loses legitimate formatting. Test reversed, conditional and repeated fields, cloze hints, absent dividers, scoped CSS, links, missing media, corrupt images and typed answers. Preserve native autoplay without double playback.

### Statistics, UX and maintainability

#### S1 · Partial history can stick and the forecast cache grows across syncs — Medium · Code · 1 day

`src/lib/stats/index.ts:61-99`, `src/lib/stats/cache.ts:29-51`, `src/lib/stats/revlog.ts:125-165`, `src/lib/stats/today.ts:24-38`, `src/lib/session-history.ts:80-89`, `src/pages/stats.tsx:46-81,106-110`.

A partial read is cached under the current sync key. Revisiting or refreshing offline can reuse incomplete history even after Anki recovers. Home discards the partial flag and sums the newest N available rows, potentially including yesterday. Each distinct successful sync key, day and filter creates another forecast entry until explicit invalidation. Local midnight and Anki rollover also differ, so a forecast opened between midnight and rollover can survive the scheduler day change on failed sync.

**Fix and benefit.** Retry partial reads on the next explicit refresh, mark unavailable durations and trends, and prune previous generations. Refresh the relative forecast on stale wake independently of cloud success. Preserve generation checks and explicit calendar-day labeling.

**Risk and tests.** Avoid repeated full reads on every focus. Inject one failed deck then recover without sync, simulate midnight, rollover and DST, and assert bounded map size across many sync counters and filters.

#### S2 · Cached raw history still costs CPU on every filter — Medium · Measured opportunity · 1–2 days to prototype

`src/lib/stats/index.ts:145-197`, `src/lib/stats/activity.ts:94-115,174-189`, `src/lib/stats/retention.ts:122-142`, `src/lib/stats/hardest.ts:44-54,103-141`.

Repeated full-history passes and date conversions cost 104 ms at 500k synthetic entries. Overlapping cold requests can also miss the same completed-value cache. Hardest notes still perform cardsInfo on each nonempty candidate set. The previous figures remain visible while filtering, which helps perceived responsiveness.

**Fix and benefit.** First share same-generation in-flight history reads, remove duplicate inventory requests and profile rendering separately. If WKWebView shows comparable stalls, cache derived totals for the active scope/day or reuse daily buckets. Consider a worker only if measured savings exceed transfer cost.

**Risk and tests.** Derived caches multiply invalidation paths. Compare output to the pure functions at 10k, 100k and 500k rows including manual entries, suspended siblings, move, undo and DST. Measure cold and warm filters independently.

#### U1 · Nested controls lose keyboard activation — Medium · Browser · ½ day

`src/components/card-list-note-row.tsx:246-291,368-375`, `src/hooks/use-card-list-shortcuts.ts:121-132`.

Focusing Select note and pressing Enter opened Edit Note with zero selected. The enclosing button-role row handles bubbled Enter. The global Space handler finds a containing row even for an audio or menu button.

**Fix and benefit.** Restrict row shortcuts to the row target and make the edit affordance a sibling of native controls. Preserve row-wide pointer handling. Restore focus after modal dismissal. This makes keyboard actions match their accessible names.

**Risk and tests.** Preserve Space selection on the row and J/K navigation. Test Enter and Space on checkbox, audio, menu and row, then verify focus order with VoiceOver.

#### T1 · Mock review tests can succeed with impossible action sequences — High · Live and Code · 1–2 days

`src/lib/demo/mock-anki.ts:459-470,604-612,649-698,739-750`, `src/lib/review-session.test.ts:95-156,224-246`, `src/lib/demo/flag-lib-roundtrip.test.ts:10-36`, `src/lib/notes.ts:16-19`, `src/lib/types.ts:17-25`.

Tests call answerCard before showAnswer. The demo advances anyway, never requeues Again, returns null on exhaustion, and resets its private grade stack when switching decks. Missing notes are filtered out instead of returning positional empty objects as both real versions did. Production fetchNotes casts all rows to Note, so a deletion between ID and detail reads can reach consumers with missing fields. Mock flag writes always acknowledge success.

**Fix and benefit.** Keep the demo pleasant. Add strict protocol fixtures based on isolated transcripts and exercise the real wrappers through both fetch and mocked invoke. Validate positional responses once, preserve ID correspondence, and reject or deliberately skip missing rows according to the caller. Mount StudyRoute for effect and timing coverage.

**Risk and tests.** Avoid binding all versions to exact English errors. Cover pre-reveal refusal, same-card learning, missing IDs in the middle, partial multi, inactive and failed reviewers, flag failure, undo and delayed sync. Require a nonempty fixture in the flag round-trip test.

#### T2 · CI omits native and type checks, and one Rust test touches the real pidfile — Medium · Code · ½–1 day

`.github/workflows/ci.yml:13-41`, `src-tauri/src/anki.rs:39-62,381-390`, `src-tauri/src/main.rs:162`.

CI runs lint and Vitest on Node 20 and 24. A TypeScript or macOS-only Rust regression can pass. The pidfile test writes the test process ID to the normal cache location and removes it. No pre-existing pidfile was found during this audit. The test can interfere with a concurrently running installation.

**Fix and benefit.** Inject a temporary pidfile path before adding macOS cargo test and Clippy. Add tsc and a production build on one Node job. Keep the two runtime test versions and run isolated compatibility smoke tests separately. This catches release blockers earlier.

**Risk and tests.** Cache Rust artifacts to limit CI cost. Assert a sentinel pidfile is unchanged, run tests concurrently and verify no job reaches a default collection or launches the shipping binary.

#### T3 · Eager entry and maintenance drift — Low · Build and Code · ½–2 days per change

`src/main.tsx:4-15`, `src/components/card-editor.tsx:1-15`, `src/lib/anki-fetch.ts:193-212`, `src/lib/notes.ts:105-111`, `package.json:22-58`, `src-tauri/Cargo.toml:11-26`.

The entry imports every route and the editor graph. The 986 kB entry warning warrants a measurement, with no demonstrated native startup bottleneck yet. The registry snapshot listed TipTap 3.20.0 versus 3.35.3, Tauri API 2.11.0 versus 2.13.0, React 19.2.3 versus 19.3.1 and Vite 8.0.16 versus 8.4.5. Version distance alone says little about upgrade priority. fetchDueCount has test-only callers. Move duplicates reloadCollection because of a mock. Several long components mix protocol orchestration with rendering, most consequentially the separate sync state in the 892-line study page.

**Fix and benefit.** Remove unused helpers after checking consumers and use partial mocks. Extract only tested operations such as session sync and save reconciliation. Trial lazy-loading the editor and Stats separately. Group compatible upgrades by ecosystem and verify peer requirements before removing the apparently indirect TipTap PM dependency. This reduces maintenance and may defer parsing.

**Risk and tests.** Lazy loading can slow first edit. Compare native launch, first editor, deep links, offline chunks and demo deployment. Exercise rich HTML round trips, process relaunch, updater and file dialogs after upgrades. Avoid a combined framework migration.

## 5. Proposed roadmap

| Sequence | Work | Exit criterion |
|---|---|---|
| Immediate safeguards | D1 guard, R1, R2, D5, U1 and T2 test isolation | Both destructive deck fixtures stop before writes, held keys cannot grade, failed sync offers retry, invalid imports stay recoverable |
| Integrity and reviewer correctness | Complete D1, D2–D4, R3–R4, N4, E3–E4 and strict fixtures from T1 | No lost or unrelated IDs, no hidden selection mutations, verified history after undo, no false success under injected failures |
| Connection and lifecycle | N1–N3, P2–P5, S1 and remaining CI coverage | Bounded backlog, healthy foreground dispatch, no stale route commits, repeatable attach/reconnect/quit tests with borrowed and owned processes |
| Measured performance | P1, E1–E2, R5–R6, M1–M2 | Repeat benchmarks on identical fixtures, preserve keyboard workflows and compare exported content, transition latency and retained media |
| Conditional follow-up | S2 and T3 | Ship only measured gains or separately justified dependency and maintenance changes |

**Suggested acceptance measurements.** On the same machine and fixtures, collect at least 30 runs for median and p95 before setting release budgets. Separate cold native launch, ready Anki attach, and first actionable deck. Record queue wait, HTTP, IPC, React commit and paint independently. As initial targets, halve the current 247 ms large-list clear median and dispatch a new foreground read within one background service interval once a slot frees. Confirm no write reordering, missed repeats, selection loss or first-edit regression. Measure webview plus Anki and child RSS over a 30-minute media session and after leaving study. Keep all mutation fixtures disposable and leave cloud synchronization simulated unless a dedicated test account is available.
