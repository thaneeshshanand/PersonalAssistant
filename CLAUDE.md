# Personal Assistant: rules for working here

A security-first personal assistant for the Mac: todos, reminders, birthdays, Google Calendar and files in one workspace folder. The logic is a headless core (`packages/core`); the Mac app (`apps/desktop`) is one client of it; `packages/protocol` is the contract between them. Security is the first requirement, ahead of features and convenience.

## Read before changing things

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built, how a request is checked, where to add things.
- [docs/SECURITY.md](docs/SECURITY.md): what is defended, what is guaranteed, the known limits.
- [docs/DECISIONS.md](docs/DECISIONS.md): why. If something looks odd, look for its entry before changing it.
- [docs/ROADMAP.md](docs/ROADMAP.md): what is not yet proven, not built, or on hold. M10 (cloud host) is on hold.
- [docs/PLAN.md](docs/PLAN.md) is the original plan, frozen. Do not update it and do not trust it over the others.
- [features/](features) holds the brief each later feature was built from. Each is kept as written, with a status line; where one differs from the documents above, the documents above are right.

## Rules that must hold

Each rule is beside the test that fails when it is broken. Core tests are in `packages/core/tests` (`rpc.test.ts` is in `packages/protocol/tests`), app tests in `apps/desktop/tests/e2e/launch.test.ts`, with the app's unit tests in `apps/desktop/tests/unit`. Never weaken or delete one of these tests to get a change through.

