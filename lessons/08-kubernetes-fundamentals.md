# Lesson 08 – Kubernetes fundamentals (read before K1)

> Goal: know **every concept and component** you will meet in K1–K7 *before* touching the cluster,
> so practice becomes "oh, that's the scheduler I read about", not "what is this?".
> Everything is explained on **RideOps** (rides-api, dispatch, driver-location, Postgres, Redis).
> Diagrams are ASCII on purpose (they render everywhere).

Reading order: sections 1–6 are the must-know core (≈30 min). Sections 7–13 are the objects you'll
use phase by phase; skim them now, come back when the phase starts. Section 16 = kubectl commands, section 17 = glossary.

---

## 1. The problem Kubernetes solves (what K0 could not do)

In K0 you ran RideOps with Docker Compose on **one VM** (k8s-dev). It worked. Now ask:

| Question | Docker Compose on one VM |
|---|---|
| The VM dies. What happens? | Everything is down until you fix it by hand. |
| Black Friday: rides-api needs 10 copies. | You edit `compose.yaml`, all copies on the **same** machine. |
| New version of rides-api. | `up -d` replaces containers → short downtime. |
| A container hangs (alive but not answering). | `restart: unless-stopped` only reacts if it **exits**. |
| 3 machines available. Who decides what runs where? | Nobody. Compose knows only one machine. |

**Kubernetes = a program that manages containers across many machines, and keeps fixing reality
until it matches what you asked for.**

```
 Compose:      you ──► "run these containers" ──► ONE machine (fire and forget)

 Kubernetes:   you ──► "I WANT 3 copies of rides-api, always" ──► the cluster
                                                                   │
                       ┌───────────────────────────────────────────┘
                       ▼
               loop forever:  look at reality ─► compare with wish ─► fix the difference
```

That loop is **the single most important idea** in Kubernetes. Everything else is detail.

---

## 2. The big picture: a cluster = control plane + nodes

```
                             ┌──────────────── CONTROL PLANE (the brain) ────────────────┐
  you                        │                                                           │
  kubectl ──── HTTPS ───────►│  kube-apiserver  ◄──────►  etcd (the database of wishes)   │
  (k8s-dev)                  │      ▲    ▲    ▲                                          │
                             │      │    │    └──── controller-manager (the fixers)      │
                             │      │    └───────── scheduler (picks a node per pod)     │
                             └──────┼────────────────────────────────────────────────────┘
                                    │ every node agent talks ONLY to the API server
             ┌──────────────────────┼──────────────────────┐
             ▼                      ▼                      ▼
   ┌──── NODE k8s-w1 ────┐  ┌──── NODE k8s-w2 ────┐  ┌──── NODE ... ───────┐
   │ kubelet  (agent)    │  │ kubelet             │  │                     │
   │ containerd (runtime)│  │ containerd          │  │                     │
   │ kube-proxy (network)│  │ kube-proxy          │  │                     │
   │ CNI plugin (pod net)│  │ CNI plugin          │  │                     │
   │  [pod] [pod]        │  │  [pod] [pod] [pod]  │  │                     │
   └─────────────────────┘  └─────────────────────┘  └─────────────────────┘
```

- **Cluster**: the whole thing (control plane + nodes).
- **Node**: one machine (VM or physical) that runs your containers. In K1: k8s-w1, k8s-w2 (and k8s-cp can run pods too in k3s).
- **Control plane**: the components that *decide*. They don't run your app.

**Key rule:** nothing talks to anything directly. Everyone (you, the scheduler, the kubelets)
talks to the **API server**. It's the hub.

---

## 3. Control plane components (what AKS hides from you)

| Component | Job in one line | RideOps example |
|---|---|---|
| **kube-apiserver** | The front door. A REST API over HTTPS. Checks who you are (authn), what you may do (authz/RBAC), validates the object, stores it in etcd. | `kubectl apply -f rides-api.yaml` = an HTTPS POST to it. |
| **etcd** | Key-value database holding the **whole cluster state** (every object, its spec and status). Lose it = lose the cluster. | The fact "rides-api wants 3 replicas" lives here. |
| **kube-scheduler** | For each new pod with no node yet, picks the best node (enough CPU/RAM free, rules respected) and writes the choice back. It does NOT start anything. | Puts rides-api pod #2 on k8s-w2 because w1 is fuller. |
| **kube-controller-manager** | Runs dozens of **controllers** = small reconcile loops (Deployment controller, ReplicaSet controller, Node controller, Job controller…). | Pod died → ReplicaSet controller sees 2/3 → creates a new pod. |
| **cloud-controller-manager** | Only in clouds: talks to the cloud API (create an Azure Load Balancer, attach a disk, notice a deleted VM). | In AKS: a `LoadBalancer` Service → an Azure public IP appears. |

