# RideOps – CloudOps portfolio project (Azure first, GCP twin)

**Why this exists:** one project that proves every requirement of a CloudOps Engineer job post (Yassir, Mobility team). Decided 2026-11-29.
**The idea:** build a small ride-hailing backend (3 services + Postgres + Redis), then act as the platform team that runs it: Kubernetes, Terraform, CI/CD, monitoring, game days, postmortems. Every job requirement becomes something visible in this repo.

**Where things are**
- Step-by-step build plan (K0–K8): [program.html](program.html)
- Build logs: [phase-K0-containers.md](phase-K0-containers.md) ✅, [phase-K1-cluster.md](phase-K1-cluster.md) (current)
- Lessons: [lessons/](lessons/)
- This file: the big picture and **every decision taken, with its reason**

---

## Scope: the finish line (decided 2026-12-12)

```
 FINISH LINE = K0 … K7 + one game day with a postmortem, built on AZURE
 ─────────────────────────────────────────────────────────────────────────
 K0 containers ✅ → K1 cluster → K2 first deploy → K3 app + data → K4 ingress + TLS
 → K5 monitoring + scaling → K6 GitHub Actions + Argo CD → K7 Terraform → AKS
 → one game day (K8) + postmortem

 BONUS (optional, only after the finish line): more game days, phases C, G, H, I,
 building the GCP version. Skipping them all is fine.
```

---

## Decisions (with the reason)

