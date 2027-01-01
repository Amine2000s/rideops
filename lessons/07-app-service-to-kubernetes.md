# Lesson 07 – From Azure App Service to Kubernetes (AKS)

> Why this lesson exists (2026-12-22): migrating from **Azure App Service to Kubernetes (AKS)** is a very common Azure project. RideOps is the practice ground: each phase below shows the Kubernetes piece that replaces an App Service feature.

## 1. The big shift

```
 App Service (PaaS)                              AKS (Kubernetes)
 ┌───────────────────────────────────┐           ┌───────────────────────────────────────┐
 │ Azure runs: OS, runtime, scaling, │           │ Azure runs: control plane, node VMs    │
 │ TLS, deploy slots, health checks  │   ──►     │ YOU run: deployments, scaling rules,   │
 │ YOU give: code or a container     │           │ ingress + TLS, probes, secrets, logs,  │
 └───────────────────────────────────┘           │ upgrades of what's inside the cluster  │
                                                 └───────────────────────────────────────┘
 simple, less control, cost per plan             more control + flexibility, more to operate
```

App Service is **"give me your app, I'll run it"**. Kubernetes is **"here's a platform, describe how to run it"**. The migration moves work from Azure to the team: that's the main cost to weigh against the benefits.

## 2. Feature mapping

| App Service | Kubernetes / AKS | RideOps phase |
|---|---|---|
| App Service **plan** (the VMs) | **Node pool** (VM scale set) | K1, K7 |
| A **web app** | **Deployment** (pods) + **Service** | K2 |
| Container image from ACR | Same image, pulled by the node (needs pull permission) | K0 ✅, K7 |
| **App settings** / connection strings | **ConfigMap** / **Secret** (env vars) | K3 |
| **Key Vault references** | **Key Vault CSI driver** + **Workload Identity** | (real AKS; not possible in the sandbox) |
| **Managed identity** of the app | **Workload Identity** (pod → Entra ID) | (real AKS; not possible in the sandbox) |
| **Health check** path | **Liveness / readiness probes** | K3 |
| **Scale out** rules (instance count) | **HPA** (CPU/memory), **KEDA** (queue length, events) | K5 |
| **Custom domain + managed TLS** | **Ingress** controller + **cert-manager** | K4 |
| **Deployment slots** + swap | **Rolling update**, blue-green / canary (Argo Rollouts), Argo CD sync | K6 |
| Deployment Center / CI | **GitHub Actions** builds, **Argo CD** deploys (GitOps) | K6 |
| **Log stream**, App Insights | `kubectl logs`, VictoriaLogs / Container Insights, OpenTelemetry | K5 |
| **VNet integration** | Pods live in the cluster's VNet (Azure CNI) | K7 |
| **WebJobs** (background tasks) | A **Deployment without a Service** (like `dispatch`), or **CronJob** | K3 |
| **Always On** | Pods simply run; `replicas` ≥ 1 | K2 |
| Platform patches the OS + runtime | **You** rebuild images (base image updates) + upgrade the cluster and node images | K7 |

## 3. Questions a migration evaluation must answer

| Question | Why it matters |
|---|---|
| How many apps, and how alike are they? | Kubernetes pays off with **many** services; for 2–3 simple apps App Service is often cheaper to operate |
| Who will operate the cluster (upgrades, security, monitoring, on-call)? | The biggest hidden cost |
| Are the apps already containerized? 12-factor (config in env, logs to stdout, stateless)? | Decides how much code must change (RideOps: yes, done in K0) |
| Background jobs, queues, special scaling needs? | KEDA / workers are a real Kubernetes advantage |
| Cost: App Service plans vs node pools packed with many apps | Bin-packing many small apps on shared nodes is where AKS can save money |
| Identity and secrets: managed identities, Key Vault references today? | Must become Workload Identity + CSI driver |
| Networking: private endpoints, VNet integration, custom domains, TLS? | Ingress, private cluster, DNS design |
| Downtime tolerance during cutover? | DNS switch, blue-green between App Service and AKS |

## 4. What RideOps can and can't rehearse

- ✅ Containerizing, Deployments, config, probes, scaling, ingress/TLS, CI/CD, monitoring, Terraform → AKS: all of K0–K7.
- ⚠️ **Managed identity, Workload Identity, Key Vault CSI, role assignments**: blocked in the Pluralsight sandbox. Learn them from the docs and, if needed, a short session on an Azure free account. They matter a lot in a real App Service → AKS migration.
- 💡 Optional in K7: run `rides-api` on **App Service first** (the sandbox allows App Service B1), then move it to AKS and switch traffic: the client's migration in miniature.
