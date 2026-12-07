# Phase K0 – Containers

**Goal:** all of RideOps runs in containers on one VM (`k8s-dev`).
**Status:** 🟡 In progress
Program: [program.html](program.html) · Lesson: [00 – Kubernetes big picture](lessons/00-kubernetes-big-picture.html)

## Checklist
- [x] K0.1 – VM `k8s-dev` (10.10.0.69, 2 CPU, up to 2 GB) + Docker from Docker's apt repo, `hello-world` OK (2026-12-01)
- [x] K0.2 – Nginx in a container; find it as a Linux process; namespaces; kill it from the host (2026-12-05)
- [ ] K0.3 – Dockerfile for `rides-api` (multi-stage, non-root, small)
- [ ] K0.4 – `dispatch` + `driver-location` images
- [ ] K0.5 – Everything + Postgres + Redis with Docker Compose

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