| Date | Decision | Why |
|---|---|---|
| 2026-11-29 | **RideOps** = the portfolio project, phases A–I | One project that covers every line of the target job post |
| 2026-11-29 | **Learn by building**: no video course; KodeKloud only as a reference | Hands-on sticks; ends with something real to show |
| 2026-11-29 | **Separate k8s lab** on the same Hyper-V LabSwitch: `k8s-dev` .69, `k8s-cp` .60, `k8s-w1` .61, `k8s-w2` .62, `k8s-db` .65 | Real nodes, real networking problems, costs nothing |
| 2026-11-29 | **k3s**, not full kubeadm Kubernetes | Same Kubernetes API, light enough for a 16 GB laptop; the cloud (AKS) handles the control plane later anyway |
| 2026-11-29 | **Monitoring = VictoriaMetrics + VictoriaLogs + Grafana** | User's choice: Prometheus-compatible, lighter on RAM |
| 2026-11-29 | **Pulumi (TypeScript)** for squad self-service, not CDK for Terraform | HashiCorp deprecated CDKTF in 2025 |
| 2026-12-01 | **RideOps is the k8s-lab app** (replaces the URL-shortener idea) | One app for the lab and the portfolio |
| 2026-12-01 | **Azure is the main cloud** (AKS, ACR, PostgreSQL Flexible Server, Managed Redis); **GCP twin shown next to every piece** | Current job moves App Service → AKS; GCP stays visible for GCP interviews |
| 2026-12-01 | **Local first, Azure last**: K0–K6 on the laptop, Azure only from K7 | Azure free credit is $200 for 30 days only: open the account when K7 starts |
| 2026-12-07 | **Two separate GitHub repos**: `linux-learn` (Linux) and `rideops` (this) | Keep the Linux notes and the Kubernetes project apart |
| 2026-12-12 | **Finish line = K0–K7 + one game day**, built on **Azure only** (AZ-104 already done); GCP column for explaining, not building | Avoid overload: one finished project beats many half-done ones |
| 2026-12-12 | **Linux Hero lab paused** while RideOps runs | One active track at a time (16 GB RAM, and focus) |
| 2026-12-16 | **Lessons written the Docker-docs way** (problem → why → fix → same check again → rule), always with a diagram, saved automatically | That style made layers and multi-stage click |
| 2026-12-22 | **Production Dockerfiles directly** for the Python services (skipped the naive step) | The naive `python:3.12.8` image (~1 GB) was itself the lesson |
| 2026-12-22 | **Postgres: container in dev, own VM in the lab (K3), managed in Azure (K7)** | Managed databases handle backups, failover, upgrades; a volume alone doesn't ([lesson 04](lessons/04-storage.md)) |
| 2026-12-22 | **Redis keeps no data on purpose** (no named volume) | Positions are re-sent within seconds; only rides (Postgres) must survive |
| 2026-12-22 | **Redis list as the ride queue** (LPUSH / BRPOP) and **Redis GEO set** for the nearest driver | Simple, instant hand-over (10 ms measured); KEDA can scale dispatch on the queue length in K5 |
| 2026-12-22 | **Known weak spots kept on purpose** (a ride can be lost if dispatch crashes mid-way; two dispatchers could pick the same driver) | Material for game days ([lesson 06](lessons/06-rideops-flow.md)) |
| 2026-12-22 | **Exact versions pinned** (base images, npm lock file, pip packages); **Docker Hub mirror** (`mirror.gcr.io`) if Docker Hub is slow | Repeatable builds; Docker Hub was at ~25 KB/s while the VM had 34 MB/s |
| 2026-12-22 | **Azure = Pluralsight Azure cloud sandbox**, not a free account | Free, no $200 / 30-day clock. Limits: one given resource group (no new ones), AKS max 3 clusters × 3 nodes, AKS's node resource group not visible, sandbox is temporary and wiped → everything must be scripted / Terraform. Check Flexible Server + Managed Redis are allowed before K7 |
| 2026-12-22 | **Focus: Azure App Service → Kubernetes migration**: every phase is mapped to the App Service feature it replaces ([lesson 07](lessons/07-app-service-to-kubernetes.md)); optional K7 extra: rides-api on App Service first, then migrate it to AKS | A very common real-world Azure project; identity pieces (Workload Identity, Key Vault CSI) must be learned outside the sandbox |
| 2026-12-22 | **K1–K6 on the laptop** (k3s on 3 VMs); **K7 + the game day in the Pluralsight sandbox**; a 30-min AKS comparison at the end of K1 | Only k3s shows the control plane; K2–K6 build on each other for weeks, but the sandbox is wiped every 4 h; a wiped-every-session sandbox is ideal for Terraform (K7). Confirmed after reading the sandbox limits |
| 2026-12-25 | **No databases inside Kubernetes for now**: Postgres stays **outside the cluster** (VM `k8s-db` in the lab, Flexible Server on Azure); pods reach it through a Service without selector (or ExternalName) + a Secret. Redis stays in the cluster as a stateless queue/cache (no volume) | Databases are the hardest part of Kubernetes, and "app on AKS, data in a managed DB" is the usual migration target. StatefulSets/PVCs: read about them (lesson 08), not built; bonus only |
| 2026-12-25 | **k3s confirmed** (not kubeadm, not kind/minikube) | Same certified Kubernetes API and YAML; about half the RAM of kubeadm on a 16 GB laptop; reaches K2 fast. One kubeadm build = optional bonus for the CKA ([lesson 08 Q&A](lessons/08-kubernetes-fundamentals.md)) |

---

## The application (as built in K0)

| Service | Language | Role | Talks to | Port |
|---|---|---|---|---|
| `rides-api` | TypeScript (Node 22) | Riders request and check rides | Postgres (store rides), Redis (queue) | 3000 |
| `dispatch` | Python 3.12 | Background worker: nearest free driver within 10 km | Redis (queue + positions), Postgres (update) | none |
| `driver-location` | Python 3.12 (FastAPI) | Drivers' GPS pings | Redis (GEO set) | 8000 |
| Postgres 16 | – | Rides: the permanent record | – | 5432, not published |
| Redis 7.4 | – | Ride queue, driver positions | – | 6379, not published |

```
 driver ──► driver-location ──► Redis drivers:geo ◄── dispatch ──► Postgres (assigned)
 rider  ──► rides-api ──► Postgres (requested) + Redis rides:queue ──► dispatch
```
Full flow: [lesson 06](lessons/06-rideops-flow.md). Images: multi-stage, non-root (uid 1000), ~50 MB each, clean SIGTERM shutdown.

