"""driver-location: receives GPS pings from drivers' phones.

Every driver sends its position every few seconds, so this is the service with
the most traffic (later: load tests and autoscaling in K5).

K0.4: positions are kept in memory, in this one process.
K0.5: they go to Redis, so dispatch can find the nearest driver.
"""

import json
import os
import socket
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

SERVICE = "driver-location"
PORT = int(os.environ.get("PORT", "8000"))

# driver_id -> last known position (K0.5: Redis)
positions: dict[str, dict] = {}


class Ping(BaseModel):
    """One GPS ping. FastAPI rejects anything else with a 422 error."""

    driverId: str = Field(min_length=1, max_length=64)
    lat: float = Field(ge=-90, le=90)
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
    log("stopped cleanly", drivers=len(positions))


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
    return {
        "status": "ok",
        "service": SERVICE,
        "hostname": socket.gethostname(),
        "pid": os.getpid(),
        "uid": os.getuid(),
        "drivers": len(positions),
    }


@app.post("/locations", status_code=202)
def receive_ping(ping: Ping):
    positions[ping.driverId] = {
        "driverId": ping.driverId,
        "lat": ping.lat,
        "lng": ping.lng,
        "at": datetime.now(timezone.utc).isoformat(),
    }
    return {"accepted": True}


@app.get("/locations")
def all_positions():
    return list(positions.values())


@app.get("/locations/{driver_id}")
def one_position(driver_id: str):
    if driver_id not in positions:
        raise HTTPException(status_code=404, detail="unknown driver")
    return positions[driver_id]


if __name__ == "__main__":
    log("starting", hostname=socket.gethostname(), pid=os.getpid(), uid=os.getuid(), port=PORT)
    # uvicorn installs its own SIGTERM/SIGINT handlers: it stops taking new
    # connections, finishes the requests in progress, then exits with 0
    uvicorn.run(app, host="0.0.0.0", port=PORT, access_log=False)
