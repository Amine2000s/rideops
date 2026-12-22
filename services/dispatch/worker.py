"""dispatch: matches each waiting ride to the nearest free driver.

A background worker: it has no port and nobody calls it. It loops forever:

  1. take the next ride from the Redis queue "rides:queue" (put there by rides-api)
  2. find the nearest available driver in "drivers:geo" (filled by driver-location)
  3. mark the driver busy (remove from "drivers:geo") and the ride "assigned" in Postgres
"""

import json
import os
import signal
import socket
import sys
import threading
from datetime import datetime, timezone

import psycopg
import redis

SERVICE = "dispatch"
QUEUE = "rides:queue"
GEO_KEY = "drivers:geo"
SEARCH_RADIUS_KM = float(os.environ.get("DISPATCH_RADIUS_KM", "10"))

REDIS_URL = os.environ.get("REDIS_URL")
DATABASE_URL = os.environ.get("DATABASE_URL")
if not REDIS_URL or not DATABASE_URL:
    sys.exit("REDIS_URL and DATABASE_URL must be set")

# Set when Docker or Kubernetes asks us to stop
stopping = threading.Event()


def log(msg, **fields):
    """Print one JSON line, like the other services."""
    line = {
        "time": datetime.now(timezone.utc).isoformat(),
        "service": SERVICE,
        "msg": msg,
        **fields,
    }
    print(json.dumps(line), flush=True)


def on_stop_signal(signum, _frame):
    """SIGTERM/SIGINT handler: finish the current ride, then leave the loop."""
    log("shutting down", signal=signal.Signals(signum).name)
    stopping.set()


def nearest_driver(r, pickup):
    """Closest driver within SEARCH_RADIUS_KM of the pickup, or None."""
    found = r.geosearch(
        GEO_KEY,
        longitude=pickup["lng"],
        latitude=pickup["lat"],
        radius=SEARCH_RADIUS_KM,
        unit="km",
        sort="ASC",
        count=1,
        withdist=True,
    )
    return found[0] if found else None  # [driver_id, distance_km]


def dispatch_one(r, db, ride):
    match = nearest_driver(r, ride["pickup"])
    if match is None:
        db.execute("UPDATE rides SET status = 'no_driver' WHERE id = %s", (ride["id"],))
        log("no driver available", ride_id=ride["id"], radius_km=SEARCH_RADIUS_KM)
        return
    driver_id, km = match
    # The driver is busy now: remove them from the available set.
    # Their next ping (driver-location) makes them available again.
    r.zrem(GEO_KEY, driver_id)
    db.execute(
        "UPDATE rides SET status = 'assigned', driver_id = %s, assigned_at = now() WHERE id = %s",
        (driver_id, ride["id"]),
    )
    log("ride dispatched", ride_id=ride["id"], driver_id=driver_id, km=round(km, 2))


def main():
    # Without these handlers, Python as PID 1 would ignore SIGTERM:
    # docker stop would wait 10 s, then SIGKILL (exit 137)
    signal.signal(signal.SIGTERM, on_stop_signal)
    signal.signal(signal.SIGINT, on_stop_signal)

    r = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    # autocommit: each UPDATE is saved immediately
    db = psycopg.connect(DATABASE_URL, autocommit=True)
    log("starting", hostname=socket.gethostname(), pid=os.getpid(), uid=os.getuid(), queue=QUEUE)

    while not stopping.is_set():
        # BRPOP = wait up to 1 s for a ride at the right end of the list.
        # The 1 s timeout lets the loop notice a stop signal quickly.
        item = r.brpop(QUEUE, timeout=1)
        if item is None:
            continue
        _queue, payload = item
        dispatch_one(r, db, json.loads(payload))

    db.close()
    r.close()
    log("stopped cleanly")


if __name__ == "__main__":
    main()
