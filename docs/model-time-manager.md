# Model Time Manager

Diagrams of the Model Time Manager module: `apps/backend/src/model-time-manager/` and
`apps/web/src/pages/MonitoringPage.tsx`. They are drawn from the committed source code, so all class,
field, method and file names match the repository.

## 1. Use case diagram

```mermaid
flowchart LR
  operator(["Operator"])
  sensor(["Sensor simulator"])
  adcs(["ADCS computer"])

  subgraph mtm["Model Time Manager"]
    direction LR
    ucWatch(["Watch live telemetry"])
    ucLag(["Simulate network lag"])
    ucViol(["View violations"])
  end

  operator --> ucWatch
  operator --> ucLag
  operator --> ucViol
  sensor -. "publishes hil:sensors" .-> ucWatch
  adcs -. "publishes hil:adcs" .-> ucWatch
```

The Operator watches the live stream, injects lag and reads the violation history, while the two
simulators are supporting actors that only publish the packets the module observes.

## 2. Sequence diagram: Packet processing

```mermaid
sequenceDiagram
  autonumber
  participant SN as sensor-sim
  participant RD as Redis
  participant BL as BusListener
  participant MC as MetricsCalculator
  participant DM as DeadlineMonitor
  participant DB as SQLite
  participant MR as mtm.routes
  participant WS as WebSocket clients

  note over SN,RD: every 100 ms, sentTimestampMs is taken with nowMs() first
  SN->>RD: publish hil:sensors
  RD->>BL: message on hil:sensors
  note over BL: recvTimeMs is taken as the first statement
  BL->>MC: update(packet, recvTimeMs)
  note over BL,MC: D_i = t_recv,i - t_send,i and J_i = |D_i - D_(i-1)|
  MC-->>BL: NodeMetrics with delay, jitter, averages and lost count
  BL->>DM: check(activeRunId, activeDeadlineMs, source node, sequence number, delayMs)
  alt delayMs > deadlineMs
    DM->>DB: INSERT INTO deadline_violations and increment runs.violation_count
    DM-->>BL: ViolationRecord
    BL-->>MR: violation event (via onViolation callback)
    MR-->>WS: alert message immediately
  else delayMs <= deadlineMs
    DM-->>BL: null
  end
  loop every 150 ms while a client is connected
    MR->>BL: getSnapshot()
    BL-->>MR: NodeMetrics per node
    MR-->>WS: metrics message with the nodes snapshot
  end
```

Every received packet is passed once through `MetricsCalculator` for delay, jitter and loss, then
through `DeadlineMonitor`; `DeadlineMonitor.check` returns `null` when `delayMs <= deadlineMs` and
writes to SQLite only on a violation. Violations are pushed to the browser at once via the
`onViolation` callback registered by `mtm.routes`. The metrics snapshot is pushed every 150 ms
defined by `WS_PUSH_INTERVAL_MS` in `mtm.routes.ts` by a timer that calls `busListener.getSnapshot()`
and sends 'metrics' messages. Packets from `hil:adcs` go through the same path (subscribed by
`BusListener` and processed identically).

## 3. Sequence diagram: Inject lag

```mermaid
sequenceDiagram
  autonumber
  actor OP as Operator
  participant UI as Web UI
  participant R as mtm.routes
  participant RED as Redis hil:control
  participant SN as sensor-sim

  OP->>UI: click Simulate Network Lag
  UI->>R: POST /api/telemetry/inject-lag with delayMs and durationMs
  alt body outside the allowed ranges
    R-->>UI: 400 error
  else body is valid
    R->>RED: publish inject-lag with delayMs and durationMs
    alt publishing fails
      R-->>UI: 503 error
    else publish succeeded
      R-->>UI: 202 accepted
      RED->>SN: message on hil:control
      note over SN: artificialDelayMs is increased for durationMs, after sentTimestampMs was taken
    end
  end
```

The injected lag is a control message only: `mtm.routes` publishes it to `hil:control`, the sensor
adds the delay after the packet timestamp, and the extra latency reappears in the metrics.

## 4. Class diagram: Core classes

