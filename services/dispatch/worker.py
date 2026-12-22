"""dispatch: matches each waiting ride to the nearest free driver.

A background worker: it has no port and nobody calls it. It loops forever,
takes the next ride, picks a driver, and logs the result.

K0.4: there is no Redis yet, so it invents its rides and drivers.
K0.5 will read real rides from a Redis queue.
"""

import json
import math
import os
import random
import signal
import socket
import threading
import uuid
from datetime import datetime, timezone

SERVICE = "dispatch"
INTERVAL_SECONDS = float(os.environ.get("DISPATCH_INTERVAL", "2"))

# A pretend city centre and ten pretend drivers around it
CENTER_LAT, CENTER_LNG = 48.8566, 2.3522
DRIVERS = [
    {
        "id": f"driver-{n}",
        "lat": CENTER_LAT + random.uniform(-0.05, 0.05),
        "lng": CENTER_LNG + random.uniform(-0.05, 0.05),
    }
    for n in range(1, 11)
]


def log(msg, **fields):
    """Print one JSON line, like rides-api does."""
    line = {
        "time": datetime.now(timezone.utc).isoformat(),
        "service": SERVICE,
        "msg": msg,
        **fields,
    }
    print(json.dumps(line))


def distance_km(lat1, lng1, lat2, lng2):
    """Distance between two GPS points (haversine formula)."""
    r = 6371
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def next_ride():
    """K0.4: make up a ride. K0.5: take it from the Redis queue instead."""
    return {
        "id": str(uuid.uuid4()),
        "pickup": {
            "lat": CENTER_LAT + random.uniform(-0.05, 0.05),
            "lng": CENTER_LNG + random.uniform(-0.05, 0.05),
        },
    }


def nearest_driver(pickup):
    return min(
        DRIVERS,
        key=lambda d: distance_km(pickup["lat"], pickup["lng"], d["lat"], d["lng"]),
    )


# Set when Docker or Kubernetes asks us to stop
stopping = threading.Event()


def on_stop_signal(signum, _frame):
    """SIGTERM/SIGINT handler: finish the current ride, then leave the loop."""
    log("shutting down", signal=signal.Signals(signum).name)
    stopping.set()


def main():
    # Without these handlers, Python as PID 1 would ignore SIGTERM:
    # docker stop would wait 10 s, then SIGKILL (exit 137)
    signal.signal(signal.SIGTERM, on_stop_signal)
    signal.signal(signal.SIGINT, on_stop_signal)

    log(
        "starting",
        hostname=socket.gethostname(),
        pid=os.getpid(),
        uid=os.getuid(),
        interval_s=INTERVAL_SECONDS,
    )
    while not stopping.is_set():
        ride = next_ride()
        driver = nearest_driver(ride["pickup"])
        km = distance_km(
            ride["pickup"]["lat"], ride["pickup"]["lng"], driver["lat"], driver["lng"]
        )
        log("ride dispatched", ride_id=ride["id"], driver_id=driver["id"], km=round(km, 2))
        # Like sleep(), but wakes up at once if a stop signal arrives
        stopping.wait(INTERVAL_SECONDS)
    log("stopped cleanly")


if __name__ == "__main__":
    main()
