# PLAN.md — Development plan

Seven short stages. Each stage ends with an acceptance check that can be run from the terminal. Details of contracts, structure and rules are in `AGENTS.md`.

The project is developed by one person directly on branch `main`, one commit per stage or fix.

| Stage | Name | Status |
| --- | --- | --- |
| 0 | Monorepo skeleton | done |
| 1 | Simulators and image versions | done |
| 2 | Backend core and database | done |
| 3 | Technology Server | done |
| 4 | Model Time Manager | done (inject-lag check pending, see below) |
| 5 | Web interface (parts A, B, C) | todo |
| 6 | Documentation artifacts | todo |

Open item for Stage 4: a clean run of the inject-lag check (see the acceptance of Stage 4) must pass before Stage 5 starts.

---

## Stage 0 — Monorepo skeleton

Tasks:
- Root `package.json` with npm workspaces (`packages/*`, `apps/*`, `simulators/*`), `tsconfig.base.json` (strict).
- Root scripts: `build`, `dev` (backend + web), `build:images`.
- `README.md` with short run instructions, `.gitignore`.
- `docker-compose.yml`: service `redis` (`redis:7-alpine`, container `hil-redis`, port 6379) and network `hil-net` declared with `name: hil-net`.
- `packages/shared`: all types and `nowMs()` from `AGENTS.md` section 6, plus experiment/run DTOs.

Acceptance:
- `docker compose up -d redis` starts Redis (`docker ps` shows `hil-redis`).
- `npm run build` passes.

---

## Stage 1 — Simulators and image versions

Tasks:
- `sensor-sim`: every 100 ms publishes a packet with random-walk roll/pitch/yaw to `hil:sensors`.
  Supports `ARTIFICIAL_DELAY_MS` (default 0), the heavy filter step (`HEAVY_FILTER_MS`) and runtime `inject-lag` from `hil:control`. Timestamp is taken before any delay.
- `adcs-computer`: listens to `hil:sensors`, computes a simple proportional control command (`-k * angle`), publishes the reply to `hil:adcs`.
- Both read `RUN_ID` and `REDIS_URL` from environment.
- Dockerfiles (context = repo root) and `npm run build:images` producing `hil-sensor-sim:v1.0`, `hil-sensor-sim:v1.1` (`SENSOR_PROFILE=heavy`) and `hil-adcs-computer:v1.0`.

Acceptance:
- `docker images` lists all three images.
- Running both containers on `hil-net` and `docker exec hil-redis redis-cli subscribe hil:sensors` shows packets about every 100 ms.

---

## Stage 2 — Backend core and database

Tasks:
- `server.ts`: Fastify, CORS, Swagger + Swagger UI at `/docs`, WebSocket plugin, graceful shutdown.
- `database.ts`: SQLite connection and table creation (see `AGENTS.md` section 10).
- Health route `GET /api/health`.
- `apps/backend/Dockerfile`: multi-stage `node:20-alpine` build with the repository root as context; builds `@hil/shared` before the backend.
- `docker-compose.yml`: add a `backend` service on `hil-net` with port `3000:3000`, volumes `/var/run/docker.sock:/var/run/docker.sock` and `./data:/data`, environment `REDIS_URL=redis://hil-redis:6379` and `DB_PATH=/data/hil_platform.db`.
- Add `data/` to `.gitignore`.

Acceptance:
- `docker compose up -d --build` starts Redis and the backend; `/docs` opens; `./data/hil_platform.db` is created with three tables.

---

## Stage 3 — Technology Server

Tasks:
- `DockerManager`: check Docker availability, ensure `hil-net`, list local images and tags, start/stop sensor and ADCS containers with a chosen tag, `RUN_ID`, `REDIS_URL` and labels, read container status.
- `ExperimentService`: create/list experiments, start a run (insert run, start containers, publish `run-started`), stop a run (stop containers, publish `run-stopped`, save result), run history, active run.
- `ts.routes.ts`: endpoints from `AGENTS.md` section 9 with JSON schemas.
- Docker unavailable -> HTTP 503.

Acceptance (via Swagger or curl):
- Create an experiment, start it, `docker ps` shows both containers on `hil-net`.
- Stop it, containers are removed, run appears in `GET /api/runs` with `stopped` status.
- With Docker Desktop closed, the API answers 503 and the server stays alive.

---

## Stage 4 — Model Time Manager

Tasks:
- `BusListener`: subscribes to `hil:sensors`, `hil:adcs`, `hil:control`; tracks the active run and deadline from control messages; detects sequence gaps.
- `MetricsCalculator`: delay, jitter, running average, lost count (per source node).
- `DeadlineMonitor`: compares delay with the deadline, writes `deadline_violations`, updates the run's `violation_count`.
- `mtm.routes.ts`: `WS /ws/telemetry` (metrics + alerts every 100–200 ms), `GET /api/telemetry/violations`, `POST /api/telemetry/inject-lag`.

Acceptance:
- With a run of `sensor-sim:v1.0` and deadline 50 ms, a WebSocket client (for example `npx wscat -c ws://localhost:3000/ws/telemetry`) receives delay/jitter values and no violations.
- With `v1.1`, or after `POST /api/telemetry/inject-lag`, violations appear in the stream and in `GET /api/telemetry/violations`.

---

## Stage 5 — Web interface (three parts, one prompt each)

**Part A: shell.** Vite + React + Tailwind setup, dark "mission control" theme, top navigation with two tabs, `api.ts` helper, proxy to backend. All UI text in English.

**Part B: Orchestrator page (Technology Server):**
- Form: experiment name, sensor version, ADCS version, deadline (ms).
- List of saved experiments with a Start button.
- Active run card: container names, IDs, real status (Running / Stopped), Stop button.
- Run history table.

**Part C: Monitoring page (Model Time Manager):**
- KPI cards: current delay, jitter, lost packets, deadline status (OK / VIOLATION).
- Two live Recharts line charts: delay (with a red dashed deadline line) and jitter.
- "Simulate Network Lag" button.
- Table of recorded deadline violations.

Acceptance:
- In the browser: create an experiment with `v1.1`, start it, see live charts, a red VIOLATION status and rows in the violations table; stop it and see it in history.

---

## Stage 6 — Documentation artifacts (separately for each module, one set per course report)

Tasks:
- Mermaid diagrams based on the REAL code, separately for each module: Use Case, Sequence (start of a run / packet processing), Class, Deployment (whole system).
- Review comments in key files for the thesis appendix ("Program listings").
- Update `README.md` with run instructions and the timing assumption (containers share one kernel clock).
- Optional (only if time allows): one `vitest` file for `MetricsCalculator` covering delay, jitter and a sequence gap.

Acceptance:
- Diagrams render in a Mermaid viewer and match class and file names in the repository.

---

## Workflow

One developer, branch `main`, no feature branches. One commit per stage or fix, with an English imperative message. Stage 5 is done in three separate prompts (A, B, C), each ending with a build and a commit.
