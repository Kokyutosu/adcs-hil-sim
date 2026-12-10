# AGENTS.md — adcs-hil-sim

Read this file fully before every task. The staged plan is in `PLAN.md`. Work ONLY on the stage or task the user names.

## 1. Project

`adcs-hil-sim` is the software part of a distributed Hardware/Software-in-the-Loop stand for testing a spacecraft attitude control computer (ADCS) against virtual sensor simulators in real time.

It is a university course project (Software Engineering) built by one developer. The code is split into two independent modules because it serves two separate course reports. Both modules share one web UI:

- **Technology Server**: experiment configurations, image versions, Docker orchestration, run history.
- **Model Time Manager**: observes the message bus, computes delay / jitter / deadline violations, streams live telemetry, stores violations.

## 2. Language rules (MANDATORY)

- ALL code comments, JSDoc, log messages, error messages, API descriptions, commit messages and EVERY piece of UI text must be in **English only**.
- Reply to the user in the language the user writes in.
- Put a short JSDoc on every exported class and every public method (what it does, not how). These comments are copied into the thesis appendix, so keep them meaningful. Add a brief "why" comment only for non-obvious logic. Never leave commented-out code.

## 3. Stack

- TypeScript (strict), Node.js 20+, npm workspaces monorepo
- Backend: Fastify, `@fastify/swagger`, `@fastify/swagger-ui`, `@fastify/websocket`, `@fastify/cors`, `dockerode`, `ioredis`, `better-sqlite3`
- Frontend: React 18, Vite, Tailwind CSS, Recharts
- Infrastructure: Docker, Redis 7 (Pub/Sub as the message bus)
- Do not add other dependencies without asking the user.

## 4. Repository structure

Keep it exactly like this. Do not create extra folders or layers.

```
adcs-hil-sim/
├── AGENTS.md
├── PLAN.md
├── README.md
├── docs/
│   ├── technology-server.md    # Mermaid diagrams of the Technology Server module
│   └── model-time-manager.md   # Mermaid diagrams of the Model Time Manager module
├── docker-compose.yml          # Redis + network hil-net
├── package.json                # npm workspaces + root scripts
├── tsconfig.base.json
├── packages/
│   └── shared/src/
│       ├── index.ts
│       ├── telemetry.types.ts  # bus packets, control messages, nowMs()
│       └── experiment.types.ts # experiment, run, API DTOs
├── apps/
│   ├── backend/src/
│   │   ├── server.ts
│   │   ├── database.ts
│   │   ├── technology-server/
│   │   │   ├── docker.manager.ts
│   │   │   ├── experiment.service.ts
│   │   │   └── ts.routes.ts
│   │   └── model-time-manager/
│   │       ├── bus.listener.ts
│   │       ├── metrics.calculator.ts
│   │       ├── deadline.monitor.ts
│   │       └── mtm.routes.ts
│   └── web/src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── api.ts
│       └── pages/
│           ├── OrchestratorPage.tsx
│           └── MonitoringPage.tsx
└── simulators/
    ├── sensor-sim/   (index.ts, Dockerfile)
    └── adcs-computer/ (index.ts, Dockerfile)
```

Small shared UI widgets may be placed in `apps/web/src/components/` only if a component is used by both pages.

## 5. Module boundaries

| Module | Belongs to it |
| --- | --- |
| Technology Server | `technology-server/`, `OrchestratorPage.tsx`, Docker images, `experiments` and `runs` tables |
| Model Time Manager | `model-time-manager/`, `MonitoringPage.tsx`, `deadline_violations` table |
| Common | `packages/shared`, `server.ts`, `database.ts`, `docker-compose.yml`, root configs, simulators |

Rules:
- Never put Docker logic into `model-time-manager/` and never put timing logic into `technology-server/`.
- The two modules must NOT import from each other. They communicate only through (a) types in `packages/shared` and (b) the Redis control channel `hil:control`.
- Keep the changes of each module inside its own folder. If a task needs a change in the other module or in a common file, mention it in the plan first.

## 6. Data contracts (live in `packages/shared`)

```ts
export type NodeName = 'sensor-sim' | 'adcs-computer';

/** Packet exchanged over the Redis bus. */
export interface TelemetryPacket {
  packetId: string;          // UUID
  runId: string;             // ID of the active run
  sequenceNumber: number;    // per source node, starts at 0, used to detect losses
  sourceNode: NodeName;
  targetNode: NodeName;
  sentTimestampMs: number;   // created with nowMs() BEFORE any artificial delay
  payload: { roll: number; pitch: number; yaw: number }; // degrees (sensor) or control command (computer)
}

/** Messages on the control channel. */
export type ControlMessage =
  | { type: 'run-started'; runId: string; deadlineMs: number }
  | { type: 'run-stopped'; runId: string }
  | { type: 'inject-lag'; delayMs: number; durationMs: number };

/**
 * Current time in milliseconds from the monotonic system clock shared by all processes
 * on the same Linux kernel (all Docker containers of the stand). It is not a UNIX
 * wall-clock time and must not be compared with timestamps from the Windows/macOS host.
 */
export const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6;
```

## 7. Timing model (Model Time Manager)

