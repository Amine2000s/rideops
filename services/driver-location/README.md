# driver-location

Drivers' phones send their GPS position every few seconds. Python 3.12, FastAPI + uvicorn.
K0.5b: positions go to Redis (`drivers:geo` GEO set + `driver:<id>` hash). Needs `REDIS_URL`.

| Method | Path | What |
|---|---|---|
| GET | `/health` | `{status, service, hostname, pid, uid, redis}`, 503 if Redis is down |
| POST | `/locations` | A ping: `{"driverId":"d1","lat":48.85,"lng":2.35}` → 202. Bad data → 422 |
| GET | `/locations` | Last position of every driver |
| GET | `/locations/<driverId>` | One driver's last position + `available`, or 404 |

Port: `PORT` env var, default `8000`. Logs: one JSON line per request on stdout. Stops cleanly on SIGTERM (uvicorn's own handler).

`Dockerfile`: multi-stage, `python:3.12.8-slim`, packages in `/venv`, runs as user `app` (uid 1000).

Note: `requirements.txt` pins the direct packages only; their own dependencies (starlette, anyio…) can still move. A full lock file comes later.
