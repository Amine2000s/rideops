# dispatch

Background worker: matches each waiting ride to the nearest free driver. Python 3.12, no web framework.
It has **no port**: nobody calls it, it loops on its own and logs one JSON line per ride.

K0.5b: reads rides from the Redis queue `rides:queue`, finds the nearest driver in `drivers:geo` (filled by driver-location), marks the driver busy and the ride `assigned` in Postgres.

Needs `REDIS_URL` and `DATABASE_URL`. Settings: `DISPATCH_RADIUS_KM` (default 10).

Stops cleanly on SIGTERM/SIGINT: finishes the current ride, logs `stopped cleanly`, exits 0.

Two Dockerfiles:
- `Dockerfile.naive`: full `python:3.12.8` (~1 GB), copies everything, root
- `Dockerfile`: multi-stage, `python:3.12.8-slim`, packages in `/venv`, user `app` (uid 1000)
