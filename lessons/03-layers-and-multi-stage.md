# Lesson 03 – Layers, stages and multi-stage builds

> Explored 2026-12-16 → 2026-12-22, while building `rides-api` (K0.3) and `dispatch` (K0.4).
> Written the Docker-docs way: **see the problem → understand why → fix it → run the same check again → keep one rule.**

**What you'll be able to explain after this lesson**
- What a layer is, and why deleting a file doesn't make an image smaller
- What a stage is, and how it differs from a layer
- How a multi-stage build keeps build tools out of the image you ship
- Which stages Docker actually builds, and what `--target` is for

**Before you start:** be on `k8s-dev` (`ssh server@10.10.0.69`). All experiments happen in a scratch folder:

```bash
# Make a scratch folder for this lesson and enter it
mkdir -p ~/dx/ms && cd ~/dx/ms
```

---

## 0. Two different optimizations (don't mix them up)

There are two separate questions about an image:

| | Question | Fixed by |
|---|---|---|
| **Build speed** | How long do I wait when I rebuild? | Layer order + build cache (your 13.3 s → 0.9 s experiment, [lesson 02 ch. 4](02-docker-experimentation.md)) |
| **Image content** | What's inside the image I ship? | Small base image + **multi-stage** |

This lesson is about the **second one**. Bakery picture: to **make** bread you need an oven, flour and bowls. The customer only gets the bread. A single-stage image ships the whole kitchen.

---

## 1. Layers

### 🔴 Problem: "I deleted it, but the image is still big"

```bash
# A tiny C program: it needs a compiler (gcc) to be built, not to run
cat > hello.c <<'EOF'
#include <stdio.h>
int main(void) { printf("hello from C\n"); return 0; }
EOF

# Install gcc, compile, then delete gcc and the source at the end
cat > Dockerfile.delete <<'EOF'
FROM alpine:3.20
RUN apk add --no-cache gcc musl-dev
COPY hello.c .
RUN gcc hello.c -o /hello
RUN rm hello.c && apk del gcc musl-dev
CMD ["/hello"]
EOF

# Build it and look at its size
docker build -f Dockerfile.delete -t hello:delete .
docker images hello
```

**What you see:** the image is still well over 100 MB, even though `gcc` was deleted.

### 🔍 Why: what a layer is

**A layer is a saved list of file changes: added, modified or deleted.** Each Dockerfile instruction that changes files (`RUN`, `COPY`, `ADD`) adds one layer **on top** of the previous ones. Instructions that only set settings (`CMD`, `EXPOSE`, `USER`, `ENV`) add 0-byte metadata, not files.

Picture transparent sheets stacked on a table:

```
                         looking down from above = what the container sees
                                     ▼
 sheet 4:  - hello.c, - gcc      (RUN rm ... && apk del ...)   ◄ a "deleted" mark only
 sheet 3:  + /hello              (RUN gcc ...)
 sheet 2:  + hello.c             (COPY hello.c .)
 sheet 1:  + gcc and its files   (RUN apk add ...)              ◄ still here, still shipped
 base:     Alpine's files        (FROM alpine)
```

- A finished sheet can **never be changed**. You can only put another sheet on top.
- "Delete" = a new sheet that **hides** the file. The file is still in the sheet below, so it's still downloaded with the image.
- That's also why **a password deleted in a later layer can still be recovered** (lesson 02, chapter 3).

### See a layer with your own eyes

```bash
# Start a container from plain Alpine, add one file, delete another
docker run --name layer-demo alpine:3.20 sh -c "echo hi > /new.txt; rm /etc/motd"

# List the changes: A = added, C = changed, D = deleted
docker diff layer-demo

# Save those changes as a new layer on top of Alpine
docker commit layer-demo my-layer:v1

# Show the layers: yours on top, Alpine's below
docker history my-layer:v1

# Clean up
docker rm layer-demo
docker rmi my-layer:v1
```

