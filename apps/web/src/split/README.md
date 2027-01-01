# Split-scene lobby concept

Run `npm run dev` at the repository root, then open `/src/split/` on the Vite URL. For the live game open `/`. The fixture picker and team board are at `/preview/picker` and `/preview/board`.

Play starts a timed local drawing exercise using the existing Surface and three random labels from the 345-class list. Try changing your avatar, drawing on a phone, saving a sketch, or joining INK4. Room screens use fixtures. There is no network play, scoring or AI inference in this design preview.

For a separate static build run `npx vite build apps/web/src/split --base=./ --outDir ../../../../dist/split`. Run `npx playwright test tests/e2e/split.spec.ts` for the smoke tests.

The two original AI-generated scene illustrations use different compositions for landscape and portrait. Fredoka, Titan One and Caveat Brush webfonts are bundled from Fontsource under the SIL Open Font License. See the notices in assets.
