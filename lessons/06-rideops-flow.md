# Lesson 06 – RideOps: how all the components work together

> Written 2026-12-22 during K0.5b, while the wired-up services were building. State of the system: 5 containers with Docker Compose on `k8s-dev`.

## 1. The map: who talks to whom

```
 OUTSIDE: Windows browser, curl, (later) phones
        │ :3000                                           │ :8000
════════╪═══════════════ VM k8s-dev 10.10.0.69 ═══════════╪════════════════════════
        │ docker-proxy (-p 3000:3000)                     │ docker-proxy (-p 8000:8000)
┌───────┼──────── Compose network "rideops_default" (DNS by name) ──┼─────────────┐
│       ▼                                                           ▼             │
│ ┌───────────────┐                                       ┌──────────────────┐    │
│ │ rides-api     │                                       │ driver-location  │    │
│ │ Node.js :3000 │                                       │ Python :8000     │    │
│ └──┬─────────┬──┘                                       └────────┬─────────┘    │
│    │         │ LPUSH rides:queue                    GEOADD, HSET │              │
│    │         ▼                                                   ▼              │
│    │   ┌──────────────────────────────────────────────────────────────────┐     │
│    │   │ redis :6379                                                      │     │
│    │   │   rides:queue   list      rides waiting for a driver             │     │
│    │   │   drivers:geo   GEO set   AVAILABLE drivers and their position   │     │
│    │   │   driver:<id>   hash      last ping of each driver               │     │
│    │   └───────────────────────────────▲──────────────────────────────────┘     │
│    │ INSERT, SELECT                    │ BRPOP, GEOSEARCH, ZREM                 │
│    ▼                                   │                                        │
│ ┌──────────────────┐   UPDATE    ┌─────┴───────┐                                │
│ │ postgres :5432   │◄────────────│ dispatch    │  no port: nobody calls it,     │
│ │ table "rides"    │             │ Python      │  it works through the queue    │
│ └────────┬─────────┘             └─────────────┘                                │
└──────────┼──────────────────────────────────────────────────────────────────────┘
           ▼
   volume rideops_pgdata (VM disk): rides survive restarts
```

| Component | Role | Talks to | Reachable from outside? |
|---|---|---|---|
| **rides-api** | Riders request and check rides | Postgres (store), Redis (queue) | Yes, :3000 |
| **driver-location** | Drivers report their position | Redis (positions) | Yes, :8000 |
| **dispatch** | Matches rides to drivers | Redis (queue + positions), Postgres (update) | No (no port) |
| **Redis** | Fast, short-lived shared state | – | No |
| **Postgres** | Permanent record of every ride | – | No |

## 2. One ride, step by step (time goes down)

```
 ① A DRIVER REPORTS (every few seconds, all day)
    driver d1 ──POST /locations {d1, lat, lng}──► driver-location
    driver-location ──GEOADD drivers:geo d1 + HSET driver:d1──► Redis
    driver d1 ◄── 202 accepted                         → d1 is now AVAILABLE

 ② A RIDER REQUESTS A RIDE
    rider ──POST /rides {pickup, dropoff}──► rides-api
    rides-api ──INSERT ride (status "requested")──► Postgres
    rides-api ──LPUSH rides:queue {id, pickup}──► Redis
    rider ◄── 201 {id, status: "requested"}            → answered at once, matching comes after

 ③ DISPATCH MATCHES IT (in the background)
    dispatch ──BRPOP rides:queue (was waiting)──► Redis ── gives the ride
    dispatch ──GEOSEARCH: closest to pickup, max 10 km──► Redis ── "d1, 0.06 km"
    dispatch ──ZREM drivers:geo d1──► Redis           → d1 is now BUSY
    dispatch ──UPDATE ride: "assigned", driver d1──► Postgres
              (nobody within 10 km → UPDATE "no_driver")

 ④ THE RIDER CHECKS
    rider ──GET /rides/<id>──► rides-api ──SELECT──► Postgres
    rider ◄── {status: "assigned", driverId: "d1"}

 ⑤ THE DRIVER IS FREE AGAIN
    d1 pings again ──► GEOADD ──► d1 back in drivers:geo → available for the next ride
```

## 3. Why it's built this way

**Why a queue between rides-api and dispatch, instead of rides-api matching directly?**
- **The rider gets an answer immediately.** Matching may take time (search, retries); the request doesn't wait for it.
- **Rush hour:** 1,000 requests in a minute pile up in the queue instead of overloading anything. Dispatch works through them at its own pace.
- **Scale separately:** more riders → more `rides-api` copies; longer queue → more `dispatch` copies (K5: KEDA scales dispatch on the queue length).
- **Independence:** if dispatch is down for a minute, rides wait in the queue instead of failing.

**Why Redis for positions and Postgres for rides?**

| | Redis | Postgres |
|---|---|---|
| Data | Positions, the queue: change every second, fine to lose | Rides: the business record, must never be lost |
| Speed | In memory, microseconds | On disk, milliseconds |
| Special power | GEO search, blocking queue | Queries, transactions, durability |
| Volume in K0.5 | None | `pgdata` |

If Redis restarts, drivers re-send their position within seconds. If Postgres lost data, rides would be gone for good.

**Why does dispatch remove the driver from `drivers:geo`?** So two rides at the same time don't get the same driver. The driver's next ping puts them back. (Simplification: a real app would wait for "ride finished".)

## 4. Known weak spots (kept on purpose, for K8 game days)

- `BRPOP` takes the ride **out** of the queue **before** it's processed. If dispatch crashes in between, that ride stays `requested` forever (lost). Fix: `BLMOVE` into a "processing" list, remove after success.
- Two dispatch copies could both pick the same driver in the split second between GEOSEARCH and ZREM. Fix: an atomic check-and-remove (Lua script or transaction).
- A driver who stops pinging stays "available" at their last position. Fix: expire stale positions.

## 5. What this becomes in Kubernetes (preview)

```
 Compose (K0.5)                           Kubernetes (K2–K5)
 service rides-api + ports 3000       →   Deployment (N pods) + Service + Ingress (K4)
 service dispatch (no port)           →   Deployment, scaled by KEDA on queue length (K5)
 service driver-location + ports 8000 →   Deployment + Service + HPA on CPU (K5)
 service redis                        →   Deployment/StatefulSet in the cluster (K3)
 service postgres + volume pgdata     →   VM k8s-db (K3) → Azure Database for PostgreSQL (K7)
 environment: DATABASE_URL...         →   ConfigMap + Secret (K3)
 depends_on + healthcheck             →   readiness/liveness probes + retries (K3)
```

## Questions I asked

**What does `-d` do in `docker compose up -d`?** (2026-12-22)
`-d` = **detached**: start the containers in the background and give the terminal back.

```
 docker compose up                          docker compose up -d
 logs of all services scroll live           "✔ Started" lines, then the prompt is back
 terminal busy                              containers keep running on their own
 Ctrl+C → STOPS all containers (SIGTERM)    Ctrl+C / closing SSH does nothing to them
```

Detached containers belong to the Docker daemon, not your terminal, so they survive closing the terminal or SSH. Read their logs separately:

```bash
# Last 20 lines of every service
docker compose logs --tail 20

# Follow live (Ctrl+C stops following, not the containers)
docker compose logs -f

# Only one service
docker compose logs -f dispatch
```

Same flag as `docker run -d` for a single container.
