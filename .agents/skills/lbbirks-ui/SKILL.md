---
name: lbbirks-ui
description: Design or review Lbbirks.io player screens, touch drawing and game feedback. Use for a visual direction, a new game state, or an interface quality pass in this repo. Skip backend and model-only tasks.
---

# Lbbirks.io game interface

Read the relevant teammate brief, AGENTS.md and docs/classic.md. Inspect the current screen before changing it. Identify the next action and the information that must stay visible while the player performs it. Keep existing contracts, accessible names and offline previews intact.

## Establish one recognizable idea

Follow the team’s chosen design if one exists. Otherwise try a shared sketchbook as a starting point. Derive the room code, countdown and score marks from the same pen stroke as the drawing tools. One original ink mark can tie a room ticket to a results stamp. Keep functional labels in a highly legible face. Use handwriting sparingly, at display size. Keep artwork off the actual canvas bitmap.

Preserve the meaning of the current palette across screens. Give the strongest accent to the next action. Try the layout in grayscale and at phone size. Can someone locate the room code, current word or winning score in one glance? Remove decorative elements that compete with that answer. Avoid generic feature grids, dashboard chrome, unrelated gradient blobs, excessive pill labels and marketing copy inside a game.

## Make the state obvious

| Moment | Focus | Failure to catch |
| --- | --- | --- |
| Joining | One clear path to create or enter a room | Keyboard covers the action or an invalid code wipes the name |
| Waiting | Code, player readiness, reason Start is disabled | Eight long names push controls offscreen |
| Choosing | Three equally prominent words, stable hit areas, time left | A long choice shrinks its type or a late tap submits twice |
| Drawing | Unobstructed ink area, prompt and remaining seconds | A guess moves the board underneath a finger |
| Finishing | Confirmation, earned points, other players still drawing | A local guess claims an unconfirmed win |
| Results | Rank, tie, personal total and next action | Ranks rely on color alone or miss a tie |

## Keep the board still

- Use tabular digits for the countdown and reserve guess space before the first result. Test 10 → 9 seconds and a short guess followed by “The Great Wall of China”.
- Let a stroke follow the finger immediately. Never interpolate the pointer for decorative motion or move the canvas during input. Distinguish taps, drags, cancelled gestures and rotation. Preserve the 512×512 backing buffer and transparent blank pixels.
- Use feedback for a state transition. A pressed tool can respond immediately and a confirmed result can celebrate once. Avoid pulsing every 500 ms. Respect reduced motion. Announce meaningful new guesses without reading every tick.
- Keep targets at least 44 CSS pixels tall. Check keyboard focus, contrast, safe areas and touch reach in landscape. Keep canvas-only touch handling local so other screens can scroll.

## Verify the result

Use the dev server, existing fixtures and Playwright. Follow the current routes in the teammate brief. Keep any newly created states out of real matches. Capture before and after at 390×844 and 844×390. Inspect 320px width and desktop too. Check a full room, one long name, an empty state, an error and a locked state where relevant. Compare the board bounds before and after a guess. Confirm a single tap leaves ink on WebKit.

Use the project test commands and report the route, observed differences, any failing state and what still needs a physical phone. Keep test recordings and scratch reports out of Git.