```mermaid
classDiagram
  direction TB

  class TypedEventEmitter {
    -listeners: Map
    +on(event: string, listener: Function) void
    +off(event: string, listener: Function) void
    +emit(event: string, ...args: any[]) void
  }

  class BusListener {
    -subscriber: Redis
    -calculator: MetricsCalculator
    -monitor: DeadlineMonitor
    -emitter: TypedEventEmitter
    -activeRunId: string | null
    -activeDeadlineMs: number | null
    -shuttingDown: boolean
    +constructor(redisUrl: string, db: Database)
    +start() void
    +stop() void
    +getSnapshot() NodeMetricsMap
    +getActiveRunId() string | null
    +getActiveDeadlineMs() number | null
    +onMetricsUpdated(listener: Function) void
    +onViolation(listener: Function) void
    +offMetricsUpdated(listener: Function) void
    +offViolation(listener: Function) void
  }

  class MetricsCalculator {
    -states: Map
    +constructor()
    +reset() void
    +update(packet: TelemetryPacket, recvTimeMs: number) NodeMetrics
    +markViolation(sourceNode: NodeName, violationTimeMs: number) void
    +getSnapshot(nowMs: number) NodeMetricsMap
  }

  class DeadlineMonitor {
    -insertViolationStmt: PreparedStatement
    -updateRunViolationCountStmt: PreparedStatement
    -log: Function
    +constructor(db: Database, log?: Function)
    +check(runId: string, deadlineMs: number, result: CheckInput) ViolationRecord | null
  }

  class registerModelTimeManager {
    <<route registration function>>
    +app: FastifyInstance
    +db: Database
    +redisUrl: string
    +publisher: Redis
    +busListener: BusListener
    +wsClients: Set
    +pushTimer: NodeJS.Timeout
    +startPushTimer() void
    +stopPushTimer() void
    +onViolation(alert: AlertMessage) void
    +GET /ws/telemetry
    +GET /api/telemetry/violations ViolationRecord[]
    +POST /api/telemetry/inject-lag InjectLagResponse
  }

  class NodeMetrics {
    <<interface>>
  }
  class TelemetryStreamMessage {
    <<type>>
  }
  class ViolationRecord {
    <<interface>>
  }
  class ControlMessage {
    <<type>>
  }
  class TelemetryPacket {
    <<interface>>
  }
  class NodeName {
    <<type>>
  }
  class Database {
    <<external>>
  }
  class Redis {
    <<external>>
  }
  class EventMap {
    <<internal>>
  }
  class NodeState {
    <<internal>>
  }
  class NodeMetricsMap {
    <<type>>
  }
  class CheckInput {
    <<type>>
    +sourceNode: NodeName
    +sequenceNumber: number
    +delayMs: number
  }
  class AlertMessage {
    <<type>>
  }
  class InjectLagResponse {
    <<type>>
    +accepted: boolean
  }
  class PreparedStatement {
    <<external>>
  }

  BusListener --> TypedEventEmitter : creates
  BusListener --> MetricsCalculator : uses
  BusListener --> DeadlineMonitor : uses
  BusListener ..> TelemetryPacket : parses
  BusListener ..> ControlMessage : parses
  BusListener ..> NodeMetrics : emits
  BusListener ..> TelemetryStreamMessage : emits alerts

  MetricsCalculator ..> NodeMetrics : returns
  MetricsCalculator ..> TelemetryPacket : reads
  MetricsCalculator ..> NodeState : manages

  DeadlineMonitor ..> ViolationRecord : returns
  DeadlineMonitor ..> PreparedStatement : uses

  registerModelTimeManager --> BusListener : creates and starts
  registerModelTimeManager ..> TelemetryStreamMessage : pushes
  registerModelTimeManager ..> ViolationRecord : returns
  registerModelTimeManager ..> ControlMessage : publishes
  registerModelTimeManager ..> InjectLagResponse : returns

  note for BusListener "listeners receive NodeMetrics with sourceNode, or an alert of type TelemetryStreamMessage.\nEventMap declares the metrics-updated and violation events."
  note for MetricsCalculator "NodeState keeps the last delay, the 50 packet windows, the packet and lost counters and the last violation time."
  note for DeadlineMonitor "log is an optional function with level, message and meta.\ncheck writes the row and increments runs.violation_count."
  note for registerModelTimeManager "registerModelTimeManager(app, db) creates the Redis publisher and the BusListener and registers the three routes."
  note for TelemetryStreamMessage "metrics variant: runId, deadlineMs, serverTime, nodes.\nalert variant: runId, sourceNode, sequenceNumber, delayMs, deadlineMs, detectedAt."
  note for NodeMetrics "deadlineStatus is OK or VIOLATION, based on a 2 second window"
  note for TelemetryPacket "payload is roll, pitch and yaw in degrees"
```

The core class diagram shows only the module's own classes with their public methods, the route
registration function, and shared types as name-only boxes where relations need them. Private fields
and methods are omitted.

## 5. Class diagram: Data types

