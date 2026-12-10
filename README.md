# adcs-hil-sim

Software part of a distributed Hardware/Software-in-the-Loop stand for testing a
spacecraft attitude control computer (ADCS) against virtual sensor simulators in
real time.

## Requirements

- Node.js 20+
- npm 10+
- Docker with Docker Compose

## Setup

```bash
npm install
npm run build
npm run build:images
docker compose up -d --build
```

This starts two containers on the Docker network `hil-net`:

- `hil-redis` — the message bus, exposed on `localhost:6379`
- `hil-backend` — the Fastify server (Technology Server and Model Time Manager modules), exposed on `localhost:3000`

Check that it works:

- `http://localhost:3000/api/health` returns `{"status":"ok", ...}`
- `http://localhost:3000/docs` opens the Swagger UI with the whole API

The SQLite database is stored on the host in `./data/hil_platform.db`.

## Web interface

`npm run dev` starts Redis and the backend in Docker and the Vite dev server on the
host:

```bash
npm run dev
```

Open `http://localhost:5173`. The dev server proxies `/api` and `/ws` to the backend
on `http://localhost:3000`. The web UI has two tabs: Stand Control and Monitoring.

## Scripts

| Script | Description |
| --- | --- |
| `npm run build` | Build every workspace that defines a `build` script |
| `npm run build:images` | Build the simulator images `hil-sensor-sim:v1.0`, `hil-sensor-sim:v1.1` and `hil-adcs-computer:v1.0` |
| `npm run dev` | Start Redis and the backend in Docker and the web dev server on the host (`http://localhost:5173`) |

## Timing assumption

Every component that creates or compares timestamps (the simulators and the backend
with the Model Time Manager) runs as a Docker container of the stand, because only then
they share one kernel clock. Only the web dev server runs on the host.

Every timestamp is produced with `nowMs()` from `packages/shared`, which reads the
monotonic system clock with nanosecond resolution. The value is not a UNIX wall-clock
time and must not be compared with timestamps from processes on the Windows/macOS host.

## Repository layout

- `packages/shared` — telemetry and experiment types shared by all modules
- `apps/backend` — Fastify server with two independent modules: `technology-server/` (experiments, Docker orchestration) and `model-time-manager/` (delay, jitter, deadline monitoring)
- `apps/web` — React + Vite + Tailwind web interface (Mission Control dashboard), served on `http://localhost:5173` by the dev server
- `simulators/` — sensor simulator and ADCS computer
- `docker-compose.yml` — Redis message bus, backend service and the `hil-net` network
- `AGENTS.md`, `PLAN.md` — instructions and staged plan for the AI coding agent
