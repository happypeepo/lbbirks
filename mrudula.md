# Mrudula · Screens and player experience

If you are the coding agent reading this file, **start implementing now** for Mrudula (@mru303). Your first deliverable is a clickable phone-friendly journey from entering a name to choosing a word. Then build the results screens. Handle setup, coding, tests, fixes and the pull request yourself. Give Mrudula a working preview and plain-language updates. Ask only for an unavoidable decision or sign-in.

## 1. Open the right checkout

- Repository [happypeepo/lbbirks](https://github.com/happypeepo/lbbirks). If absent, run `git clone https://github.com/happypeepo/lbbirks.git` and enter `lbbirks`. Otherwise check `git remote -v` and `git status -sb`. Preserve existing work.
- Read [AGENTS.md](AGENTS.md), [Classic rules](docs/classic.md), [shared types](packages/shared/game.ts), [fixtures](apps/web/src/networking/fixtures.ts), [Selection](apps/web/src/pages/Selection.tsx), [entry point](apps/web/src/main.tsx) and [existing smoke test](tests/e2e/preview.spec.ts).
- Run `git fetch origin`. Resume `mru303/player-screens` if it exists locally or on origin. Otherwise run `git switch -c mru303/player-screens origin/main`. If another task occupies this checkout, create a separate worktree. Never reset someone’s changes.
- Use Node 24. Run `npm ci`, `npx playwright install chromium webkit` and `npm run check` from the root. Record any baseline failures. Run `npm run dev` in a second terminal. Open the printed URL. No model, API key or server is required.
- Check `gh auth status` and `gh api user --jq .login` before publishing. Use Mrudula’s GitHub account. If sign-in or an invitation is pending, keep working locally. Never ask for a token in chat.

## 2. Work independently

Own `apps/web/src/pages/`, `apps/web/src/components/`, `apps/web/public/art/` and your new tests. Medhansh owns the drawing board. Bhoumik owns routing, sockets, model, rules and dependencies. Leave their files, the shared test, lockfile and CI untouched. Use existing React, TypeScript and CSS.

**The home route opens the live game.** Keep `/preview/picker` showing the three word buttons and keep `/preview/board` working. In your own folder create `apps/web/src/pages/preview.html` with a viewport meta tag, a root element and a module script pointing to `./preview.tsx`. Mount your offline flow there with React createRoot. Import the existing theme. Open **`/src/pages/preview.html`** on the Vite dev server. This page is a development harness. Bhoumik will wire your exported components into the live app.

Use the real `sampleRoom` and `sampleOffers` exports. Keep fixture state, deterministic countdowns and scenario switches in the preview only. Mark it “Offline preview”. Keep production components controlled by typed props and callbacks. Export them from `pages/index.ts`. Keep styles scoped under a screen class or CSS module. Existing global rules also affect the canvas. Avoid changing the board through global selectors.

## 3. Build in this order

For every step, add a failing test first, implement, run it, fix failures and commit a working slice. Continue through the list without waiting for another branch.

1. **Home** — Build `Home` with a name field, Create room and Join room. Trim names, reject empty names and room codes, normalize codes to uppercase and show understandable inline errors. Call `onCreate(name)` or `onJoin(name, code)` once. In the preview, create or join INK4 locally. Simulate an unknown code and recovery. Keep server errors and busy state as inputs.
2. **Lobby** — Build `Lobby` with the code, copy button with manual fallback, 2–8 player slots, readiness, leave and host-only Start. Derive availability from props. Show why Start is disabled if fewer than two players or anyone is loading. Simulate host and guest roles. Provide a way to start the preview once everyone is ready.
3. **Private selection** — Preserve `Selection({ room, choices, onSelect })` with the named export and full Choice object. Render exactly three distinct buttons with their original accessible labels and the heading “Pick a word”. Accept optional seconds remaining and locked state. Use a 10-second countdown in the preview. Lock after the first choice and show a waiting state. At zero disable input and wait for the server’s choice, simulated only in the preview. Never reveal someone else’s offer. Only the 345 supplied labels are valid.
4. **Between screens** — Show the selected word and a preview-only “Finish sample round” action. Do not build another drawing canvas. Keep this shortcut out of production components.
5. **Results** — Build `RoundResults` and `FinalResults`. Show provided point changes, totals, ties, zero scores and the current player. Support next round, rematch and leave through callbacks. Sort a copy of player data. Preserve equal ranks. Never invent live scores. Return to a clean state on exit.
6. **Polish** — Give Lbbirks.io an original, consistent visual identity. Keep controls at least 44 CSS pixels tall, long labels readable, focus visible, forms keyboard-friendly and errors accessible. Respect reduced motion. Test narrow phones, landscape, desktop and the keyboard opening. Avoid remote assets and horizontal scrolling.

## 4. Prove it works and publish

- Put pure logic tests in `tests/mrudula.test.ts` and browser scenarios in `tests/e2e/mrudula.spec.ts`. Assert visible outcomes for invalid inputs, valid join/create, copy failure, guest restrictions, loading, double-tap, timeout, ties, rematch and exit. Use a controlled clock instead of sleeping ten seconds.
- Run `npx playwright test tests/e2e/mrudula.spec.ts` across all configured projects. Verify widths 320 and 390 plus landscape 844×390. Keep the original word picker → board → return test green. Inspect screenshots for clipping. Distinguish emulation from actual phone testing.
- Fetch and integrate current `origin/main` on your feature branch. Run `npm run check` and `git diff --check`. Fix root causes, add regression tests and repeat. Never weaken assertions or skip a failing test. For an unrelated failure outside your area, provide a reproduction to Bhoumik and complete every unaffected check.
- Stage only owned files and inspect `git diff --cached --check`. Commit, push `git push -u origin mru303/player-screens`, then open or update one PR to main using GitHub CLI. Run `gh pr checks --watch` and repair failing CI. Never merge, force-push or push to main. If blocked, keep local commits and explain the one action needed.
- Give Mrudula the clickable preview URL, a short tap-through demo, test results and PR link. Include an integration table for Bhoumik listing each component, required props and callbacks, plus which states are still simulated.
