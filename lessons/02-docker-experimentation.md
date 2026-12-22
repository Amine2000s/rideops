# Docker Experimentation

From "I can run `docker run`" to "I know what Docker is doing and why".
Every chapter follows the same method:

| Step | What happens |
|---|---|
| 🔴 **Problem** | An experiment where something goes wrong or surprises you. Run it, look at the result |
| 🟢 **Solve** | We fix it together, with the commands that do it |
| 🔍 **Under the hood** | What really happened, and why |
| ☸️ **Kubernetes link** | Where the same idea shows up in K1–K8 |
| ✅ **You've got it if…** | A quick self-check |

**Where:** everything runs on `k8s-dev` (`ssh server@10.10.0.69`), in a scratch folder `~/dx`.
**Rule:** type the commands yourself, and *read the output* before moving on. The output is the lesson.
**Cleanup:** each chapter ends with a cleanup block, so chapters don't interfere with each other.

```bash
# Create the scratch folder for all experiments and go into it
mkdir -p ~/dx && cd ~/dx
```

Contents:
1. [A container is a process](#1-a-container-is-a-process)
2. [PID 1 and signals](#2-pid-1-and-signals)
3. [Images and layers](#3-images-and-layers)
4. [The build cache](#4-the-build-cache)
5. [Writing Dockerfiles: the ladder](#5-writing-dockerfiles-the-ladder)
6. [Storage: where data survives](#6-storage-where-data-survives)
7. [Networking](#7-networking)
8. [Resource limits](#8-resource-limits)
9. [Security](#9-security)
10. [Compose: several containers as one app](#10-compose-several-containers-as-one-app)
11. [Debugging: four broken containers](#11-debugging-four-broken-containers)
12. [What you now know](#12-what-you-now-know)

---

## 1. A container is a process

### 🔴 Problem: "a container is a small VM", right?
Test that belief. A VM has its own kernel and takes a while to boot.

```bash
# The VM's kernel version
uname -r

# The kernel version seen from inside an Alpine container
docker run --rm alpine:3.20 uname -r

# How long does a container take to "boot"? (run a command that does nothing)
time docker run --rm alpine:3.20 true

# Start a long-running container in the background
docker run -d --name sleeper alpine:3.20 sleep 1000

# Look for it in the VM's process list
ps -ef | grep "[s]leep 1000"
```

**What you see:** the **same kernel version** inside and outside. Startup in well under a second. And `sleep 1000` appears in the **VM's own** process list, like any other program.

### 🟢 Solve: what a container really is
A container is **a normal Linux process** that the kernel shows a restricted view of the system.

```bash
# Inside the container: sleep believes it is PID 1, and sees almost no other process
docker exec sleeper ps

# Outside: its real PID on the VM
docker inspect -f '{{.State.Pid}}' sleeper

# Its namespaces (what it can see): pid, net, mnt, uts, ipc, cgroup...
sudo lsns -p $(docker inspect -f '{{.State.Pid}}' sleeper)

# Its cgroup (what it can use)
cat /proc/$(docker inspect -f '{{.State.Pid}}' sleeper)/cgroup

# Its filesystem, seen from the VM through /proc: it's the Alpine image's files
sudo ls /proc/$(docker inspect -f '{{.State.Pid}}' sleeper)/root
```

### 🔍 Under the hood
| Mechanism | Controls | Example |
|---|---|---|
| **Namespaces** | What the process can **see** | Own PID list, own network, own files, own hostname |
| **cgroups** | What it can **use** | CPU, memory, number of processes (chapter 8) |
| **Layered filesystem** | Which **files** it sees | The image's layers + one writable layer (chapter 3) |

No second kernel and no boot. That's why containers start in milliseconds and why hundreds fit on one machine. It's also why they're **less isolated** than VMs: every container shares one kernel.

### ☸️ Kubernetes link
A Pod is one or more of these processes. They share a `net` namespace (they reach each other on `localhost`), and they live in cgroups that `requests` and `limits` configure.

### ✅ You've got it if…
You can explain why `uname -r` gives the same answer inside and outside a container.

```bash
# Cleanup
docker rm -f sleeper
```

---

## 2. PID 1 and signals

### 🔴 Problem: why does this container take 10 seconds to stop?
```bash
# A container whose PID 1 is "sleep"
docker run -d --name s1 alpine:3.20 sleep 1000

# Stop it and time it
time docker stop s1

# How did it end?
docker ps -a --filter name=s1 --format '{{.Names}}  {{.Status}}'
```
**What you see:** about **10 seconds**, then `Exited (137)`.

### 🟢 Solve: two ways
```bash
# Fix 1: --init puts a tiny init program (tini) as PID 1; it forwards signals to sleep
docker run -d --init --name s2 alpine:3.20 sleep 1000
time docker stop s2

# Fix 2: the program itself handles SIGTERM (here, a shell "trap": run this code when SIGTERM arrives)
docker run -d --name s3 alpine:3.20 sh -c 'trap "echo got SIGTERM, cleaning up; exit 0" TERM; while true; do sleep 1; done'
time docker stop s3

# Compare how each one ended
docker ps -a --filter name=s --format '{{.Names}}  {{.Status}}'

# s3's own message proves it ran its cleanup code
docker logs s3
```
**What you see:** `s2` and `s3` stop in about a second. `s2` ends with `143`, `s3` with `0` and the message "got SIGTERM, cleaning up".

### 🔍 Under the hood
- **Signals** are numbered messages to a process: **SIGTERM (15)** = "please stop" (can be caught), **SIGINT (2)** = Ctrl+C, **SIGKILL (9)** = "die now" (can't be caught).
- **`docker stop`** sends SIGTERM to **PID 1**, waits 10 s (`-t` changes that), then sends SIGKILL.
- **The PID 1 rule:** the kernel **ignores** signals sent to PID 1 unless the program installed a handler for them. `sleep` has none → SIGTERM is ignored → 10 s wait → SIGKILL → **137** (128 + 9).
- With `--init`, tini is PID 1 and forwards SIGTERM to `sleep`, which isn't PID 1 anymore, so the default action applies and it dies → **143** (128 + 15).
- With a handler (`trap`), PID 1 catches it, cleans up, and exits **0**.
- **When PID 1 exits, the kernel kills everything else in the container** with SIGKILL. That's what happened to `node` in `rides-api:naive`: npm (PID 1) exited and took node down before node could clean up.

**Exec form vs shell form in a Dockerfile:**
| | Line | PID 1 |
|---|---|---|
| Exec form ✅ | `CMD ["node", "dist/server.js"]` | `node` |
| Shell form ⚠️ | `CMD node dist/server.js` | `/bin/sh -c "node dist/server.js"`, possibly with node as a child |

### 🔬 Deeper: signals, exit codes and PID 1 (explored 2026-12-12)

**Signals aren't only for stopping.** A signal is a notification the kernel delivers to a process: "something happened".

| Signal | # | Sent when… | Typical use |
|---|---|---|---|
| **SIGTERM** | 15 | `kill <pid>`, `docker stop`, Kubernetes | "Please shut down cleanly" |
| **SIGINT** | 2 | **Ctrl+C** | Interrupt, usually stop |
| **SIGKILL** | 9 | `kill -9` | "Die now". Can't be refused |
| **SIGHUP** | 1 | Terminal closed | Many servers: **"reload your config"** (`nginx -s reload`) |
| **SIGSTOP / SIGCONT** | 19 / 18 | `kill -STOP` / `kill -CONT` | **Pause / resume** a process |
| **SIGCHLD** | 17 | A child process ended | Tells the parent "collect its exit code" |
| **SIGSEGV** | 11 | Bad memory access | The "Segmentation fault" crash |
| **SIGUSR1 / SIGUSR2** | 10 / 12 | Whoever sends them | Free for programs to define (nginx: reopen logs) |

```bash
# The full list of signals with their numbers
kill -l
```

**Default action vs handler.** Every signal has a default action (terminate, ignore, pause, crash dump). A program can install a **handler**: its own code that runs instead (`process.on("SIGTERM")` in rides-api, `signal.signal(SIGTERM, ...)` in dispatch, `trap ... TERM` in a shell). **SIGKILL and SIGSTOP can never be handled.**

**Exit codes.** A program that finishes by itself chooses its code (`0` = success). A program **killed by a signal** never chooses, so Docker reports **128 + signal number**: `137` = SIGKILL (9), `143` = SIGTERM (15). `Exited (137)` means "killed with SIGKILL", not "error 137".

**What PID 1 is.** The first process. On the VM it's `systemd`: ancestor of all processes, adopts orphans, collects dead children's exit codes, and **if it dies, the whole system dies**. A container has its own PID namespace, so whatever Docker starts first **is PID 1 there**, and when it exits the container ends.

```bash
# PID 1 of the whole VM: systemd
ps -p 1 -o pid,comm

# PID 1 inside a container: whatever you started there
docker run --rm alpine:3.20 ps
```

**Why the kernel protects PID 1.** Killing PID 1 kills everything, so the kernel **drops** a signal sent to PID 1 if its **default action** would apply; it's only delivered if PID 1 installed a handler. Sensible for `systemd`, but in a container it applies to programs like `sleep` that were never written to be PID 1. Exception: **SIGKILL sent from outside** (Docker, on the host) is always delivered, so Docker can always force-stop.

```
s1: sleep is PID 1, no handler
  docker stop → SIGTERM → kernel: "PID 1, no handler → drop it"
  10 s later  → SIGKILL (from outside, can't be blocked) → Exited (137)

s2: --init → tini is PID 1, sleep is PID 7
  docker stop → SIGTERM → tini (has a handler) → forwards to sleep
  sleep isn't PID 1 → default action → dies → Exited (143)

s3: sh is PID 1 WITH a handler (trap ... TERM)
  docker stop → SIGTERM → delivered → handler runs → exit 0 → Exited (0)
```

| | PID 1 | Handler? | What happened | Exit |
|---|---|---|---|---|
| `s1` | sleep | ❌ | Dropped → 10 s → SIGKILL | **137** |
| `s2` | tini | ✅ | Forwarded, sleep died by SIGTERM | **143** |
| `s3` | sh | ✅ (trap) | Handler ran, exited cleanly | **0** |
| `rides-api:v1` | node | ✅ | Finished requests, exited | **0** |
| `dispatch:v1` | python | ✅ | Finished current ride, exited | **0** |

**See it:** pause/resume a process, and read which signals a process handles.

```bash
# PID 1 is tini (docker-init), sleep has another PID
docker run -d --init --name s2 alpine:3.20 sleep 1000
docker exec s2 ps

# PAUSE sleep from the VM: state "T" = stopped
sudo kill -STOP $(pgrep -f "sleep 1000")
ps -o pid,stat,cmd -p $(pgrep -f "sleep 1000")

# RESUME it: state back to "S" (sleeping)
sudo kill -CONT $(pgrep -f "sleep 1000")
ps -o pid,stat,cmd -p $(pgrep -f "sleep 1000")

# SigCgt = signals with a handler ("caught"): tini has many, sleep has none (all zeros)
grep SigCgt /proc/$(docker inspect -f '{{.State.Pid}}' s2)/status
grep SigCgt /proc/$(pgrep -f "sleep 1000")/status

# Clean up
docker rm -f s2
```

`SigCgt` is the kernel's own record of a process's handlers, exactly what it checks for PID 1.

### ☸️ Kubernetes link
Kubernetes does the same on every rolling update, scale-down and node drain: SIGTERM, then **30 s** (`terminationGracePeriodSeconds`), then SIGKILL. Apps that ignore SIGTERM make every deploy slow and cut requests.

### ✅ You've got it if…
You can explain why `s1` ended with 137 but `s2` with 143.

```bash
# Cleanup
docker rm -f s1 s2 s3
```

---

## 3. Images and layers

### 🔴 Problem: "I deleted the file, so why is my image still big?"
```bash
# A folder for this chapter
mkdir -p ~/dx/layers && cd ~/dx/layers

# A Dockerfile that creates a 100 MB file, then deletes it in the NEXT line
cat > Dockerfile.bad <<'EOF'
FROM alpine:3.20
RUN dd if=/dev/urandom of=/big.bin bs=1M count=100
RUN rm /big.bin
EOF

# Build it
docker build -f Dockerfile.bad -t layers:bad .

# Size: about 100 MB more than Alpine (~8 MB), even though the file is gone
docker images layers

# Every layer with its size: the 100 MB layer is still there
docker history layers:bad
```

### 🟢 Solve: create and delete in the same layer
```bash
# Same work, but the file is created AND deleted within ONE RUN line
cat > Dockerfile.good <<'EOF'
FROM alpine:3.20
RUN dd if=/dev/urandom of=/big.bin bs=1M count=100 && rm /big.bin
EOF

# Build and compare: back to Alpine's size
docker build -f Dockerfile.good -t layers:good .
docker images layers
docker history layers:good
```

### 🔴 Problem 2: the secret that never left
```bash
# A "secret" file
echo "DB_PASSWORD=SuperSecret123" > secret.txt

# A Dockerfile that copies the secret, uses it, then "deletes" it
cat > Dockerfile.secret <<'EOF'
FROM alpine:3.20
COPY secret.txt /secret.txt
RUN echo "using the secret..." && rm /secret.txt
EOF
docker build -f Dockerfile.secret -t layers:secret .

# Inside a container, the file is gone...
docker run --rm layers:secret ls /secret.txt

# ...but export the image to a tar file and search its layers
docker save layers:secret -o secret-image.tar
mkdir -p extracted && tar -xf secret-image.tar -C extracted

# Look inside every layer for the file: it's still there, in the COPY layer
for f in extracted/blobs/sha256/*; do tar -tf "$f" 2>/dev/null | grep -q secret.txt && echo "found in layer: $f" && tar -xOf "$f" secret.txt; done
```
**What you see:** anyone who can pull the image can read the "deleted" password.

### 🔍 Under the hood
- An image is a **stack of read-only layers**. Each `RUN`, `COPY` and `ADD` adds one.
- Deleting a file in a later layer only adds a **"whiteout" marker** that hides it. The bytes stay in the earlier layer, and they're downloaded with the image.
- When a container runs, Docker stacks the layers with **overlayfs** and adds one **writable layer** on top for that container.
- **Rules that follow:** create and clean up temporary files in the **same** `RUN`. **Never** `COPY` secrets into an image: pass them at run time (env vars, mounted files, Kubernetes Secrets).

```bash
# The overlay mount of a running container: LowerDir = image layers, UpperDir = its writable layer
docker run -d --name ov alpine:3.20 sleep 1000
docker inspect -f '{{json .GraphDriver.Data}}' ov

# What changed in the container's writable layer: A = added, C = changed, D = deleted
docker exec ov sh -c 'echo hi > /new.txt && rm /etc/motd'
docker diff ov
```
(If `GraphDriver.Data` comes back empty, your Docker uses the containerd image store, which keeps snapshots differently. The idea is the same.)

### ☸️ Kubernetes link
Every node that runs your Pod **downloads** every layer. A 400 MB image means slower scaling and slower recovery when a node dies. Layers shared by several images are only downloaded once per node.

### ✅ You've got it if…
You can explain why `RUN rm` on a separate line makes the image no smaller.

```bash
# Cleanup
docker rm -f ov
docker rmi layers:bad layers:good layers:secret
cd ~/dx && rm -rf ~/dx/layers
```

---

## 4. The build cache

### 🔴 Problem: "I changed one line of code and the build took minutes"
```bash
# A folder for this chapter
mkdir -p ~/dx/cache && cd ~/dx/cache

# Two input files
echo "version 1" > a.txt
echo "version 1" > b.txt

# Two slow steps (5 s each), with a COPY before each
cat > Dockerfile <<'EOF'
FROM alpine:3.20
RUN sleep 5 && echo "slow step A done"
COPY a.txt /a.txt
RUN sleep 5 && echo "slow step B done"
COPY b.txt /b.txt
EOF

# Build 1: nothing cached yet → about 10 s
time docker build -t cache-lab .

# Build 2: nothing changed → every step CACHED, under a second
time docker build -t cache-lab .

# Build 3: change the LAST file → only its COPY reruns, still fast
echo "version 2" > b.txt
time docker build -t cache-lab .

# Build 4: change the MIDDLE file → its COPY reruns, AND slow step B reruns (about 5 s)
echo "version 2" > a.txt
time docker build -t cache-lab .
```
**The surprise in build 4:** step B doesn't even use `a.txt`, yet it reran.

### 🟢 Solve: put what changes often at the bottom
```bash
# Move both COPY lines to the end
cat > Dockerfile <<'EOF'
FROM alpine:3.20
RUN sleep 5 && echo "slow step A done"
RUN sleep 5 && echo "slow step B done"
COPY a.txt /a.txt
COPY b.txt /b.txt
EOF

# One build to fill the cache in the new order
docker build -t cache-lab .

# Change a.txt again: now both slow steps stay CACHED
echo "version 3" > a.txt
time docker build -t cache-lab .
```

### 🔍 Under the hood
For each line, top to bottom, Docker asks: *"have I built this exact line, on this exact previous layer, with these exact inputs?"*

| Instruction | Reused if… |
|---|---|
| `FROM` | Same image |
| `RUN` | Same **command text** + same previous layer |
| `COPY` | Same **file contents** (checksum) + same previous layer |

**The chain rule:** once a line misses the cache, **every line after it** is rebuilt, because each layer sits on top of the previous one.
**The lasagna:** change the cheese on top → redo the top. Change the pasta at the bottom → redo everything above it.

**Applied to `rides-api`:** copy `package.json` + `package-lock.json` → `npm ci` → **then** copy `src`. A code change no longer reinstalls dependencies.

**Trap:** for `RUN`, Docker compares only the command **text**. A cached `RUN apt-get update` can be weeks old. Always write `RUN apt-get update && apt-get install -y …` as **one** line.

```bash
# How much disk the build cache uses
docker system df

# Ignore the cache completely (everything reruns)
time docker build --no-cache -t cache-lab .
```

### ☸️ Kubernetes link
In K6, GitHub Actions builds your images on every push. Good layer order means builds in seconds instead of minutes, and CI can reuse cache between runs.

### ✅ You've got it if…
You can predict which steps say `CACHED` before you press Enter.

```bash
# Cleanup
docker rmi cache-lab
cd ~/dx && rm -rf ~/dx/cache
```

---

## 5. Writing Dockerfiles: the ladder

### 🔴 Problem: `rides-api:naive` works, but…
You measured it in K0.3: **417 MB** to download, runs as **root**, 3 processes (`npm → sh → node`), exit code **1** on every stop.

### 🟢 Solve: climb the ladder, one fix at a time
Start from a copy of the naive file. After **each** rung: rebuild, measure, and see what changed.

```bash
# Go to the service and make a working copy of the naive Dockerfile
cd ~/rideops/services/rides-api
cp Dockerfile.naive Dockerfile.ladder
```

| Rung | Change in `Dockerfile.ladder` | Measure with | Expected |
|---|---|---|---|
| 1 | `CMD ["node", "dist/server.js"]` | `docker top`, `docker stop` + `docker inspect -f '{{.State.ExitCode}}'` | 1 process, exit 0 |
| 2 | Add `USER node` before `CMD` | `curl localhost:<port>/health` | `"uid":1000` |
| 3 | Copy `package.json package-lock.json` first, `RUN npm ci`, then `COPY tsconfig.json` + `COPY src` | Edit `src/server.ts`, rebuild | `npm ci` shows `CACHED` |
| 4 | `FROM node:22.11.0-alpine` | `docker images rides-api` | Hundreds of MB less |
| 5 | Two stages: `AS build`, then a new `FROM`, `COPY --from=build /app/dist ./dist` | `docker run --rm <img> ls /app` and `ls node_modules` | Only `dist`, no TypeScript |

```bash
# Build a rung (change N each time)
docker build -f Dockerfile.ladder -t rides-api:rungN .

# Run it on its own port
docker run -d --name rungN -p 3010:3000 rides-api:rungN

# The measurements
docker top rungN
curl -s localhost:3010/health; echo
docker images rides-api

# Stop: clean exit?
docker stop rungN && docker logs rungN 2>&1 | tail -1 && docker inspect -f 'exit={{.State.ExitCode}}' rungN

# Remove before the next rung
docker rm rungN
```

At rung 5, compare your `Dockerfile.ladder` with `Dockerfile`: you'll have rewritten it yourself.

### 🔍 Under the hood: the full checklist
| # | Practice | Fixes |
|---|---|---|
| 1 | Pin versions (`node:22.11.0-alpine`, or a `@sha256` digest) | Builds that change by themselves |
| 2 | `.dockerignore` | Junk and secrets in the build context |
| 3 | Small base (alpine, slim, distroless) | Big downloads, more vulnerabilities |
| 4 | Dependencies first, code last | Slow rebuilds (chapter 4) |
| 5 | Lock file + `npm ci` | Different dependency versions per build |
| 6 | Multi-stage | Build tools shipped to production |
| 7 | `USER` non-root | Root inside = root to the kernel (chapter 9) |
| 8 | Exec-form `CMD`, app = PID 1, handles SIGTERM | Unclean stops (chapter 2) |
| 9 | Config from env vars | One image per environment |
| 10 | No secrets in layers | Leaked passwords (chapter 3) |

### ☸️ Kubernetes link
These are exactly the things AKS/GKE security policies and code reviewers check: non-root, small, pinned, scanned.

### ✅ You've got it if…
For each line of `Dockerfile`, you can say which problem it prevents.

```bash
# Cleanup: remove the ladder images (keep naive and v1 for comparison)
docker rmi $(docker images -q 'rides-api:rung*') 2>/dev/null; rm -f Dockerfile.ladder
```

---

## 6. Storage: where data survives

### 🔴 Problem: the database forgot everything
```bash
# Start Postgres
docker run -d --name pg -e POSTGRES_PASSWORD=lab postgres:16-alpine

# Wait until it accepts connections
until docker exec pg pg_isready -U postgres; do sleep 1; done

# Create a table and a ride
docker exec pg psql -U postgres -c "CREATE TABLE rides(id int); INSERT INTO rides VALUES (42);"
docker exec pg psql -U postgres -c "SELECT * FROM rides;"

# "Upgrade": remove the container and start a new one from the same image
docker rm -f pg
docker run -d --name pg -e POSTGRES_PASSWORD=lab postgres:16-alpine
until docker exec pg pg_isready -U postgres; do sleep 1; done

# Where is ride 42?
docker exec pg psql -U postgres -c "SELECT * FROM rides;"
```
**What you see:** `relation "rides" does not exist`. The data is gone.

```bash
# Bonus surprise: volumes with random names, left over from the two runs
docker volume ls
```

### 🟢 Solve: a named volume
```bash
# Remove the container, then start Postgres with a NAMED volume on its data folder
docker rm -f pg
docker run -d --name pg -e POSTGRES_PASSWORD=lab -v pgdata:/var/lib/postgresql/data postgres:16-alpine
until docker exec pg pg_isready -U postgres; do sleep 1; done
docker exec pg psql -U postgres -c "CREATE TABLE rides(id int); INSERT INTO rides VALUES (42);"

# Same "upgrade": remove the container, start a new one with the SAME volume
docker rm -f pg
docker run -d --name pg -e POSTGRES_PASSWORD=lab -v pgdata:/var/lib/postgresql/data postgres:16-alpine
until docker exec pg pg_isready -U postgres; do sleep 1; done

# Ride 42 survived
docker exec pg psql -U postgres -c "SELECT * FROM rides;"

# Where the volume really lives on the VM
docker volume inspect -f '{{.Mountpoint}}' pgdata
sudo ls $(docker volume inspect -f '{{.Mountpoint}}' pgdata)
```

### 🔍 Under the hood
- A container's own changes go into its **writable layer**, which is deleted with the container (`docker diff` from chapter 3 shows it).
- The Postgres image **declares** its data folder as a volume (`VOLUME` in its Dockerfile). Without `-v`, Docker silently creates an **anonymous volume** with a random name for each new container. That's the random names in `docker volume ls`: data you can't easily find again, taking disk space.

| Type | Syntax | Lives in | Use for |
|---|---|---|---|
| **Named volume** | `-v pgdata:/path` | `/var/lib/docker/volumes/pgdata/_data` | Databases, app data |
| **Bind mount** | `-v /host/path:/path` or `-v "$PWD":/path` | Any folder you choose | Dev, config files, sharing with the host |
| **tmpfs** | `--tmpfs /path` | RAM, gone at stop | Temporary or sensitive files |

```bash
# A bind mount: the container sees and edits YOUR folder directly
mkdir -p ~/dx/shared && echo "from the VM" > ~/dx/shared/note.txt
docker run --rm -v ~/dx/shared:/data alpine:3.20 sh -c 'cat /data/note.txt && echo "from the container" >> /data/note.txt'
cat ~/dx/shared/note.txt

# Who owns the file the container wrote? (root: the UID story again, see chapter 9)
ls -l ~/dx/shared/
```

### ☸️ Kubernetes link
Volumes become **PersistentVolumes** + **PersistentVolumeClaims**. In K3 you'll see that a volume on one node's disk ties the Pod to that node. That's a big reason RideOps keeps Postgres on a VM (and Azure Database in K7).

### ✅ You've got it if…
You can explain what happened to the data in the first experiment, and where it physically went.

```bash
# Cleanup: containers, the named volume, the anonymous ones, the folder
docker rm -f pg
docker volume rm pgdata
docker volume prune -f
rm -rf ~/dx/shared
```

---

## 7. Networking

### 🔴 Problem: containers that can't find each other
```bash
# A web server on Docker's default network
docker run -d --name web1 nginx:1.27

# Another container tries to reach it by name
docker run --rm alpine:3.20 wget -qO- -T 3 http://web1

# Another tries "localhost", thinking nginx is "on the same machine"
docker run --rm alpine:3.20 wget -qO- -T 3 http://localhost
```
**What you see:** `bad address 'web1'` (the name isn't known), and `Connection refused` on localhost.

### 🟢 Solve: a user-defined network
```bash
# Create your own network
docker network create dxnet

# Start nginx on it
docker run -d --name web2 --network dxnet nginx:1.27

# Another container on the same network reaches it BY NAME
docker run --rm --network dxnet alpine:3.20 wget -qO- -T 3 http://web2 | head -4

# Who answers the name lookup? Docker's built-in DNS server, 127.0.0.11
docker run --rm --network dxnet alpine:3.20 cat /etc/resolv.conf
docker run --rm --network dxnet alpine:3.20 nslookup web2
```

### 🔍 Under the hood
- **`localhost` inside a container is the container itself** (its own `net` namespace), not the VM and not other containers. The most common beginner trap.
- The **default `bridge`** network has no name resolution. **User-defined networks** come with a DNS server at `127.0.0.11` that knows every container on that network by name. Compose creates one automatically (chapter 10).

```bash
# On the VM: the bridges (docker0, br-...) and one "veth" cable per running container
ip -br link | grep -E 'docker0|br-|veth'

# The private IPs of the containers on your network
docker network inspect -f '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}' dxnet

# Port publishing (-p) is a NAT rule in the firewall: traffic to host:8080 is rewritten to the container's IP:80
docker run -d --name web3 -p 8080:80 nginx:1.27
sudo iptables -t nat -L DOCKER -n | grep 8080

# The "host" network: no network namespace, the container uses the VM's network cards directly
docker run --rm --network host alpine:3.20 ip -br addr
```

| Network mode | Isolation | Reach it from outside |
|---|---|---|
| `bridge` (default) | Own IP on a private network, no DNS | `-p host:container` |
| User-defined bridge | Same + **DNS by name** | `-p host:container` |
| `host` | None: shares the VM's network | Directly on the app's port |
| `none` | No network at all | — |

### ☸️ Kubernetes link
Every Pod gets its own IP. A **Service** gives a stable name (`rides-api`) in front of changing Pods, and **CoreDNS** answers name lookups, the same role as `127.0.0.11` here. `kube-proxy` writes NAT rules like the ones you just saw.

### ✅ You've got it if…
You can explain both failures in the Problem section.

```bash
# Cleanup
docker rm -f web1 web2 web3
docker network rm dxnet
```

---

## 8. Resource limits

### 🔴 Problem: by default, a container can use the whole machine
```bash
# Look at the LIMIT column: a container with no limits may use ALL the VM's memory
docker run -d --name nolimit alpine:3.20 sleep 1000
docker stats --no-stream nolimit
```
One buggy container (a memory leak) can starve every other container, and the VM itself.

### 🟢 Solve: memory and CPU limits
```bash
# A memory hog (tail /dev/zero keeps reading into memory forever), limited to 100 MB (swap too)
docker run --name hog --memory 100m --memory-swap 100m alpine:3.20 sh -c 'tail /dev/zero'

# How did it end? OOMKilled=true, exit code 137
docker inspect -f 'oom={{.State.OOMKilled}} exit={{.State.ExitCode}}' hog

# A CPU burner limited to half a CPU
docker run -d --name burn --cpus 0.5 alpine:3.20 sh -c 'while true; do :; done'

# CPU % settles around 50%
docker stats --no-stream burn
```

### 🔍 Under the hood: limits are cgroup files
```bash
# The full ID of the burner, then its cgroup folder on the VM
CID=$(docker inspect -f '{{.Id}}' burn)
ls /sys/fs/cgroup/system.slice/docker-$CID.scope/

# CPU limit: "50000 100000" = 50 ms of CPU per 100 ms period = half a CPU
cat /sys/fs/cgroup/system.slice/docker-$CID.scope/cpu.max

# Memory limit for a container started with --memory 100m: 104857600 bytes = 100 MiB
docker run -d --name lim --memory 100m alpine:3.20 sleep 1000
cat /sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' lim).scope/memory.max
```
- **Memory** is a hard wall: cross it and the kernel's **OOM killer** kills the process → **137** + `OOMKilled`.
- **CPU** is throttling: the process isn't killed, it's just slowed down.

### ☸️ Kubernetes link
`resources.limits` in a Pod spec become **these same cgroup files**. `resources.requests` tell the scheduler how much room a Pod needs, which decides which node it lands on and how many Pods fit per node. On AKS that's directly **how many VMs you pay for**. "OOMKilled" in `kubectl describe pod` is this chapter.

### ✅ You've got it if…
You can explain why a memory limit kills the container but a CPU limit only slows it down.

```bash
# Cleanup
docker rm -f nolimit hog burn lim
```

---

## 9. Security

### 🔴 Problem 1: root in a container is root on the VM
```bash
# A container writes a file into a folder shared with the VM
mkdir -p ~/dx/sec
docker run --rm -v ~/dx/sec:/out alpine:3.20 touch /out/made-by-container

# Owner on the VM: root
ls -l ~/dx/sec/
```

### 🔴 Problem 2: the `docker` group is root
Your user `server` is in the `docker` group, so it can run Docker **without sudo**. Watch:
```bash
# Mount the VM's whole disk into a container and read a root-only file. No sudo used!
docker run --rm -v /:/host alpine:3.20 ls -l /host/etc/shadow

# Read the list of accounts from the password-hash file (only the names, not the hashes)
docker run --rm -v /:/host alpine:3.20 cut -d: -f1 /host/etc/shadow | head -5
```
Anyone in the `docker` group can do anything root can do on the host.

### 🟢 Solve: reduce what a container can do
```bash
# 1. Run as a normal user: the file is now owned by server (UID 1000)
docker run --rm --user 1000:1000 -v ~/dx/sec:/out alpine:3.20 touch /out/made-as-user
ls -l ~/dx/sec/

# 2. Drop Linux capabilities: even root inside can't change file owners anymore
docker run --rm alpine:3.20 chown nobody /etc/motd && echo "chown allowed (default)"
docker run --rm --cap-drop ALL alpine:3.20 chown nobody /etc/motd

# 3. Read-only root filesystem: nothing can be written (malware can't drop files)
docker run --rm --read-only alpine:3.20 touch /evil

# 4. Scan an image for known vulnerabilities (Trivy, run from a container)
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.57.0 image --severity HIGH,CRITICAL rides-api:naive
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.57.0 image --severity HIGH,CRITICAL rides-api:v1
```
Compare the two scans: the small Alpine image has far fewer findings than the full Debian one.

### 🔍 Under the hood
- **Capabilities:** Linux splits root's powers into about 40 pieces (`CAP_CHOWN`, `CAP_NET_BIND_SERVICE`, `CAP_SYS_ADMIN`…). Docker keeps a reduced set by default; `--cap-drop ALL` removes them all, and `--cap-add` gives back only what's needed.
- **`--privileged`** gives everything back and switches off most isolation. Never use it unless you know exactly why.
- **The Docker socket** (`/var/run/docker.sock`) is how you control Docker. Mounting it into a container (as for Trivy above) gives that container full control over the host. Only do it for tools you trust.
- **Further:** rootless Docker or Podman run the engine itself without root, using user namespaces (the one namespace you saw is *shared* by default in K0.2).

| Practice | How |
|---|---|
| Non-root | `USER` in the Dockerfile, or `--user` |
| Least privilege | `--cap-drop ALL`, `--security-opt no-new-privileges` |
| Immutable | `--read-only` (+ `--tmpfs /tmp` if the app needs scratch space) |
| No secrets in images | Chapter 3 |
| Scan | Trivy in CI (K6) |

### ☸️ Kubernetes link
The same settings live in a Pod's `securityContext`: `runAsNonRoot`, `readOnlyRootFilesystem`, `capabilities.drop: ["ALL"]`, `allowPrivilegeEscalation: false`. AKS can enforce them with policies.

### ✅ You've got it if…
You can explain why being in the `docker` group is equivalent to having sudo.

```bash
# Cleanup (the root-owned file needs sudo, which is the point)
sudo rm -rf ~/dx/sec
```

---

## 10. Compose: several containers as one app

### 🔴 Problem: the long-command mess
Running `rides-api` behind an Nginx proxy by hand means: create a network, build the image, start the API with the right name and network, write an Nginx config, start Nginx with a bind mount, a port and the network… in the right order, with exact names. Then do it again on another machine.

### 🟢 Solve: describe it once in a file
```bash
# A folder for this chapter
mkdir -p ~/dx/compose && cd ~/dx/compose

# Nginx config: forward every request to the service named "rides-api"
cat > nginx.conf <<'EOF'
server {
    listen 80;
    location / {
        proxy_pass http://rides-api:3000;
    }
}
EOF

# The whole app in one file: the API (built from your repo) and Nginx in front of it
cat > compose.yaml <<'EOF'
services:
  rides-api:
    build: ../../rideops/services/rides-api
    restart: unless-stopped
  proxy:
    image: nginx:1.27
    ports:
      - "8080:80"
    volumes:
      - ./nginx.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      - rides-api
EOF

# Build and start everything in the background
docker compose up -d --build

# Status of both services
docker compose ps

# Through the proxy: answered by rides-api (note the hostname)
curl -s localhost:8080/health; echo

# Logs of both services, interleaved
docker compose logs
```

### 🔍 Under the hood
```bash
# Compose created a network for this app: DNS by service name (chapter 7) is why "rides-api" resolves
docker network ls | grep compose

# Scale the API to 3 copies
docker compose up -d --scale rides-api=3

# The name "rides-api" now resolves to 3 IPs
docker compose exec proxy getent ahostsv4 rides-api

# Nginx resolved the name when IT started (only 1 IP then); restart it to pick up all 3
docker compose restart proxy

# Call several times: the "hostname" changes = different containers answer (load balancing)
for i in 1 2 3 4 5 6; do curl -s localhost:8080/health; echo; done
```
- Compose = **the same Docker objects** (containers, networks, volumes), declared in YAML instead of typed by hand.
- **Desired state:** run `docker compose up -d` again after changing the file and Compose only changes what differs.
- `depends_on` only controls **start order**, not "is the other service ready". (A `healthcheck` + `condition: service_healthy` fixes that, as you'll do in K0.5.)

### ☸️ Kubernetes link
This is a small preview of Kubernetes: services become **Deployments**, the shared name becomes a **Service**, `--scale` becomes `replicas: 3`, and the load balancing you just saw is what a Service does for you, without restarting anything.

### ✅ You've got it if…
You can explain why the `hostname` in the answers changed only after restarting the proxy.

```bash
# Cleanup: stop and remove the containers and the network Compose created
docker compose down
cd ~/dx && rm -rf ~/dx/compose
```

---

## 11. Debugging: four broken containers

### The method
**Is it running? → What did it say? → What's inside? → What did Docker record?**
```bash
# 1. Running or exited? With which code?
docker ps -a
# 2. What did it print before dying? (2>&1 = stdout AND stderr)
docker logs --tail 30 <name> 2>&1
# 3. Look inside (if it's still running)
docker exec -it <name> sh
# 4. Docker's record: state, exit code, OOMKilled, error message
docker inspect -f '{{json .State}}' <name>
```

| Exit code | Meaning |
|---|---|
| 0 | Clean exit |
| 1 | The app failed |
| 125 | `docker run` itself failed (bad option) |
| 126 / 127 | Command not executable / not found |
| 137 | 128 + 9: SIGKILL, often **OOMKilled** |
| 143 | 128 + 15: SIGTERM not handled |

```bash
# Tip: in a second SSH window, watch Docker's live events while you work
docker events
```

### 🔴 Mystery 1: the container that disappears
```bash
# Start nginx with a custom command
docker run -d --name m1 nginx:1.27 nginx -g 'daemon on;'

# A few seconds later: where is it?
docker ps
```
<details><summary>Hint</summary>Check its status and exit code with <code>docker ps -a</code>. Then think about chapter 2: what happens to a container when PID 1 exits?</details>
<details><summary>Answer</summary><code>daemon on;</code> makes nginx start a background copy and let the original process (PID 1) exit right away. PID 1 exiting = the container ends (exit 0), and the kernel kills the background copy too. That's why the official image uses <code>daemon off;</code>. Rule: the main process must stay in the foreground.</details>

### 🔴 Mystery 2: the typo
```bash
# Run a command
docker run --name m2 alpine:3.20 slep 1000
```
<details><summary>Hint</summary><code>docker ps -a --filter name=m2</code>: look at the exit code and the table above.</details>
<details><summary>Answer</summary>Exit <strong>127</strong>: command not found (<code>slep</code> instead of <code>sleep</code>). In Kubernetes, a typo in <code>command:</code> shows the same way: the container exits immediately and the Pod goes into <code>CrashLoopBackOff</code>.</details>

### 🔴 Mystery 3: the broken config
```bash
# A config file with a mistake in it
mkdir -p ~/dx/m3 && echo 'server { listen 80; location / { return 200 "ok" } }' > ~/dx/m3/default.conf

# Run nginx with it
docker run -d --name m3 -v ~/dx/m3/default.conf:/etc/nginx/conf.d/default.conf:ro nginx:1.27

# Is it running?
docker ps -a --filter name=m3
```
<details><summary>Hint</summary><code>docker logs m3</code>: nginx says exactly what's wrong and on which line.</details>
<details><summary>Answer</summary>A missing <code>;</code> after <code>return 200 "ok"</code>. nginx logs an <code>[emerg]</code> line and exits with code 1. The logs gave the answer directly. Always read them first. (You can check a config without starting the server: <code>docker run --rm -v …:ro nginx:1.27 nginx -t</code>.)</details>

### 🔴 Mystery 4: running, but unreachable
```bash
# Start nginx and publish a port
docker run -d --name m4 -p 8090:8080 nginx:1.27

# Running...
docker ps --filter name=m4

# ...but this fails
curl -s -m 3 localhost:8090 || echo "FAILED"
```
<details><summary>Hint</summary>Which port does nginx listen on <em>inside</em> the container? Compare with the right side of <code>-p</code>. Check with <code>docker exec m4 cat /etc/nginx/conf.d/default.conf | grep listen</code>.</details>
<details><summary>Answer</summary><code>-p 8090:8080</code> forwards to port <strong>8080</strong> in the container, but nginx listens on <strong>80</strong>. Remember <code>-p HOST:CONTAINER</code>: the right side must match the app. Fix: <code>-p 8090:80</code>. In Kubernetes, the same mistake is a Service <code>targetPort</code> that doesn't match the container port.</details>

```bash
# Cleanup
docker rm -f m1 m2 m3 m4
rm -rf ~/dx/m3
```

---

## 12. What you now know

| Docker idea | Chapter | Kubernetes equivalent | RideOps phase |
|---|---|---|---|
| A container is a process (namespaces + cgroups) | 1 | A Pod's containers | K1–K2 |
| PID 1, SIGTERM, exit codes | 2, 11 | Graceful shutdown, `terminationGracePeriodSeconds`, `CrashLoopBackOff` | K2 |
| Layers, image size, secrets in layers | 3 | Image pulls per node, Secrets | K2, K3 |
| Build cache | 4 | Fast CI builds | K6 |
| Production Dockerfile | 5 | What policies and reviewers check | K0.3–K0.4 |
| Volumes | 6 | PersistentVolume / PVC | K3 |
| Networks + DNS by name | 7 | Services + CoreDNS | K2 |
| Memory / CPU limits, OOMKilled | 8 | `resources.requests` / `limits` | K3, K5 |
| Non-root, capabilities, read-only | 9 | `securityContext` | K3 |
| Compose, scaling, load balancing | 10 | Deployments + Services | K0.5, K2 |
| Debugging method | 11 | `kubectl get / logs / describe / exec` | K8 |

**Next in the build:** K0.4 (`dispatch` + `driver-location` in Python), then K0.5 (the whole RideOps app with Compose).

```bash
# Final cleanup: remove the scratch folder and everything unused (asks for confirmation)
rm -rf ~/dx
docker system prune
```