Each service stays small (~200 lines). The infrastructure around them is what's being shown.

---

## Phases: Azure build, GCP twin

K phases = the hands-on steps in [program.html](program.html). Letter phases = the original portfolio plan.

| K | Letter | What | Lab (laptop) | Azure (main, built) | GCP twin (explained) |
|---|---|---|---|---|---|
| K0 | A | Containers | Docker, Compose on `k8s-dev` | – | – |
| K1 | A | Cluster | k3s on 3 Hyper-V VMs | AKS (K7) | GKE |
| K2 | A | First deploy | Deployment, Service | same | same |
| K3 | A | App + data | Postgres on VM `k8s-db`, Redis in cluster, ConfigMap/Secret, probes | PostgreSQL Flexible Server, Managed Redis, Key Vault | Cloud SQL, Memorystore, Secret Manager |
| K4 | A | Ingress + TLS | Traefik (k3s), cert-manager | Application Gateway / ingress controller | GKE Ingress / Gateway |
| K5 | E | Monitoring + scaling | VictoriaMetrics, VictoriaLogs, Grafana, HPA, KEDA, k6, one SLO | Managed Prometheus + Grafana, Container Insights | Managed Prometheus, Cloud Logging |
| K6 | D | git push = deploy | GitHub Actions → GHCR, Argo CD | GitHub Actions (OIDC) → ACR | → Artifact Registry (Workload Identity Federation) |
| K7 | B | Foundation with Terraform | – | Terraform in the **Pluralsight sandbox** (given resource group, Germany West Central): VNet, NAT, AKS (≤3 nodes), ACR (+ imagePullSecret), Flexible Server B1ms; Redis + monitoring in the cluster (sandbox limits below) | VPC, Cloud NAT, private GKE, Cloud SQL, state in GCS |
| K8 | F | Game day + postmortem | Break things on purpose, write it up | same on AKS | same |

**Bonus phases (after the finish line, optional):**

| Letter | What | Azure | GCP twin |
|---|---|---|---|
| C | Squad self-service | Pulumi TS: namespace, managed identity + Workload ID, ACR access, budget alert | Pulumi TS: namespace, service account + Workload Identity, Artifact Registry, budget |
| G | Cost / FinOps | Cost Management export + weekly cost-per-squad script, spot node pools, scale dev to zero | Billing export to BigQuery, spot node pools |
| H | Hybrid networking | VPN Gateway ↔ strongSwan VM in the lab | HA VPN ↔ strongSwan |
| I | Standards & ADRs | ADRs: AKS vs App Service, Flexible Server vs Postgres in the cluster | ADRs: Autopilot vs Standard, Cloud SQL vs self-hosted |

---

## Job post coverage

| Requirement | Where |
|---|---|
| Linux admin | Linux Hero lab (paused) + K0–K1 (namespaces, cgroups, VMs) |
| Bash / Python / TypeScript | dispatch, driver-location / rides-api / troubleshooting scripts (K8) |
| Cloud (GCP; AWS/Azure a plus) | Azure built in K7; GCP twin of every piece explained |
| Docker / Kubernetes | K0 ✅, K1–K5 |
| Terraform / CDKTF / Pulumi | K7 / bonus C (and why not CDKTF) |
| Networking | K0 networking ✅, K4, K7 (VNet, NAT, private endpoints) |
| Monitoring & reliability | K5, K8 |
| Automation (provision, deploy, scale) | K5 (HPA, KEDA), K6, K7 |
| Cost reduction | `destroy` every session; bonus G |
| Docs, standards, trade-offs | lessons/, decision table above, bonus I |

---

## Cost

