# dispatch

Background worker: matches each waiting ride to the nearest free driver. Python 3.12, no web framework.
It has **no port**: nobody calls it, it loops on its own and logs one JSON line per ride.

K0.4: invents its rides and 10 drivers. K0.5: reads rides from a Redis queue and driver positions from Redis.

Settings: `DISPATCH_INTERVAL` (seconds between rides, default `2`).
Stops cleanly on SIGTERM/SIGINT: finishes the current ride, logs `stopped cleanly`, exits 0.

Two Dockerfiles:
- `Dockerfile.naive`: full `python:3.12.8` (~1 GB), copies everything, root
- `Dockerfile`: multi-stage, `python:3.12.8-slim`, packages in `/venv`, user `app` (uid 1000)
