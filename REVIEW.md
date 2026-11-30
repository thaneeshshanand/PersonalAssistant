# Code review: maintainability

Branch `refactor/maintainability-review`, cut from `main` at `bff0f48`. Reviewed 30 November 2026.

Status: **Groups A and B of the plan are done (approved as "A and B first"): 19 commits of code and two of documents, merged into `main` by fast-forward on 30 November 2026 at your word. Groups D and C were then approved ("D then C") and are done on a second branch, `refactor/maintainability-round-two`: 18 commits of code and tooling and one of documents, merged into `main` by fast-forward the same day at your word; see [Round two](#round-two-what-was-done-groups-d-and-c). What was done is in [Round one](#round-one-what-was-done-groups-a-and-b); the findings and plan below are kept as they were written before any change.**

## In short

This codebase is in better shape than the brief expected. The usual problems of AI-written code are mostly absent: there are no import cycles, the three layers hold, input is checked with strict shapes at every boundary, dependencies are passed in rather than reached for, the tests assert real behaviour and use no mocks, and comments say why.

What it does have is **size and repetition in a few places**:

- Five functions carry most of the complexity: `createCore` (784 lines), the gateway's `execute` (316 lines), the chat's `#run` (285 lines), `createListening` (580 lines) and the main process's `start` with its 13 module-level variables.
- The same small pattern is written several times: four error wrappers in `core.ts`, four locked-down window sessions in the main process, eight `act` helpers and 23 error paragraphs in the screens, fifteen "not when packaged" guards.
- A few things are joined by a string or a number typed twice: one policy reason the gateway matches by its wording, and 18 field lengths the screens repeat from the protocol.
- No linter, formatter or coverage tool is set up, and most of the desktop app (the screens, `main/index.ts`) is covered by the app tests only.

None of the findings is a bug I can demonstrate. Two are worth doing early because they are cheap and sit on the security boundary (D3, C1).

## Round one: what was done (groups A and B)

### Checks, before and after

| Check | Before (`bff0f48`) | After (`cbf03bb`) |
|---|---|---|
| `npm run typecheck` | clean | clean |
| `npm test` | 41 files, 805 tests pass | 41 files, 805 tests pass |
| `npm run test:e2e` | 1 file, 128 tests pass | 1 file, 128 tests pass |
| `npm audit --omit=dev` | 0 | 0 (no dependency was added or changed) |
| Test files changed | | none |

All three checks were run after every commit. One run failed on the way: during A3, two "voice > listening" app tests failed because the app's window lost the front while they ran, which CLAUDE.md warns of. The same commit passed 128 of 128 when run again with the Mac left alone; nothing was changed between the two runs.

No public API, request shape, event, file format, log entry or sentence on screen was changed. No test was changed, skipped or removed.

### The big functions

| Function | Before | After |
|---|---|---|
| `createCore` (`core/src/core.ts`) | 784 lines, 79 handlers inside | 324 lines; the 77 public handlers are in ten files under `core/src/api/`, the largest 179 lines, and the two requests only the main process makes stay in `createCore` |
| `core.ts` | 987 lines | 518 |
| `ToolGateway.execute` | 316 lines | 239, with `reject`, `#subject`, `#afterDoubt`, `stopOrCancel` and `#recheck` beside it |
| `ChatService.#run` | 285 lines | 87, with `#attempt` (193) and `#finish` (40) |
| `TaskService.#execute` | 140 lines | 60, with `#attempt` (69) and `#record` (37) |
| `protocol/src/api.ts` | 928 lines | an 11-line list of five files, the largest 513 |

### Step by step

| # | Commit | What was done | Where it differs from the plan |
|---|---|---|---|
| A1 | `f5f23c0` | `SAVED_APPROVAL_REASON` is exported from `policy.ts` and used by the gateway. | The constant, not a `coveredByRule` flag: a new field on the decision would have broken tests that compare whole decisions, and tests are not to be changed. |
| A2 | `118ad19` | One `MS_PER_DAY` (`core/src/time.ts`), one `#newConversation`, one `engineTools`. | |
| A3 | `16db5c7` | `ToolError` is in `core/src/errors.ts`; the stores no longer import from the gateway. | The second half, moving the desktop app's shared code to `apps/desktop/src/shared/`, was left: it changes test imports, two tsconfig files, the Vite configs and the documents, which is more than a small safe step. Deferred to group C. |
| A4 | `e81035e` | Eleven named limits in the protocol, used by the shapes, the memory store and tool, and the screens. | `maxLength` of 2500, 2 and 4 in the screens were left as they are: they are widths of boxes on screen, not limits the protocol sets. |
| A5 | `c6ccebc` | `refusing(...)` builds `direct`, `directAsync`, `providing` and `sharing` (`core/src/api/refusing.ts`). | `chat.ts` and `tasks.ts` still throw `RpcError` themselves: their codes (`paused`, `not_found`, `busy`) are part of the API, and a domain error for each would add three classes to remove no real problem. |
| A6 | `c315081` | The one unused local the compiler finds is gone. | The three `eslint-disable` comments stay: they are right if ESLint is adopted (D1) and harmless if not. The needless `export`s stay until a linter can keep them from coming back. |
| B1 | `3e6194b` to `ce663ec` (6) | The handlers moved out of `createCore`, one area per commit, typed with `Area<'name'>` so a file cannot leave a request out; `userLog`; `TodayEvents`; named defaults. | |
| B2 | `155b544` | `api.ts` split into `api/core.ts`, `speech.ts`, `events.ts`, `host.ts`, `voice.ts` and `shapes.ts`. | Five files and a small shared one, not four. Checked line for line against the old file. |
| B3 | `8ef4fe8` to `3171058` (4) | `execute`: one `reject` for the six early refusals, `#subject`, `#afterDoubt`, `stopOrCancel`, `#recheck`. | Stopped at 239 lines. What is left reads top to bottom as the steps of one check; see "Left as it is" below. |
| B4 | `0651dbd`, `cbf03bb` | Chat and tasks: the loop, one attempt, and the storing each a method; `Reply` and `Run` hold what is gathered across attempts. | The two loops were not merged, as planned. |

### Security review of the boundary commits

CLAUDE.md asks for a security review of any commit near the boundary before it is pushed. A1, B1's permissions file, B3 and B4 are such commits. After the last code commit (`cbf03bb`) the whole branch was reviewed two ways:

- **By me, against the old code.** The gateway and policy diff was read branch by branch: the order of the checks in `execute`, the condition under which the second check runs, the three branches of the re-check after an approval (including that the rewritten "is the spoken yes enough" condition is the exact opposite of the old "is it not enough" one), the scheduled task's own limit still being applied in `#decide`, and the fields and their order in each log entry.
- **By an independent reviewer** (`/security-review`, run as a separate read-only pass over `main..HEAD` that had not seen the work). Result: **no vulnerabilities found, and no difference in behaviour in any security-relevant path.** It compared the old and new `execute`, `#recheck`, `#afterDoubt`, `#subject` and `stopOrCancel`; read each of the 77 moved handlers against its old body (same wrapper, same log entries, same events); confirmed the two voice requests are still in their own dispatcher and in no handler file; confirmed `refusing` turns the same error classes into refusals and lets nothing else across; compared every shape in the split protocol files with the old `api.ts`; and compared the chat and task loops field by field. It noted three harmless visible changes: the new named limits are exported from the protocol, `Id` and `NoParams` are exported from `api/shapes.ts` but not from the package, and `MAX_MEMORY_LENGTH` is replaced by `MEMORY_ITEM_LIMIT` (both 500).

What that review did not do: it read and compared text, and ran nothing. The running proof is the test suite above. The main process, the preload and the bridge were not reviewed because this round did not change them.

### Left as it is, and why

- **The chat's `#attempt` is still 193 lines.** The two hand-over decisions (`tryEscalate`, `tryHandover`) and the tool runner all close over the same attempt: who is answering, what is pending, the signal that stops it. Lifting them out would mean passing that state to each, which is more to read, not less.
- **`execute` is still 239 lines.** Two more steps could be named (leaving a change in the inbox for an unattended run, and the wording for an approval that was declined, expired or cancelled). Each is used once and sits where it is read; I stopped rather than cut for the line count.
- **Shared desktop code** (A3, second half), **needless exports and stale comments** (A6): see the table.
- **Group C** (the desktop main process and the screens) and **group D** (tooling) were not approved in this round and are untouched. Findings S4 to S6, S8, S9, R1 to R3, C1, T1 to T5 and X1 to X4 stand as written below.

### Suggested next steps

1. Settled: the branch was pushed and then merged into `main` by fast-forward, both at your word. Later rounds can go straight to `main` as CLAUDE.md says, or on a branch again if you prefer to read them first.
2. D1 and D2 (ESLint and coverage) before group C. C works on the part of the app with the thinnest tests, and both tools make that safer. Each is a dependency and needs a DECISIONS entry, so each is your call.
3. Group C in the order given: C1 (one place for the "not when packaged" switches, with a unit test) first, since it is on the boundary and cheap.
4. The open questions at the end (R1, `launch.test.ts`, the trial harnesses, fixing the agent SDK's version) are still open.

## Round two: what was done (groups D and C)

Approved as "D then C". Done on branch `refactor/maintainability-round-two`, cut from `main` at `7b2898d`: 18 commits, then this write-up. Pushed and merged into `main` by fast-forward on 30 November 2026, once the security review below was clean.

### Checks, before and after

| Check | Before round two (`7b2898d`) | After (`0b760f4`) |
|---|---|---|
| `npm run typecheck` | clean | clean, now with unused locals and parameters as errors |
| `npm run lint` | did not exist | 0 errors, 16 warnings (by design, see D1) |
| `npm test` | 41 files, 805 tests pass | 44 files, 880 tests pass (75 new, none changed) |
| `npm run test:e2e` | 1 file, 128 tests pass | 1 file, 128 tests pass |
| `npm audit --omit=dev` | 0 | 0 |
| `npm run package && npm run package:verify` | not run in round one | run after the last commit: 21 of 21 checks pass, among them "self-test passes, ignoring the switches meant for tests" and the seven refused start-up switches (the round trip to the model, `--live`, was not run) |
| Unit coverage of lines | core 91%, protocol 99%, main process 28%, screens 7% (first reading, D2) | core 91%, protocol 99%, main process 30%, screens 12%; 56% of all lines |

All of typecheck, lint, unit and app tests were run after every commit that changed code. No existing test was changed, skipped or removed; three test files were added.

### Step by step

| # | Commit | What was done | Where it differs from the plan |
|---|---|---|---|
| D1 | `17581ed`, `419a5e1` | ESLint 10 with typescript-eslint, in `tools/lint` with its own lockfile; `npm run lint`; run on GitHub. Decision D-138. | In its own folder, not the main tree: typescript-eslint needs TypeScript 6 and npm will not hold it beside TypeScript 7. Two rules are off with reasons (D-138). Two deliberate control-character patterns got the same mark the memory store's already had. |
| D2 | `f33e011` | `@vitest/coverage-v8`; `npm run coverage`. Decision D-139. | No threshold and not on GitHub: numbers first. |
| D3 | `a74a0a6` | `noUnusedLocals` and `noUnusedParameters` on. | It paid for itself at once: it caught leftover imports in four later steps. |
| D4 | `26d50f7` | The Claude Agent SDK fixed to 0.3.327, the version installed. Decision D-140. | |
| C1 | `fe70a5d` | `devSwitch` in `main/dev-switches.ts` is the only reader of the 14 `ASSISTANT_` switches and gives an installed app none. Unit tests pin both halves. | A plain function that is handed `app`, not a module that reads it: a file that imports Electron cannot be loaded by a unit test. |
| C2 | `e354e9d`, `672294b` | `refuseEveryPermission`; the reminder card uses the page session the two model windows share (`ownPageSession`). | Three of the four sessions share one implementation, not four. The chat window's session serves the development server too and answers differently (403, passes file headers through); folding it in would have changed behaviour. |
| C3 | `4410bb7`, `eff5f07` | `main/dialogs.ts` (two confirmations sharing one helper, the folder chooser, the sign-in opener) and `main/tray.ts`. `index.ts` 781 lines to 635. | No `window.ts`: the chat window is read in some 25 places in `index.ts` to pass events on, so moving it would put an accessor in each for no gain. |
| C4 | `a63f7b7` | The tests' stand-in for the microphone is `main/listen-stand-in.ts`, with unit tests. `createListening` has no file access and one mutable variable fewer. | The session and window set-up stayed in `createListening`: with C2 done the session part is 45 lines of which 30 are the microphone rule, which belongs beside the window it names. |
| C5 | `325d141` to `440beb4` (6) | `lib/activity-rows.ts` with 66 tests, then its switch as a table; `useAction` for five screens; `ErrorNote` for 17 error lines; `AccountSettings.tsx` into six files; `PermissionsPage.tsx` into its sections. | `standaloneRow` was a `switch`, not a chain of `if` as finding S8 said; the table still removes 30 repeats of the same tag and fields. Notes keeps its own action helper (it hands back what the core returned). Six error lines that differ (a test id, another condition) are left. |
| C6 | `0b760f4` | Five dropped failures in the main process are written to the error output. | **The one change in behaviour of the round**: five lines written that were not before. The menu bar still does not re-read the real state after a failed Pause (R1). |

Also deferred from round one and still not done: moving the desktop app's shared code to `apps/desktop/src/shared/` (A3, second half) and dropping needless `export`s (A6). Neither was in C or D, and the linter does not flag an unused export, so nothing yet keeps them from coming back.

### Security review of the boundary commits

The project's rule asks for a security review of anything near the main process or the build settings before it is pushed. An independent reviewer read the whole of `main..HEAD` (18 commits), old code against new, without running anything. **It found no vulnerability and no place where a security-relevant behaviour changed.** I checked its points against the code myself. What it compared:

- **Test switches.** All 15 reads on `main` are accounted for in 14 `devSwitch` calls (the two reads of the confirmation file became one). An installed app gets the same values as before for each: no home folder, no stand-in address, the Claude engine. No `ASSISTANT_` read is left outside `dev-switches.ts`.
- **Page sessions.** The reminder card's old session against `ownPageSession`, line by line: the host check, the path check, every 404, the three headers and the cancel rule match, and the card still sends the chat window's content policy. `refuseEveryPermission` is the same three handlers. The listening window's microphone rule, `security.ts`, the bridges and the three small pages are untouched.
- **Dialogs and sign-in.** Texts, button order, the default and cancel buttons, and the address check before the browser opens are the same.
- **Screens.** No inline style or script, no raw HTML. The set of requests the screens make of the core and the app is the same on both sides. The log's table is a `Map`, so a hostile kind such as `constructor` gets the default row.
- **Tooling.** The workflow keeps its read-only permission and pinned actions. `tools/lint` is not packaged; its 139 locked packages come from the npm registry with hashes and none runs an install script. No guard test was changed.

Differences it listed, none of them a weakness:

- The three small pages now share one table of file types, the two old tables joined. A page would give a different type only for a kind of file it does not have: the built card holds one `.html`, one `.js`, one `.css` and two `.woff2`, the listening and speaking pages one `.html`, one `.js`, one `.mjs` and one `.wasm`, and each of those gets the type it got before.
- The voice model's test folder is now guarded twice (by `devSwitch` and at its one call).
- C6 writes a fixed label and the error's message. That message can only be a refusal the core worded for a client, "Internal error", a closed connection or a timeout naming the request; no parameters, reminder text or secrets.

One limit of a new test, worth knowing: the scan in `dev-switches.test.ts` finds a switch read written as `process.env['ASSISTANT_…']` or `process.env.ASSISTANT_…` under `apps/desktop/src`. A read through another name for `process.env`, or one in `packages/`, would get past it. The packaged build's own check ("self-test passes, ignoring the switches meant for tests") is the second net.

Not covered by the review: the code inside the linter's and the coverage tool's packages (only where they come from and their hashes), and the layout of the split screens (compared as sorted lines and by the requests they make; the app tests cover the rest).

### Found on the way, not acted on

- **Ten moderate advisories in development dependencies** (`npm audit`, in `esbuild` and `minimatch`, reached through build tools). `npm audit --omit=dev` is clean, so nothing that ships is affected, and they were there before this work. The project's rule audits what ships; whether to chase these is your call.
- **The chat window's session sets two permission handlers, the other three windows set three** (`security.ts:92` has no `setDevicePermissionHandler`). Not a hole that I can show: the check handler already refuses every permission. Adding the third would be a change in behaviour, so it is left and noted.
- **`vitest` is written `^5.1.1` while its coverage provider must be exactly vitest's version.** The lockfile holds both at 5.1.1. They have to move together (D-139).
- **Three `useEffect` hooks in `ChatPage.tsx` leave `listening` or `silence` out of their dependency lists** (lint warnings). They may be deliberate; they have no comment saying so, unlike the one in `useList.ts`.

### Left as it is, and why

- `createListening` (about 545 lines), `createReminderCard`, `createSpeaking` and `start` in `index.ts` are still long closures. Each holds one window's state; the review said to leave the state alone (S4, S9), and this round took out what was not state: the stand-in, the session, the dialogs, the tray.
- The 16 lint warnings: 13 functions over complexity 25 (the scripted engine's demo at 70, a check script at 64 and the gateway's `execute` at 53 lead) and three hook dependency lists. They are the list for a later round.
- R1 (the menu bar after a failed Pause), X2 (`launch.test.ts` as one file), T4 (the trial harnesses), T5 (the AI SDK warning in the unit run), D5, D6, R2, R3: untouched, as written below.

### Suggested next steps

1. Look at GitHub's run for the merge: it is the first to install and run the linter there.
2. R1: after a Pause from the menu bar fails, re-read the real state. Small, and now visible in the log when it happens.
3. Unit tests for the pure parts of the main process that still have none (`host-settings.ts` at 0%, the settings checks in particular), now that coverage shows where they are.
4. The gateway's `execute` is the most complex function left (53). Two more steps could be named (round one says which); worth doing with the conformance suite as the net.
5. Prettier, if you want one formatting, as a single commit of its own.

## Phase 1: baseline

### How the project is built and checked

| | |
|---|---|
| Layout | npm workspaces: `packages/protocol` (contract), `packages/core` (headless assistant), `apps/desktop` (Electron app). 147 source files, about 24,900 lines; 16,800 lines of tests. |
| Entry points | `packages/core/src/core.ts` (`createCore`), `apps/desktop/src/main/index.ts` (main process), `apps/desktop/src/core-host/entry.ts` (core process), four page entries (`renderer`, `listen`, `speak`, `card`). |
| Type check | `npm run typecheck` (two projects, strict, `noUncheckedIndexedAccess`). |
| Unit tests | `npm test` (vitest, project `unit`). |
| App tests | `npm run test:e2e` (builds, then drives the real app with Playwright). |
| CI | `.github/workflows/checks.yml`: type check, unit tests, `core:smoke`, `npm audit --omit=dev`. Runs on pushes to `main` only. |
| Lint, format, coverage | None configured. |

### Results on this branch before any change

| Check | Result |
|---|---|
| `npm run typecheck` | Clean, both projects. |
| `npm test` | **41 files, 805 tests, all pass**, 6.1 s. |
| `npm run test:e2e` | **1 file, 128 tests, all pass**, 83 s. |
| Failing or skipped tests | None failing. Two tests are skipped on Windows only (`db.test.ts:75`, `core.test.ts:45`). |
| `npm audit --omit=dev` | 0 advisories in what ships. |
| `npm audit` | 10 moderate, all in build tools (`drizzle-kit` through `esbuild`; `electron-builder` through `minimatch`). |
| `npm outdated` | Patch releases only, apart from `@types/node` 24 to 26. |
| Coverage | Not available: no coverage provider is installed. |

### Linters and formatter (not in the project; run from a scratch folder, nothing installed here)

| Probe | Result |
|---|---|
| ESLint 9 + typescript-eslint, recommended rules, source and tests | **6 errors**: 4 unused variables, 2 `prefer-const`. In source only `core.ts:562` (`_body`, deliberate). |
| Type-aware promise rules on source (`no-floating-promises`, `no-misused-promises`, `await-thenable`) | **0 findings.** |
| `switch-exhaustiveness-check` | 2: `voice-session.ts:329`, `google/oauth.ts:189`. |
| Complexity over 20 | 17 functions; the worst are listed under S1 to S8. |
| `tsc --noUnusedLocals --noUnusedParameters` | 1: `apps/desktop/tests/listen-trial/run.ts:47` (`trial`). |
| `tsc` with `exactOptionalPropertyTypes`, `noImplicitReturns`, `noPropertyAccessFromIndexSignature` | 30 errors; not proposed. |
| Prettier (single quotes, width 120, a guess at the house style) | 124 of about 190 files would change. Formatting is consistent to the eye but not to a machine. |
| Import cycles | None, counting type imports too. |
| Layering | `protocol` imports nothing outside itself; `core` imports nothing from the app; the screens import only `protocol`. |

### Where tests are thin

Every file in `packages/core` and `packages/protocol` is loaded by a unit test. In the desktop app it is different:

| Area | Files a unit test loads | Lines in them |
|---|---|---|
| `packages/core/src` | 54 of 54 | all |
| `packages/protocol/src` | 6 of 6 | all |
| `apps/desktop/src/main` | 10 of 23 | 2,110 of 4,510 |
| `apps/desktop/src/listen` | 11 of 12 | 807 of 1,127 |
| `apps/desktop/src/speak` | 2 of 3 | 205 of 379 |
| `apps/desktop/src/renderer` | 3 of 39 | 338 of 6,249 |
| `preload`, `card`, `core-host` | 0 of 6 | 0 of 287 |

So these are covered by the 128 app tests alone: every screen and component, `main/index.ts`, `host-settings.ts`, `reminder-card.ts`, `speaking.ts`, `core-process.ts`, `ipc.ts`, `security.ts`. The app tests are thorough, but they are slow, need the Mac left alone, and do not run on GitHub.

One file is loaded but never run by a test: `packages/core/src/engines/claude-subscription.ts` (239 lines). CLAUDE.md already says its settings are held by review and `npm run core:live`.

## Phase 2: findings

Severity is about maintainability unless it says otherwise. "Boundary" marks a change CLAUDE.md asks to be planned first and given a security review before it is pushed.

### Structure and modularity

**S1. `createCore` is one 784-line function. High.**
`packages/core/src/core.ts:146`. It builds every service and also holds all 79 request handlers (lines 445 to 909). Adding a request means editing the largest function in the project, and the handlers cannot be read or tested apart from the wiring.
Fix: keep `createCore` as the place where things are built. Move the handlers into `packages/core/src/api/`, one file per area (todos, notes, reminders, birthdays, memory, tasks and inbox, google and calendar, permissions and folders, providers and routing, system), each a function from the services it needs to its handlers. `createDispatcher(api, {...})` spreads them together; `Implementation<C>` (`protocol/src/contract.ts`) still makes a missing handler a type error. One commit per area.

**S2. The gateway's `execute` is 316 lines, complexity 67. High. Boundary.**
`packages/core/src/gateway/gateway.ts:123`. This is the function every rule in CLAUDE.md leans on, and it is the hardest in the project to hold in the head. The order of its steps is the security argument, so the order must stay; what can go is the bulk.
Fix, each a separate commit with no change in order or wording:
- one `#reject(reason, reply)` for the six near-identical "refused and logged" blocks (lines 130 to 207);
- one `#policyInput(tool, assessment)` shared by `#decide` (568) and `executeApproved` (461), which build the same object;
- `#secondOpinion(...)` for lines 222 to 266;
- `#askUser(...)` and `#recheckAfterAnswer(...)` for lines 345 to 421;
- one helper for the stop-or-cancel signal built twice (246, 361).

**S3. The chat's `#run` is 285 lines, complexity 54, six levels deep. High.**
`packages/core/src/agent/chat.ts:252`. One loop holds routing, three ways of changing hands (escalate, hand over, fail over), tool offering, the event stream and storing the reply.
Fix: pull one attempt out into a function that returns "finished" or "go on with this route"; put the three hand-over decisions in a small object with the state they share (`pending`, `escalations`, `index`). `tasks.ts:243` (`#execute`, complexity 33) is the same shape in small and gets the same treatment, but the two loops should not be merged: an unattended run differs on purpose.

**S4. `createListening` is a 580-line closure over 18 mutable variables. Medium. Boundary.**
`apps/desktop/src/main/listening.ts:121`; `start` at 568 has complexity 35, `startForSession` at 488 has 26. The stand-in that lets tests "hear" from a file (35 lines) is threaded through the real code.
Fix: move the stand-in to its own module behind the same two calls; move the session and window set-up out (see S6). Leave the state itself alone.

**S5. `main/index.ts` is 780 lines with 13 module-level variables. Medium. Boundary.**
`apps/desktop/src/main/index.ts:40-60`, `start` at 154 (204 lines). Startup, the window, the tray, four native dialogs, the reminder sound and the voice wiring share one file and one set of globals.
Fix: split by job into `dialogs.ts` (the two confirmations, the folder chooser, the sign-in page), `tray.ts`, `window.ts`, leaving `index.ts` to start things in order. Covered by app tests only, so each move is checked with the full app suite.

**S6. A locked-down window session is set up four times. Medium. Boundary.**
`main/security.ts:53-93`, `speaking.ts:134-150`, `listening.ts:316-365`, `reminder-card.ts:120-150`. Each registers the app scheme, blocks every other request and refuses permissions (listening grants the microphone). `model-page.ts` already shares part of this for two of the four. Four copies of a security setting can drift.
Fix: one `lockedSession({ partition, serve, permissions })` that the four call, with "refuse everything" as the default and the microphone as the one stated exception.

**S7. `protocol/src/api.ts` is 922 lines holding five things. Medium.**
The core's API (95), the events (673), the app's settings API (822), the voice API (900) and the speech and card shapes between them.
Fix: split into `api/core.ts`, `api/events.ts`, `api/host.ts`, `api/voice.ts`, re-exported from `api.ts` so no import changes.

**S8. Three screen files hold several screens' worth. Medium.**
- `renderer/src/components/AccountSettings.tsx`: 578 lines, six components (`VoiceSettings` at 211 is 218 lines, complexity 22).
- `renderer/src/pages/PermissionsPage.tsx`: 445 lines, seven components.
- `renderer/src/pages/ActivityPage.tsx:153`: `standaloneRow`, 193 lines, complexity 58. It is one long chain of `if (entry.kind === ...)` turning a log entry into a line of text, and grows with every new kind of entry.
Fix: one component per file; turn `standaloneRow` into a table from kind to a small function. It is a pure function, so unit tests for it come first.

**S9. `voice-session.ts` is 858 lines; `heard` has complexity 31. Low: leave it.**
`apps/desktop/src/main/voice-session.ts:200`. It is one state machine with 112 unit tests, and its size is the problem it solves. Only the word lists and their helpers (lines 63 to 141) are worth moving out.

**S10. Three small breaks in layering. Low.**
- The stores, the file service and the Google code import `ToolError` from `gateway/tool.ts` (for example `stores/todos.ts:5`), so the data layer depends on the gateway for an error class. Fix: `packages/core/src/errors.ts`, re-exported from `tool.ts`.
- The main process imports source from a page: `main/reminder-alerts.ts:2` takes `speakableSentences` from `renderer/src/lib/speakable`, and four main files import word matchers from `listen/`. Fix: an `apps/desktop/src/shared/` folder for code both sides use.
- `engines/fake.ts:9` imports from `notes/dictation`. Harmless; noted only.

### Design principles

**D1. Four wrappers that do one thing. Medium.**
`core.ts:395` (`direct`), `405` (`directAsync`), `415` (`providing`), `433` (`sharing`). Each catches certain error classes and rethrows `RpcError('refused', message)`.
Fix: one `refusing(...classes)`. Related: `agent/chat.ts` (3 places) and `agent/tasks.ts` (4) throw `RpcError` themselves, while every store throws a domain error that `core.ts` translates. Pick the second everywhere, keeping the same error codes.

**D2. The log entry for a user's own action is written about 45 times. Medium.**
`core.ts:511-893`, for example `audit.append({ kind: 'user.todo', actor: 'user', data: {...} })`. The `task.saved` entry is written out in full twice (659, 673).
Fix: a small `logged(kind, data)` per handler file. Falls out of S1.

**D3. The gateway recognises a policy reason by its wording. Medium, cheap. Boundary.**
`security/policy.ts:165` adds `'Covered by a saved approval.'`; `gateway/gateway.ts:217` and `:254` look for that exact sentence. It decides whether the second check runs for a change a saved approval covers, and whether the approval's use is counted. Reword the sentence in one file and the other stops matching, with nothing from the compiler.
Fix: the smallest change is an exported constant, as `SPOKEN_CONFIRM_REASON` already is (`policy.ts:86`). Better: a `coveredByRule` flag on `PolicyDecision`, so the gateway reads a fact and not a sentence.

**D4. Small duplicates. Low.**
- `MS_PER_DAY = 86_400_000` in seven files (`core.ts:76`, `agent/chat.ts:32`, `tools/calendar.ts:11`, `security/inbox.ts:13`, `stores/birthdays.ts:19`, `stores/folders.ts:10`, `scheduler/recurrence.ts:26`).
- A new conversation is inserted twice (`chat.ts:116`, `:131`).
- A tool is turned into what an engine is given twice (`chat.ts:383`, `tasks.ts:293`).

**D5. The five stores look alike. Low: do not abstract.**
`stores/todos.ts`, `birthdays.ts`, `reminders.ts`, `notes.ts`, `memory.ts` each have the same constructor, a `#require(id)` and a soft delete. A generic base class would save about 15 lines a file and hide what each one does differently. Not worth it.

**D6. A test engine is recognised by its name. Low.**
`core.ts:261`: `id === 'fake' || id.startsWith('fake-')` decides a provider is of kind `test`. Fix: let the engine say so (`kind` on `AgentEngine`).

**D7. About 95 names are exported and used only in their own file. Low.**
Mostly option and input types (`ChatDeps`, `GatewayDeps`, `TodoInput`, ...) and constants (`APPROVAL_TIMEOUT_MS`, `REQUEST_CHANNEL`). Three types in the protocol are used nowhere at all: `Api`, `HostApi`, `VoiceApi` (`api.ts:511`, `892`, `922`), plus `HostPorts` in `ports.ts`. Harmless, but they make every file look like public surface. Fix: drop the `export` where a test does not need it.

No needless patterns, factories or inheritance were found. Dependencies are passed in throughout (`CoreOptions`, the `*Deps` objects, the clock and the ports).

### Code quality

**Q1. Field lengths are typed twice. Medium.**
The limits live in `protocol/src/schemas.ts:123-147` as zod shapes (`TodoTitle` 200, `ReminderMessage` 300, `NoteBody` 10,000, ...). The screens repeat them as bare numbers in 18 `maxLength` attributes, for example `RemindersPage.tsx:168` (300), `TodosPage.tsx:88` (200), `NotesPage.tsx:306` (10,000), and `ChatPage.tsx:453` writes 8000 although `MESSAGE_LIMIT` is exported from `api.ts:66`.
Fix: named numbers in the protocol (`TODO_TITLE_MAX`), used by the shape and by the field.

**Q2. Defaults written in place. Low.**
`core.ts`: `limit: 50` (604), `250` (767), `200` (796), `?? 20` (681), `?? 14` (795), `?? 30` (879), `?? 100` (881), `366` (766), `30_000` (913); `chat.ts:220` `.limit(100)`. Fix: name them beside their handlers as S1 moves them.

**Q3. 47 non-null assertions. Low.**
Most are provably safe. The ones on shared, changing state are worth replacing: `core.ts:608` (`todayEvents!`), `chat.ts:298`, `tasks.ts:343`, `main/index.ts:289` (`supervisor!`).

**Q4. Leftovers. Low.**
- Three `eslint-disable` comments for a linter that is not installed: `gateway/tool.ts:73`, `stores/memory.ts:197`, `renderer/src/lib/useList.ts:39`.
- Unused variable `trial` at `apps/desktop/tests/listen-trial/run.ts:47`.
- No commented-out code, no TODO or FIXME, no `@ts-ignore` anywhere in source.

**Q5. Two switches do not name every case. Low.**
`voice-session.ts:329`, `google/oauth.ts:189`. Probably intended; an explicit `default` with a comment would say so.

Naming, comments and types are consistent and need nothing: one `any` in the whole source (`AnyTool`, explained), one `as unknown as`.

### Robustness

**R1. Five requests from the main process fail silently. Medium.**
`main/index.ts:333` (wake), `:362` (snooze from a notification), `:438` (a spoken answer), `:460` (telling the core approve by voice changed), `:773` (Pause from the menu bar), each ending `.catch(() => {})`. All fail safe. But a Pause chosen in the menu bar that does not reach the core is neither logged nor shown.
Fix: log each through one helper. Re-reading the paused state after a failed Pause would be a change in behaviour, so that part is a question below.

**R2. Logging is `console.error` with hand-written prefixes. Low.**
15 calls in 7 files (`[main]`, `[core]`, `[self-test]`). There is no logger and no levels. For a desktop app that is enough; one ten-line `log.ts` per process would put the prefix in one place. Nothing sensitive was found being logged: `native.ts` redacts provider errors, and the activity log's own rules are tested.

**R3. The log head is not awaited on close. Low, a question.**
`core.ts:922`: `void audit.flushHead().catch(() => {})` and then the database closes. If the save to the Keychain fails or is cut off at quit, the head on record is stale. I have not checked what the next start makes of that.

The 71 places where an error is caught without being looked at were read one by one. Almost all are deliberate and commented ("a failed check never loosens anything"). Input is validated with strict zod shapes at the bridge, in the core and in the gateway. I found no file, timer or window left open in the paths I read.

### Security and configuration

**C1. Fourteen test switches, each read with its own "not when packaged" guard. Medium. Boundary.**
`ASSISTANT_USER_DATA`, `ASSISTANT_ENGINE` and twelve `ASSISTANT_E2E_*` variables are read in `main/index.ts` (11 reads), `listening.ts:125`, `speaking.ts:61`, `reminder-card.ts:74` and `notifications.ts:25`. I checked each: every one is ignored in an installed build today, and `npm run package:verify` looks for test switches. But the rule holds because fifteen separate reads each remember to say `app.isPackaged ? undefined : ...`.
Fix: one `dev-switches.ts` whose only function returns nothing when packaged, and no other file reads `process.env['ASSISTANT_...']`. Then the rule is true by construction and a unit test can pin it.

**C2. Nothing else found.**
No keys, tokens or passwords in the code. Outside addresses are fixed in `integrations/google/endpoints.ts` and `engines/vendors.ts`. No shell commands, no `eval`, no HTML set from strings. SQL goes through drizzle with bound values; the two `pragma` lines in `db/client.ts:40-41` take a constant and a key the app made itself. The core is started as a utility process with a fixed entry file.

### Dependencies and tooling

**T1. No linter, no formatter, no coverage, no pre-commit hook. Medium.**
The code is clean without them (6 lint errors, no floating promises), which says the habits are good; a linter would keep it so as the code grows. Two costs to weigh: adding one is a dependency, which CLAUDE.md makes a recorded decision; and `typescript` here is version 7, which has no JavaScript API, so typescript-eslint needs TypeScript 5 installed beside it for its parser.
Proposal: ESLint with a short rule list (unused code, floating promises, exhaustive switches, a complexity warning at 25) and `@vitest/coverage-v8`. Prettier only if wanted, in one commit of its own: it would touch about 124 files.

**T2. One provider library is not fixed to an exact version. Medium.**
`packages/core/package.json`: `"@anthropic-ai/claude-agent-sdk": "^0.3.327"`. CLAUDE.md says the provider libraries stay fixed to exact versions; the three `@ai-sdk/*` and `ai` are. The lockfile holds it at 0.3.327 for `npm ci`, but `npm install` may move it (0.3.332 is out).
Fix: drop the caret. Owner's call, since it is a dependency line.

**T3. Two compiler checks could be switched on for the price of one fix. Low.**
`noUnusedLocals` and `noUnusedParameters` in `tsconfig.base.json` (see Q4).

**T4. Three measurement harnesses live under `tests/`. Low, a question.**
`apps/desktop/tests/wake-trial` (730 lines, left out of the type check as "throwaway"), `listen-trial`, `interrupt-trial`. They are not tests. Keep, move to `apps/desktop/trials/`, or remove.

**T5. The unit run prints 44 lines of one warning. Low.**
The AI SDK warns, in the tests that use the stand-in for Google's models (`native.test.ts`, `providers.test.ts`), that tool calls are replayed to a Gemini 3 model without a `thoughtSignature`. It may only be the stand-in provider not sending one. Worth ten minutes to confirm it is the stand-in and not `engines/native.ts` dropping something a real Gemini turn needs; either way the noise would hide a real warning. Not a refactoring item.

### Tests

**X1. The tests check behaviour.**
933 tests, about 3.4 assertions each, no `vi.mock`, `vi.fn` or `vi.spyOn` anywhere: stand-in servers for Google and the providers are used instead. Four weak matchers in all (`toBeTruthy`, `toBeDefined`, all in `launch.test.ts`). Names state what holds. Nothing to fix.

**X2. The app tests are one 3,055-line file sharing one running app. Medium, a question.**
`apps/desktop/tests/e2e/launch.test.ts:74`: one `beforeAll` starts the app for all 128 tests, so they share state and run in order, and an early failure can make later ones fail for no reason of their own. Splitting by area (the `describe` blocks at 123, 281, 480, ...) with a shared launch helper would cost one app start per file. I would not do this as part of the refactor unless asked: the file works, and moving tests is not free of risk.

**X3. Unit coverage of the desktop app is thin. Medium.**
See the table in Phase 1. Before S5, S8 and C1 touch a file, the pure part being moved gets unit tests first (`standaloneRow`, the settings checks in `host-settings.ts:98`, the dev-switch helper).

**X4. Two helpers are written twice. Low.**
`decisions` and `activity`, across `agent.test.ts`, `notes.test.ts`, `google.test.ts` and `providers.test.ts`; they belong in `packages/core/tests/helpers.ts`.

### Performance

Only where it is plain, and none of it matters at the size of one person's data:

- `chat.ts:226` (`usage`) reads every assistant message ever stored and filters by date in JavaScript, on each call. The date belongs in the query.
- `chat.ts:246` (`#replayed`) loads a whole conversation to keep the last 20 messages, and `send` also runs `#readOutside` once or twice.
- `stores/todos.ts:45` loads all todos and filters in memory; `#requireNote` (135) loads every note title to check one id, and each add or update loads them again for the reply.

Low. Fix when the code is next touched.

## Prioritized plan

Ordered by what it gives against what it risks. Each line is one commit or a short run of commits, with `npm run typecheck && npm test && npm run test:e2e` after each. Steps marked Boundary are planned first and get `/security-review` before they are pushed, as CLAUDE.md requires.

### A. Small, safe, done first

| # | Step | Finding | Risk |
|---|---|---|---|
| A1 | The saved-approval reason becomes an exported constant (or a flag on the decision). | D3 | Low. Boundary. |
| A2 | One `MS_PER_DAY`; one conversation insert; one tool-to-engine helper. | D4 | Low |
| A3 | `ToolError` moves to `core/src/errors.ts`; shared desktop code moves to `apps/desktop/src/shared/`. | S10 | Low |
| A4 | Named field limits in the protocol, used by the shapes and the screens. | Q1 | Low |
| A5 | One `refusing(...)` wrapper in `core.ts`; `chat.ts` and `tasks.ts` throw domain errors that it translates. | D1 | Low |
| A6 | Stale `eslint-disable` comments and the unused variable go; needless `export`s are dropped. | Q4, D7 | Low |

### B. The big functions that have strong tests

| # | Step | Finding | Risk |
|---|---|---|---|
| B1 | `core.ts` handlers move to `core/src/api/`, one area per commit; named defaults and a `logged` helper as they move. | S1, D2, Q2 | Low to medium: mechanical, and every request is exercised by the core tests. |
| B2 | `protocol/src/api.ts` splits into four files behind the same exports. | S7 | Low |
| B3 | The gateway's `execute` is cut into named steps, order and wording unchanged, one helper per commit. | S2 | Medium. Boundary. 36 gateway tests and the conformance suite pin it. |
| B4 | The chat's `#run` and the task's `#execute` are cut into one attempt and the hand-over decisions. | S3 | Medium |

### C. The desktop app, tests first

| # | Step | Finding | Risk |
|---|---|---|---|
| C1 | One `dev-switches.ts`, with a unit test that a packaged build gets nothing. | C1 | Medium. Boundary. |
| C2 | One `lockedSession` for the four windows. | S6 | Medium. Boundary. |
| C3 | `main/index.ts` splits into dialogs, tray and window. | S5 | Medium. Boundary. App tests only. |
| C4 | The listening stand-in moves out of `createListening`. | S4 | Medium. Boundary. |
| C5 | Screens: a shared `useAction` hook and error note; `AccountSettings` and `PermissionsPage` split by component; `standaloneRow` becomes a table, unit tests first. | S8, X3 | Medium. App tests only for the components. |
| C6 | Dropped failures in the main process are logged. | R1 | Low |

### D. Tooling, each needing your decision

| # | Step | Finding |
|---|---|---|
| D1 | ESLint with a short rule list, run in CI. A dependency and a DECISIONS entry. | T1 |
| D2 | `@vitest/coverage-v8`, so later reviews have numbers. A dependency and a DECISIONS entry. | T1, X3 |
| D3 | `noUnusedLocals` and `noUnusedParameters` on. | T3 |
| D4 | The agent SDK fixed to an exact version. | T2 |

### Not proposed

- A base class for the stores (D5), merging the chat and task loops (S3), or reshaping the voice session (S9): each would trade clear code for less of it.
- A mass reformat with Prettier, unless you want it.
- Splitting `launch.test.ts` (X2), unless you want it.
- The stricter compiler flags that give 30 errors.

## Questions before Phase 3

1. **Tooling (D1, D2):** may I add ESLint and the coverage provider as dev dependencies, with DECISIONS entries? And Prettier, yes or no?
2. **Boundary steps (A1, B3, C1 to C4):** these touch the gateway and the main process. I will plan each, commit, run `/security-review`, and only then push. Is that the process you want on this branch, and should the branch be pushed to `origin` at all (CLAUDE.md says work goes straight to `main`)?
3. **R1:** after a Pause from the menu bar fails, should the menu re-read the real state? That is a small change in behaviour, so it is yours to decide; logging alone is not.
4. **X2:** leave `launch.test.ts` as one file, or split it?
5. **T4:** keep the three trial harnesses where they are, move them, or remove them?
6. **T2:** fix `@anthropic-ai/claude-agent-sdk` to 0.3.327 exactly?
7. **Scope:** all of A to C, or A and B first with C as a second round? A and B are about 20 commits; C is about 12 more and leans on the slow app tests.
