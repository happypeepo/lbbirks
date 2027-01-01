# Lbbirks.io

Everyone draws. Each device guesses its own sketch with DoodleNet. A successful match earns more points the earlier it happens.

**Status** — The game is playable end to end with 2–32 players in four modes. Run `npm run server` and `npm run dev`, then open `/` in two tabs. Choose **Create room** on one and **Join room** on the other. **Play!** starts a solo round with on-device guesses and a downloadable sketch. Invites still work at `/play/?room=CODE`. `/preview/play` is the same game with developer telemetry, and `/preview/inference` shows the AI without a server. See [deploying to Vercel](docs/deploy.md) to put it online.

## Start independently

Open this repository in your coding agent. Paste the matching prompt below. No API key or cloud inference is needed.

**Medhansh (@meddebug)**

> Read AGENTS.md. I’m Medhansh. Start at /preview/board. Add undo for complete strokes, including touch and after rotation. Test empty undo, undo after clear and drawing again. Run the full check, fix failures, then show me how to try it.

**Mrudula (@mru303)**

> Read AGENTS.md. I’m Mrudula. Start at /src/pages/preview.html. Build the phone-friendly home and room lobby with sampleRoom and a clear offline preview label. Keep the word selection available. Test joining, invalid codes and returning home. Run the full check, fix failures and show me how to try it.

**Bhoumik (@happypeepo)** owns inference, networking, integration and server rules.

## Local commands

Use Node 24 and npm from the repository root.

1. Run `npm ci` and `npx playwright install chromium webkit` once.
2. Run `npm run dev` and open the printed address. For offline fixtures, use `/preview/picker` to pick a sample word, `/preview/board` to draw and ask the local AI to guess, or `/preview/inference` to inspect its predictions.
3. For multiplayer or backend work run `npm run server` in another terminal. Check http://127.0.0.1:3001/health if the room server does not connect.
4. Run `npm run check` before handing off changes. Linux CI installs browser system dependencies too.

See [agent workflow](AGENTS.md), [game rules](docs/classic.md) and [model label provenance](packages/vocabulary/README.md).
