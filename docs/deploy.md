# Deploying to Vercel

The web app is static files. Live rooms run in one Vercel Function, `api/socket-io.ts`, over WebSockets.
Rooms live in Redis, because Vercel puts players of the same room on different server instances.
A round’s finished drawings are kept beside the room until the next round, and go when the room closes.

## First deployment

1. Import the GitHub repository in Vercel. `vercel.json` already holds every build setting.
2. In the project, open **Storage**, add a Redis database (Upstash works) and connect it.
   This must create a `REDIS_URL` variable. Without it the site loads, but rooms do not, and the function log says why.
   Put the database in Mumbai (`bom1`), next to the function. `regions` in `vercel.json` sets the function's region.
3. Redeploy, then open `/play/` on two devices and play a round.

Both `/` and `/play/` open the game. Verify that **Play!** starts solo practice without a room. The offline word-picker fixture is at `/preview/picker`.

## Good to know

- Vercel ends every connection after a few minutes (5 on the Hobby plan). The page reconnects by
  itself and keeps the player's seat, word and score.
- Web Analytics counts page views once it is enabled in the project's **Analytics** tab. Room codes are cut from the address first.
- Previews and production keep their rooms apart, even on one database.
- How many players and matches the server and a free Redis plan can take: [load benchmark](multiplayer-scale.md).
- If an instance crashes, its missing players are marked offline within about a minute.
- Protected previews ask visitors to sign in to Vercel, so friends can only join on a public deployment.

## Running it locally

`npm run server` keeps rooms in memory and needs no Redis. To run it the way production does:

```sh
redis-server --port 6380 &
REDIS_URL=redis://127.0.0.1:6380 npm run server
```