**k3s vs "real" Kubernetes vs AKS** – same components, packaged differently:

```
 kubeadm (vanilla)        k3s (your laptop, K1)            AKS (Azure, K7)
 ────────────────         ─────────────────────           ──────────────────────
 each component a         ONE binary "k3s server"         control plane run by Microsoft,
 separate process/pod     contains apiserver+scheduler    you never see the VMs.
 etcd cluster             +controllers; SQLite instead    You get: an API server URL
                          of etcd by default (via         + a kubeconfig. That's it.
                          "kine" translation layer)
```

The *objects* (Deployment, Service…) and `kubectl` are **identical** everywhere. That's why
learning on k3s transfers to AKS.

---

## 4. Node components (on every worker)

| Component | Job | You'll see it as |
|---|---|---|
| **kubelet** | The node agent. Watches the API server for "pods assigned to my node", tells the runtime to start them, runs the health probes, reports status back. | `systemctl status k3s-agent`, `journalctl -u k3s-agent` |
| **container runtime** (containerd) | Actually pulls images and runs containers. Same idea as Docker, without the Docker CLI. Kubernetes speaks to it via the **CRI** (Container Runtime Interface). | `crictl ps` on a node (≈ `docker ps`) |
| **kube-proxy** | Programs the node's network rules (iptables/nftables/IPVS) so that a **Service IP** reaches the right pods. | Invisible; you see its effect: Service IPs work. |
| **CNI plugin** | Gives every pod an IP and connects pods across nodes. k3s ships **flannel**; AKS uses Azure CNI (often with Cilium). | Pod IPs like `10.42.1.7` |

> Docker images you built in K0 run unchanged: containerd runs the same OCI images.

---

## 5. The core idea: declarative desired state + reconciliation

You never say *"start container X on node Y"*. You write a **wish** (YAML) and hand it over.

```
  imperative (Compose/docker run):   "do this action now"
  declarative (Kubernetes):          "this is how the world should look" – the system works out the actions
```

Every object has two halves:

```yaml
spec:      # what YOU want     (written by you)
status:    # what IS true now  (written by Kubernetes)
```

Controllers spend their life making `status` match `spec`. Consequences you'll feel in practice:

- Delete a pod managed by a Deployment → it comes back. (The wish still says 3.)
- To really stop something, change or delete the **wish** (the Deployment), not the pod.
- `kubectl apply` the same file twice = nothing happens (idempotent). Great for Git/CI (K6).

---

## 6. What happens when you run `kubectl apply` (the whole chain)

This is the one diagram to remember. It connects every component above.

```
 you: kubectl apply -f rides-api-deployment.yaml   (wish: 3 replicas of rides-api:v1)

 1. kubectl ──HTTPS──► API server: authenticate, authorize (RBAC), validate ──► save in etcd
 2. Deployment controller sees new Deployment ──► creates a ReplicaSet (via API server)
 3. ReplicaSet controller sees "want 3, have 0" ──► creates 3 Pod objects (no node yet)
 4. Scheduler sees 3 unscheduled pods ──► picks nodes ──► writes nodeName on each pod
 5. kubelet on k8s-w1 sees "a pod is assigned to me" ──► asks containerd:
        pull image ─► create container ─► start it
        CNI gives the pod an IP
 6. kubelet runs probes, reports "Running/Ready" ──► API server ──► etcd (status)
 7. Endpoints of the rides-api Service now include the ready pod IPs ──► kube-proxy updates rules
 8. traffic can reach the new pods
```

