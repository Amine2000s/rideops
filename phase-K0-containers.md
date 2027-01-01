# Phase K0 – Containers

**Goal:** all of RideOps runs in containers on one VM (`k8s-dev`).
**Status:** 🟡 In progress
Program: [program.html](program.html) · Lessons: [00 – Kubernetes big picture](lessons/00-kubernetes-big-picture.html), [01 – Containers mind map](lessons/01-containers-mindmap.html), [02 – Docker experimentation](lessons/02-docker-experimentation.md), [03 – Layers and multi-stage](lessons/03-layers-and-multi-stage.md), [04 – Storage](lessons/04-storage.md), [05 – Networking](lessons/05-networking.md), [06 – RideOps flow](lessons/06-rideops-flow.md), [07 – App Service → Kubernetes](lessons/07-app-service-to-kubernetes.md)

## Checklist
- [x] K0.1 – VM `k8s-dev` (10.10.0.69, 2 CPU, up to 2 GB) + Docker from Docker's apt repo, `hello-world` OK (2026-12-01)
- [x] K0.2 – Nginx in a container; find it as a Linux process; namespaces; kill it from the host (2026-12-05)
- [x] K0.3 – Dockerfile for `rides-api` (multi-stage, non-root, small) (2026-12-07, lock file pushed from k8s-dev)
- [x] K0.4 – `dispatch` + `driver-location` images (2026-12-22: 50 MB and 55 MB, uid 1000, clean SIGTERM stop, exit 0)
- [x] K0.5 – Everything + Postgres + Redis with Docker Compose (2026-12-22: one ride through all 5 containers in 10 ms; rides survive restart)

**Done when:** `docker compose up` → request a ride with `curl`, a driver gets assigned.

---

## K0.1 – k8s-dev + Docker (2026-12-01)

```powershell
# Free RAM: stop the Linux Hero VMs (disks kept)
Get-VM | Where-Object Name -in 'jump','backup','lb','app1','app2','db','nfs' | Stop-VM
# Clone the golden image into k8s-dev
.\scripts\host\new-labvm.ps1 -Name k8s-dev -IP 10.10.0.69 -CPU 2 -MaxMemoryGB 2
```

Inside the VM: Docker's signing key in `/etc/apt/keyrings/docker.asc`, the repo in `/etc/apt/sources.list.d/docker.list`, then `docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin`; `server` added to the `docker` group (log out/in to apply).

**What was installed:**
| Piece | Role |
|---|---|
| `docker` (CLI) | The command you type; it only sends API requests |
| `dockerd` | The Docker daemon (systemd service `docker`): builds images, manages containers, networks, volumes |
| `containerd` | The runtime underneath that actually starts containers. **The same runtime k3s and AKS use** |
| buildx / compose plugins | `docker build` engine and `docker compose` |

**Result:** `docker version` shows client + server, `docker run hello-world` prints "Hello from Docker!". ✅

---

## K0.2 – A container is just a Linux process ✅ (2026-12-05)

```bash
# Nginx 1.27 in the background as "web", VM port 8080 → container port 80
docker run -d --name web -p 8080:80 nginx:1.27
```

### Ports: `-p HOST:CONTAINER`
- Left = port **you choose on the VM** (must be unique on the VM). Right = port the **app listens on inside** (fixed by the image).
- Read it outside → in: knock on VM 8080, Docker passes you to container 80.
- Needed because the container has its **own network namespace** (own `eth0`, private IP like `172.17.0.2`).
- `-p 127.0.0.1:8080:80` = reachable from the VM only. No `-p` = unreachable from outside the VM.
- `docker port web` prints it **backwards** (`80/tcp -> 0.0.0.0:8080`). Under the hood: iptables DNAT + `docker-proxy` (seen in `ss -tlnp`).
- Kubernetes version (K2): Service `port` → `targetPort`.

