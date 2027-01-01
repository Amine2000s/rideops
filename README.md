# RideOps — Kubernetes Platform, from Bare Metal to Azure

A Kubernetes platform built and operated end-to-end: **containers → cluster → CI/CD → monitoring → GitOps → infrastructure as code → Azure (AKS)**. A small ride-hailing backend (~470 lines across 3 services) provides the workload. The app is intentionally simple — the infrastructure around it is the point.

> **Active project.** Containers production-ready (K0 ✅). Local k3s cluster running (K1 ~80%). Building toward full AKS deployment with the complete ecosystem.

---

## Target architecture

What this platform looks like when complete — the full Kubernetes ecosystem on Azure:

```mermaid
graph LR
    subgraph github["GitHub"]
        repo["Repository"]
        gha["GitHub Actions<br/>build · test · push"]
    end

    repo -->|push| gha
    gha -->|image| acr
    repo -->|manifests| argo

    argo["Argo CD<br/>GitOps"]
    argo -->|deploy| aks

    subgraph azure["Azure — provisioned by Terraform"]
        acr["ACR<br/>Container Registry"]
        acr --> aks

        subgraph aks["AKS Cluster"]
            ingress["Ingress Controller<br/>TLS termination"]
            ingress --> api["rides-api<br/>Node 22"]
            ingress --> loc["driver-location<br/>FastAPI"]
            dispatch["dispatch<br/>worker"]
            monitoring["VictoriaMetrics · Grafana<br/>VictoriaLogs"]
            scaling["HPA / KEDA<br/>autoscaling"]
        end

        pg["PostgreSQL<br/>Flexible Server"]
        redis["Managed Redis"]
        kv["Key Vault"]
    end

    api --> pg
    api --> redis
    loc --> redis
    dispatch --> redis
    dispatch --> pg

    style github fill:#f0f0f0,stroke:#333,color:#000
    style azure fill:#dbeafe,stroke:#2563eb,color:#000
    style aks fill:#eff6ff,stroke:#3b82f6,color:#000
```

> Built first on a **3-node k3s cluster on Hyper-V** to learn the fundamentals — control plane, worker nodes, networking, scheduling — before moving to a managed service. I know what AKS abstracts away because I set it up by hand first.

---

## The workload

The app exists to give the cluster real traffic to handle. Each service is small (~150 lines), production-packaged, and disposable — the platform around it is what matters.

| Service | Language | Role | Image |
|---|---|---|---|
| `rides-api` | TypeScript / Node 22 | REST API — riders request and track rides | ~50 MB, multi-stage, non-root |
| `dispatch` | Python 3.12 | Background worker — matches rides to nearest driver within 10 km | ~50 MB, multi-stage, non-root |
| `driver-location` | Python 3.12 / FastAPI | GPS endpoint — drivers report their position | ~50 MB, multi-stage, non-root |
| PostgreSQL 16 | — | Persistent storage (rides) | Managed in Azure |
| Redis 7.4 | — | Ride queue (BRPOP) + driver positions (GEO set) — stateless on purpose | Managed in Azure |

```mermaid
graph LR
    driver((Driver)) -->|GPS ping| loc["driver-location"]
    rider((Rider)) -->|request ride| api["rides-api"]

    loc -->|GEOADD| redis_geo["Redis<br/>GEO set"]
    api -->|INSERT ride| pg["Postgres"]
    api -->|LPUSH| redis_q["Redis<br/>queue"]

    redis_q -->|BRPOP| dispatch["dispatch"]
    redis_geo -->|nearest driver| dispatch
    dispatch -->|UPDATE ride| pg

    style pg fill:#d1fae5,stroke:#059669,color:#000
    style redis_geo fill:#fef3c7,stroke:#d97706,color:#000
    style redis_q fill:#fef3c7,stroke:#d97706,color:#000
```

Full flow with diagrams: [lesson 06 — RideOps flow](lessons/06-rideops-flow.md)

---

## Current progress

### What's built and working today

**K0 — Containers ✅**
- 3 production Docker images: multi-stage builds, non-root (uid 1000), ~50 MB each, clean SIGTERM shutdown
- Docker Compose orchestration: full ride-matching flow working end-to-end in 10 ms
- Exact version pinning, Docker Hub mirror configured

**K1 — Local cluster 🟡 ~80%**
- 3-node k3s cluster on Hyper-V: `k8s-cp` (control plane) + `k8s-w1`, `k8s-w2` (workers)
- kubectl configured from workstation, nodes healthy
- Remaining: break-it tests (K1.5)

### Roadmap