Notice: **every arrow goes through the API server.** Components don't call each other; they
*watch* the API server and react. If the API server is down, running pods keep running
(kubelet + containerd don't need it to keep containers alive), but nothing new can change.
You'll prove this in K1.5 by stopping k8s-cp.

---

## 7. Anatomy of an object (every YAML looks like this)

```yaml
apiVersion: apps/v1          # which API group/version defines this kind
kind: Deployment             # the type of object
metadata:
  name: rides-api            # unique per kind per namespace
  namespace: rideops         # which "folder" it lives in
  labels:                    # key/value tags – used to FIND objects
    app: rides-api
spec:                        # the wish (shape depends on kind)
  ...
# status: ...                # filled by Kubernetes, never written by you
```

**Labels and selectors** are how objects find each other (there are no hard links):

```
 Deployment "rides-api"   selector: app=rides-api ──┐
 Service    "rides-api"   selector: app=rides-api ──┼──► matches every pod with label app=rides-api
                                                    ▼
              [pod app=rides-api] [pod app=rides-api] [pod app=rides-api]
```

A typo in a label = the Service finds 0 pods = "it doesn't work" with no error. Classic bug.

**Namespace**: a folder for objects inside one cluster (`rideops`, `monitoring`, `kube-system`).
Names must be unique per namespace. It's a naming/permission boundary, **not** a network wall
(pods in different namespaces can still talk unless a NetworkPolicy blocks it).

`kube-system` = where Kubernetes' own pieces live (CoreDNS, metrics-server, …). Look, don't touch.

---

## 8. Workloads: the objects that run your containers

### Pod – the smallest unit
One or more containers that **share one network namespace (one IP, one localhost) and volumes**,
always scheduled together on the same node. Usually: 1 pod = 1 main container.

- Pods are **disposable**: they die, they are replaced by *new* pods with *new* names and *new* IPs.
- You almost never create a Pod directly. You create something that manages pods:

```
 Deployment ──manages──► ReplicaSet ──manages──► Pods
 (versions, rollouts)    (keeps N copies)        (the containers)
```

| Kind | Use it for | RideOps |
|---|---|---|
| **Deployment** | Stateless apps, any copy is interchangeable. Gives rolling updates and rollback. | rides-api, driver-location, dispatch |
| **ReplicaSet** | Keeps exactly N pods. Created by Deployments; you don't write it. | (automatic) |
| **StatefulSet** | Apps where each copy has an identity and its own disk: stable names `postgres-0`, `postgres-1`, a disk per pod. | Postgres / Redis in-cluster (K3) |
| **DaemonSet** | Exactly one pod **per node**. | log/metrics agents (K5) |
| **Job** | Run to completion once (exit 0 = done). | DB migration before a release |
| **CronJob** | A Job on a schedule. | nightly cleanup of old rides |

**Rolling update** (Deployment, default strategy): new pods are started and become Ready
*before* old ones are removed → zero downtime if your probes are right.

```
 v1 v1 v1  ─►  v1 v1 v1 v2  ─►  v1 v1 v2  ─►  v1 v1 v2 v2  ─►  ...  ─►  v2 v2 v2
                (surge +1)       (remove 1 old once new one is Ready)
 kubectl rollout undo  = go back to the previous ReplicaSet
```

---

## 9. Networking: how pods find and reach each other

Four rules of the Kubernetes network model:
1. Every pod gets its **own IP**.
2. Every pod can reach every other pod's IP, on any node, **without NAT**.
3. Containers in one pod share `localhost`.
4. Pod IPs change all the time → **never use pod IPs**. Use a **Service**.

### Service – a stable name + IP in front of changing pods

```
 dispatch pod ──► "rides-api" (DNS name)
                     │  CoreDNS answers: 10.43.12.5  (ClusterIP, never changes)
                     ▼
              Service rides-api  10.43.12.5:3000      selector: app=rides-api
                     │  kube-proxy rules on each node pick one READY pod
           ┌─────────┼─────────┐
           ▼         ▼         ▼
       10.42.1.7  10.42.2.4  10.42.2.9     (pod IPs – change on every restart)
```

Same idea as Compose's DNS (`postgres`, `redis`) from lesson 05, but with load balancing and
health awareness.

| Service type | Reachable from | RideOps use |
|---|---|---|
| **ClusterIP** (default) | inside the cluster only | postgres, redis, dispatch-internal |
| **NodePort** | `<any-node-IP>:30000-32767` from outside | quick tests on the laptop |
| **LoadBalancer** | an external IP from the cloud (or k3s ServiceLB on the laptop) | AKS: Azure LB with a public IP |
| **Headless** (`clusterIP: None`) | DNS returns pod IPs directly | StatefulSets (`postgres-0.postgres`) |

**DNS names** (CoreDNS): `rides-api` (same namespace), `rides-api.rideops` (other namespace),
full form `rides-api.rideops.svc.cluster.local`.

### Ingress (and its successor, Gateway API) – HTTP routing from the outside

One entry point, routes by host/path, terminates TLS:

```
 internet ─► https://api.rideops.lab ─► Ingress controller (Traefik in k3s / NGINX / App Gateway on Azure)
                                          ├── /rides     ─► Service rides-api:3000
                                          └── /locations ─► Service driver-location:8000
```

An **Ingress** object is just rules; an **Ingress controller** (a pod) does the work. No controller
= the rules do nothing. **Gateway API** is the newer, richer standard for the same job; you'll meet
both. (K4.)

### NetworkPolicy – the firewall between pods
By default **everything can talk to everything**. A NetworkPolicy says e.g. "only dispatch and
rides-api may reach postgres:5432". Needs a CNI that enforces it (Cilium/Calico; flannel doesn't).

---

## 10. Configuration: ConfigMap and Secret

Your apps already read config from env vars (`DATABASE_URL`, `REDIS_URL`) – the 12-factor way.
Kubernetes stores those values in objects and injects them:

| Object | For | Injected as |
|---|---|---|
| **ConfigMap** | non-secret settings (`DISPATCH_RADIUS_KM=10`, `PORT=3000`) | env vars or files |
| **Secret** | passwords, tokens, TLS keys (`POSTGRES_PASSWORD`) | env vars or files |

⚠ A Secret is **base64-encoded, not encrypted**. `base64 -d` reveals it. Anyone with read access to
Secrets in the namespace can see it. Real protection comes from RBAC, encryption at rest of etcd
(AKS does this), and external stores (Azure Key Vault + CSI driver) – see lesson 07.

Changing a ConfigMap does **not** restart pods using it as env vars; you trigger a rollout
(`kubectl rollout restart deployment/rides-api`).

---

## 11. Storage: volumes, PV, PVC, StorageClass

Same problem as lesson 04: the container filesystem dies with the container.

```
 pod (postgres-0) ──mounts──► PVC "pgdata-postgres-0"   "I need 5 GiB, ReadWriteOnce"   (the REQUEST, yours)
                                   │ bound to
                                   ▼
                              PV  pvc-8f2c…              "a real 5 GiB disk exists here" (the SUPPLY)
                                   ▲ created automatically by
                              StorageClass               "how to make disks": k3s local-path (a folder
                                                          on the node) / AKS managed-csi (an Azure Disk)
```

| Term | Meaning |
|---|---|
| **Volume** | Something mounted into a pod (emptyDir, configMap, secret, PVC…). Lives as long as the pod unless backed by a PV. |
| **emptyDir** | Scratch folder, deleted when the pod is deleted (≈ anonymous volume / tmpfs). |
| **PersistentVolume (PV)** | A real piece of storage in the cluster. |
| **PersistentVolumeClaim (PVC)** | A pod's request for storage. Survives pod deletion. |
| **StorageClass** | A recipe that creates PVs on demand (dynamic provisioning). |
| **Access modes** | `ReadWriteOnce` (one node at a time – disks), `ReadWriteMany` (many nodes – NFS/Azure Files). |

Trap for K3: k3s `local-path` stores data **on one node's disk**. If that node dies, the pod can't
move elsewhere with its data. Azure Disks can be re-attached to another node (same zone).

---

## 12. Health and resources: how Kubernetes judges your pods

### Probes (the kubelet checks your container)

| Probe | Question | If it fails |
|---|---|---|
| **startupProbe** | "Have you finished starting?" | keeps waiting; other probes paused until it passes |
| **readinessProbe** | "Can you take traffic **right now**?" | pod removed from Service endpoints (not restarted) |
| **livenessProbe** | "Are you stuck / broken?" | container is **restarted** |

RideOps: rides-api's `/health` checks Postgres and Redis. Good for **readiness** (no traffic while
the DB is down). Bad for **liveness** (Postgres down → every rides-api restarts in a loop, which fixes
nothing). Liveness should check only the process itself. You'll see this in K2/K8.

