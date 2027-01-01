# Medhansh · Drawing and gameplay

If you are the coding agent reading this file, **start implementing now** for Medhansh (@meddebug). Deliver a drawing board that feels responsive on phones and desktops. Begin with undo, then finish the tools and gameplay display. Handle setup, coding, tests, fixes and the pull request yourself. Give Medhansh simple instructions for trying each feature. Ask only for an unavoidable decision or sign-in.

## 1. Open the right checkout

- Repository [happypeepo/lbbirks](https://github.com/happypeepo/lbbirks). If absent, run `git clone https://github.com/happypeepo/lbbirks.git` and enter `lbbirks`. Otherwise check `git remote -v` and `git status -sb`. Preserve existing work.
- Read [AGENTS.md](AGENTS.md), [Classic rules](docs/classic.md), [shared types](packages/shared/game.ts), [Surface](apps/web/src/canvas/Surface.tsx), [Board](apps/web/src/gameplay/Board.tsx), [entry point](apps/web/src/main.tsx) and [existing smoke test](tests/e2e/preview.spec.ts).
- Run `git fetch origin`. Resume `meddebug/drawing-board` if it exists locally or on origin. Otherwise run `git switch -c meddebug/drawing-board origin/main`. If another task occupies this checkout, create a separate worktree. Never reset someone’s changes.
- Use Node 24. Run `npm ci`, `npx playwright install chromium webkit` and `npm run check` from the root. Record any baseline failures. Run `npm run dev` in a second terminal. Open **`/preview/board`** on the printed URL. It already renders a functioning pointer canvas without a server or model.
- Check `gh auth status` and `gh api user --jq .login` before publishing. Use Medhansh’s GitHub account. If sign-in or an invitation is pending, keep working locally. Never ask for a token in chat.

## 2. Preserve the integration contract

Own `apps/web/src/canvas/`, `apps/web/src/gameplay/` and your new tests. Scope styles to your components. Mrudula owns screens and global theme. Bhoumik owns routing, model, sockets, shared types and dependencies. Leave their files, the shared test, lockfile and CI untouched. Use React, TypeScript, Pointer Events and Canvas 2D.

- Preserve named exports `Board({ choice, onExit })` and `Surface({ ref })`. New props must be optional. Preserve the heading “Draw {choice.label}”, canvas label “Drawing area”, “Clear” and preview “Change word”. Keep the original picker → board → return journey intact.
- Keep `Drawing.snapshot(): ImageData` synchronous, independent and 512×512. Keep `Drawing.clear(): void`. Background stays transparent with white CSS underneath. Snapshot contains only ink. Never paint the timer, prompt, other controls or a white background into the pixel buffer.
- Offer an optional `drawingRef` on Board that exposes the same Drawing methods to Bhoumik while keeping the internal toolbar functional. Add an optional `onInkChange` callback for mutations, including undo and clear. Avoid copying pixels or triggering React renders per pointer move. Agree on the precise callback shape in the PR.
- Keep all game authority outside the board. Never call an AI service, send strokes, infer a winner, assign scores or choose prompts. No word expansion. Each browser runs its own DoodleNet elsewhere.

## 3. Build in this order

For every step, add a failing test first, implement, run it, fix failures and commit a working slice. Continue without waiting for another branch.

1. **Stroke history** — Store points in canvas coordinates with tool, width and color captured per stroke. One tap makes one dot, including on WebKit. One continuous drag makes one undoable stroke. Add Undo and Redo, disable unavailable actions and drop redo after a new stroke. Clear must remove ink and reset active input. Make user-initiated Clear undoable within a round. Hard reset all history between rounds, including when a prompt repeats. Never retain a full ImageData per pointer event.
2. **Input** — Support mouse, finger and stylus. Use pointer capture. Ignore secondary contacts. Handle pointer-up, cancel and lost capture idempotently. Never connect separate strokes or continue drawing after release. Scale from the CSS bounding box to the fixed bitmap. Preserve content through rotation and resize. Disable scrolling on the drawing surface only.
3. **Tools** — Add pen, eraser, small/medium/large widths, a compact dark color palette and Clear. Default to black. Erase to transparency and restore normal compositing before drawing again. Add accessible tool names, selected states and keyboard undo/redo outside text inputs. Keep controls at least 44 CSS pixels tall. Make the drawing area as large as possible while keeping essential actions visible in portrait and landscape.
4. **Gameplay display** — Provide optional controlled inputs for round ID, remaining time, current guess, players, score and locked state using existing types where available. Show supplied guesses without duplicates, accessible status updates, waiting and finished states. Lock drawing and editing when finished. The parent supplies time, approved guesses and scores. Keep Change word available only for offline preview, never in a live round.
5. **Independent scenarios** — To test controlled states create `apps/web/src/gameplay/preview.html` with a viewport meta tag, a root and a module script pointing to `./preview.tsx`. Mount Board with React createRoot and the existing theme. Open `/src/gameplay/preview.html` under Vite. Use typed fixtures with explicit buttons to simulate a guess, lock, new round and reconnect. Keep these controls and fake values entirely outside live components.

## 4. Prove it works and publish

- Put history and coordinate tests in `tests/medhansh.test.ts`. Put browser tests in `tests/e2e/medhansh.spec.ts`. Test empty undo, dot, drag, multiple strokes, undo/redo, new stroke after undo, erasing, clearing, pointer interruption, repeated word across rounds and no editing while locked.
- Check actual pixels and the exported snapshot before and after each action. Assert that a toolbar change alone leaves the ink unchanged. Verify drawing after rotation still lands under the pointer. Cover touch taps, a drag and leaving the canvas mid-stroke. Test portrait widths 320 and 390 plus landscape 844×390.
- Run `npx playwright test tests/e2e/medhansh.spec.ts` across all configured projects. Keep the original smoke test green. Inspect screenshots for clipping. Distinguish emulation from actual phone testing.
- Fetch and integrate current `origin/main` on the task branch. Run `npm run check` and `git diff --check`. Fix root causes, add regression tests and repeat. Never weaken assertions or skip failing tests. For an unrelated failure outside your area, provide a reproduction to Bhoumik and complete every unaffected check.
- Stage only owned files and inspect `git diff --cached --check`. Commit, push `git push -u origin meddebug/drawing-board`, then open or update one PR to main using GitHub CLI. Run `gh pr checks --watch` and repair failing CI. Never merge, force-push or push to main. If blocked, keep local commits and explain the one action needed.
- Give Medhansh the clickable preview URL, a short draw/undo/rotate demo, test results and PR link. Include a short typed Board usage example for Bhoumik covering the drawing ref, clearing, callbacks, new rounds and locked state.