### What `ps -ef --forest` showed (2026-12-01)
```
root     17901      1  containerd-shim-runc-v2 -namespace moby -id 9bde0b7f4ecd...
root     17925  17901   \_ nginx: master process nginx -g daemon off;
message+ 17991  17925       \_ nginx: worker process
message+ 17992  17925       \_ nginx: worker process
```
- `ps` = process snapshot (reads `/proc`). `-e` every process, `-f` full columns (UID, PID, **PPID** = parent), `--forest` = parent/child tree.
- `grep -B2 -A3` = also print 2 lines **B**efore / 3 lines **A**fter the match (the parent above, the workers below).
- **grep finds itself:** `ps` and `grep` start together, so grep's own command line (which contains the pattern) is in the list. Fix: `grep "[n]ginx: master"` or just `pgrep -a nginx`.
- **containerd-shim** = one babysitter per container, parent PID 1, so containers survive a Docker/containerd restart. `-namespace moby` = Docker's group in containerd (k3s will use `k8s.io`).
- **`daemon off;`** keeps nginx in the foreground: if the container's PID 1 exits, the container dies.
- **2 workers** = 2 CPUs. **`message+`** = `messagebus`: the workers are UID 101 (`nginx` inside the image), and on the VM UID 101 is `messagebus`. The kernel only knows numbers.

### `/proc`, `docker inspect`, `docker exec`, `lsns`, `nsenter`
| Tool | What it does |
|---|---|
| `/proc` | Virtual filesystem (`df -h /proc` = size 0): the kernel's live view. `/proc/<PID>/` holds `cmdline`, `status`, `root`, `fd/`, `cgroup`, `ns/` |
| `docker inspect web` | Docker's JSON about the container. `-f '{{.State.Pid}}'` picks one value (Go template) |
| `docker exec web <cmd>` | Runs an **extra** process inside the container's namespaces. `-it` = interactive shell. Use `sh -c '... \| ...'` so a pipe runs inside |
| `nsenter -t <PID> -n <cmd>` | The same thing without Docker (kernel call `setns()`) |
| `lsns -p <PID>` | Lists a process's namespaces (reads `/proc/*/ns`) |

### Namespaces: VM (PID 1) vs nginx (`sudo ls -l /proc/1/ns /proc/$PID/ns`)
Read only the end of each line: `net -> 'net:[4026532164]'` = type + ID. Same ID = shared, different = isolated.

