# Classic rules

- Mobile is P0. Support iOS Safari and Android Chrome, finger and mouse drawing, rotation without losing ink and reachable controls.
- 2–32 players. Wait for each browser to load DoodleNet. Each player privately chooses one of three distinct unused category IDs. Auto-pick from their offer after 10 seconds. Start together once everyone has chosen.
- Use exactly the 345 bundled DoodleNet labels. No aliases, additional words, cloud inference or host inference. Each browser predicts its own drawing only.
- A 60-second round has 120 synchronized 500 ms ticks. Ignore blank canvases. Choose only the highest probability across all labels. Accept at least 70% before tick 60 and at least 35% from tick 60 through 120. Recheck cached probabilities even without new ink. Suppress consecutive duplicate displays.
- Server checks player, round, tick, confidence and private target. Lock each player's first correct guess. Proposed points are 100 + round(400 × (120 − tick) / 120). Equal ticks score equally. Misses earn zero. Finish when everyone succeeds or time expires. Highest total after ten rounds wins.
- Client predictions can be tampered with. Treat scores as casual. Never stream canvas images for inference.
- Players who are done, or knocked out, watch someone who is still drawing. Strokes are sent only while somebody watches, and never with the word. Time Attack has no watching.
- After Classic works on phones, consider Blind Race, Minimalist, AI vs Humans, Telephone, Fool the AI and Co-op.

## Other modes

The host picks the mode in the lobby. Unless noted, Classic rules apply.

- **One Stroke** — One continuous stroke per attempt. Clear to try again. The client enforces this, not the server.
- **Time Attack** — One round with no word selection. Each match is worth 100 points and deals a new private word. Skip a word at most once every 2 seconds.
- **Battle Royale** — Rounds shrink by 10 seconds, down to 15. If some players miss, they are out. If everyone matches, the slowest quarter is out, including ties, unless that would remove everyone. If nobody matches, nobody is out. The match ends with one player left or after the last round. Survivors rank first, then later eliminations, then points.
- **Skribbl** — Turn-based human drawing and guessing with no AI required. Each round gives every connected player one turn to pick from three words and draw while everyone else guesses in chat against progressive letter hints. Faster guesses score 100–500 points, the drawer earns up to 350 points scaled by solvers, close guesses (edit distance 1 on 4+ letter words) notify only the guesser, and spoilers from the drawer or solved players never leak to unsolved guessers.
