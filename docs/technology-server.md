# Technology Server

Diagrams of the Technology Server module: `apps/backend/src/technology-server/` and
`apps/web/src/pages/OrchestratorPage.tsx`. They are drawn from the committed source code, so all
class, field, method and file names match the repository.

## 1. Use case diagram

```mermaid
flowchart LR
  operator(["Operator"])

  subgraph ts["Technology Server"]
    direction LR
    ucImages(["View local images"])
    ucCreate(["Create experiment"])
    ucStart(["Start run"])
    ucStop(["Stop run"])
    ucActive(["View active run and container status"])
    ucHistory(["View run history"])
  end

  operator --> ucImages
  operator --> ucCreate
  operator --> ucStart
  operator --> ucStop
  operator --> ucActive
  operator --> ucHistory
```

The Operator is the only human actor of the module and reaches all six use cases through the web
interface.

## 2. Sequence diagram: Start run

```mermaid
sequenceDiagram
  autonumber
  actor OP as Operator
  participant UI as Web UI
  participant R as ts.routes
  participant S as ExperimentService
  participant DB as SQLite
  participant RED as Redis hil:control
  participant DM as DockerManager
  participant DE as Docker Engine

  OP->>UI: click Start on an experiment
  UI->>R: POST /api/experiments/:id/start
  R->>S: startRun(experimentId)
  S->>DB: SELECT the experiment and look for a run with status running
  alt experiment not found or another run is active
    S-->>R: throw ServiceError 404 / 409
    R-->>UI: JSON error with the status code
  else experiment is valid
    S->>DB: INSERT INTO runs with status running
    S->>RED: publish run-started with runId and deadlineMs
    S->>DM: startRunContainers(runId, sensorTag, adcsTag)
    DM->>DE: create and start hil-{runId}-sensor, then hil-{runId}-adcs on hil-net
    alt one of the containers does not start
      DE-->>DM: container error
      DM-->>S: throw the error after rolling back the sensor container
      S->>DB: UPDATE runs SET status = failed and stopped_at
      S->>RED: publish run-stopped with runId
      S-->>R: rethrow the error
      R-->>UI: 503 when Docker is unavailable, otherwise 500
    else both containers are running
      DE-->>DM: container IDs
      DM-->>S: sensorContainerId and adcsContainerId
      S->>DB: UPDATE runs with sensor_container_id and adcs_container_id
      S-->>R: Run with status running
      R-->>UI: 200 with the Run JSON
      UI->>R: GET /api/runs/active and GET /api/runs
    end
  end
```

The run is inserted, `run-started` is published, the containers are started and only then are the
container IDs saved, so the Model Time Manager knows the deadline before the first packet arrives and
a failed start leaves no half-configured run behind.

## 3. Sequence diagram: Stop run and backend restart reconciliation

```mermaid
sequenceDiagram
  autonumber
  actor OP as Operator
  participant UI as Web UI
  participant R as ts.routes
  participant S as ExperimentService
  participant DB as SQLite
  participant RED as Redis hil:control
  participant DM as DockerManager
  participant DE as Docker Engine

  OP->>UI: click Stop on the active run
  UI->>R: POST /api/runs/:id/stop
  R->>S: stopRun(runId)
  S->>DB: SELECT the run
  alt run not found or not running
    S-->>R: throw ServiceError 404 / 409
    R-->>UI: JSON error with the status code
  else run is running
    S->>DM: stopRunContainers(runId)
    DM->>DE: list containers labelled hil.run=runId
    DM->>DE: stop and remove every matching container
    S->>RED: publish run-stopped with runId
    S->>DB: UPDATE runs SET status = stopped and stopped_at
    S-->>R: Run with status stopped
    R-->>UI: 200 with the Run JSON
    UI->>R: GET /api/runs/active and GET /api/runs
  end
```

Stopping a run removes the containers first, then publishes `run-stopped` and only afterwards
updates the row to `stopped`. This means a stopped run never has live containers. If the backend
dies between container removal and the database update, the startup reconciliation (see next
diagram) marks the run `failed` and removes any leftover containers.