| ns | Isolates | VM vs nginx |
|---|---|---|
| cgroup | Its view of the cgroup tree (it sees itself as `/`) | different |
| ipc | Shared memory between processes | different |
| mnt | Filesystem (the image's files) | different |
| net | Network card, IP, ports | different |
| pid | Process list (nginx = PID 1 inside) | different |
| time | Boot/uptime clocks (the date stays shared) | different |
| **user** | **User IDs** | **same** → why UID 101 shows as `messagebus` |
| uts | Hostname | different |

- `40265318xx` IDs = the namespaces created at boot. Higher IDs = created later (by Docker).
- **Namespaces = what a process can see. cgroups = how much it can use.** That's a container.
- Kubernetes: containers in one **Pod share the `net` namespace** → they talk over `localhost`.

### Break: kill it from Linux (2026-12-05)
| Test | Result |
|---|---|
| `sudo kill <PID>`, no restart policy | `Exited (0)`, stays dead. Killing PID 1 = killing the container |
| Same with `--restart unless-stopped` | Back in 1 s: **same container ID** (`7603fc629b81`), **new PID** (19287 → 19441), `restarts=1` |
| `docker stop web` | SIGTERM, then SIGKILL after 10 s. Stays stopped: a manual stop is respected |

- `kill` = SIGTERM ("please stop") → nginx exits cleanly → exit code **0**. `kill -9` = SIGKILL → exit code **137** (128 + 9), the same code as OOMKilled in Kubernetes.
- `on-failure` does **not** restart after exit 0; `always` / `unless-stopped` do.
- `"/docker-entrypoint.…"` = the image's start script, which `exec`s nginx so nginx becomes PID 1.
- Containers without `--name` get a random name (`epic_mcnulty`). Stopped containers stay until `docker rm`.
- **Kubernetes:** a crashed container is restarted in the same Pod (RESTARTS +1); a lost Pod or node → the Deployment makes a **new** Pod, possibly on another node.

### `df` vs `du`
- `df -h [path]` = how full is the **filesystem** (`-T` adds the type). `/proc` shows 0: it's not on disk.
- `du -sh <folder>` = how big is this **folder**. Disk full: `df` finds the disk, `du` finds the culprit.

---

## K0.3 – rides-api: naive vs production Dockerfile ✅ (2026-12-07)

**Setup:** git + a **deploy key** on `k8s-dev` (SSH key valid for the `rideops` repo only, write access), repo cloned to `~/rideops` with `core.sshCommand` pointing at that key. Workflow: code on Windows → `git push` → `git pull` on k8s-dev → `docker build`.
`package-lock.json` generated without installing Node, in a throwaway container with a bind mount:
`docker run --rm -v "$PWD":/app -w /app --user $(id -u):$(id -g) -e HOME=/tmp node:22.11.0-alpine npm install --package-lock-only`

### Results
| | `rides-api:naive` (`Dockerfile.naive`) | `rides-api:v1` (`Dockerfile`) |
|---|---|---|
| Base | `node:22.11.0` (Debian, full) | `node:22.11.0-alpine`, multi-stage |
| Content size (compressed, what a node downloads) | **417 MB** | **54.3 MB** (≈ 7.7× smaller) |
| Disk usage (unpacked) | **1.67 GB** | **221 MB** |
| `/health` uid | **0 (root)** | **1000 (`node`)** — shows as `server` on the VM (same UID) |
| Processes (`docker top`) | 3: `npm start` (PID 1) → `sh -c node …` → `node` | 1: `node` (PID 1) |
| `time docker stop` | 0.67 s | 0.17 s |
| App logged "shutting down"? | ❌ no | ✅ yes |
| Exit code | **1** (`npm error signal SIGTERM`) | **0** |

### What it showed
- **Build output:** one step per Dockerfile instruction; the base image arrives as 8 layers (`sha256:…`), the tag resolves to a digest (`@sha256:…`); build context only 5.53 kB thanks to `.dockerignore`.
- **Naive stop was fast but NOT clean:** npm (PID 1) got SIGTERM, the `sh` in between died, npm exited with an error (exit 1), and when PID 1 exits the kernel kills everything left in the container. `node` never ran its SIGTERM handler → in-flight requests would be cut, and monitoring/Kubernetes would see a failure (exit 1).
- **v1:** SIGTERM reached `node` directly → handler ran ("shutting down") → exit 0.
- `docker logs x | tail -2` only trims **stdout**: the container's **stderr** (npm's error lines) bypasses the pipe. Use `docker logs x 2>&1 | tail -2` to trim both.
- Logs are in UTC (`Z`), `docker top` shows VM local time (UTC+1).

### Signals (reference)
| Signal | # | Meaning | Catchable |
|---|---|---|---|
| SIGTERM | 15 | Please stop (`kill`, `docker stop`, Kubernetes) | yes |
| SIGINT | 2 | Ctrl+C | yes |
| SIGKILL | 9 | Die now | no |
- Exit code after dying from a signal = 128 + number: **143** (SIGTERM), **137** (SIGKILL / OOM).
- `docker stop`: SIGTERM, wait 10 s, SIGKILL. Kubernetes: same, 30 s by default.
- **PID 1 trap:** the kernel ignores signals sent to PID 1 unless the program installed a handler → 10 s hang then 137. Fix: handle SIGTERM in the app, or `docker run --init` (tini as PID 1).

---

## Practice: build cache (Docker guide, chapter 4) ✅ (2026-12-12)