### Requests and limits (CPU / memory)

```yaml
resources:
  requests: { cpu: 100m, memory: 128Mi }   # the scheduler RESERVES this on a node
  limits:   { cpu: 500m, memory: 256Mi }   # the ceiling at runtime
```

- `100m` = 0.1 CPU core. `Mi` = mebibytes.
- **Requests** decide *placement*: a pod fits on a node only if the node's free requests ≥ pod requests.
  No node fits → pod stays **Pending**.
- **CPU over limit** → throttled (slowed down). **Memory over limit** → killed: `OOMKilled`, exit
  code **137** (128 + SIGKILL 9, lesson 02).
- These numbers are also the basis of **cost**: node size × count is what you pay for on AKS.

### Pod lifecycle and statuses you'll read in `kubectl get pods`

```
 Pending ──► ContainerCreating ──► Running ──► (Succeeded | Failed)
    │              │                  │
    │              │                  └─ CrashLoopBackOff: starts, crashes, waits longer, retries
    │              └─ ImagePullBackOff / ErrImagePull: can't pull the image (name, tag, registry auth)
    └─ no node has room / no PV available / taints – read `kubectl describe pod`
```

### Graceful shutdown (your K0 signal work pays off here)
On delete/rollout: pod removed from Service endpoints **and** kubelet sends **SIGTERM** to PID 1 →
waits `terminationGracePeriodSeconds` (default **30 s**) → **SIGKILL**. Your workers already exit
cleanly on SIGTERM in < 0.5 s (K0.4).

