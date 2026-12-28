# Phase K1 – The cluster (k3s on 3 Hyper-V VMs)

Program: [program.html](program.html) · Previous: [phase-K0-containers.md](phase-K0-containers.md) · Decisions: [rideops-project.md](rideops-project.md)

**Read first:** [lessons/08-kubernetes-fundamentals.md](lessons/08-kubernetes-fundamentals.md) (sections 1–6 before starting).

**Milestone:** an empty cluster, `kubectl get nodes` shows 3 nodes `Ready`.

```
 Windows (Hyper-V, LabSwitch 10.10.0.0/24)
 ┌────────────────────────────────────────────────────────────────────────┐
 │  k8s-dev .69        k8s-cp .60              k8s-w1 .61     k8s-w2 .62  │
 │  your workstation   CONTROL PLANE           WORKER         WORKER      │
 │  kubectl ─────────► k3s server              k3s agent      k3s agent   │
 │  (kubeconfig)       API server :6443 ◄───── joins with ─── joins with  │
 │                     scheduler, controllers  the token      the token   │
 │                     datastore (SQLite)                                 │
 └────────────────────────────────────────────────────────────────────────┘
```

## Checklist
- [x] K1.1 – Create the 3 VMs from the golden image (`new-labvm.ps1`)
- [x] K1.2 – k3s server on `k8s-cp`
- [x] K1.3 – Agents on `k8s-w1`, `k8s-w2` join with the token
- [x] K1.4 – `kubectl` on `k8s-dev` with a kubeconfig
- [ ] K1.5 – Break it: stop k3s + journalctl, wrong token, stop a worker (time to NotReady)

## K1.1 – Create the VMs

Reuses the Linux Hero clone script: `C:\Users\PC\Documents\linux-learn\scripts\host\new-labvm.ps1` (differencing disk on the golden Ubuntu 24.04 image, hostname + static IP over SSH, key login, passwordless sudo). Clones must be made **one at a time** (each fresh clone boots on 10.10.0.5).

| VM | IP | vCPU | RAM (dynamic) | Role |
|---|---|---|---|---|
| k8s-cp | 10.10.0.60 | 2 | 1–2 GB | Control plane (k3s server) |
| k8s-w1 | 10.10.0.61 | 2 | 0.75–2 GB | Worker (k3s agent) |
| k8s-w2 | 10.10.0.62 | 2 | 0.75–2 GB | Worker (k3s agent) |

**RAM check before starting (2026-12-22):** 15.4 GB total, only **3.0 GB free**: Chrome 4.7 GB, VS Code 2.2 GB, k8s-dev 2 GB, Linux Hero VMs all off. The script starts a VM with its **maximum** memory (2 GB); Hyper-V refuses to start a VM if that much isn't free. After boot, dynamic memory gives back what Linux doesn't use. → Close Chrome tabs before cloning.

**2026-12-28 check:** 1.8 GB free; Chrome = **101 processes, 8.8 GB**, EA app 1 GB → closed both, then cloned.

**Result (2026-12-28) ✅**

| VM | State | RAM after boot | Check |
|---|---|---|---|
| k8s-cp | Running | 1 GB (shrunk from 2) | hostname ✅, eth0 10.10.0.60/24 ✅ |
| k8s-w1 | Running | 2 GB | hostname ✅, eth0 10.10.0.61/24 ✅ |
| k8s-w2 | Running | 2 GB | hostname ✅, eth0 10.10.0.62/24 ✅ |

Pre-checks for k3s, all 3 VMs: Ubuntu 24.04.5, kernel 6.8, 2 vCPU, internet OK (get.k3s.io downloads), clock NTP-synchronized ✅ (TLS certificates and the join need correct time). Swap is **on**: fine for k3s (it starts its kubelet with `--fail-swap-on=false`); kubeadm would refuse.

## K1.2 – k3s server on k8s-cp (2026-12-28) ✅

```bash
# pinned install of the control plane (curl: -s silent, -f fail on HTTP error, -L follow redirects)
curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=v1.37.4+k3s1 sh -s - server
```
The installer verified the binary with its sha256, installed `/usr/local/bin/k3s`, made **symlinks** `kubectl`, `crictl`, `ctr` → k3s (one binary, many tools), wrote `k3s-killall.sh` / `k3s-uninstall.sh`, and created + started the systemd unit `k3s.service` (its ExecStartPre loads the `br_netfilter` kernel module so iptables sees bridged pod traffic).