| Rule | Guard |
|---|---|
| The core and protocol never import Electron or anything Mac-specific. Platform needs go through a port. | `core.test.ts`: "imports nothing from Electron in core or protocol" |
| Every tool request goes through the gateway. An engine never runs anything, and every provider gets the same decisions. | `conformance.test.ts`; `gateway.test.ts` |
| A model is offered our tools and nothing else. No provider's built-in tools are switched on. | `native.test.ts`: "offers the model our tools only…". The Claude engine's settings (`tools: []`, `settingSources: []`, `strictMcpConfig`, `persistSession: false`) are **by review** and `npm run core:live`. |
| The agent cannot reach its own controls: permissions, approvals, pause, granting folders, scheduled tasks, settings, erasing memory. These are client requests, never tools. (It can ask you to share a folder; you pick it in the macOS dialog.) | `agent.test.ts`: "cannot widen its own permissions or approve its own request"; `background.test.ts`: "cannot be created, changed or approved by the model"; `memory.test.ts`: "gives the model no way to erase or rewrite memory…" |
| Tool input is checked in the gateway against a strict shape. Unknown tools and extra fields are refused and logged. | `gateway.test.ts`: validation; `agent.test.ts`: "cannot smuggle extra fields…" |
| The rules are one pure function. Doubt means ask, silence means no, and a failed check never loosens anything. | `policy.test.ts`: "holds for all inputs"; `gateway.test.ts`: "treats an unanswered approval as a refusal"; `judge.test.ts` |
| Text from files, the calendar or anyone but the user is data: fenced, never obeyed, and it makes later changes ask. | `gateway.test.ts`: "fences the content…"; `judge.test.ts`; `files.test.ts`; `google.test.ts` |
| An approval is drawn from the checked request, never from model prose, and is re-checked after it is given. | `gateway.test.ts`: "re-checks permissions after approval…"; `google.test.ts`: "shows the real event…" |
| A spoken turn is never looser than the same turn typed. A spoken yes confirms only a change that would have run unasked, and is re-checked as typed. | `policy.test.ts`: "is never looser than the same turn typed"; `notes.test.ts`: "a request after the wake phrase, in a chat that has read a note"; `gateway.test.ts`: "re-checks after a spoken yes…" |
| Approve by voice is off until the user switches it on in a native dialog, and only the main process can tell the core. With it on, a spoken yes may also answer a request that would need a click, read out in full from the checked request: the decision, risk and reasons stay the typed ones, a deny stays a deny, a request the second check calls dangerous needs a click, a spoken yes never saves a standing approval, unattended work is never marked, and after the yes it is refused if denied, if the switch is off or if the risk rose. | `policy.test.ts`: "policy: approve by voice (D-137)"; `gateway.test.ts`: "with approve by voice switched on (D-137)"; `agent.test.ts`: "cannot switch on approve by voice, or give the yes for a request it marks"; `rpc.test.ts`: "takes the approve-by-voice switch only as on or off, and only from the main process"; `conformance.test.ts`: "a spoken turn with approve by voice on…"; app tests: "approve by voice (D-137)" |
| Only the core decides what a spoken answer may resolve, and only the main process can give one: not the page, not the model. | `gateway.test.ts`: "refuses a spoken answer for…"; `agent.test.ts`: "cannot confirm a spoken change itself…"; app test: "refuses the page a spoken answer…" |
| File paths are judged by where they really point. A folder path comes only from the macOS dialog. | `paths.test.ts`; `files.test.ts`: "cannot be steered to a protected folder…" |
| A turn told to finish in words (the user said stop) takes no further action: every tool it asks for is refused and logged, a waiting request ends as cancelled, and only a client can say so. | `gateway.test.ts`: "refuses every tool once the turn has been told to finish in words…", "ends a waiting approval as cancelled when the turn is told to finish in words"; `agent.test.ts`: "a reply stopped by voice"; `conformance.test.ts`: "a turn told to finish in words…" |
| Unattended work can never approve its own changes; they wait in the inbox. | `gateway.test.ts`: "never lets an unattended run obtain approval"; `background.test.ts` |
| Secrets are write-only for clients and never reach a model, the log or this repository. | `providers.test.ts`: "a key is checked, stored and never handed back"; `core.test.ts`: claude sign-in; app test: "keeps every host port closed to the page" |
| A provider's key goes only to that provider's own address. Environment variables are ignored and redirects are errors. | `native.test.ts`: "ignores addresses and keys left in the environment"; "refuses to follow a redirect…" |
| Calendar and file content goes only to providers the user allowed. | `providers.test.ts`: "calendar and file content"; `capabilities.test.ts`: "counts the calendar and files as private content, and nothing else" |
| The window has no Node access, no network and no inline scripts or styles, and cannot navigate away. All styling is classes in `styles.css`. | app tests: "desktop shell" and "navigation lock" |
| Only the listening window is granted the microphone, sound only. It shows nothing, reaches nothing outside its page, and passes out only text, never an approval. In wake mode nothing leaves it unless it followed the wake phrase. In interrupt mode nothing leaves it unless it began with a stop word, and the main process passes on only that a stop was heard. Listening in the background is switched on only through a native dialog. | app tests: "refuses the microphone to the page"; "voice > listening"; "voice > always listening"; `wake.test.ts`; `interrupt.test.ts`; `voice-session.test.ts`: "drops what is still being read when the wait ends, so it is never taken as following the phrase"; `npm run package:verify`: entitlements, speech and wake model hashes |
| The voice session in the main process owns the microphone and answers a confirmation only with the fixed words, never a request that needs a click; a request the core marked for approve by voice is answered the same way, only after the chat says it read that request to its last word and nothing is sounding; the end of a reply, a reminder or a cut read-out is never taken for it, and one read for longer than the cap, not said to be finished, or with a reminder sounding meanwhile, falls back to a click. The microphone is off while a confirmation, a request that needs a click, a reminder or a Mac voice is read aloud. While the natural voice reads a reply only a stop word is heard; it can only stop the reply, and nothing heard then is a request or an answer. After a stop, a fixed resume word only reads the same reply on: it sends nothing and answers nothing. Dictation into a note starts only on a fixed word or the note's button, never by the assistant; what is heard then goes only to the open note's draft, is never a request or an answer, and is stored only when you save. | `voice-session.test.ts`: "keeps the microphone off while anything is read aloud…", "the voice session: interrupting a reply", "the voice session: reading a stopped reply on", "the voice session: dictating into a note", "never has an answer read a second time: a yes is written only when it was heard", "never cuts a long read-out short…", "leaves a read-out that outlasts the longest reading to a click…", "never listens for a yes to a request it has not known to be read out…", "never takes the end of some other reading for the end of a read-out", "leaves a read-out that was cut short to a click", "leaves a request read out in full to a click when a reminder…"; `dictation.test.ts`; `dictate-read.test.ts`; `interrupt.test.ts`; app tests: "hears only a stop word while the natural voice reads…", "refuses to listen for stop words while a Mac voice is the one that reads" |
| The speaking window is granted nothing, reaches nothing outside its page, and passes out only whether it is speaking and how many sentences it has finished, never text. Only the reply's own words are read, for a spoken confirmation the request's checked title, for a request marked for approve by voice its checked title, fields and fixed reasons, and a due reminder's own text after the fixed word; never a request that needs a click, and never the second check's own words. The voice is the saved one. | app tests: "voice > natural voice"; "voice > always listening": "reads only the fixed sentence for a request that needs a click…"; `rpc.test.ts`: "says only whether it is speaking, whether the model failed and how many sentences are done, never text"; `approval-lines.test.ts`; `npm run package:verify`: voice model hashes; `reminder-alerts.test.ts` |
| The reminder card is granted nothing, reaches nothing outside its page, and shows its text as text. It passes out only which button was pressed on a card it is showing and that a sound has ended; it can snooze or close, never approve. A due reminder sounds one at a time, never over a reply, a request or a waiting confirmation, with the microphone off throughout, and is not read while paused. | app tests: "reminder card"; `reminder-alerts.test.ts`; `voice-session.test.ts`: "the voice session: a due reminder" |
| Internal error details never cross a process boundary or reach the model. | `rpc.test.ts`: "never sends internal error details over the wire"; `gateway.test.ts`: failures |
| The activity log shows tampering; remembered text never enters it. | `audit.test.ts`; `memory.test.ts` |
| The installed app refuses debuggers, altered code and test switches. A development or test switch (`ASSISTANT_…`) is read only through `devSwitch` in `apps/desktop/src/main/dev-switches.ts`, which gives an installed app nothing. | `npm run package:verify`; `dev-switches.test.ts`: "gives an installed app nothing, whatever the environment holds", "is the only place in the app that reads one of these switches…" |

