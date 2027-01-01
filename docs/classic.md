# Classic rules

- Mobile is P0. Support iOS Safari and Android Chrome, finger and mouse drawing, rotation without losing ink and reachable controls.
- 2–32 players. Wait for each browser to load DoodleNet. Each player privately chooses one of three distinct unused category IDs. Auto-pick from their offer after 10 seconds. Start together once everyone has chosen.
- Use exactly the 345 bundled DoodleNet labels. No aliases, additional words, cloud inference or host inference. Each browser predicts its own drawing only.
- A 60-second round has 120 synchronized 500 ms ticks. Ignore blank canvases. Choose only the highest probability across all labels. Accept at least 70% before tick 60 and at least 35% from tick 60 through 120. Recheck cached probabilities even without new ink. Suppress consecutive duplicate displays.
- Server checks player, round, tick, confidence and private target. Lock each player's first correct guess. Proposed points are 100 + round(400 × (120 − tick) / 120). Equal ticks score equally. Misses earn zero. Finish when everyone succeeds or time expires. Highest total after ten rounds wins.
- Client predictions can be tampered with. Treat scores as casual. Never stream canvas images for inference.
- After Classic works on phones, consider Blind Race, Battle Royale, One Stroke, Minimalist, Time Attack, AI vs Humans, Telephone, Fool the AI and Co-op.
