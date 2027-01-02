# Working on Lbbirks.io

Do the engineering for the teammate. Explain results in plain language, including how to open the preview and what to tap. Ask about a product decision only when it blocks progress. Never ask someone to debug a stack trace or write a test for you.

## UI work

For player-facing design or review, start with [lbbirks-ui](.agents/skills/lbbirks-ui/SKILL.md) and select any relevant [specialist skills](docs/ui-skills.md). Use the existing stack and keep feature ownership, offline previews and checks intact. Skip design guidance for backend-only tasks.

## Work independently

Determine the contributor from their request, current task branch or authenticated GitHub username. If ambiguous, ask which of the three areas they own. Check git status, preserve unrelated work, fetch origin and start a fresh task from origin/main on <handle>/<short-task>. Resume an existing task on its branch. Never reset someone’s changes or force push. Use a separate worktree if the checkout is busy.

| Owner | Edit here | Start without waiting |
|---|---|---|
| Medhansh @meddebug | apps/web/src/canvas and gameplay | /preview/board uses a real pointer surface. Next add undo, eraser, sizes, timer and live guess display. |
| Mrudula @mru303 | apps/web/src/pages and components, apps/web/public/art | /preview/picker uses sampleRoom and sampleOffers. /src/pages/preview.html is the offline screen harness. Own home, lobby, choice, results, visual theme and accessibility. |
| Bhoumik @happypeepo | apps/server, web ai, networking, main.tsx, models, packages, CI and root config | Wire client and server through packages/shared/game.ts. Maintain offline previews. |

Everyone owns tests for their feature. Use separate test files per task under tests/*.test.ts or tests/e2e/*.spec.ts. Keep local styles scoped. Both / and /play/ mount the live game. Reuse the artwork, fonts, avatar picker and controls in apps/web/src/split and the live layout in apps/web/src/play for any new player screen. Preserve existing component props and exports. Bhoumik owns shared wiring, dependency changes and lockfile coordination. For a missing dependency on another feature, create a typed fixture or adapter in your area, document the needed interface in the PR and continue with the preview. Keep fake data out of live matches. Do not wait for someone else to merge.

## Stay synced with `origin/main`

Periodically pull and integrate `origin/main` (`git fetch origin && git merge origin/main`) when starting a task, between milestones during long sessions, and before opening a PR so every branch stays aligned with merged AI, networking, and UI changes.

Live AI & multiplayer integration points (supporting 2–32 simultaneous players per room across `classic`, `time_attack`, `one_stroke`, `battle_royale` and `skribbl` modes):
- Typed React hooks in `apps/web/src/networking/index.ts` (`RoomProvider`, `useRoom`, `useGameState`, `useWordSelection`, `useRoundTimer`, `useLeaderboard`, `useDrawingInference` with live `chatLog`, `skipWord`, `eliminated`, `solvedCount`) — `@meddebug` and `@mru303` can wire gameplay/pages directly against these instead of raw Socket.IO events.
- Reusable `<AiGuessChat entries={...} />` component in `apps/web/src/ai/index.ts` (1-line drop-in next to `<Surface />` for `@meddebug`'s `Board.tsx`).
- Local dev previews: `/preview/inference` (standalone DoodleNet benchmark & live 500 ms AI guess chat) `/preview/play` (full end-to-end multiplayer reference flow across all modes) and `/preview/skribbl` (every Skribbl screen, offline).

## Test every change

1. Read docs/classic.md and nearby code. Use Node 24, npm ci and npx playwright install chromium webkit. Run baseline checks. Never commit secrets, recordings of real users, generated reports or node_modules.
2. For each behavior write a failing test first. Cover success, invalid or empty input and relevant boundaries. Reproduce every bug with a regression test. Use deterministic clocks and fixtures for ticks, network events and inference.
3. For UI work exercise the real page in Playwright on desktop, touch Chromium and WebKit. Assert visible behavior and canvas pixels where relevant. Check narrow portrait and landscape, keyboard navigation, lost pointer capture and no overflow. For network changes test multiple clients, disconnection and stale events.
4. Run focused tests, then npm run check. Investigate every failure, fix the cause and rerun until green. Never hide errors, skip tests, weaken assertions, or edit the label digest to silence a failure. If an external blocker remains, give the exact failure and continue all unaffected checks. Report unrun tests honestly.
5. Before publishing, integrate current origin/main on the task branch, rerun checks and inspect git diff --check. Stage only intended files. When authorized, push the task branch and open a small PR to main. Inspect CI, fix regressions and rerun failed checks. CI runs the browser suite only after a merge to main, so run the browser tests your change can affect before you merge. Never merge or push directly to main during routine feature work.
6. Leave a handoff with what works, preview route, tests run, any remaining blocker and integration notes. Keep each PR usable without another unmerged PR.