## Adding a power

For a new tool, capability, provider, or anything that reaches outside the app:

1. Name its capability, its effect (read, write, destructive, outward) and its ordinary risk. Say whether what it returns can hold other people's text.
2. Make the approval describe the real target from checked input. Add a look-up step if the model's word is not enough.
3. Say on its capability whether it brings private content (`privateContent` in `packages/core/src/security/capabilities.ts`). If it does, it goes only to providers the user allowed. The list in `capabilities.test.ts` then has to change to match, and that change is a decision to record.
4. If it talks to a new outside address: fix the address in one file, never follow a redirect, keep what the service issues in the secret store, and build a strict stand-in for tests.
5. Add hostile cases to its tests in `packages/core/tests`: a planted instruction, a forbidden target, a switched-off capability, an unattended run.
6. Add it to the conformance scenario, to the scripted engine (`packages/core/src/engines/fake.ts`) and to an app test.
7. Update `docs/SECURITY.md`, and write the decision in `docs/DECISIONS.md`. If the power was deliberately left out before (see the Scope section there), the new entry replaces the old one, and that is the owner's call to make first.

## Before every commit

```bash
npm run typecheck && npm run lint && npm test && npm run test:e2e
```

Chain with `&&`, never `;`, so a failure stops the commit. The linter lives in `tools/lint` and is installed once with `npm run lint:install` (D-138); its warnings do not stop a commit, its errors do. Leave the Mac alone while the app tests run, about a minute: listening by the microphone button ends when the app's window is no longer in front, so clicking into another app fails the "voice > listening" tests. For anything visual also run `npm run screens` (and `npm run screens -- 880x560` for the smallest window) and look at both looks in `test-results/`. For packaging also run `npm run package && npm run package:verify`; the package needs the speech model, fetched once with `npm run speech:model`. The other commands are in the README.

## How the work goes

