# rides-api

Riders request rides. TypeScript on Node.js 22, built-in `http` module + `pg` and `redis` clients.
K0.5b: rides are stored in Postgres (table created at startup) and queued in Redis (`rides:queue`) for dispatch. Needs `DATABASE_URL` and `REDIS_URL`.

| Method | Path | What |
|---|---|---|
| GET | `/health` | `{status, service, hostname, pid, uid, postgres, redis}`, 503 if one is down |
| GET | `/rides` | All rides |
| POST | `/rides` | Request a ride: `{"riderId":"r1","pickup":{"lat":36.75,"lng":3.06},"dropoff":{"lat":36.77,"lng":3.05}}` → 201 |
| GET | `/rides/<id>` | One ride, or 404 |

Port: `PORT` env var, default `3000`. Logs: one JSON line per request on stdout. Stops cleanly on SIGTERM.

Two Dockerfiles, on purpose:
- `Dockerfile.naive`: full Node image, copies everything, runs as root
- `Dockerfile`: multi-stage, Alpine, compiled JS only, runs as user `node`