| Phase | What gets built | Status |
|---|---|---|
| **K0 — Containers** | 3 production Docker images, Compose orchestration, full ride flow | ✅ Done |
| **K1 — Cluster** | 3-node k3s cluster on Hyper-V, kubectl from workstation | 🟡 ~80% |
| K2 — First deploy | Pods, Services, Deployments — the app running on the cluster | ⬜ |
| K3 — App + data | Postgres outside cluster (VM), Secrets, ConfigMaps, ExternalName Service | ⬜ |
| K4 — Ingress + TLS | Ingress controller, TLS termination, domain routing | ⬜ |
| K5 — Monitoring | VictoriaMetrics + Grafana + VictoriaLogs, HPA, KEDA autoscaling | ⬜ |
| K6 — CI/CD + GitOps | GitHub Actions pipelines, Argo CD, automated deployments | ⬜ |
| K7 — Terraform → AKS | Infrastructure as code, full Azure deployment (AKS, ACR, managed DB + Redis) | ⬜ |
| K8 — Game day | Chaos engineering, incident response, postmortem write-up | ⬜ |

Build logs with every command and decision: [phase-K0-containers.md](phase-K0-containers.md), [phase-K1-cluster.md](phase-K1-cluster.md)

---

## What this project demonstrates

| Skill | How it's shown |
|---|---|
| **Container engineering** | Multi-stage builds, non-root, signal handling, ~50 MB images, Compose orchestration |
| **Kubernetes** | Built a cluster by hand (k3s on 3 VMs), then moved to managed AKS |
| **Infrastructure as Code** | Terraform provisions AKS, networking, and all Azure resources (planned) |
| **CI/CD** | GitHub Actions: build, test, push to ACR, deploy (planned) |
| **GitOps** | Argo CD for declarative, git-driven deployments (planned) |
| **Monitoring & observability** | VictoriaMetrics + Grafana (metrics), VictoriaLogs (logs) (planned) |
| **Cloud (Azure)** | AKS, ACR, PostgreSQL Flexible Server, Managed Redis, Key Vault (planned) |
| **Application design** | Built 3 microservices from scratch — understands what's inside the containers |
| **Decision-making** | [57-row decisions table](rideops-project.md) — every choice documented with its rationale |

---

## Two environments

| | k3s on Hyper-V (local) | AKS on Azure (cloud) |
|---|---|---|
| **Purpose** | Learn the fundamentals hands-on | Production-grade deployment |
| **Control plane** | Self-managed (k3s) | Managed by Azure |
| **Nodes** | 3 VMs on a laptop | Autoscaling node pool |
| **Database** | Postgres on a separate VM | Azure PostgreSQL Flexible Server |
| **Registry** | Local images | Azure Container Registry |
| **Deployment** | Manual kubectl | Argo CD (GitOps) |
| **Provisioning** | PowerShell scripts | Terraform |
| **Why both** | *I know what AKS abstracts away because I built the cluster myself first* |

---

## Design decisions

Every choice is documented with its rationale in [rideops-project.md](rideops-project.md) (57 decisions). Highlights:

- **k3s over kubeadm** — same certified K8s API, half the RAM on a 16 GB laptop
- **Azure first, GCP documented** — current work involves App Service → AKS migration; GCP column stays for comparison
- **Local first, cloud last** — K0–K6 on the laptop, Azure only from K7 (sandbox credit strategy)
- **Database outside the cluster** — "app on K8s, data in managed DB" is the real-world migration target
- **Redis as a stateless queue** — positions re-sent in seconds; only rides (Postgres) need persistence
- **Known weak spots kept on purpose** — race conditions and crash scenarios become game day material (K8)

---

## Repository structure

```
services/
  rides-api/             TypeScript REST API + production Dockerfile
  dispatch/              Python background worker + production Dockerfile
  driver-location/       Python FastAPI service + production Dockerfile
lessons/                 9 lessons (containers, storage, networking, K8s fundamentals, ...)
architecture/            7-diagram architecture PDF
compose.yaml             Docker Compose for local development
phase-K*.md              Build logs — every step documented
rideops-project.md       Full project plan + 57 decisions with rationale
```

---

## Tech stack

| Layer | Technology |
|---|---|
| **Languages** | TypeScript (Node 22), Python 3.12 (FastAPI) |
| **Data** | PostgreSQL 16, Redis 7.4 |
| **Containers** | Docker (multi-stage builds), Docker Compose |
| **Orchestration** | k3s (local) → AKS (production) |
| **IaC** | Terraform |
| **CI/CD** | GitHub Actions + Argo CD |
| **Monitoring** | Grafana + VictoriaMetrics + VictoriaLogs |
| **Cloud** | Azure (AKS, ACR, Flexible Server, Managed Redis, Key Vault) |

---

## Related project

**[linux-infrastructure-lab](https://github.com/Amine2000s/linux-infrastructure-lab)** — the infrastructure foundation: a 9-VM enterprise Linux lab on Hyper-V covering networking, load balancing, identity management, monitoring, backups, and automation. Together, these two projects cover the full stack from bare metal to cloud.