```mermaid
classDiagram
  direction LR

  class NodeMetrics {
    <<interface>>
    +delayMs: number
    +jitterMs: number
    +avgDelayMs: number
    +avgJitterMs: number
    +packetCount: number
    +lostCount: number
    +lastSequenceNumber: number
    +deadlineStatus: 'OK' | 'VIOLATION'
  }

  class TelemetryStreamMessage {
    <<type>>
    +type: 'metrics' | 'alert'
    +runId: string | null
    +deadlineMs: number | null
    +serverTime: string
    +nodes: Partial<Record<NodeName, NodeMetrics>>
    +sourceNode: NodeName
    +sequenceNumber: number
    +delayMs: number
    +deadlineMs: number
    +detectedAt: string
  }

  class ViolationRecord {
    <<interface>>
    +id: string
    +runId: string
    +sourceNode: NodeName
    +sequenceNumber: number
    +delayMs: number
    +deadlineMs: number
    +detectedAt: string
  }

  class ControlMessage {
    <<type>>
    +type: 'run-started' | 'run-stopped' | 'inject-lag'
    +runId: string
    +deadlineMs: number
    +delayMs: number
    +durationMs: number
  }

  class TelemetryPacket {
    <<interface>>
    +packetId: string
    +runId: string
    +sequenceNumber: number
    +sourceNode: NodeName
    +targetNode: NodeName
    +sentTimestampMs: number
    +payload: Payload
  }

  class Payload {
    <<type>>
    +roll: number
    +pitch: number
    +yaw: number
  }

  class NodeName {
    <<type>>
    sensor-sim | adcs-computer
  }

  TelemetryStreamMessage ..> NodeMetrics : nodes
  TelemetryStreamMessage ..> NodeName : sourceNode
  ViolationRecord ..> NodeName : sourceNode
  ControlMessage ..> NodeName : run-started/run-stopped
  TelemetryPacket ..> NodeName : sourceNode, targetNode
  TelemetryPacket ..> Payload : payload
```

The data type diagram shows all shared types used by the Model Time Manager module with their
complete field lists, exactly as defined in `packages/shared/src/telemetry.types.ts`. The
`TelemetryStreamMessage` is a discriminated union; both variants are shown with all fields for
clarity.

## 6. Deployment diagram of the whole system

```mermaid
flowchart LR
  subgraph HOST["Developer machine (host)"]
    browser["Browser<br/>Monitoring page"]
    vite["Vite dev server<br/>port 5173<br/>proxies /api and /ws"]
    sock["/var/run/docker.sock"]
  end

  subgraph DOCKER["Docker Engine"]
    subgraph NET["network hil-net"]
      redis[("hil-redis<br/>redis:7-alpine<br/>port 6379")]
      subgraph BACKEND["hil-backend container<br/>port 3000"]
        fastify["Fastify server<br/>ts.routes and mtm.routes"]
        bus["Model Time Manager<br/>BusListener<br/>MetricsCalculator<br/>DeadlineMonitor<br/>subscribed to the bus"]
      end
      sensor["hil-{runId}-sensor<br/>hil-sensor-sim:tag<br/>created per run"]
      adcs["hil-{runId}-adcs<br/>hil-adcs-computer:tag<br/>created per run"]
    end
    vol[("volume ./data<br/>hil_platform.db")]
    dv[("deadline_violations table")]
  end

  browser -- HTTP --> vite
  vite -- "/ws/telemetry and /api" --> fastify
  fastify -- "metrics and alerts" --> vite
  vite -- "WebSocket frames" --> browser

  sensor -- "publish hil:sensors" --> redis
  adcs -- "publish hil:adcs" --> redis

  redis == "hil:sensors" ==> bus
  redis == "hil:adcs" ==> bus
  redis == "hil:control" ==> bus

  redis -- "deliver hil:sensors" --> adcs

  fastify -- "publish hil:control" --> redis
  redis -- "deliver hil:control" --> sensor

  bus -. "DeadlineMonitor writes" .-> dv
  vol --- dv
  fastify -. "bind mount" .-> sock
  sock -. "Docker API" .-> DOCKER

  classDef mtm fill:#FEF3C7,stroke:#B45309,stroke-width:2px
  class bus mtm
```

The whole stand is unchanged, but the highlighted `BusListener` inside `hil-backend` is the Model
Time Manager component: the three thick arrows are the Redis subscriptions to `hil:sensors`,
`hil:adcs` and `hil:control` that feed it, and it writes `deadline_violations` into the backend
volume. The sensor simulator publishes to `hil:sensors`; Redis delivers those packets to both the
ADCS computer (which subscribes to `hil:sensors` and replies on `hil:adcs`) and the backend (for
Model Time Manager monitoring).