| Build | Change | Time | What happened |
|---|---|---|---|
| 1 | — (first build) | 13.3 s | Every step runs; each result is stored under a key |
| 2 | nothing | 0.9 s | All `CACHED`; same manifest/config sha256 = identical image |
| 3 | `b.txt` (last COPY) | 1.1 s | Only `COPY b.txt` reruns; new image fingerprint |
| 4 | `a.txt` (middle COPY) | ~6 s | **Chain rule:** `COPY a.txt` + slow step B + `COPY b.txt` rerun |
| 5a | Dockerfile reordered (COPYs last) | 6.3 s | Step A still `CACHED` (same key as in builds 1–4); step B runs once (new parent) |
| 5b | `a.txt` again, new order | 0.9 s | Both slow steps `CACHED`; only the two cheap COPYs rerun |

- **Key** per step = layer underneath + instruction text (+ checksum of copied files for `COPY`). Same key → `CACHED`.
- **Chain rule:** once a step misses, every step after it reruns, even if it doesn't use what changed.
- **Rule:** slow, rarely-changing steps at the top; often-changing files at the bottom, so only cheap steps sit below them. In rides-api: `package*.json` → `npm ci` (slow) → `COPY src` → build (fast).
- `RUN` executes **only at build time** (in a throwaway build container); `docker run` only runs `CMD`. A `RUN sleep` layer is 0 B: only file changes are kept.
- The build cache is shared by every build on this machine, survives reboots, and is local (CI starts empty). Images, containers and build cache are three different things on disk (`docker system df`).
- `time`: `real` = clock time; `user`/`sys` ≈ 0 because the `docker` CLI just waits while `dockerd`/BuildKit does the work.

## K0.4 – dispatch: Python worker, production image (2026-12-22)

Went straight to the production multi-stage Dockerfile (the naive build was stopped: downloading the full `python:3.12.8` base, ~1 GB, took too long, which was itself the lesson). Theory: [lesson 03](lessons/03-layers-and-multi-stage.md).

```
 STAGE 1: build (python:3.12.8-slim)        STAGE 2: runtime (python:3.12.8-slim)
 python -m venv /venv                       useradd app (uid 1000)
 pip install -r requirements.txt ─► /venv ─► COPY --from=build /venv
                                            COPY worker.py, USER app
                                            CMD ["python", "worker.py"]  ─► dispatch:v1
```

| Check | Command | Result |
|---|---|---|
| Build time | `docker build -t dispatch:v1 .` | 22.4 s (10 s of it downloading the slim base: 4 layers, ~45 MB) |
| Size | `docker images dispatch` | **50 MB** content, 207 MB on disk |
| Logs right away | `docker logs dispatch` | `starting` with `pid 1`, `uid 1000`, then one ride every 2 s ✅ (`PYTHONUNBUFFERED=1`) |
| Not root | `docker exec dispatch id` | `uid=1000(app)` ✅ |
| Stop time | `time docker stop dispatch` | **0.175 s** ✅ (no 10 s wait) |
| Exit code | `docker inspect -f '{{.State.ExitCode}}'` | **0** ✅ (not 137) |
| Clean shutdown | `docker logs --tail 3` | `shutting down` (SIGTERM) → `stopped cleanly` ✅ |

**What I noticed in the build output:** `[build ...]` and `[runtime ...]` lines are mixed. BuildKit runs both stages **at the same time** until `runtime` needs `/venv` (`COPY --from=build`), then waits for `build` to finish.

```
 build:    FROM ─ WORKDIR ─ venv ─ COPY req ─ pip install ─┐
 runtime:  FROM ─ useradd ─ WORKDIR ───────────(waits)─────┴─ COPY --from=build ─ COPY worker.py
```

**Why the stop took 0.175 s and not up to 2 s:** the loop waits with `stopping.wait(2)`, not `sleep(2)`. The SIGTERM handler sets the event, which wakes the wait at once.