| Check | Result | Meaning (lesson 08) |
|---|---|---|
| `systemctl status k3s` | active (running) | the control plane is a systemd service |
| `ps -C k3s-server` | **one** process `k3s server`, ~740 MB RSS | API server + scheduler + controller-manager + datastore in one process (§3) |
| `ps -C containerd` | separate containerd, ~180 MB | the container runtime (§4); the server is a node too |
| `ss -tlnp | grep 6443` | `*:6443` owned by k3s-server | the API server door: kubectl and the workers come here |
| `ls /var/lib/rancher/k3s/server/db/` | `state.db` 11 MB + `-wal` 5.4 MB + `-shm` | the whole cluster state = one SQLite file (replaces etcd); WAL = recent changes not yet merged into the main file |
| `get nodes` | k8s-cp **Ready**, role control-plane, v1.37.4+k3s1, containerd 2.3.8 | the node registered itself through the API server |
| `get pods -n kube-system` | coredns, local-path-provisioner, metrics-server, traefik, svclb-traefik (2/2) **Running**; helm-install-* **Completed** | bundled add-ons; helm-install-* are **Jobs** that installed Traefik + Gateway API CRDs and exited 0 (traefik one retried twice: normal, it waited for the CRDs) |
| pod IPs | 10.42.0.x | flannel pod network for this node (10.42.0.0/24) |
| `free -m` | 1.9 GB total, 1.07 GB used, swap 34 MB used | the control plane alone needs ~1 GB |
| join token | `server/node-token` → `server/token` | secret the agents present in K1.3: never commit it |

## K1.3 – Workers join (2026-12-28) ✅ — milestone reached: 3 nodes Ready

Run from Windows PowerShell so the token never shows on screen:
```powershell
# read the join token from the control plane into a variable (not printed)
$t = ssh server@10.10.0.60 'sudo cat /var/lib/rancher/k3s/server/node-token'
# install k3s as an AGENT on each worker, pointing at the API server with the token
ssh server@10.10.0.61 "curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=v1.37.4+k3s1 K3S_URL=https://10.10.0.60:6443 K3S_TOKEN=$t sh -s - agent"
ssh server@10.10.0.62 "curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=v1.37.4+k3s1 K3S_URL=https://10.10.0.60:6443 K3S_TOKEN=$t sh -s - agent"
```

| Check | k8s-cp | k8s-w1 | k8s-w2 |
|---|---|---|---|
| service | `k3s` active, `k3s-agent` inactive (it is a server) | `k3s-agent` active | `k3s-agent` active |
| process | `k3s server` ~740 MB | `k3s agent` ~200 MB | `k3s agent` ~195 MB |
| port 6443 | listening | none | none |
| node | Ready, control-plane | Ready, ROLES <none> | Ready, ROLES <none> |
| pod CIDR (flannel) | 10.42.0.0/24 | 10.42.1.0/24 | 10.42.2.0/24 |
| Hyper-V RAM | 2 GB | 1.2 GB | 1.2 GB |

What it shows:
- **Agent = no control plane.** Workers run only kubelet + containerd (+ flannel, kube-proxy inside the agent): ~200 MB vs ~740 MB for the server. Only k8s-cp listens on 6443.
- **Each node gets its own pod subnet** (/24): a pod IP tells you which node it is on (10.42.**1**.x = k8s-w1).
- **DaemonSet in action:** `svclb-traefik` appeared on w1 and w2 by itself the moment they joined (one pod per node, lesson 08 §8).
- **Existing pods did not move:** coredns, traefik, metrics-server stay on k8s-cp. The scheduler only places **new** pods; Kubernetes never rebalances running ones on its own.
- Timing: my first `get nodes` showed only w1; w2 joined ~2 min later (the install takes a minute per node).

## K1.4 – kubectl on k8s-dev (2026-12-28) ✅

kubectl v1.37.4 installed from dl.k8s.io with its sha256 check (`sudo install -m 0755 kubectl /usr/local/bin/`).

