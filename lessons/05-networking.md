# Lesson 05 – Networking: how containers find and reach each other

> Explored 2026-12-22, just before K0.5 (Compose). Hands-on version: [lesson 02, chapter 7](02-docker-experimentation.md#7-networking).

**What you'll be able to explain after this lesson**
- Why `localhost` doesn't reach another container
- How containers get IPs, and how they find each other **by name**
- What `-p 8000:8000` really does, and why Postgres doesn't need it
- What becomes what in Kubernetes

---

## 1. The problem

In K0.5, five containers must talk:

```
 rides-api ──────► Postgres   (store rides)
 rides-api ──────► Redis      (queue a ride)
 dispatch  ──────► Redis      (take the next ride)
 driver-location ► Redis      (store positions)
```

`rides-api` needs an **address** for Postgres. The beginner's first guess is `localhost:5432`, "they're all on the same VM". It fails: **connection refused**.

## 2. Why: every container has its own network

From K0.2: each container has its own **network namespace**. So it gets its **own network card, its own IP, and its own `localhost`**.

```
 VM k8s-dev
 ┌────────────────────────────────────────────────────────────┐
 │  ┌─────────────────┐     ┌─────────────────┐               │
 │  │ rides-api       │     │ postgres        │               │
 │  │ eth0 172.18.0.2 │     │ eth0 172.18.0.3 │               │
 │  │ localhost = ME  │     │ localhost = ME  │               │
 │  └───────┬─────────┘     └───────┬─────────┘               │
 │          │ veth cable            │ veth cable              │
 │  ════════╧═══════════════════════╧════ bridge (virtual switch, br-xxxx)
 │                                                            │
 │  VM's own card: eth0 10.10.0.69                            │
 └────────────────────────────────────────────────────────────┘
```

- **`localhost` inside a container = the container itself.** In `rides-api`, `localhost:5432` asks rides-api's own namespace, where nothing listens on 5432. → refused.
- Docker creates a **bridge**: a virtual network switch inside the Linux kernel. Each container is plugged into it with a **veth pair** (a virtual cable: one end in the container as `eth0`, the other on the bridge).
- Containers on the same bridge can reach each other **by IP**, like PCs on the same office switch.

## 3. IPs change; names don't

The IP `172.18.0.3` is handed out when the container starts. Recreate Postgres and it may get `172.18.0.4`. Hardcoding IPs breaks. We need **names**.

```
 default network "bridge"                   your own network (docker network create, or Compose)
 ┌──────────────────────────────┐          ┌───────────────────────────────────────────┐
 │ rides-api → "postgres"?      │          │ rides-api → "postgres"?                   │
 │  ✖ bad address               │          │   asks DNS at 127.0.0.11                  │
 │  (no name lookup here)       │          │   ← "172.18.0.3"  ✅                      │
 └──────────────────────────────┘          └───────────────────────────────────────────┘
```

- Docker's **default** network (`bridge`, the `docker0` switch) has **no name lookup**. Old behavior, kept for compatibility.
- A **user-defined network** comes with a small **DNS server** inside Docker, at `127.0.0.11` in every container. It knows every container on that network **by name** (and by Compose service name).
- **Docker Compose creates such a network automatically** for each project. That's why in K0.5, `rides-api` will reach Postgres at simply **`postgres:5432`**.

```bash
# A network of your own: containers on it find each other by name
docker network create demo
docker run -d --name web --network demo nginx:1.27
docker run --rm --network demo alpine:3.20 wget -qO- -T 3 http://web | head -4

# The DNS server every container on it uses
docker run --rm --network demo alpine:3.20 cat /etc/resolv.conf

# Clean up
docker rm -f web && docker network rm demo
```

> Containers on **different** networks can't reach each other at all. Networks are also a way to **isolate**.

## 4. Ports: inside vs published

A program **listens** on a port inside its container: Postgres on `5432`, driver-location on `8000`. That's enough for **other containers on the same network**. They connect straight to `postgres:5432`.

`-p` is only for traffic coming from **outside** the Docker network (the VM, your Windows browser, the internet):

```
 your browser / curl on the VM
        │  10.10.0.69:8000  (or localhost:8000 on the VM)
        ▼
 ┌─────────────────────────────────────────────────────────┐
 │ -p 8000:8000  =  a NAT rule in the VM's firewall:       │
 │ "traffic to VM port 8000 → rewrite to 172.18.0.4:8000"  │
 └───────────────────────────┬─────────────────────────────┘
                             ▼
                driver-location container :8000

 rides-api ──── postgres:5432 ────► postgres     no -p needed: same network
```

| | `-p` needed? | Why |
|---|---|---|
| Container → container, same network | **No** | They share the bridge, use name:port |
| Outside → container | **Yes** | NAT rule from a VM port to the container |
| `EXPOSE 8000` in a Dockerfile | Opens **nothing** | Only documentation |

`-p HOST:CONTAINER`: **left = outside** (the VM's port), **right = inside** (the container's port). `-p 8080:80` = VM port 8080 → container port 80.

```bash
# See the NAT rule Docker wrote for a published port
docker run -d --name web3 -p 8080:80 nginx:1.27
sudo iptables -t nat -L DOCKER -n | grep 8080
docker rm -f web3
```

**Security bonus:** not publishing a port = not reachable from outside. Postgres and Redis in K0.5 get **no `-p`**: only the apps on the same network can reach them.

## 5. Network modes

| Mode | What the container gets | Reach it from outside |
|---|---|---|
| `bridge` (default) | Own IP on a private switch, **no names** | `-p` |
| **User-defined bridge** (Compose) | Same + **DNS by name** | `-p` |
| `host` | **No** network namespace: uses the VM's cards directly | Directly on the app's port (no `-p`) |
| `none` | No network at all | – |

## 6. RideOps in K0.5

```
 Windows browser / curl
        │ :3000                         │ :8000
        ▼                               ▼
 ┌───────────── Compose network "rideops_default" (DNS by name) ─────────────┐
 │  rides-api:3000 ──► postgres:5432                                         │
 │        │                                                                  │
 │        └──────────► redis:6379 ◄── dispatch (no port)                     │
 │                          ▲                                                │
 │  driver-location:8000 ───┘                                                │
 └───────────────────────────────────────────────────────────────────────────┘
 published (-p): rides-api 3000, driver-location 8000      NOT published: postgres, redis
```

Each app finds the others through **environment variables** holding names, e.g. `DATABASE_URL=postgres://...@postgres:5432/rides`, `REDIS_URL=redis://redis:6379`.

## 7. ☸️ Kubernetes link

| Docker | Kubernetes (K2–K4) |
|---|---|
| Container IP on a bridge | **Pod IP**, on a network spanning all nodes (Flannel in k3s) |
| Name lookup at `127.0.0.11` | **CoreDNS** |
| Container name `postgres` | **Service** name `postgres`: a stable name + IP in front of changing pods |
| `-p` NAT rule | **NodePort / LoadBalancer** Service, rules written by **kube-proxy** |
| A reverse proxy in front | **Ingress** (Traefik in k3s), K4 |

The big change: in Docker, a name points to **one** container. In Kubernetes, a Service name points to **all** the pods behind it, and spreads traffic between them.

## Rules to keep

1. Every container has its own network, own IP and own `localhost`.
2. Containers reach each other by **name** on a user-defined network (Compose makes one).
3. Container ↔ container needs no `-p`; `-p` is only for outside traffic.
4. `-p HOST:CONTAINER`: left outside, right inside.
5. Don't publish what only other containers use (databases).

## Questions I asked

**What does `docker compose exec driver-location getent hosts postgres redis rides-api` mean?** (2026-12-22, K0.5a)

```
 docker compose exec  driver-location   getent hosts   postgres redis rides-api
   run a command        in which          the command      what to look up
   in a running         service's         to run           (3 names)
   container            container
```

- `docker compose exec <service>` = `docker exec`, but with the **service name** from `compose.yaml` instead of `rideops-driver-location-1`.
- `getent` = **get entries** from one of Linux's name databases: `hosts` (name → IP), `passwd` (users), `group`.
- `getent hosts a b c` prints one `IP  name` line per name found. Result in K0.5a: `172.18.0.2 postgres`, `172.18.0.3 redis`, `172.18.0.5 rides-api`.

```
 getent hosts postgres
   1. /etc/hosts in the container            → not there
   2. DNS server from /etc/resolv.conf       → 127.0.0.11 (Docker's DNS)
   Docker's DNS: service "postgres" on this network → 172.18.0.2
```

Why `getent`: `python:slim` has no `ping` or `nslookup`, but `getent` is part of glibc, always present, and uses **the same lookup path as the apps**. If `getent` finds the name, Python's connection will too.

```bash
# Which DNS server the container asks
docker compose exec driver-location cat /etc/resolv.conf

# Unknown name: no output, exit code 2 ("not found")
docker compose exec driver-location getent hosts nosuchservice; echo "exit code: $?"
```
