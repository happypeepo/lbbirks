# Multiplayer load benchmark

`scripts/benchmark-multiplayer.mjs` plays Classic matches over real sockets and measures what they cost the server.

**In short:** 96 players in three full rooms are little work for the server, and no message was lost. The limits are Redis ones: how far away it is, and how much a free plan allows. As the game plays now, a free plan covers about 65 full 32-player matches a month.

**These numbers are not what players will feel.** Everything ran on one laptop, so there is no network delay. They show server cost only.

## Run it

Needs Node 24 and, for Redis mode, `redis-server`. The script starts its own Redis on port 6490 and stops it afterwards.

```sh
node scripts/benchmark-multiplayer.mjs                             # everything, 3 runs each, about 45 minutes
node scripts/benchmark-multiplayer.mjs --sizes=32 --modes=redis --runs=1
node scripts/benchmark-multiplayer.mjs --modes=redis --rounds=10 --runs=1 --quiet
```

Set `REDIS_URL` to use another Redis. That spends its quota, and the command count is only right if nothing else is using it.

## What it does

- Two modes. **Memory**: one server process. **Redis**: two server processes with each room's players split between them, like production on Vercel.
- Players run in six separate processes and use the web app's own `RoomStore`. Client lag is reported too, to show whether the players slowed the measurement down.
- Default match settings (60-second rounds), but 2 rounds instead of 10 unless `--rounds` says otherwise. Players solve between 5 and 50 seconds. In every second round one in eight never solves, so that round runs out of time.
- **Light load** (`--quiet`): each player sends only the right guess. This is how the web client plays: it keeps the AI's wrong guesses to itself. **Heavy load** (default): every unsolved player sends a guess on every 500 ms tick, as a tampered client could. The web client used to send its wrong guesses too, and fell somewhere in between. This benchmark is why it stopped.
- Players also hand in a drawing of about 1 KB each round and open the results gallery. Only the "as played now" row below includes that. The gallery came after the other runs.

## Results under heavy load

Apple M4 MacBook Air, 10 cores, 24 GB, macOS 26.6.2, Node 24.24.0, Redis 8.4.0, 2 January 2027. Each cell is the lowest and highest result across runs. Memory rows and Redis with 24 players have 3 runs; Redis with 32 and 96 players has 6.

Time until the server answers a guess, and time to answer when a whole room joins at once:

| Players | Mode | Guess P50 ms | Guess P95 ms | Guess P99 ms | Join P50 ms | Join P95 ms | Join P99 ms |
|---|---|---|---|---|---|---|---|
| 24 | Memory | 0.26–0.44 | 0.97–4.96 | 2.98–11.77 | 3.99–18.94 | 11.17–56.43 | 14.11–56.65 |
| 32 | Memory | 0.23–0.26 | 0.50–1.66 | 1.25–6.83 | 9.31–15.14 | 26.61–54.50 | 27.10–75.13 |
| 96 | Memory | 0.19–0.26 | 0.50–1.58 | 1.35–6.03 | 18.32–48.24 | 44.63–149.84 | 51.15–154.50 |
| 24 | Redis | 0.93–1.05 | 6.96–9.50 | 12.36–38.37 | 13.96–23.43 | 32.64–36.22 | 39.67–58.11 |
| 32 | Redis | 1.05–1.30 | 7.40–58.82 | 12.28–129.23 | 14.19–57.15 | 51.85–112.07 | 53.61–114.84 |
| 96 | Redis | 0.85–1.67 | 6.21–247.95 | 11.00–559.67 | 27.69–62.69 | 78.45–234.24 | 99.14–279.09 |

Server cost. In Redis mode this is the worse of the two processes. Memory growth is the peak above a server that has already played one short match.