---

## 13. Scaling, placement and access

| Concept | What it does |
|---|---|
| **HorizontalPodAutoscaler (HPA)** | Changes a Deployment's replica count based on CPU/memory (needs metrics-server) or custom metrics. |
| **KEDA** | Event-driven scaling, e.g. scale dispatch by the length of `rides:queue` in Redis. |
| **Cluster Autoscaler** | Adds/removes **nodes** when pods are Pending / nodes are empty. Cloud only (AKS has it). |
| **nodeSelector / affinity** | "Run this pod on nodes with label X / near pod Y / away from pod Z". |
| **Taints & tolerations** | A node repels pods unless they tolerate the taint (e.g. keep apps off the control plane). |
| **PodDisruptionBudget** | "Never take more than 1 rides-api pod down during node maintenance." |
| **kubeconfig** | File (`~/.kube/config`) with: API server URL + CA cert + your credentials + current context. kubectl reads it. |
| **ServiceAccount** | An identity for **pods** (not humans) to call the API or, in AKS, Azure (Workload Identity). |
| **RBAC** | Role / ClusterRole = list of allowed verbs on resources; RoleBinding = who gets it. |

---

## 14. Docker Compose → Kubernetes: your RideOps translation table

| `compose.yaml` (K0) | Kubernetes (K2+) |
|---|---|
| `services: rides-api:` | Deployment `rides-api` + Service `rides-api` |
| `image: rideops/rides-api:dev` | `image:` in the pod template, pulled from a **registry** (nodes can't see k8s-dev's local images) |
| `build:` | no equivalent – build outside (CI, K6) and push to a registry |
| `environment:` | ConfigMap + Secret |
| `ports: "3000:3000"` | Service (NodePort/LoadBalancer) or Ingress |
| service name DNS (`postgres`) | Service DNS via CoreDNS (`postgres`) |
| `volumes: pgdata:` | PVC (+ StorageClass) – usually inside a StatefulSet |
| `healthcheck:` | readiness/liveness/startup probes |
| `depends_on: service_healthy` | **none** – apps must retry until dependencies are up; readiness gates traffic |
| `restart: unless-stopped` | built in: kubelet restarts, controllers recreate |
| `deploy.replicas` | `spec.replicas` (+ HPA) |
| one VM | many nodes; scheduler decides |

The `depends_on` line matters: in Kubernetes your apps must **survive starting before Postgres is
ready** (retry/crash and get restarted). Expect to see this in K2.

### What the first real file will look like (K2 preview, don't run yet)

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rides-api
  namespace: rideops
spec:
  replicas: 3                                 # the wish
  selector:
    matchLabels: { app: rides-api }           # which pods this Deployment owns
  template:                                   # the mould for each pod
    metadata:
      labels: { app: rides-api }              # must match the selector above
    spec:
      containers:
        - name: rides-api
          image: registry.lab/rideops/rides-api:v1
          ports: [{ containerPort: 3000 }]
          envFrom:
            - configMapRef: { name: rides-api-config }
            - secretRef:    { name: rides-api-secrets }
          readinessProbe:
            httpGet: { path: /health, port: 3000 }
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits:   { memory: 256Mi }
---
apiVersion: v1
kind: Service
metadata:
  name: rides-api
  namespace: rideops