### Mistake made (and what it taught)
Typed `docker run -d --name dispatch dispatch:v&` (a `&` instead of `1`):
- `&` at the end of a shell line = **run this command in the background** (job `[1] 1831`).
- The tag became `dispatch:v`, which doesn't exist locally, so Docker tried to **pull it from Docker Hub**: "pull access denied … repository does not exist". → Exit 125 = Docker itself failed before starting any container.
- Lesson: "Unable to find image locally" + "pull access denied" almost always means **a typo in the image name or tag**.

## K0.4 – driver-location: Python web service, production image ✅ (2026-12-22)

FastAPI (checks incoming data) + uvicorn (web server, handles SIGTERM itself). Same Dockerfile pattern as dispatch, plus `EXPOSE 8000`.

| Check | Result |
|---|---|
| Build time | **14.2 s**, no base download (slim base already on the VM) |
| Size | **54.9 MB** content, 228 MB on disk (dispatch: 50 MB / 207 MB) |
| `GET /health` | `pid 1`, `uid 1000` ✅ |
| Good ping `{"lat":48.85}` | `202 {"accepted":true}` ✅ |
| Bad ping `{"lat":500}` | `422` "Input should be less than or equal to 90" ✅ (FastAPI/pydantic validation, no code written for it) |
| Read back `/locations/d1` | Last position with timestamp ✅ |
| Logs | One JSON line per request (status + ms), plus uvicorn's own `INFO:` text lines |
| User / stop / exit | `uid=1000(app)`, **0.449 s**, exit **0** ✅ |
| Shutdown logs | `Shutting down` → `stopped cleanly (drivers: 1)` → `Finished server process [1]` ✅ |

### What the build output taught: the cache isn't per Dockerfile
```
                         dispatch build (earlier)      driver-location build (now)
 FROM python:3.12.8-slim  downloaded (10 s)             already there (0.1 s)
 WORKDIR /app             ran                           CACHED  ◄ same parent + same text
 RUN python -m venv       ran                           CACHED  ◄ same parent + same text
 COPY requirements.txt    ran                           RAN     ◄ different file content
 RUN pip install          ran                           RAN     ◄ chain rule: after a change
 useradd / WORKDIR        ran                           CACHED  (runtime stage)
```
The build cache is keyed by **parent layer + instruction (+ file checksums for COPY)**, not by Dockerfile or image name. Two services built on the same base **share** those layers, on disk and when a Kubernetes node pulls both images.

### Why "stopped cleanly" appears before "Waiting for application shutdown"
Our JSON lines go to **stdout**; uvicorn's `INFO:` lines go to **stderr**. Docker records the two streams separately, so their order in `docker logs` can look slightly shuffled. Inside one stream the order is always right.

**K0.4 done:** 3 production images: rides-api (Node, 54 MB), dispatch (Python worker, 50 MB), driver-location (Python web, 55 MB). All non-root, all stop cleanly with exit 0.

## K0.5 – Everything together with Docker Compose (started 2026-12-22)

Theory first: [lesson 04 – Storage](lessons/04-storage.md), [lesson 05 – Networking](lessons/05-networking.md).
Split in two to keep sessions small:
- **K0.5a**: [`compose.yaml`](compose.yaml) starts the 5 containers on one network; verify names, hidden ports, persistent data.
- **K0.5b**: wire the code: rides-api → Postgres + Redis queue, dispatch ← Redis, driver-location → Redis.

```
 browser / curl
      │ :3000                        │ :8000
      ▼                              ▼
 ┌──────── Compose network (DNS by name) ─────────────────┐
 │  rides-api:3000 ──► postgres:5432   (volume pgdata)    │
 │        └─────────► redis:6379 ◄── dispatch (no port)   │
 │  driver-location:8000 ─┘                               │
 └────────────────────────────────────────────────────────┘
 published: rides-api, driver-location     hidden: postgres, redis
```

### Incident: Docker Hub pull at ~25 KB/s (2026-12-22)
`docker compose up` pulled `postgres:16-alpine` at 57 MB in 39 min (redis took 5.5 min).