**Problem:** `ssh server@10.10.0.60 ...` run *from k8s-dev* asked for a password: k8s-dev has no SSH key for k8s-cp (only the Windows host has keys for all VMs).
**Fix:** copy through the Windows host (Git Bash: it pipes the bytes unchanged; Windows PowerShell 5.1 pipes between programs as text and can change line endings/encoding):
```bash
# read the admin kubeconfig on k8s-cp, fix the address, write it on k8s-dev, readable only by its owner
ssh server@10.10.0.60 'sudo cat /etc/rancher/k3s/k3s.yaml' \
  | ssh server@10.10.0.69 'mkdir -p ~/.kube && sed "s#https://127.0.0.1:6443#https://10.10.0.60:6443#" > ~/.kube/config && chmod 600 ~/.kube/config'
```
Good side effect: the workstation needs **no SSH access to the control plane** at all, only HTTPS to :6443 (same as AKS).

Result: `~/.kube/config` 2954 bytes, mode 600, `server: https://10.10.0.60:6443`; `kubectl get nodes` (no sudo) → k8s-cp, k8s-w1, k8s-w2 Ready.

Also checked by me on k8s-dev: `kubectl config view` shows the server URL and hides the certificate/key data (`DATA+OMITTED`); one context named `default` (cluster + user + namespace). To do next session: `kubectl config rename-context default lab` (an AKS context joins it in K7).

## ⏸ Stopped here (2026-12-29)
Next: **K1.5 test 1 – stop the control plane** (`sudo systemctl stop k3s` on k8s-cp → kubectl on k8s-dev refused, containers on workers still running per `crictl ps`, agent logs complain → `systemctl start k3s`). Then test 2: a worker dies (time to NotReady, pods after 5 min), test 3: wrong join token.
Restart order next session: `Start-VM k8s-cp` → wait ~1 min → `Start-VM k8s-w1, k8s-w2` → `Start-VM k8s-dev`. k3s starts by itself at boot (systemd units are enabled).

