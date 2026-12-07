# RideOps – CloudOps portfolio project (GCP)

**Why this exists:** a single project that proves every requirement of a CloudOps Engineer job post (Yassir, Mobility team, GCP). Decided 2026-11-29.
**The idea:** build a small ride-hailing backend (3–4 microservices), then act as the platform team that operates it for pretend squads: Terraform modules, self-service onboarding, monitoring, game days, postmortems, cost cuts. Every JD line becomes a visible artifact in a repo.

Builds **on top of** the Linux Hero lab (`lab/roadmap.md` in the separate linux-learn repo), not instead of it.

> **Hands-on build (decided 2026-12-01):** step-by-step in [program.html](program.html). Same RideOps app; cloud phases are built on **Azure first** (AKS, ACR, PostgreSQL Flexible Server, Managed Redis), with the **GCP twin of every piece shown next to it**. This file stays the full GCP plan. K0–K6 = Phase A (+ D, E) in detail, K7 = Phase B, K8 = Phase F.

---

## The application (kept small on purpose)

| Service | Language | Role | Why it's there |
|---|---|---|---|
| `rides-api` | TypeScript (Node) | Riders request rides, REST API | TypeScript; the main HTTP service |
| `dispatch` | Python | Matches riders to the nearest driver | Python; a background worker |
| `driver-location` | Python or TS | Takes in fake GPS pings from a load generator | Heavy traffic → autoscaling, Pub/Sub |
| Data | Cloud SQL (Postgres) + Memorystore (Redis, geo queries) | Rides, live driver positions | Managed services, private networking, backups |

You don't need to be a strong developer here: each service can stay around 200 lines. The infrastructure around them is what you're showing off.

---

## Phases

### Phase A – Local first (Hyper-V, costs nothing)
- Containerize the 3 services: multi-stage Dockerfiles, non-root user, small images
- Run them on **k3s across 3 Hyper-V VMs**: real nodes, real networking problems
- **JD:** Docker, Kubernetes, Linux administration

### Phase B – GCP foundation with Terraform
- Terraform with remote state in a GCS bucket; your own reusable modules: `network`, `gke`, `cloudsql`, `squad-project`
- Custom VPC, private subnets, Cloud NAT, private GKE cluster, Cloud SQL on a private IP, admin access only via **IAP** (no public SSH)
- `dev` and `prod` environments from the same modules
- **JD:** scalable, secure infra on GCP; IaC; networking

### Phase C – Squad self-service (TypeScript IaC)
- A **Pulumi (TypeScript)** program to onboard a squad: namespace, service account with Workload Identity, Artifact Registry repo, budget alert, Grafana folder
- **Why Pulumi, not CDK for Terraform:** HashiCorp deprecated CDKTF in 2025; Pulumi TS is the maintained option. Write this up as an ADR (that's the "communicate trade-offs" skill)
- **JD:** CDKTF/Pulumi, TypeScript, supporting multiple squads

### Phase D – Automated delivery
- GitHub Actions: lint → test → build → push to Artifact Registry, authenticated with **Workload Identity Federation** (no stored keys)
- **Argo CD (GitOps)** deploys to GKE; canary or blue-green rollout; one-command rollback
- Terraform `plan` on every pull request, `apply` only after approval
- **JD:** automating provisioning, deployment, scaling with minimal downtime

### Phase E – Monitoring and reliability
- Prometheus metrics (GCP Managed Prometheus or kube-prometheus-stack), Grafana dashboards, Cloud Logging, OpenTelemetry traces across `rides-api` → `dispatch`
- **SLOs**, e.g. "99.5% of ride requests under 300 ms", with error-budget alerts
- HPA, plus KEDA scaling `dispatch` on Pub/Sub backlog; pod disruption budgets, probes, resource requests
- **k6 load tests** simulating rush hour
- **JD:** monitoring, reliability practices, scaling

### Phase F – Break & fix game days (most valuable for interviews)
- Break on purpose: Cloud SQL failover, node pool drain, DNS misconfiguration, a NetworkPolicy blocking `dispatch`, memory leak (OOMKilled), certificate expiry, quota limit
- One **postmortem** each: timeline, root cause, fix, prevention
- Small **Bash/Python troubleshooting scripts** (e.g. `diagnose-pod.sh`, a Python error-log summarizer)
- **JD:** production troubleshooting, problem solving, Bash/Python

### Phase G – Cost (FinOps)
- Billing export to BigQuery + a Python script sending a weekly **cost-per-squad** report (based on resource labels)
- Spot node pools for workers, `dev` scaled to zero at night (Cloud Scheduler), rightsizing from real usage; document the savings in money
- **JD:** cost reduction, continuous improvement

### Phase H – Hybrid and multi-cloud ("AWS/Azure is a plus")
- **HA VPN from GCP to a strongSwan VM in the Hyper-V lab**: lab and GCP route to each other (BGP, routes, firewalls)
- Bonus: the same app on **Azure AKS** with Terraform; overlaps with the App Service → AKS work at the current job
- **JD:** networking, multi-cloud

### Phase I – Standards and advice ("advisory mindset")
- An `infra-standards/` folder: naming conventions, labeling policy, "how to ask the platform team for X", runbooks
- **ADRs** comparing options for an imagined squad: GKE Autopilot vs Standard, Cloud SQL vs self-hosted Postgres, Pulumi vs Terraform, Pub/Sub vs Redis Streams
- **JD:** documentation and standards, advising squads

---

## Coverage check

| JD requirement | Phase |
|---|---|
| Linux admin | Linux Hero lab + A, H |
| Bash / Python / TypeScript | F, G / dispatch, G / rides-api, C |
| GCP (+ AWS/Azure) | B–G (+ H) |
| Docker / Kubernetes | A, B, D, E |
| Terraform / CDKTF / Pulumi | B / C (and why not CDKTF) |
| Networking | B, H |
| Monitoring & reliability | E, F |
| Automation (provision/deploy/scale) | B, C, D, E |
| Cost reduction | G |
| Working with squads, docs, trade-offs | C, I |

---

## Cost and order

- **Money:** new GCP accounts get **$300 / 90 days** of free credit; GKE waives the management fee for one zonal or Autopilot cluster. Spot nodes + `terraform destroy` at the end of every session should keep the whole project inside the credit. **Budget alert on day 1.**
- **Order (fits the fast-track already chosen, see roadmap):** finish Nginx (Phase 1) → DNS basics → Docker → **RideOps Phase A** is the Kubernetes project on the same Hyper-V VMs. Move to GCP (Phase B+) only when ready: don't start the 90-day credit clock early. Linux Hero Phases 2–8 resume alongside.
- **Interview deliverables:** one public repo with an architecture diagram, ADRs, 2–3 postmortems, a cost report, and a 5-minute demo video (kill a node, the app keeps serving).

## Status

| Phase | Name | Status |
|---|---|---|
| A | Local k3s on Hyper-V | ⬜ |
| B | GCP foundation (Terraform) | ⬜ |
| C | Squad self-service (Pulumi TS) | ⬜ |
| D | CI/CD + GitOps | ⬜ |
| E | Monitoring & reliability | ⬜ |
| F | Game days & postmortems | ⬜ |
| G | Cost / FinOps | ⬜ |
| H | Hybrid VPN + Azure | ⬜ |
| I | Standards & ADRs | ⬜ |
