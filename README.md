# Lbbirks.io

Everyone draws. Each device guesses its own sketch with DoodleNet. A successful match earns more points the earlier it happens.

**Starter status** — The offline preview lets you pick a fixture word, sketch and clear. The server exposes health and a Socket.IO configuration handshake. Real inference, multiplayer rounds and scoring are still to build.

## Start independently

Open this repository in your coding agent. Paste the matching prompt below. No API key, model download or running server is needed for either preview.

**Medhansh (@meddebug)**

> Read AGENTS.md. I’m Medhansh. Start at /preview/board. Add undo for complete strokes, including touch and after rotation. Test empty undo, undo after clear and drawing again. Run the full check, fix failures, then show me how to try it.

**Mrudula (@mru303)**

> Read AGENTS.md. I’m Mrudula. Start at /. Build the phone-friendly home and room lobby with sampleRoom and a clear offline preview label. Keep the word selection available. Test joining, invalid codes and returning home. Run the full check, fix failures and show me how to try it.

**Bhoumik (@happypeepo)** owns inference, networking, integration and server rules.

## Local commands

Use Node 24 and npm from the repository root.

1. Run `npm ci` and `npx playwright install chromium webkit` once.
2. Run `npm run dev` and open the printed address. Use `/preview/board` to bypass word selection.
3. For backend work run `npm run server` in another terminal. Check http://127.0.0.1:3001/health.
4. Run `npm run check` before handing off changes. Linux CI installs browser system dependencies too.

See [agent workflow](AGENTS.md), [game rules](docs/classic.md) and [model label provenance](packages/vocabulary/README.md).
