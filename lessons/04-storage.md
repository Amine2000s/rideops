# Lesson 04 – Storage: where container data lives, and how to keep it

> Explored 2026-12-22, just before K0.5 (Compose with Postgres + Redis). Hands-on version: [lesson 02, chapter 6](02-docker-experimentation.md#6-storage-where-data-survives).

**What you'll be able to explain after this lesson**
- Why a container's data disappears when the container is removed
- What a mount is, and the 3 kinds: named volume, bind mount, tmpfs
- Where each one physically lives on the VM
- Which one each RideOps service needs, and what changes in Kubernetes

---

## 1. The problem: containers forget

In K0.5, Postgres stores every ride. One day you upgrade it: remove the container, start a new one from a newer image. **All rides are gone.** Nothing crashed. The data simply lived in the container, and you removed the container.

## 2. Why: the writable layer

From [lesson 03](03-layers-and-multi-stage.md): an image is a stack of **read-only** layers. When a container starts, Docker adds one thin **writable layer** on top. Every file the container creates or changes lands there.

```
 container pg                                    on the VM's disk
 ┌───────────────────────────────┐
 │ writable layer  (pg's own)    │ ◄── rides table written here ──► /var/lib/docker/... (per container)
 ├───────────────────────────────┤
 │ postgres:16-alpine layers     │ ◄── read-only, shared by every container of this image
 └───────────────────────────────┘

 docker rm pg  ═══►  the writable layer is deleted  ═══►  the rides are deleted
```

- The writable layer **belongs to one container**. Remove the container, and it goes with it.
- A new container from the same image starts with a **new, empty** writable layer.
- So: **the image never contains your data**, and the container is disposable.

> This is on purpose. Containers are meant to be thrown away and replaced (upgrades, crashes, scaling). Data you care about must live **outside** them.

## 3. The fix: a mount

A **mount** attaches storage from **outside** the container at a **path inside** it. Reads and writes to that path go to the outside storage, not the writable layer.

```
 container pg (v1)                         container pg (v2, after the upgrade)
 ┌───────────────────────────┐             ┌───────────────────────────┐
 │ writable layer            │             │ writable layer (new)      │
 │ /var/lib/postgresql/data ─┼──┐       ┌──┼─ /var/lib/postgresql/data │
 ├───────────────────────────┤  │       │  ├───────────────────────────┤
 │ image layers              │  │       │  │ image layers              │
 └───────────────────────────┘  │       │  └───────────────────────────┘
                                ▼       ▼
                         ┌──────────────────────┐
                         │ volume "pgdata"      │  ◄── survives docker rm,
                         │ ride 42 is here      │      attached to the next container
                         └──────────────────────┘
```

```bash
# The same Postgres, with its data folder on a named volume "pgdata"
docker run -d --name pg -e POSTGRES_PASSWORD=lab -v pgdata:/var/lib/postgresql/data postgres:16-alpine
```

`-v NAME:PATH` = "put volume NAME at PATH inside the container". Remove the container, start a new one with the **same** `-v`, and the data is back.

## 4. The three kinds of mount

```
 VM k8s-dev
 ├── /var/lib/docker/volumes/pgdata/_data   ◄── NAMED VOLUME   (Docker manages it)
 ├── /home/server/rideops/config            ◄── BIND MOUNT     (any folder YOU choose)
 └── RAM                                    ◄── TMPFS          (memory only, gone at stop)
          ▲              ▲              ▲
          │              │              │
     ┌────┴──────────────┴──────────────┴────┐
     │ container: /var/lib/postgresql/data   │
     │            /etc/app/config            │
     │            /tmp                       │
     └───────────────────────────────────────┘
```

| | Named volume | Bind mount | tmpfs |
|---|---|---|---|
| **Syntax** | `-v pgdata:/path` | `-v /home/server/x:/path` or `-v "$PWD":/path` | `--tmpfs /path` |
| **Lives in** | `/var/lib/docker/volumes/<name>/_data` | Any folder you choose on the VM | RAM |
| **Managed by** | Docker (`docker volume ls/inspect/rm`) | You (normal files) | Nobody, it vanishes |
| **Survives `docker rm`** | ✅ | ✅ (it's your folder) | ❌ |
| **Starts with** | The image's files at that path (if empty) | Whatever is in your folder (hides the image's files) | Empty |
| **Use for** | Data the **app owns**: databases, uploads | Files **you** edit: source code, config | Temporary or secret scratch files |

> **Rule of thumb (from the Docker docs):** if the application owns the data, use a volume. If you own the files and edit them on the host, use a bind mount. Add `:ro` to make either **read-only** for the container (`-v ./nginx.conf:/etc/nginx/nginx.conf:ro`).

**How Docker tells them apart in `-v`:** a source starting with `/` or `.` is a **path** (bind mount); a plain word is a **volume name**.

## 5. The surprise: anonymous volumes

The Postgres image's own Dockerfile says `VOLUME /var/lib/postgresql/data`. If you **don't** pass `-v` for that path, Docker still creates a volume, with a **random name** like `3f9a1c...`, one per container.

```
 docker run postgres   →  volume 3f9a1c… (anonymous)
 docker rm  pg         →  container gone, volume 3f9a1c… STAYS (orphaned)
 docker run postgres   →  NEW volume 8b27e4… (empty), the old data sits unused in 3f9a1c…
```

So the data wasn't destroyed in the "upgrade", it was **left in a volume nobody can find**, which also fills the disk.

```bash
# See them: long random names
docker volume ls

# Remove volumes no container uses (careful: also deletes data you might want)
docker volume prune
```

> **Rule:** always **name** the volume for any data folder you care about.

## 6. Lifecycle: volumes outlive containers

| Command | Containers | Named volumes | Anonymous volumes |
|---|---|---|---|
| `docker rm pg` | removed | kept | kept (orphaned) |
| `docker rm -v pg` | removed | kept | removed |
| `docker volume rm pgdata` | – | removed (refused if a container uses it) | – |
| `docker compose down` | removed | kept | kept |
| `docker compose down --volumes` | removed | **removed** | removed |

Deleting data always needs an **explicit** command. That's deliberate: losing a database by accident is much worse than leaving a folder behind.

## 7. Permissions: who owns the files?

Inside a mount, files keep **numeric** owners (UIDs). A container running as root (UID 0) writes root-owned files into your bind-mounted folder; then your user `server` (UID 1000) can't edit or delete them without `sudo`. Our images run as **UID 1000**, the same number as `server` on the VM, so files they write in a bind mount belong to you. (More in lesson 02, chapter 9.)

## 8. RideOps: who needs storage?

| Service | Stateful? | Storage in K0.5 (Compose) |
|---|---|---|
| `rides-api`, `dispatch`, `driver-location` | **No**: they keep nothing that must survive | None. Kill them, start new ones, nothing lost |
| **Postgres** (rides) | **Yes**: the source of truth | Named volume `pgdata` |
| **Redis** (queue, driver positions) | Short-lived data, rebuilt quickly | None at first (a volume is optional) |

This split matters: **stateless** services can be copied, moved and scaled freely; **stateful** ones need their storage to follow them.

## 9. ☸️ Kubernetes link

```
 Docker (K0.5)                       Kubernetes (K3)
 named volume pgdata          →      PersistentVolume (the actual disk)
 -v pgdata:/var/lib/...       →      PersistentVolumeClaim (a pod's request: "I need 5 Gi")
 the VM's disk                →      a node's disk (k3s local-path) or a cloud disk (Azure Disk in AKS)
```

A volume on **one node's** local disk ties the Pod to that node: if the node dies, the data is stuck there. That's one big reason RideOps keeps Postgres **on its own VM** (`k8s-db`, K3) and on **Azure Database for PostgreSQL** in K7, instead of inside the cluster.

## Questions I asked

**Can you explain storage to me?** (2026-12-22, instead of running chapter 6) → this whole lesson. The short version: containers are disposable, their writable layer dies with them, so anything worth keeping goes in a mount outside the container, and for databases that means a **named** volume.

**What is a mount, exactly?** It's a Linux idea Docker reuses. Windows gives each disk a letter (`C:\`, `D:\`). Linux has **one tree** from `/`, and each storage is **plugged into a folder** of that tree, the **mount point**. After `mount /dev/sdb1 /data`, writing `/data/x.txt` writes to disk 2, though it looks like a normal folder. `/proc` (K0.2) is a mount too: the kernel's live info, not a disk.

```
 Windows                       Linux
 C:\  (disk 1)                 /                    ◄── disk 1
 D:\  (disk 2)                 ├── data/            ◄── disk 2 MOUNTED here
 E:\  (USB stick)              ├── media/usb/       ◄── USB stick MOUNTED here
                               └── proc/            ◄── kernel info MOUNTED here
```

A container has its own tree (mount namespace). `-v` mounts an outside folder onto one path of it; the program writes there as usual and the kernel sends the writes to the VM's folder:

```
 container's tree                          VM's disk
 /                    ──────────────►  image layers + writable layer (dies with the container)
 └── var/lib/postgresql/data ─────────► /var/lib/docker/volumes/pgdata/_data (survives)
```

```bash
# The VM's mounts, as a tree
findmnt

# A container with a volume: what Docker mounted where
docker run -d --name m1 -v demo:/data alpine:3.20 sleep 300
docker inspect -f '{{json .Mounts}}' m1

# Inside: /data is its own mount, separate from /
docker exec m1 grep -E ' / | /data ' /proc/mounts

# Clean up
docker rm -f m1 && docker volume rm demo
```

**And what is binding?** A special mount: instead of plugging in a **disk**, you plug in an **existing folder**, so the same files appear at a second path. No copy, two doors.

```
 normal mount                          bind mount
 a DEVICE  ──► a folder                a FOLDER ──► another folder
 /dev/sdb1 ──► /data                   /home/server/notes ──► /backup/notes
```

```bash
# Linux, without Docker: bind ~/a onto ~/b
mkdir -p ~/a ~/b && echo "hello" > ~/a/file.txt
sudo mount --bind ~/a ~/b
ls ~/b

# Write through ~/b, read in ~/a: same file
echo "written via b" >> ~/b/file.txt
cat ~/a/file.txt

# Unplug: ~/b empty again, ~/a keeps everything
sudo umount ~/b
ls ~/b ~/a
rm -rf ~/a ~/b
```

In Docker, `-v ~/rideops/config:/data` binds **your** folder onto `/data`. **A named volume is also a bind under the hood**: Docker binds `/var/lib/docker/volumes/pgdata/_data` into the container. The difference is who picks and manages the folder:

| | Bind mount | Named volume |
|---|---|---|
| Which folder? | **You** choose | **Docker** chooses (`/var/lib/docker/volumes/<name>/_data`) |
| Referred to by | Its path | A name |
| At first | Shows your folder, **hiding** the image's files at that path | Filled with the image's files at that path |
| Good for | Code, config you edit | Databases, app data |

Watch out: a bind mount hides what the image had at that path, and files keep their UID (why our images run as UID 1000 = `server`).

**Is it a good idea to containerize databases? In Kubernetes too? Or is a managed Azure database enough?** (2026-12-22)

Development: always containerize. Production: a managed database is the usual, sensible default. Self-hosting in Kubernetes is possible but is a skill and a responsibility of its own.

```
 1. Container (Compose)       2. In Kubernetes               3. Managed (Azure)
 postgres + volume            StatefulSet + PVC + operator   Azure Database for PostgreSQL
 YOU run everything           YOU run it, k8s helps          AZURE runs it, you use it
```

Starting Postgres is the easy 5%. Production is the rest:

| Job | Container / Kubernetes | Managed Azure |
|---|---|---|
| Backups + point-in-time restore | You set it up and test restores | Built in (7–35 days) |
| Failover | You build it | A checkbox (standby in another zone) |
| Upgrades, security patches | You | Azure, in a maintenance window |
| Disk, monitoring | You | Settings, included |
| Cost | Cheaper on paper | More per month |
| Control (versions, extensions) | Full | What Azure allows |

Kubernetes is built for things that can be killed and moved; a database is tied to its disk. **Operators** (Postgres: **CloudNativePG**) automate failover, backups and upgrades in the cluster, but someone must understand them deeply.

| Situation | Choice |
|---|---|
| Laptop, CI, demos | Container |
| Production, small/medium team | **Managed** |
| Many DBs, platform team, on-prem/multi-cloud, large scale | Kubernetes + operator can be worth it |

App Service → AKS migrations usually move the **apps** into the cluster and keep the database **managed outside**. RideOps does the same: K0.5 container (dev) → K3 Postgres on its own VM (outside the cluster) → K7 Azure Database for PostgreSQL. CloudNativePG = optional extra later.

**But if we mount volumes in Kubernetes, deleting and recreating the database won't hurt the data, right?** (2026-12-22)

Right for that case: a **PersistentVolumeClaim** keeps the data when the pod dies; the new pod gets the same volume. But surviving a pod restart is one problem among several:

```
 local disk (k3s local-path)               network disk (Azure Disk in AKS)
 node w1 ── disk with the data             node w1 ──┐
   ✖ node dies                               ✖ dies  │ disk detached...
   → data stuck on w1                      node w2 ◄─┘ ...attached to w2
   → Postgres can't start elsewhere        → works, but minutes, same zone only
```

| Problem | Does a volume (PVC) solve it? |
|---|---|
| Pod deleted or restarted | ✅ Yes |
| Node dies | ⚠️ Network disk: yes, slowly. Local disk: no |
| Bad `DELETE`, corruption | ❌ A volume keeps the damaged data: you need **backups** (tested restores) |
| Downtime during failover | ❌ One disk = one Postgres (two writers corrupt it). HA = replica with its own disk + replication + operator |
| Major version upgrade (16 → 17) | ❌ Data file format changes: needs a migration step |

Volumes make data **survive**: necessary, not enough. Backups, failover and upgrades are the hard part that managed databases or operators handle. K3's break tests (delete the DB pod, stop a node) show it.

## Rules to keep

1. The image never holds your data; the writable layer dies with the container.
2. Data worth keeping goes in a mount, outside the container.
3. App-owned data → named volume. Files you edit → bind mount (`:ro` if only read).
4. Always name the volume; anonymous ones get lost.
5. Deleting a volume is always explicit (`docker volume rm`, `down --volumes`).
