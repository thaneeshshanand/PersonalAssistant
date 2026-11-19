# Personal Assistant

A security-first personal assistant for todos, reminders, birthdays and Google Calendar. The assistant's logic lives in a headless core that can run on a Mac today and on a server later; the macOS app is one client of it. Model providers (Claude, OpenAI, Gemini) plug in behind one interface, and every action passes a policy check before it runs.

The full design is in [docs/PLAN.md](docs/PLAN.md).

## Status

Milestone M0 is complete: repository, encrypted database, hardened desktop shell, and the core running in its own process. There is no agent yet; that arrives in M1.

## Commands

```bash
npm install          # install everything
npm run dev          # run the desktop app with hot reload
npm test             # unit tests
npm run test:e2e     # build, then launch the real app and test it
npm run core:smoke   # start the core with no desktop shell (proves it is portable)
npm run typecheck    # type-check all packages
npm run db:generate  # after editing packages/core/src/db/schema.ts
```

## Layout

```
packages/protocol   request, response and event schemas; RPC plumbing
packages/core       headless core; must never import Electron
apps/desktop        Electron shell: main process, preload bridge, React UI
docs/PLAN.md        requirements, architecture, security model, milestones
```

## Where data lives

| What | Where |
|---|---|
| Database (SQLCipher-encrypted) | `~/Library/Application Support/PersonalAssistant/core/assistant.db` |
| Secrets (ciphertext; key held in the login Keychain) | `~/Library/Application Support/PersonalAssistant/secrets.enc.json` |
| Development runs | `~/Library/Application Support/PersonalAssistant-dev/` |

Nothing in those directories is ever readable by the agent, and none of it belongs in this repository.

## Security properties in place

- The window runs sandboxed with no Node access; it can only call the core's public API through one validated bridge.
- The window cannot navigate away, open other windows, or make network requests to anything but the app's own files.
- The core runs in a separate process with a minimal environment and no network port.
- The database is encrypted at rest; its key is generated on first start and kept in the Keychain.
- Internal error details never cross a process boundary.
