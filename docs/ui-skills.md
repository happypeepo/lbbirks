# UI skills for Lbbirks.io

Open this checkout in Antigravity or Codex. Project skills live under `.agents/skills/`. Start a new session after pulling changes. If an editor does not discover skills, point it at the relevant SKILL.md directly.

Start with [lbbirks-ui](../.agents/skills/lbbirks-ui/SKILL.md). Add a specialist only when useful. Keep the ownership rules in [AGENTS.md](../AGENTS.md). The sketchbook idea is a starting point, and an agreed design takes precedence.

| Need | Skill | Example |
| --- | --- | --- |
| Give the game its own identity | [frontend-design](../.agents/skills/frontend-design/SKILL.md) | Make the lobby feel like the same game as the board |
| Refine interaction feedback | [emil-design-eng](../.agents/skills/emil-design-eng/SKILL.md) | Distinguish a press from a confirmed selection |
| Design direct manipulation | [gestures](../.agents/skills/gestures/SKILL.md) | Keep tool interactions interruptible and ink aligned |
| Test hostile content | [break-ui](../.agents/skills/break-ui/SKILL.md) | Try eight long names, ties and empty guesses |
| Diagnose moving controls | [fix-layout-shift](../.agents/skills/fix-layout-shift/SKILL.md) | Keep the canvas still as words and timer change |
| Check inclusive interactions | [accessibility](../.agents/skills/accessibility/SKILL.md) | Check keyboard focus, guess announcements and contrast |

## Paste into your agent

**Mrudula**

> Read mrudula.md and use lbbirks-ui with frontend-design. Work on the name, room and word selection flow in your preview. Use break-ui and accessibility to test the longest prompt, eight players and keyboard navigation. Verify the original picker still works.

**Medhansh**

> Read medhansh.md and use lbbirks-ui with gestures. Keep ink under the pointer during rapid input. Use fix-layout-shift to verify that guesses never move the canvas. Use emil-design-eng for tool feedback. Test touch and WebKit before handing off.

**Bhoumik**

> Use lbbirks-ui for an integration review. Run the existing previews, capture phone and desktop states, and report reproducible issues with file paths and owners. Check recognition latency separately from visual feedback.

## Source snapshots

The external skill files are pinned copies. Licenses are included in each folder. No plugin hooks, executable installers or frontend dependencies are bundled. References to uninstalled companion skills in upstream prose are optional. Use the project stack and ask the dependency owner before adding packages.

- [Anthropic](https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills/frontend-design) supplies frontend-design under Apache 2.0.
- [Emil Kowalski](https://github.com/emilkowalski/skills/tree/68bb9f8d35d914dc699e2e2e0540ab88d80f3717/skills) supplies emil-design-eng, gestures, break-ui and fix-layout-shift under MIT.
- [Addy Osmani](https://github.com/addyosmani/web-quality-skills/tree/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills/accessibility) supplies accessibility under MIT. The local copy fixes trailing whitespace and links the optional audit guide to its upstream snapshot.
- lbbirks-ui is specific to this project.
