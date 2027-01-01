# Hosting Lbbirks.io

One Node process serves both the web app and the Socket.IO server, so players open a single URL.

## Run locally (Node 24)

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:3001. `HOST` and `PORT` change where it listens.
Without a build in `apps/web/dist`, only `/health` and Socket.IO are served.
Restart the server after building for the first time.

## Run the container

```sh
docker build -t lbbirks .
docker run --rm -p 3001:3001 lbbirks
```

The container listens on `0.0.0.0:3001`. `/health` is the health check.

## What the host must provide

- **HTTPS**, terminated by the host or a reverse proxy in front of the app.
- **WebSocket** support: the proxy must pass `Upgrade` requests on `/socket.io`.
- **Exactly one instance.** Rooms live in memory, so a second instance would not
  see them, and any restart or redeploy drops the games in progress. Turn off
  autoscaling and scale-to-zero.
