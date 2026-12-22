# RideOps

A small ride-hailing backend (`rides-api`, `dispatch`, `driver-location` + Postgres + Redis), built and run like a platform team would: containers → Kubernetes (k3s on Hyper-V) → monitoring → GitOps → Azure with Terraform (GCP twin documented).

| File | What |
|---|---|
| [program.html](program.html) | The build plan, phases K0–K8 |
| [lessons/](lessons/) | Lessons: `.html` open in a browser, `.md` read on GitHub or in VS Code |
| [phase-K0-containers.md](phase-K0-containers.md) | Phase K0 log |
| [rideops-project.md](rideops-project.md) | Full project plan (GCP version, phases A–I) |

Code (`services/`, `k8s/`, `terraform/`, …) arrives from phase K0.3 on.