- **Commit as you go and push.** Commit each working step, then `git push origin main`. Work goes straight to main; there are no pull requests. GitHub runs the type check, the linter, unit tests, headless core check and a dependency audit on every push.
- **Plan first near the boundary.** For the gateway, rules, paths, tools, engines, the main process, the bridge, or build settings: plan before writing. Then commit, run a security review of that commit before pushing (`/security-review` in Claude Code, which looks at what is committed here but not yet on `origin`), and push only once it is clean. No pull request will catch it later.
- **The reason goes in with the change.** A decision is written in `docs/DECISIONS.md` in the same commit. Entries are replaced, never deleted.
- **Keep the documents true.** A feature: README. Structure: ARCHITECTURE. Anything security-relevant: SECURITY. A choice: DECISIONS. Work started or finished: ROADMAP.
- **A dependency is a decision.** Adding one needs an entry. The provider libraries, the speech library and Electron stay fixed to exact versions, and the speech and voice models to the addresses and hashes in `apps/desktop/speech-model.json` and `voice-model.json`.
- **Prove before extending.** Work down "Not yet proven" in the roadmap before adding features.
- **Never touch real data.** Runs from source use `PersonalAssistant-dev`; tests use throwaway folders and stand-ins for Google and the providers. Nothing may read or write `~/Library/Application Support/PersonalAssistant`.
- One copy of the app runs per data folder. If `npm run dev` says "Port 5173 is in use", an older copy is still running.

## Conventions

- Plain language in documents, comments and on screen. Comments say why, not what.
- Tests are named as sentences that state what holds: "refuses a link to a file outside".
- On screen: the typeface has one weight and no arrow or tick characters, so no bold and no such characters in text. Drawings are in `components/Sketch.tsx`.

Settled in the maintainability review ([REVIEW.md](REVIEW.md)):

- A request's handler lives in `packages/core/src/api/`, in the file for its area, typed `Area<'name'>` so the file cannot leave one of its requests out. `createCore` builds the services and joins those files; it holds no handler of its own except the two requests only the main process makes.
- A handler that can refuse is wrapped with one of the wrappers in `api/refusing.ts`. A "the user did this" log entry goes through `userLog` in `api/handlers.ts`.
- A request's shape goes in the file under `packages/protocol/src/api/` for who may ask (`core.ts`, `host.ts`, `voice.ts`); `api.ts` only gathers them.
- A length the protocol limits a field to has a name there, and the stores and screens use the name. The same goes for any number or sentence two places must agree on: it is one exported constant, never typed twice and never matched by its wording.
- Errors the stores and services raise are in `packages/core/src/errors.ts`. Nothing under `stores/`, `files/` or `integrations/` imports from `gateway/`.
- A long function is cut by naming a step that already exists in it, one step per commit, with its order, words and log entries left as they were. A refactoring commit says "No change in behaviour" and changes no test.
- A hidden or small window of the app's own gets its session from `ownPageSession` in `apps/desktop/src/main/model-page.ts`, and `refuseEveryPermission` unless it is the listening window. The chat window's session in `security.ts` is the one exception, because it also serves the development server.
- A question only the person at the Mac may answer is asked in `main/dialogs.ts`. A stand-in for the tests (a file read in place of a dialog, the microphone or a voice) is its own small module with unit tests, reached only through `devSwitch`.
- On the screens: one component per file. What you do yourself on a screen goes through `useAction` (`lib/useAction.ts`), and a failure is shown with `ErrorNote`. What a screen says that can be worked out from data alone (as `lib/activity-rows.ts` does for the log) lives in `lib/` with unit tests, not in the component.
- A new kind of log entry gets a line in the table in `lib/activity-rows.ts` and a case in `activity-rows.test.ts`.
- `npm run lint` must pass with no errors before a commit. Its warnings (complexity over 25, a hook's dependency list) are a list of where to look next, not a gate. `npm run coverage` gives the numbers; there is no pass mark.
- A failure that is deliberately not shown is still written down (`noted` in `main/index.ts`); `.catch(() => {})` needs a comment saying why nothing is lost.