You'll see `A /new.txt` and `D /etc/motd`. **That list is the layer.** A `RUN` line does the same thing: run the command in a temporary container, save what changed.

```bash
# The big gcc layer is still in hello:delete, even after the delete step
docker history hello:delete
```

### The old trick: delete in the same `RUN`

A layer is saved at the **end** of its instruction, so what is created and deleted inside **one** `RUN` is never saved:

```dockerfile
FROM alpine:3.20
COPY hello.c .
RUN apk add --no-cache gcc musl-dev && gcc hello.c -o /hello && apk del gcc musl-dev
CMD ["/hello"]
```

It works, but:
- `hello.c` still stays (the `COPY` made its own layer)
- the cache works badly: change one line of code and `gcc` is installed again
- you must remember everything to delete, in one long command

> **Rule:** layers only add. Deleting in a later layer hides files, it doesn't remove them.

---

## 2. Multi-stage builds

### 🔴 Problem: the build tools ship to production

To **build** `rides-api` you need the TypeScript compiler, the type definitions and `src/`. To **run** it you only need Node and the compiled `dist/`. With one stage, everything used to build stays in the image (and as section 1 showed, `rm` can't fix that).

### 🟢 Solve: two `FROM` lines

```bash
# BEFORE: one stage, gcc stays in the image
cat > Dockerfile.before <<'EOF'
FROM alpine:3.20
RUN apk add --no-cache gcc musl-dev
COPY hello.c .
RUN gcc hello.c -o /hello
CMD ["/hello"]
EOF

# AFTER: compile in stage 1, keep only the result in stage 2
cat > Dockerfile.after <<'EOF'
FROM alpine:3.20 AS build
RUN apk add --no-cache gcc musl-dev
COPY hello.c .
RUN gcc hello.c -o /hello

FROM alpine:3.20
COPY --from=build /hello /hello
CMD ["/hello"]
EOF

# Build both
docker build -f Dockerfile.before -t hello:before .
docker build -f Dockerfile.after -t hello:after .

# Both print the same line
docker run --rm hello:before
docker run --rm hello:after

# Compare the sizes: "before" well over 100 MB, "after" around 10 MB
docker images hello

# The same check on both: is there a gcc layer?
docker history hello:before
docker history hello:after
```

### 🔍 What happens, step by step

1. Docker starts from an empty Alpine, installs `gcc`, compiles. `/hello` exists **in stage 1**.
2. The second `FROM` starts **another empty Alpine**: no `gcc`, no `hello.c`, no `/hello`.
3. `COPY --from=build` brings over **one file**, `/hello`.
4. **Only the last stage** is saved as `hello:after`. Stage 1 isn't part of it.

```
 STACK 1 (build)                 STACK 2 (final image)

 sheet 3: + /hello   ─────────►  sheet 1: + /hello
 sheet 2: + hello.c              base:    Alpine
 sheet 1: + gcc (big)
 base:    Alpine

 NOT in the image                this is what you ship
```

You can't remove the `gcc` sheet from stack 1. So you **leave the whole stack behind**, and stack 2 never had `gcc` in it. Instead of *removing what you don't want*, you start clean and *copy only what you want*.

| | One stage | One stage + `rm` | Multi-stage |
|---|---|---|---|
| Is `gcc` visible in the container? | Yes | No | No |
| Is `gcc` still inside the image? | Yes | **Yes, hidden** | **No** |
| Image size | Big | Big | **Small** |

**What gets better:** faster pulls (every Kubernetes node downloads the image before starting your pod), less to attack (no compiler or source in production), and stage 1 can be messy because none of it ships.
**What doesn't change:** the program behaves the same, and the first build isn't faster. Speed comes from the cache.

> **Rule:** build in one image, ship another.

---

## 3. `dist/` and `/venv`: the thing that crosses between stages

### `dist/` (rides-api, TypeScript)

`dist` = **distribution**: the folder with the **compiled** code, the one that runs.

```
 src/server.ts   ── npm run build (runs tsc) ──►   dist/server.js
 what you write                                    what Node runs
```

- `tsc` is the TypeScript compiler: it checks the types, removes them, writes plain JavaScript.
- The name is set in `tsconfig.json` (`"outDir": "dist"`). Other projects use `build` or `out`.
- It's generated, so it's in `.gitignore`: you can always recreate it from `src/`.

```bash
# List the compiled files in the real image
docker run --rm rides-api:v1 ls /app/dist

# Read the generated JavaScript: same code as src/server.ts, without the types
docker run --rm rides-api:v1 head -n 20 /app/dist/server.js
```

### `/venv` (dispatch, Python)

Python has no compile step, but packages must be **installed**. A **virtual environment** (`python -m venv /venv`) is one self-contained folder holding all installed packages. In [`services/dispatch/Dockerfile`](../services/dispatch/Dockerfile), stage 1 fills `/venv` and stage 2 copies only that folder:

```
 STAGE 1: build (python:3.12.8-slim)        STAGE 2: runtime (python:3.12.8-slim)
 python -m venv /venv                       useradd app (uid 1000)
 COPY requirements.txt                      COPY --from=build /venv  ◄── only this crosses
 pip install ──► /venv filled ────────────► COPY worker.py
                                            USER app
                                            CMD ["python", "worker.py"]
```

With only `redis` (pure Python), stage 1 leaves little behind: most of the gain comes from `-slim`. The split matters for packages that need a C compiler to install, like the Postgres driver later.

| | rides-api (TypeScript) | dispatch (Python) |
|---|---|---|
| Build tool left behind | TypeScript compiler, `src/` | pip's work, `requirements.txt` |
| What crosses | `dist/` | `/venv` |
| Small base | `node:22.11.0-alpine` | `python:3.12.8-slim` |

> **Honest note on numbers:** `rides-api` went from 417 MB to 54 MB. Most of that came from switching to `-alpine`; multi-stage removed the build tools on top.

---

## 4. Layer vs stage vs image

| | Layer | Stage | Image |
|---|---|---|---|
| **What it is** | File changes from **one instruction** | A **whole stack of layers** | **The last stage** |
| **Created by** | `RUN`, `COPY`, `ADD` | each `FROM` | `docker build` |
| **Starts from** | the layer below it | a base image (or another stage) | – |

```
 Dockerfile                                       What you get
 ───────────────────────────────                  ─────────────────────
 FROM node AS build     ┐
 RUN npm ci             │ STAGE 1                 stays in build cache
 COPY src               │ (a stack of layers)     (not shipped)
 RUN npm run build      ┘
        │
        │  COPY --from=build   (only dist/ crosses)
        ▼
 FROM node AS runtime   ┐
 RUN npm ci --omit=dev  │ STAGE 2, the last       ──►  rides-api:v1
 COPY dist/             │ (a new stack)                (shipped)
 CMD node dist/...      ┘
```

**Why layers add size but stages don't:** an image is **one** stack, the last stage's. Every layer in that stack counts. Stage 1 has size too, but it's a **different** stack, so it isn't in the image. It isn't free though: its layers stay in the **build cache** on `k8s-dev`'s disk (`docker system df` shows it). They just never get pushed or pulled.

> **Rule:** an instruction makes a layer, `FROM` starts a new stage, only the last stage ships.

---

## 5. Which stages get built?

**Every stage the last stage needs, and only those.** Docker starts at the last stage and works backwards: "what do I need to make this?"

```
 docker build -t my-site .

 1. Goal: the last stage (web server)
              │ it has: COPY --from=build /app/dist ...
              ▼
 2. "I need dist/ from build" ──► runs the build stage ──► dist/ created
              │
              ▼
 3. Copies dist/ into the web server stage
              │
              ▼
 4. Saves ONLY the web server stage as my-site
```

So yes, **your code still gets compiled**. "Only the last stage ships" is about what's **in the image**, not about what **runs**.

| Stage | Runs? | In the image? |
|---|---|---|
| `build` (compiles) | **Yes**, the last stage copies from it | No, only `dist/` |
| web server (last) | **Yes** | **Yes** |
| a `test` stage nothing uses | No, skipped | No |

### `--target`: stop at a given stage

You don't need it for normal builds. It's for when **one Dockerfile must produce different images**:

```dockerfile
FROM node:22.11.0-alpine AS build
# ...install everything, compile...

# Starts FROM build, so it already has the tools and code
FROM build AS test
RUN npm test

FROM node:22.11.0-alpine AS runtime
# ...copy only dist...
```

```bash
# Run the tests: if one fails, the build fails
docker build --target test .

# Build the image you deploy (the test stage is skipped: runtime doesn't need it)
docker build -t rides-api:v1 .
```

| Use | Why stop at that stage |
|---|---|
| **Tests in CI** (K6, GitHub Actions) | Tests need tools you don't want in production |
| **Dev image** | Developers want the compiler and auto-reload |
| **Debugging** | Look inside the build stage to see what it produced |

### See it on `rides-api`

```bash
# Go to the service folder (adjust if you cloned elsewhere)
cd ~/rideops/services/rides-api

# Build stage 1 alone, and the normal image
docker build --target build -t rides-api:workshop .
docker build -t rides-api:v1 .

# Stage 1 has the source and the compiler...
docker run --rm rides-api:workshop ls /app /app/node_modules

# ...the final image has neither ("No such file or directory" is the good answer)
docker run --rm rides-api:v1 ls /app
docker run --rm rides-api:v1 ls /app/node_modules/typescript

# Is there an "npm run build" layer? Stage 1: yes. Final image: prints nothing
docker history --no-trunc rides-api:workshop | grep "npm run build"
docker history --no-trunc rides-api:v1 | grep "npm run build"
```

---

## Questions I asked (and the answers)

**Isn't each stage automatically given the previous stage's output?**
No. A stage starts from its own `FROM` and gets **nothing** automatically. It only receives what you take with `COPY --from=<stage>`, from **any** earlier stage, not only the previous one.

**What's the point of building only stage 1 with `--target`?**
In everyday use, none: you just `docker build`. I used it to **inspect** the build stage. Real uses: test stage in CI, dev image, debugging (section 5).

**What is `dist`?**
The compiled JavaScript that Node runs (section 3).

**Is there no delete command in a Dockerfile?**
There is (`RUN rm`), but it only hides files in a new layer; the image doesn't shrink. Only deleting in the **same** `RUN` avoids saving them. Multi-stage is the clean way (section 1).

**How can layers add size, but stages not?**
The image is only the last stage's stack. Earlier stages are separate stacks left in the build cache (section 4).

**If I build by default, does the compile stage still run?**
Yes, because the last stage copies from it. Only stages nothing needs are skipped (section 5).

**Why did the naive `dispatch` build take so long?**
Almost all of it was downloading and unpacking `python:3.12.8` (~1 GB: Debian + compilers + Python). The worker uses none of that, which is exactly the problem `-slim` + multi-stage solve. The second build is fast: the base is cached.

---

## Rules to keep

1. Layers only add. Deleting later hides, it doesn't remove.
2. Build in one image, ship another.
3. An instruction makes a layer, `FROM` starts a stage, only the last stage ships.
4. A stage runs if the last stage needs it.
5. Speed comes from the cache; size comes from the base image + multi-stage.

## Cleanup

```bash
# Remove the experiment images and the scratch folder
docker rmi hello:before hello:after hello:delete rides-api:workshop
rm -rf ~/dx/ms
```

## To read more

- [How image layers and the build cache work](https://docs.docker.com/learn/content/how-image-layers-and-the-build-cache-work/) (Docker docs)
- [Shrink your image with multi-stage builds](https://docs.docker.com/learn/content/shrink-your-image-with-multi-stage-builds/) (Docker docs)
- [How containers work: overlayfs](https://jvns.ca/blog/2019/11/18/how-containers-work--overlayfs/) (Julia Evans), the Linux side of stacking layers