| Test from k8s-dev | Result | Meaning |
|---|---|---|
| `curl` 20 MB from speed.cloudflare.com | **33.9 MB/s** | VM internet + Hyper-V network fine |
| Docker Hub pull | ~25 KB/s | Docker Hub delivery slow from here, right now |

**Fix: pull the official image from a mirror, then tag it with its normal name**
```bash
# Google's cache of Docker Hub (AWS: public.ecr.aws/docker/library/postgres:16-alpine)
docker pull mirror.gcr.io/library/postgres:16-alpine

# Second name for the same image, so compose.yaml finds "postgres:16-alpine"
docker tag mirror.gcr.io/library/postgres:16-alpine postgres:16-alpine
```

**Surprise:** the mirror pull printed no layer lines and finished instantly. Layers are identified by **content digest (sha256)**, not by registry: the interrupted Docker Hub pull had already saved most layers, and the mirror serves the exact same ones, so Docker only fetched what was missing.

**Lesson:** when a pull is slow, measure first (VM internet vs registry). Registries are interchangeable for official images; in K6/K7 we push our own images to a registry we control (GHCR / Azure Container Registry), partly for this reason.

### K0.5a results: `docker compose ps` (2026-12-22)
```
NAME                        SERVICE           STATUS                    PORTS
rideops-dispatch-1          dispatch          Up 40 seconds
rideops-driver-location-1   driver-location   Up 40 seconds             0.0.0.0:8000->8000/tcp
rideops-postgres-1          postgres          Up 46 seconds (healthy)   5432/tcp
rideops-redis-1             redis             Up 46 seconds (healthy)   6379/tcp
rideops-rides-api-1         rides-api         Up 40 seconds             0.0.0.0:3000->3000/tcp
```
- **Names** = project (folder `rideops`) + service + copy number (`-1`; scaling makes `-2`, `-3`).
- **Order worked:** data services up 46 s, apps 40 s: the apps waited ~6 s for the healthchecks (`depends_on: service_healthy`).
- **PORTS:** `0.0.0.0:3000->3000` = published on every VM card (also reachable from Windows at 10.10.0.69:3000). `5432/tcp` alone = listening **inside** only. dispatch: no port.
- **`docker-entrypoint.s…`:** the node/postgres images have an ENTRYPOINT script that runs first, then `exec`s the CMD, so `node` replaces it as PID 1 and SIGTERM still reaches it.