```mermaid
sequenceDiagram
  autonumber
  participant S as ExperimentService
  participant DM as DockerManager
  participant DE as Docker Engine
  participant DB as SQLite
  participant RED as Redis hil:control

  note over S,DM: the constructor calls reconcileStaleRuns() in the background
  S->>DM: checkDockerAvailable()
  DM->>DE: ping
  alt Docker is not reachable
    DM-->>S: DockerUnavailableError
    note over S,DM: log a warning and return, the backend keeps running
  else Docker is reachable
    S->>DB: SELECT id FROM runs WHERE status = 'running'
    loop every stale run
      S->>DM: stopRunContainers(runId)
      DM->>DE: stop and remove containers labelled hil.run=runId
      S->>DB: UPDATE runs SET status = failed and stopped_at
      S->>RED: publish run-stopped with runId
    end
    S->>DM: listLabelledContainers()
    DM->>DE: list all containers with the hil.run label
    DM-->>S: containers
    loop every container whose run is not running
      S->>DM: stopAndRemoveContainer(containerId)
    end
  end
```

After a backend restart every run still marked `running` is marked `failed` with its containers
removed, and every container whose run is not running in the database is removed as an orphan.

## 4. Class diagram: Core classes

```mermaid
classDiagram
  direction TB

  class Error

  class DockerUnavailableError {
    +statusCode: number
    +constructor(message: string)
  }

  class ServiceError {
    +statusCode: number
    +constructor(statusCode: number, message: string)
  }

  class DockerManager {
    -docker: Docker
    -networkName: string
    -redisUrl: string
    +constructor(socketPath?: string)
    +checkDockerAvailable() void
    +ensureNetwork() void
    +listImages() ImageInfo[]
    +startRunContainers(runId: string, sensorTag: string, adcsTag: string) ContainerIdPair
    +stopRunContainers(runId: string) void
    +getContainerStatuses(runId: string) ContainerStatus[]
    +listLabelledContainers() LabelledContainer[]
    +stopAndRemoveContainer(containerId: string) void
  }

  class ExperimentService {
    -db: Database.Database
    -docker: DockerManager
    -redis: Redis
    +constructor(db: Database.Database, docker: DockerManager, redisUrl: string)
    +close() void
    +createExperiment(req: CreateExperimentRequest) Experiment
    +listExperiments() Experiment[]
    +startRun(experimentId: string) Run
    +stopRun(runId: string) Run
    +listRuns() RunWithExperimentName[]
    +getActiveRun() ActiveRun | null
    +listImages() ImageInfo[]
  }

  class registerTechnologyServer {
    <<route registration function>>
    +app: FastifyInstance
    +db: Database
    +docker: DockerManager
    +redisUrl: string
    +service: ExperimentService
    +GET /api/images ImageInfo[]
    +GET /api/experiments Experiment[]
    +POST /api/experiments Experiment
    +POST /api/experiments/:id/start Run
    +POST /api/runs/:id/stop Run
    +GET /api/runs RunWithExperimentName[]
    +GET /api/runs/active ActiveRun | null
  }

  class Experiment {
    <<interface>>
  }
  class Run {
    <<interface>>
  }
  class ActiveRun {
    <<interface>>
  }
  class ImageInfo {
    <<interface>>
  }
  class ContainerInfo {
    <<interface>>
  }
  class CreateExperimentRequest {
    <<interface>>
  }
  class ControlMessage {
    <<type>>
  }
  class ContainerIdPair {
    <<type>>
    +sensorContainerId: string
    +adcsContainerId: string
  }
  class ContainerStatus {
    <<type>>
    +name: string
    +id: string
    +state: string
  }
  class LabelledContainer {
    <<type>>
    +Id: string
    +Names: string[]
    +Labels: Record<string,string>
    +State: string
  }
  class RunWithExperimentName {
    <<type>>
    +experimentName: string
  }

  Error <|-- DockerUnavailableError
  Error <|-- ServiceError
  Run <|-- ActiveRun

  ExperimentService --> DockerManager : uses
  ExperimentService ..> ServiceError : throws
  ExperimentService ..> Experiment : returns
  ExperimentService ..> Run : returns
  ExperimentService ..> ActiveRun : returns
  ExperimentService ..> ImageInfo : returns
  ExperimentService ..> ControlMessage : publishes
  ExperimentService ..> RunWithExperimentName : returns

  DockerManager ..> DockerUnavailableError : throws
  DockerManager ..> ImageInfo : returns
  DockerManager ..> ContainerIdPair : returns
  DockerManager ..> ContainerStatus : returns
  DockerManager ..> LabelledContainer : returns

  registerTechnologyServer ..> ExperimentService : creates
  registerTechnologyServer ..> DockerManager : creates
  registerTechnologyServer ..> ServiceError : error handler
  registerTechnologyServer ..> DockerUnavailableError : error handler

  note for DockerUnavailableError "statusCode is fixed to 503"
  note for DockerManager "startRunContainers resolves sensorContainerId and adcsContainerId.\ngetContainerStatuses returns name, id and state per container.\nlistLabelledContainers returns Id, Names, Labels and State."
  note for ExperimentService "reconcileStaleRuns, publishControl and validateTags are private.\nlistRuns returns Run plus experimentName for every row."
  note for registerTechnologyServer "registerTechnologyServer(app, db) creates one DockerManager and one ExperimentService and registers the six Technology Server routes."
```

