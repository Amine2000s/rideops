"""driver-location: receives GPS pings from drivers' phones.

Every driver sends its position every few seconds, so this is the service with
the most traffic (later: load tests and autoscaling in K5).

K0.5b: positions are stored in Redis, so dispatch can find the nearest driver:
- "drivers:geo"   a Redis GEO set: driver id -> position, searchable by distance
- "driver:<id>"   a hash with the last ping (lat, lng, time), for reading back
"""

import json
import os
import socket
import sys
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

import redis
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

SERVICE = "driver-location"
PORT = int(os.environ.get("PORT", "8000"))
REDIS_URL = os.environ.get("REDIS_URL")
if not REDIS_URL:
    sys.exit("REDIS_URL must be set")

GEO_KEY = "drivers:geo"

# decode_responses=True: Redis answers with str instead of bytes
r = redis.Redis.from_url(REDIS_URL, decode_responses=True)


class Ping(BaseModel):
    """One GPS ping. FastAPI rejects anything else with a 422 error."""

    driverId: str = Field(min_length=1, max_length=64)
    lat: float = Field(ge=-85.05, le=85.05)  # Redis GEO only accepts this latitude range
    lng: float = Field(ge=-180, le=180)


def log(msg, **fields):
    """Print one JSON line, like the other services."""
    line = {
        "time": datetime.now(timezone.utc).isoformat(),
        "service": SERVICE,
        "msg": msg,
        **fields,
    }
    print(json.dumps(line), flush=True)


@asynccontextmanager
async def lifespan(_app):
    """Code before 'yield' runs at startup, code after it at shutdown."""
    yield
    r.close()
    log("stopped cleanly")


app = FastAPI(title=SERVICE, lifespan=lifespan)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    """One JSON log line per request: method, path, status, duration."""
    start = time.perf_counter()
    response = await call_next(request)
    log(
        "request",
        method=request.method,
        path=request.url.path,
        status=response.status_code,
        ms=round((time.perf_counter() - start) * 1000, 2),
    )
    return response


@app.get("/health")
def health():
    try:
        r.ping()
        redis_state = "up"
    except redis.RedisError:
        redis_state = "down"
    body = {
        "status": "ok" if redis_state == "up" else "degraded",
        "service": SERVICE,
        "hostname": socket.gethostname(),
        "pid": os.getpid(),
        "uid": os.getuid(),
        "redis": redis_state,
    }
    return JSONResponse(body, status_code=200 if redis_state == "up" else 503)


@app.post("/locations", status_code=202)
def receive_ping(ping: Ping):
    at = datetime.now(timezone.utc).isoformat()
    # One round trip for both writes
    pipe = r.pipeline()
    pipe.geoadd(GEO_KEY, (ping.lng, ping.lat, ping.driverId))  # GEO wants lng first
    pipe.hset(f"driver:{ping.driverId}", mapping={"lat": ping.lat, "lng": ping.lng, "at": at})
    pipe.execute()
    return {"accepted": True}


def read_driver(driver_id: str):
    data = r.hgetall(f"driver:{driver_id}")
    if not data:
        return None
    return {
        "driverId": driver_id,
        "lat": float(data["lat"]),
        "lng": float(data["lng"]),
        "at": data["at"],
        # In the GEO set = available; dispatch removes a driver when it gives them a ride
        "available": r.geopos(GEO_KEY, driver_id)[0] is not None,
    }


@app.get("/locations")
def all_positions():
    ids = sorted(k.split(":", 1)[1] for k in r.scan_iter("driver:*"))
    return [read_driver(i) for i in ids]


@app.get("/locations/{driver_id}")
def one_position(driver_id: str):
    driver = read_driver(driver_id)
    if driver is None:
        raise HTTPException(status_code=404, detail="unknown driver")
    return driver


if __name__ == "__main__":
    log("starting", hostname=socket.gethostname(), pid=os.getpid(), uid=os.getuid(), port=PORT)
    # uvicorn installs its own SIGTERM/SIGINT handlers: it stops taking new
    # connections, finishes the requests in progress, then exits with 0
    uvicorn.run(app, host="0.0.0.0", port=PORT, access_log=False)