- **K0–K6: free**, everything on the laptop.
- **Azure: Pluralsight cloud sandbox** (decided 2026-12-22): free for you, but temporary and wiped, one given resource group, AKS max 3 nodes. Rebuild with scripts / Terraform every session. ([Pluralsight Azure sandbox limits](https://help.pluralsight.com/help/azure-sandbox))
- Fallback if a needed service isn't allowed in the sandbox: Azure free account ($200 for 30 days), budget alert on day 1, `terraform destroy` after every session.

### Pluralsight Azure sandbox: confirmed limits (page pasted by me, 2026-12-22)

```
 ❌ Azure Cache for Redis       NOT supported   → Redis runs IN the cluster (as in the lab)
 ❌ Role assignments            blocked         → no --attach-acr (AcrPull role)
 ❌ Managed identities, Entra   NOT supported   → no Workload Identity, no GitHub OIDC login
```

| RideOps needs | Sandbox | K7 plan |
|---|---|---|
| AKS | ✅ max 3 clusters × 3 nodes; node resource group hidden | 2–3 nodes `Standard_B2s` (2 vCPU/4 GB) or `D2s_v5`; VMs: max 10 instances, **10 vCPU total**, ≤14 GB per VM |
| Postgres | ✅ Flexible Server, SKUs `B1ms`, `B2ms`, `B2s`, `D2ds_v5/v4`, `D2s_v3`, `D2ads_v5` | `Standard_B1ms` |
| Redis | ❌ Azure Cache for Redis not supported | Redis in the cluster |
| Registry | ✅ ACR, max 2 registries, 3 tasks | ACR + **admin user → imagePullSecret**, or GHCR |
| Pull permission / identities | ❌ no role assignments, no managed identities, no Entra ID | Kubernetes Secret for the DB password; Key Vault exists but pods can't authenticate to it |
| CI/CD to Azure | ❌ no Entra → no GitHub OIDC | **Argo CD pulls from Git** inside the cluster: no external login needed |
| Network | ✅ VNet, NAT, App Gateway, Load Balancer, Private Link, DNS, Firewall (basic), VPN Gateway (Basic/VpnGw1AZ/VpnGw2AZ) | ✅ |
| ⚠️ PaaS-managed VNets | "Virtual networks managed by PaaS services: Not supported" | Postgres VNet integration may fail → Private Link or public endpoint + firewall rules (test in K7) |
| Monitoring | Log Analytics max **1 GiB** ingestion; Managed Grafana not listed | VictoriaMetrics + Grafana **in the cluster** (same Helm as K5) |
| Terraform | Can't create service principals | Auth with `az login` (sandbox user); **local state** (everything is wiped anyway); use the given resource group |
| Region | No West/North Europe | **Germany West Central** (or Germany North) |
| Cost data | ❌ Cost Management not supported | Bonus G (FinOps) can't use the sandbox |
| Load tests | "Sustained CPU utilization is monitored" | Keep k6 runs short |
| Session | 4 h (+4 h on Business plans), then wiped; one sandbox at a time | Rebuild with Terraform every session; one game day = one session |

**Interview angle:** these limits look like a locked-down enterprise subscription (no role assignments, no managed identity). Designing around them (imagePullSecret, pull-based GitOps) is good ADR material.

Source: Pluralsight help article "Azure cloud sandbox" (text pasted 2026-12-22), [link](https://help.pluralsight.com/help/azure-sandbox).
- GCP ($300 / 90 days) only if you choose to build the bonus GCP version.

**Interview deliverables:** this repo with the architecture diagram, the decision table, at least one postmortem, and a short demo (kill a node, the app keeps serving).

---

## Status

| K | Phase | Status |
|---|---|---|
| K0 | Containers | ✅ 2026-12-22: 3 production images, 5 containers with Compose, one ride matched in 10 ms |
| K1 | k3s cluster | 🟡 started 2026-12-22 ([log](phase-K1-cluster.md)) |
| K2 | First deploy | ⬜ |
| K3 | App + data | ⬜ |
| K4 | Ingress + TLS | ⬜ |
| K5 | Monitoring + scaling | ⬜ |
| K6 | GitHub Actions + Argo CD | ⬜ |
| K7 | Terraform → AKS | ⬜ |
| K8 | Game day + postmortem | ⬜ |
| C, G, H, I, GCP build | Bonus | 💤 optional |