spec:
  selector: { app: rides-api }                # finds the pods by label
  ports: [{ port: 3000, targetPort: 3000 }]
```

---

## 15. Laptop (k3s) vs AKS: who manages what

```
                          k3s on your laptop (K1–K6)     AKS (K7)
 control plane            YOU (k8s-cp VM)                Microsoft (hidden)
 etcd / datastore         YOU (SQLite file on k8s-cp)    Microsoft
 node VMs, OS patches     YOU (Hyper-V)                  Azure VM Scale Set (you pick size; upgrades via az/Terraform)
 CNI                      flannel (bundled)              Azure CNI / Cilium
 Ingress controller       Traefik (bundled)              you install one, or App Gateway
 LoadBalancer Services    ServiceLB (bundled)            Azure Load Balancer
 storage                  local-path (bundled)           Azure Disk / Azure Files CSI
 registry                 one you run / import images    Azure Container Registry (ACR)
 your YAML + kubectl      identical ◄──────────────────► identical
```

---

## 16. kubectl: the commands you'll use 90% of the time

```bash
# which cluster am I talking to? (reads kubeconfig)
kubectl config current-context

# list nodes and their status/version
kubectl get nodes -o wide

# list pods in the rideops namespace (-o wide adds node + pod IP)
kubectl get pods -n rideops -o wide

# everything common in a namespace
kubectl get all -n rideops

# THE debugging command: full details + Events at the bottom (why Pending? why BackOff?)
kubectl describe pod <pod-name> -n rideops

# container logs (-f follow, --previous = the crashed previous run)
kubectl logs <pod-name> -n rideops -f

# create/update objects from a file (declarative)
kubectl apply -f k8s/rides-api.yaml

# shell inside a running container
kubectl exec -it <pod-name> -n rideops -- sh

# reach a Service from your machine without exposing it
kubectl port-forward svc/rides-api 3000:3000 -n rideops

# rollout: watch, history, undo
kubectl rollout status deployment/rides-api -n rideops
kubectl rollout undo deployment/rides-api -n rideops