### K0.5a checks ✅ (2026-12-22)
| Check | Result |
|---|---|
| Names from inside `driver-location` (`getent hosts`) | `postgres 172.18.0.2`, `redis 172.18.0.3`, `rides-api 172.18.0.5` (172.18 = Compose's own network; docker0 default is 172.17) |
| Connect by name | `postgres:5432 reachable` ✅, no `-p` needed |
| Listening on the VM (`ss -ltnp`) | 3000 and 8000 by **docker-proxy** (the helper behind `-p`); **no 5432** ✅ |
| `/health` on 3000 and 8000 | both `pid 1`, `uid 1000` ✅ |
| `docker compose logs` | all 5 services, prefixed `service-1 |` |
| Network / volume | `rideops_default`, `rideops_pgdata` (project name prefix) |

**Postgres "database system was shut down" right before "ready"**: normal on the **first** start only. The image creates the database and user with a temporary internal server, stops it, then starts for real. Next starts skip it: the data is already in the volume.

### K0.5a: `docker compose down` ✅
- Removal order: rides-api, dispatch, driver-location first, then postgres and redis: **`depends_on` in reverse**, so no app loses its database while running.
- Each container removed in **0.2–0.5 s**: clean SIGTERM handling (K0.3/K0.4); otherwise 10 s each.
- Network `rideops_default` removed, volume **`rideops_pgdata` kept** (only `down --volumes` deletes it).
- `git status --short` empty on k8s-dev: no local edits to `compose.yaml`.

**K0.5a done.** Next: K0.5b, wire the code (rides-api → Postgres + Redis queue, dispatch ← Redis, driver-location → Redis).

## K0.5b – Wire the code: one ride through all 5 containers (2026-12-22)

```
 driver's phone ──POST /locations──► driver-location ──GEOADD──► Redis "drivers:geo"
                                                                       ▲   │
 rider ──POST /rides──► rides-api ──INSERT (requested)──► Postgres     │   │ GEOSEARCH nearest
                            │                                ▲         │   │ ZREM (driver busy)
                            └──LPUSH──► Redis "rides:queue" ─┼─BRPOP──► dispatch
                                                             └─UPDATE (assigned / no_driver)
```

| Piece | Redis / Postgres feature | Why |
|---|---|---|
| `rides:queue` | Redis **list**: LPUSH left, BRPOP right | First in, first out; BRPOP **waits** for work instead of polling |
| `drivers:geo` | Redis **GEO set** | "Nearest driver within 10 km" in one command (GEOSEARCH) |
| `driver:<id>` | Redis **hash** | Last ping + time, for reading back |
| `rides` table | Postgres | The source of truth: survives restarts (volume `pgdata`) |

Known limitation (on purpose, for K8 game days): BRPOP removes the ride from the queue **before** it's processed. If dispatch crashes in between, that ride is lost (at-most-once). Fix later: BLMOVE to a "processing" list.

### K0.5b results ✅ (2026-12-22, worked on the first run)
Drivers: d1 (48.8566, 2.3522), d2 (48.8600, 2.3600, ~0.6 km away), d3 (48.9000, 2.4000, ~6 km away).

| Check | Expected | Got |
|---|---|---|
| `GET /health` (rides-api) | both up | `"postgres":"up","redis":"up"` |
| Ride 1, pickup next to d1 | d1 | `assigned` **d1**, 0.07 km |
| Ride 2, same pickup (d1 busy) | next nearest free | `assigned` **d2**, 0.61 km (not d3 at 6 km) |
| Ride 3, pickup in Lyon | nobody within 10 km | `no_driver` |
| Postgres `SELECT` | same 3 rows | rider1 assigned d1 / rider2 assigned d2 / rider3 no_driver |
| `ZRANGE drivers:geo` | only d3 available | `1) "d3"` |
| `LLEN rides:queue` | empty | `0` |

**Matching latency: 10 ms** (`createdAt 20:43:46.614` → `assignedAt .624`), across two services and Redis. BRPOP: dispatch was already blocked waiting, so the ride was handed over the instant LPUSH added it. No polling delay.

### K0.5b: full restart test ✅
`docker compose down` then `docker compose up -d` (Postgres + Redis `Healthy` at ~6 s, then the 3 apps `Started`).

| | Storage | After restart |
|---|---|---|
| Ride 1 (Postgres) | named volume `rideops_pgdata` | still `assigned` to d1 ✅ |
| Drivers (Redis) | **anonymous** volume (the redis image declares `VOLUME /data`) | `(empty array)`, `/locations` → `[]` |

Why Redis lost them: the new Redis container got a **new** anonymous volume; the old one was left behind with a random name (`docker volume ls`). Exactly the trap from [lesson 04](lessons/04-storage.md) section 5. Fine for positions (drivers re-ping within seconds), wrong for anything that matters → name volumes you want to keep.

## ✅ K0 complete (2026-12-22)
- 3 production images: rides-api (Node, 54 MB), dispatch (Python worker, 50 MB), driver-location (Python web, 55 MB): multi-stage, non-root, clean SIGTERM shutdown.
- 5 containers with Compose: DNS by name, only 3000/8000 published, healthchecks + startup order, data in a named volume.
- One ride flows rider → rides-api → Postgres + Redis queue → dispatch → nearest driver in 10 ms.
- Lessons 03–06: layers & multi-stage, storage, networking, the RideOps flow.

**Next: K1, the k3s cluster** (k8s-cp .60, k8s-w1 .61, k8s-w2 .62).
