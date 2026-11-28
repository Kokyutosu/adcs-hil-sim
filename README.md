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
docker compose up -d redis
npm run build
```

Redis is exposed on `localhost:6379` and runs in the container `hil-redis` on the
Docker network `hil-net`.

## Scripts

| Script | Description |
| --- | --- |
| `npm run build` | Build every workspace that defines a `build` script |
| `npm run dev` | Start backend and web dev servers (added in a later stage) |
| `npm run build:images` | Build the simulator Docker images (added in Stage 1) |

## Timing assumption

Every component that creates or compares timestamps (the simulators and the backend
with the Model Time Manager) runs as a Docker container of the stand, because only then
they share one kernel clock. Only the web dev server runs on the host.

Every timestamp is produced with `nowMs()` from `packages/shared`, which reads the
monotonic system clock with nanosecond resolution. The value is not a UNIX wall-clock
time and must not be compared with timestamps from processes on the Windows/macOS host.

## Repository layout

- `packages/shared` — telemetry and experiment types shared by all modules
- `apps/` — backend and web application
- `simulators/` — sensor simulator and ADCS computer
- `docker-compose.yml` — Redis message bus and the `hil-net` network