### Decision: laptop or AKS directly? (2026-12-22)
Azure will be the **Pluralsight Azure cloud sandbox** (free, AKS up to 3 clusters × 3 nodes, one given resource group, temporary). Even so, **K1 stays on the laptop**: only a self-installed k3s shows the control plane (install, join token, logs, a node dying); AKS hides it. At the end of K1: a 30-minute AKS comparison in the sandbox (`kubectl get nodes` on both). Full reasoning in the [decision table](rideops-project.md#decisions-with-the-reason).

## Questions I asked

- **"Why use kubectl from a workstation, over the network, instead of on the control plane?"** (2026-12-28) → kubectl is just an **HTTPS client**; the API server is the only door. Reasons not to work on the control plane node:
  1. **AKS has no node to log in to**: only the API URL. Practicing the workstation way makes K7 identical.
  2. **Security**: control plane nodes hold the keys and the datastore; SSH/root there is break-glass, not daily work.
  3. **Identity + audit**: via the API every call is authenticated (cert / Entra ID on AKS), authorized (RBAC) and logged; `sudo k3s kubectl` = everyone is root admin.
  4. **Tools live on the workstation**: Git repo with the YAML, editor, Helm, scripts.
  5. **Many clusters, one kubeconfig**: contexts (lab, AKS sandbox, dev/staging/prod), `kubectl config use-context`.
  Kubernetes is API-first: kubectl, scheduler, kubelets, Argo CD, CI are all clients of the same API. You go to the node only when the API server itself is broken (`systemctl status k3s`, `journalctl -u k3s`) → K1.5.

- **"What is OOMKilled?"** (2026-12-28) → OOM = Out Of Memory. A container went over its **memory limit**; the **Linux kernel** (not Kubernetes) killed it.
  ```
  pod YAML limits.memory: 256Mi ─► kubelet puts the container in a cgroup capped at 256Mi
  process grows past 256Mi ─► kernel OOM killer sends SIGKILL (can't be caught, no graceful stop)
  ─► exit code 137 (128 + 9) ─► kubectl describe: Last State Terminated, Reason OOMKilled
  ─► kubelet restarts it ─► keeps happening = CrashLoopBackOff
  ```
  Not the same as the **node** running out of RAM: then the kubelet first **evicts** pods (status Evicted), and if too late the kernel kills whatever it picks. Fix for OOMKilled = raise the limit or fix the leak; fix for node pressure = requests/limits on every pod, bigger/more nodes.
  Spot it: `kubectl get pods` (RESTARTS climbing), `kubectl describe pod` (Reason: OOMKilled, Exit Code: 137), `kubectl logs --previous` (logs of the killed run). Planned: K2 sets memory limits on every service; K8 triggers one on purpose (with swap off on one worker).

- **"What do you mean by swap in these VMs?"** (2026-12-28) → Swap = disk used as overflow RAM: when RAM is full the kernel moves idle memory pages to disk (slow) instead of killing a process. Ubuntu created `/swap.img` (2 GB) at install, so every clone has it. Measured on k8s-w1: RAM 640 MB total / 358 MB used, swap 2 GB / 0 used, swappiness 60.
  ```
  RAM full ──► with swap: idle pages → /swap.img, process slower but alive
           └─► without swap: OOM killer → container OOMKilled (exit 137)
  ```
  Kubernetes plans memory by requests/limits; swap blurs that (a pod over its limit gets slow instead of cleanly killed; a node thrashes but looks fine). So kubeadm **refuses to start with swap on** (`swapoff -a` is a standard install step); AKS nodes have no swap; recent Kubernetes can use swap only in a controlled mode, off by default. **k3s** runs its kubelet with `--fail-swap-on=false`, so it works.
  Decision: **keep swap on** in the lab (workers have only 0.75–2 GB; it absorbs startup spikes). For the OOMKilled test in K8, run `sudo swapoff -a` on one worker to behave like AKS.

**"The control plane is hidden in AKS" and "understanding it helps troubleshoot AKS": isn't that contradictory?** (2026-12-22)
No: **hidden = you can't operate it, not that it stops affecting you.**

```
 AKS
 ┌──────────── Azure manages (HIDDEN) ───────────┐     ┌──── yours (VISIBLE) ─────────┐
 │ API server   scheduler   controllers   etcd   │◄───►│ nodes (VMs): kubelet,        │
 │ no SSH, no logs on disk, no config files      │     │ containerd, your pods        │
 └───────────────────────────────────────────────┘     └──────────────────────────────┘
          ▲  every kubectl command still goes to the API server
```

On AKS you only see the **symptoms**, through `kubectl`; knowing which part does what tells you where to look:

| Symptom on AKS | Hidden part involved | Check |
|---|---|---|
| Pod `Pending` | **scheduler**: no node has enough CPU/RAM | `kubectl describe pod` → Events |
| Node `NotReady` | **kubelet** stopped reporting to the **API server** | node health, kubelet, node ↔ API network |
| Deleted pod comes back / restart loop | **controllers** reconciling desired state | Deployment, probes, `kubectl get events` |
| `kubectl` times out | **API server** unreachable (private cluster, IP allow-list) | network path to the API server |
| Upgrade breaks things | **version skew** control plane ↔ nodes | `kubectl get nodes` versions |

Analogy: a car with a **sealed engine**. You can't open it, but knowing how an engine works lets you read the warning lights and tell the mechanic (Azure support) exactly what's wrong. K1 opens the engine once, on k3s.

**If the AKS control plane is hidden, how can I use kubectl and configure things?** (2026-12-22)
"Hidden" = the **machines and processes** of the control plane. The API server still has an **HTTPS door**, and that's what kubectl uses. Three levels:

```
 1. YOUR OBJECTS (Deployments, Services, Secrets...)
    kubectl ──HTTPS──► API server door ──► stored in etcd                  ✅ full access
    (AKS door: https://<name>-xxxx.hcp.<region>.azmk8s.io:443)

 2. CLUSTER SETTINGS (version, node pools, network, who may use the door)
    az aks / portal / Terraform ──► Azure Resource Manager ──► Azure applies  ✅ Azure's options only

 3. CONTROL PLANE INTERNALS (API server flags/files, etcd disk, restarts)
    SSH ──✖                                                                 ❌ hidden
```

- Your objects are **data** the API server stores, not the control plane's config: full control on AKS and k3s alike.
- Cluster settings: `az aks upgrade ...`, `az aks update --api-server-authorized-ip-ranges ...`: you choose among Azure's options, Azure does the change.
- **kubeconfig** = API server address + your credentials. AKS: `az aks get-credentials -g <rg> -n <name>` writes `~/.kube/config`. k3s (K1.4): copy `/etc/rancher/k3s/k3s.yaml` from k8s-cp to k8s-dev. On k3s you also have level 3 (SSH, logs, restart).
- Bank analogy: the app (kubectl), account settings in the app (az aks), the vault (internals: never).