The core class diagram shows only the module's own classes with their public methods, the route
registration function, and shared types as name-only boxes where relations need them.

## 5. Class diagram: Data types

```mermaid
classDiagram
  direction LR

  class Experiment {
    <<interface>>
    +id: string
    +name: string
    +sensorVersion: string
    +adcsVersion: string
    +deadlineMs: number
    +createdAt: string
  }

  class Run {
    <<interface>>
    +id: string
    +experimentId: string
    +status: RunStatus
    +startedAt: string
    +stoppedAt: string | null
    +sensorContainerId: string | null
    +adcsContainerId: string | null
    +violationCount: number
  }

  class RunStatus {
    <<type>>
    running | stopped | failed
  }

  class ActiveRun {
    <<interface>>
    +containers: ContainerInfo[]
  }

  class ImageInfo {
    <<interface>>
    +repository: string
    +tag: string
    +id: string
  }

  class ContainerInfo {
    <<interface>>
    +node: NodeName
    +containerId: string
    +containerName: string
    +status: 'created' | 'running' | 'exited' | 'unknown'
  }

  class CreateExperimentRequest {
    <<interface>>
    +name: string
    +sensorVersion: string
    +adcsVersion: string
    +deadlineMs: number
  }

  class NodeName {
    <<type>>
    sensor-sim | adcs-computer
  }

  Run <|-- ActiveRun
  ActiveRun *-- ContainerInfo : containers
  ContainerInfo ..> NodeName : node
```

The data type diagram shows all shared types used by the Technology Server module with their complete
field lists, exactly as defined in `packages/shared/src/experiment.types.ts`.

## 6. Deployment diagram of the whole system

```mermaid
flowchart LR
  subgraph HOST["Developer machine (host)"]
    browser["Browser"]
    vite["Vite dev server<br/>port 5173<br/>proxies /api and /ws"]
    sock["/var/run/docker.sock"]
  end

  subgraph DOCKER["Docker Engine"]
    subgraph NET["network hil-net"]
      redis[("hil-redis<br/>redis:7-alpine<br/>port 6379")]
      subgraph BACKEND["hil-backend container<br/>port 3000"]
        fastify["Fastify server<br/>ts.routes and mtm.routes"]
      end
      sensor["hil-{runId}-sensor<br/>hil-sensor-sim:tag<br/>created per run"]
      adcs["hil-{runId}-adcs<br/>hil-adcs-computer:tag<br/>created per run"]
    end
    vol[("volume ./data<br/>hil_platform.db")]
  end

  browser -- HTTP --> vite
  vite -- "/api and /ws" --> fastify
  sensor -- "publish hil:sensors" --> redis
  redis -- "deliver hil:sensors" --> adcs
  redis -- "deliver hil:sensors" --> fastify
  adcs -- "publish hil:adcs" --> redis
  redis -- "deliver hil:adcs" --> fastify
  fastify -- "publish hil:control" --> redis
  redis -- "deliver hil:control" --> sensor
  fastify -. "bind mount" .-> sock
  sock -. "Docker API" .-> DOCKER
  fastify -. "./data:/data" .-> vol
```

Only the browser and the Vite dev server run on the host; the backend, Redis and the two run
containers share the `hil-net` network, and the backend reaches the Docker Engine through the mounted
socket so that a run container pair can be created per run. The sensor simulator publishes to
`hil:sensors`; Redis delivers those packets to both the ADCS computer (which subscribes to
`hil:sensors` and replies on `hil:adcs`) and the backend (for Model Time Manager monitoring).