Every component that creates or compares timestamps (simulators and the backend with the Model Time Manager) must run as a Docker container of the stand, because only then they share one kernel clock. Only the web dev server runs on the host.

For every received packet, computed per `sourceNode`:
- Delay: `D_i = t_recv,i - t_send,i`
- Jitter: `J_i = |D_i - D_(i-1)|`
- Deadline violation: `D_i > deadlineMs` of the active run
- Lost packets: gaps in `sequenceNumber`

The deadline comes from the `run-started` control message. The Model Time Manager must not read the experiments table.

## 8. Redis channels

| Channel | Publisher | Subscriber |
| --- | --- | --- |
| `hil:sensors` | sensor-sim | adcs-computer, Model Time Manager |
| `hil:adcs` | adcs-computer | Model Time Manager |
| `hil:control` | backend (both modules), | sensor-sim, Model Time Manager |

Ports: Redis `6379`, backend `3000`, web dev server `5173` (Vite proxies `/api` and `/ws` to the backend).
Redis container name: `hil-redis`. The backend runs in Docker too and uses `REDIS_URL=redis://hil-redis:6379`, like the simulators. Only the web dev server on the host reaches the backend through the published port `3000`.

## 9. REST / WebSocket API

All routes must have Fastify JSON schemas (validation + Swagger at `/docs`).

Technology Server:
- `GET /api/images` — local images `hil-sensor-sim`, `hil-adcs-computer` with their tags
- `GET /api/experiments`, `POST /api/experiments` — list / create configuration
- `POST /api/experiments/:id/start` — create a run and start containers
- `POST /api/runs/:id/stop` — stop a run
- `GET /api/runs` — run history
- `GET /api/runs/active` — active run with real container statuses

Model Time Manager:
- `GET /api/telemetry/violations?runId=` — recorded deadline violations
- `POST /api/telemetry/inject-lag` — publishes `inject-lag` to `hil:control`
- `WS /ws/telemetry` — metrics and alerts, pushed every 100–200 ms

## 10. Database (SQLite file `hil_platform.db`, created on startup)

- `experiments(id, name, sensor_version, adcs_version, deadline_ms, created_at)`
- `runs(id, experiment_id, status, started_at, stopped_at, sensor_container_id, adcs_container_id, violation_count)`
- `deadline_violations(id, run_id, source_node, sequence_number, delay_ms, deadline_ms, detected_at)`

## 11. Docker rules

- Images: `hil-sensor-sim:v1.0`, `hil-sensor-sim:v1.1`, `hil-adcs-computer:v1.0`. Build context is the repository root (simulators import `packages/shared`).
- `v1.0` = stable sensor. `v1.1` = same code built with `--build-arg SENSOR_PROFILE=heavy`, which enables a heavy filter step (busy-wait of `HEAVY_FILTER_MS=65` per packet, applied after the timestamp is taken). This makes v1.1 violate a 50 ms deadline.
- The network `hil-net` is declared in `docker-compose.yml` (`name: hil-net`). `DockerManager` only checks that it exists and creates it if missing; it must not fail when it already exists.
- The backend container mounts `/var/run/docker.sock` and joins `hil-net`. Containers created by `DockerManager` attach to `hil-net` as well.
- Containers are named `hil-<runId>-sensor` / `hil-<runId>-adcs` and labelled `hil.run=<runId>`.
- If the Docker daemon is not reachable, the API returns HTTP `503` with a clear message. The backend must never crash because of it.

## 12. Code rules

- Keep it simple and readable. Prefer plain classes and functions. No dependency injection frameworks, no extra abstraction layers, no over-engineering.
- Class names are used in UML diagrams, so use exactly: `DockerManager`, `ExperimentService`, `BusListener`, `MetricsCalculator`, `DeadlineMonitor`.
- Validate all external input. Return meaningful HTTP status codes.
- Tests: do NOT add tests unless the plan stage explicitly asks for them.
- Do not create documentation files other than `README.md` and the two files in `docs/` unless asked.

## 13. Verification (after every task)

1. `npm run build` must pass with no TypeScript errors or warnings.
2. Run the acceptance check listed in the current `PLAN.md` stage and report the real result.
3. Never claim something works without running it. If something cannot be run (for example Docker is not available), say so.

## 14. Workflow

1. Before writing code, state a short plan: files to create or change.
2. Implement in small steps (1–3 files at a time), build after each step.
3. At the end report: what was done, how it was verified, what is left.
4. Do not start the next stage on your own. Do not refactor files outside the task.
5. Work directly on `main`. Do not create branches.
6. Suggest a git commit message (English, imperative) at the end of each stage; the user commits.

## 15. Debugging rules

- Never explain a bug by a platform limitation (Docker Desktop, namespaces, clocks) without proof from a command, a log or a diff.
- Do not touch the clock. `nowMs()` must stay exactly `Number(process.hrtime.bigint()) / 1e6`. Never add offsets, calibration against Redis, or `pid: host`.
- Before testing, make sure only `hil-redis` and `hil-backend` are running and the images are rebuilt (`npm run build:images`, `docker compose up -d --build`).
- If a result is not as expected, stop and report the real numbers. Do not invent a cause and do not work around the problem.
- Remove temporary `console.log` lines and test containers when the check is finished.