| Players | Mode | Event-loop lag P99 ms | Busy % | RSS growth MB | Heap growth MB | Download per player KB/s |
|---|---|---|---|---|---|---|
| 24 | Memory | 4.30–9.92 | 1.44–4.97 | 0.02–2.05 | 2.03–2.24 | 8.22–8.59 |
| 32 | Memory | 2.31–4.23 | 0.98–1.83 | 0.22–2.28 | 2.46–2.59 | 13.74–14.76 |
| 96 | Memory | 2.48–2.79 | 2.08–3.12 | 6.70–8.53 | 5.93–6.29 | 13.71–14.11 |
| 24 | Redis | 1.57–2.62 | 1.57–1.71 | 0.23–2.98 | 5.22–5.28 | 7.60–8.04 |
| 32 | Redis | 1.43–6.06 | 1.94–4.15 | 3.98–9.63 | 7.41–7.97 | 12.84–13.82 |
| 96 | Redis | 1.41–13.71 | 3.54–13.07 | 18.83–23.00 | 10.96–12.32 | 13.20–13.47 |

- No lost answers, rejected guesses, dropped connections or missing solves in any of these runs.
- After everyone left, the heap was at most 0.71 MB above where it started.
- Upload is 0.08 KB/s per player.
- Other programs were using this laptop. The slow Redis P95 and P99 values come from runs where the event-loop lag was also high. In the runs with lag P99 under 2.5 ms, guess P99 was 11 to 17 ms. We think short pauses make guesses queue up, in which case a busy production server would show the same spikes.

## Redis usage and free plans

One 10-round match each, measured. Upstash's free plan allows [500K commands and 10 GB a month](https://upstash.com/docs/redis/overall/billing) and bills every command inside a script, so those are counted here.

| Match | Commands | Per player per minute | Redis traffic | Matches a month on the free plan |
|---|---|---|---|---|
| **32 players, as played now: light load and gallery** | 7,683 | 21.18 | 96.06 MB | about 65 |
| 24 players, light load | 3,992 | 15.36 | 36.14 MB | about 125 |
| 32 players, light load | 5,193 | 14.97 | 60.70 MB | about 96 |
| 32 players, heavy load | 114,977 | 331.63 | 881.71 MB | about 4 |

- Commands run out first in every row. At heavy load the traffic limit would come next, at about 11 matches.
- One guess costs about 6 commands, right or wrong, so sending wrong guesses would decide the bill.
- Not counted: players watching each other draw, which costs up to about 120 commands a minute for each player being watched from another server.
- A 32-player match sends each player about 7 MB (11.04 KB/s for 10.83 minutes).

## When Redis is further away

A room's actions on one server are handled one at a time, and each needs at least two trips to Redis. We added a delay in front of the local Redis with a small proxy, which is not in the repo. 32 players, 2 rounds, one run each, so treat these as rough. The round trip is an average measured once per delay setting:

| Servers | Load | Redis round trip | Guess P50 ms | Guess P95 ms | Guess P99 ms | Retries per 100 saves | Rejected guesses |
|---|---|---|---|---|---|---|---|
| 2 | Heavy | 2.64 ms | 32.12 | 346.17 | 717.09 | 28 | 0 |
| 2 | Heavy | 5.72 ms | 55.30 | 206.72 | 233.33 | 32 | 0 |
| 2 | Heavy | 11.62 ms | 2031.13 | 3374.29 | 3509.76 | 52 | 110 of 3,543 |
| 2 | Light | 11.62 ms | 26.39 | 27.76 | 28.76 | 31 | 0 |
| 6 | Heavy | 2.64 ms | 17.70 | 113.33 | 155.06 | 76 | 0 |
| 6 | Heavy | 5.72 ms | 45.57 | 198.23 | 258.49 | 106 | 0 |

- Around 12 ms, a full room at heavy load sends guesses faster than they can be handled. Answers take seconds and some guesses arrive too late to count.
- **Put Redis in the same region as the Vercel functions.** Production has both in Mumbai. Measured from a laptop on 2 January 2027, one read added about 1 ms and a full read and save about 3 ms, so each trip takes 1 to 2 ms (25 tries each, one player, no load).
- Six servers were not slower than two, but used 22% and 32% more Redis commands.

## Not covered

Real networks and phones, a busy Vercel or hosted Redis, modes other than Classic, spectating, more than 96 players, and players reconnecting mid-match.