# built-in documentation for any field
kubectl explain deployment.spec.strategy
```

---

## 17. Glossary (one line each)

| Term | Meaning |
|---|---|
| Cluster | Control plane + nodes managed as one system. |
| Node | A machine that runs pods. |
| Control plane | API server, etcd, scheduler, controllers – the deciding part. |
| Pod | Smallest deployable unit; 1+ containers sharing IP and volumes. |
| Container runtime | Software that runs containers (containerd). |
| Object / resource | A record in the API (Deployment, Service…). |
| Spec / status | Desired state / observed state. |
| Controller | A loop that drives status toward spec. |
| Reconciliation | That loop's work. |
| Label / selector | Tags / queries on tags that link objects. |
| Namespace | Named folder of objects within a cluster. |
| Deployment | Manages stateless pods via ReplicaSets; rolling updates. |
| StatefulSet | Pods with stable identity and own storage. |
| DaemonSet | One pod per node. |
| Job / CronJob | Run-to-completion / scheduled run-to-completion. |
| Service | Stable virtual IP + DNS name in front of matching pods. |
| ClusterIP / NodePort / LoadBalancer | Internal only / port on every node / external cloud IP. |
| Endpoints / EndpointSlice | The current list of ready pod IPs behind a Service. |
| CoreDNS | Cluster DNS server. |
| kube-proxy | Programs node rules so Service IPs work. |
| CNI | Plugin that gives pods IPs and connects nodes. |
| Ingress / Gateway API | HTTP(S) routing rules from outside; need a controller. |
| NetworkPolicy | Firewall rules between pods. |
| ConfigMap / Secret | Settings / sensitive settings injected into pods. |
| PV / PVC / StorageClass | Real storage / a request for it / the recipe that creates it. |
| Probe | Health check run by kubelet (startup/readiness/liveness). |
| Requests / limits | Reserved resources for scheduling / runtime ceiling. |
| OOMKilled | Container killed for exceeding its memory limit (exit 137). |
| HPA | Autoscaler for pod count. |
| Taint / toleration | Node repels pods / pod accepts the repulsion. |
| kubeconfig | File with cluster URL + credentials + context for kubectl. |
| ServiceAccount | Identity for pods. |
| RBAC | Who may do which verb on which resource. |
| Helm | Package manager: a "chart" = templated YAML for an app (K5). |
| Operator / CRD | Custom resource types + a controller that manages them (e.g. CloudNativePG). |
| GitOps (Argo CD) | A controller that applies whatever is in Git to the cluster (K6). |

---

## 18. Where each concept shows up in the program

| Phase | You will touch |
|---|---|
| **K1** cluster | control plane, kubelet, containerd, CNI, nodes, kubeconfig, `kube-system`, API-server-down test |
| **K2** deploy | Namespace, Deployment, ReplicaSet, Pod, Service, ConfigMap, Secret, probes, requests/limits, rollouts, registry |
| **K3** data | Postgres OUTSIDE the cluster (Service without selector / ExternalName), Secret; StatefulSet/PVC = reading only (decision 2026-12-25) |
| **K4** ingress | Ingress / Gateway API, TLS, cert-manager, NetworkPolicy |
| **K5** monitoring | DaemonSet, Helm, metrics-server, HPA |
| **K6** CI/CD | registry, image tags, GitOps with Argo CD, RBAC/ServiceAccount |
| **K7** AKS | cloud-controller-manager effects, LoadBalancer, Azure Disk, ACR, node pools, Terraform |
| **K8** break & fix | CrashLoopBackOff, ImagePullBackOff, Pending, OOMKilled, node failure, PDB |

---

## Questions I asked

- **"I want to know the concepts and components before starting, not keep wondering."** → This lesson.
  Read sections 1–6 before K1; the rest is reference for later phases.

- **"Is RideOps the best first example to learn Kubernetes?"** → Yes, if it is deployed **in slices**, not all at once.
  Good: you built it and know how it behaves, and it has the shapes real apps have (HTTP API, background
  worker, queue, database), so you meet real problems (startup order, probes, config, state), not toy ones.
  Risk: 5 parts including a database = too many new things at once. Stateful apps are the hardest part of
  Kubernetes. Plan: K2 = one stateless service first (driver-location + Redis), then rides-api, then
  dispatch; the database comes in K3, outside the cluster first.
  ```
  K2 step 1: driver-location + redis      (Deployment, Service, ConfigMap: the basics)
  K2 step 2: + rides-api                  (2 replicas, rolling update, probes)
  K2 step 3: + dispatch                   (a worker with no Service)
  K3       : Postgres on k8s-db, Secret   (state, kept outside the cluster first)
  ```

- **"k3s on my laptop vs a full Kubernetes (kubeadm) cluster: what difference does it make?"**
  Both are **real, certified Kubernetes**: same API, same YAML, same kubectl. Everything from K2 onwards is
  identical. The difference is only how the control plane is packaged and installed:

  | | k3s | kubeadm ("vanilla" k8s) | kind / minikube |
  |---|---|---|---|
  | Install | 1 command per node | swap off, containerd, kubeadm init, install a CNI yourself, join | 1 command, all in Docker on one machine |
  | Control plane | one process `k3s server` | separate pods: kube-apiserver, etcd, scheduler, controller-manager (in `kube-system`) | same as kubeadm, inside containers |
  | Datastore | SQLite (via kine), etcd optional | etcd | etcd |
  | Bundled | flannel, CoreDNS, Traefik, ServiceLB, local-path, metrics-server | CoreDNS only; you add the rest | depends |
  | RAM (control plane) | ~0.5–1 GB | 2 GB minimum | 2+ GB, single machine |
  | Real nodes / node failure tests | ✅ | ✅ | ❌ (fake nodes) |
  | Exam / job relevance | edge, labs, small clusters | CKA exam, on-prem clusters | dev laptops, CI |

  Trade-off: kubeadm shows the control plane **more explicitly** (you see each component as a pod, handle
  certificates and etcd yourself = CKA material), but needs ~2× the RAM and a day of setup before the first app.
  k3s gets you to K2 fast on 16 GB. AKS hides both anyway.
  Decision for now: **k3s**; one kubeadm build stays an optional bonus (useful if you aim for the CKA).

## Sources to go deeper
- Kubernetes docs – Components: https://kubernetes.io/docs/concepts/overview/components/
- Kubernetes docs – Concepts (all): https://kubernetes.io/docs/concepts/
- k3s architecture: https://docs.k3s.io/architecture
- AKS core concepts: https://learn.microsoft.com/azure/aks/concepts-clusters-workloads
