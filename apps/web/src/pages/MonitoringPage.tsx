import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { NodeMetrics, NodeName, TelemetryStreamMessage, ViolationRecord } from '@hil/shared';
import { apiGet, apiPost, ApiError, buildWebSocketUrl } from '../api';

/** Number of chart points kept per node (about 45 s at the 150 ms push interval). */
const MAX_POINTS_PER_NODE = 300;

/** Shortest interval between two React state updates from the stream, in milliseconds. */
const STATE_FLUSH_INTERVAL_MS = 150;

/** Delay before a closed WebSocket is reopened, in milliseconds. */
const RECONNECT_DELAY_MS = 1000;

/** Interval of the violations poll while a run is active, in milliseconds. */
const VIOLATIONS_POLL_INTERVAL_MS = 2000;

/** Number of violation rows requested from the REST API. */
const VIOLATIONS_LIMIT = 50;

/** Time the red alert strip stays visible after the last alert, in milliseconds. */
const ALERT_VISIBLE_MS = 3000;

/** Time the lag confirmation stays visible, in milliseconds. */
const LAG_CONFIRMATION_MS = 4000;

/** Default value of the injected lag delay input (ms). */
const DEFAULT_LAG_DELAY_MS = '80';

/** Default value of the injected lag duration input (ms). */
const DEFAULT_LAG_DURATION_MS = '5000';

/** Smallest lag delay accepted by the backend, in milliseconds. */
const MIN_LAG_DELAY_MS = 1;

/** Largest lag delay accepted by the backend, in milliseconds. */
const MAX_LAG_DELAY_MS = 5000;

/** Smallest lag duration accepted by the backend, in milliseconds. */
const MIN_LAG_DURATION_MS = 100;

/** Largest lag duration accepted by the backend, in milliseconds. */
const MAX_LAG_DURATION_MS = 30000;

/** Source nodes shown in the node selector, in display order. */
const NODES: readonly NodeName[] = ['sensor-sim', 'adcs-computer'];

/** Readable name of every source node. */
const NODE_LABELS: Record<NodeName, string> = {
  'sensor-sim': 'Sensor sim',
  'adcs-computer': 'ADCS computer',
};

/** Colors of the two chart series, consistent with the Mission Control theme. */
const DELAY_COLOR = '#22d3ee';
const JITTER_COLOR = '#a78bfa';
const DEADLINE_COLOR = '#ef4444';

/** Shared class names of the numeric inputs. */
const INPUT_CLASS =
  'w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none disabled:cursor-not-allowed disabled:text-slate-500';

/** Shared class names of the primary action buttons. */
const PRIMARY_BUTTON_CLASS =
  'rounded-md bg-cyan-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-cyan-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400';

/** One point of the live charts: seconds since the run started on the client clock. */
interface ChartPoint {
  t: number;
  delayMs: number;
  jitterMs: number;
}

/** Ring buffers of both source nodes. */
type NodeHistory = Record<NodeName, ChartPoint[]>;

/** Latest values pushed into React state by the throttled stream flush. */
interface StreamSnapshot {
  runId: string | null;
  deadlineMs: number | null;
  nodes: Partial<Record<NodeName, NodeMetrics>>;
  history: NodeHistory;
}

/** Run identity and client-clock start time of the run currently buffered. */
interface RunInfo {
  runId: string | null;
  deadlineMs: number | null;
  startedAtMs: number | null;
}

/** Creates an empty history for both source nodes. */
const emptyHistory = (): NodeHistory => ({ 'sensor-sim': [], 'adcs-computer': [] });

/** Rounds a millisecond value to two decimals for display and charting. */
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Converts any thrown value into a message that can be shown to the user. */
const describeError = (error: unknown): string => {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Unexpected error';
};

/** Shortens a run id for display. */
const shortId = (id: string): string => id.slice(0, 8);

/** Formats an ISO timestamp as local time, or a dash when it is empty or invalid. */
const formatTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/** Formats a millisecond value with two decimals, or a dash when it is missing. */
const formatMs = (value: number | undefined): string =>
  value === undefined ? '—' : value.toFixed(2);

/** Renders a panel with a title, an optional description and its content. */
const Panel = ({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) => (
  <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-5">
    <header className="mb-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">{title}</h2>
      {description ? <p className="mt-1 text-xs text-slate-500">{description}</p> : null}
    </header>
    {children}
  </section>
);

/** Renders a red, dismissible error banner. */
const ErrorBanner = ({ message, onDismiss }: { message: string; onDismiss: () => void }) => (
  <div
    role="alert"
    className="flex items-start justify-between gap-4 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
  >
    <p className="whitespace-pre-line">{message}</p>
    <button
      type="button"
      onClick={onDismiss}
      aria-label="Dismiss error"
      className="shrink-0 rounded px-2 py-0.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200"
    >
      Dismiss
    </button>
  </div>
);

/** Renders one KPI card with a label, a value and an optional smaller detail line. */
const KpiCard = ({
  label,
  value,
  detail,
  valueClass = 'text-slate-100',
  cardClass = 'border-slate-800 bg-slate-900/40',
}: {
  label: string;
  value: string;
  detail?: string;
  valueClass?: string;
  cardClass?: string;
}) => (
  <div className={`rounded-lg border p-4 transition-colors ${cardClass}`}>
    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
    <p className={`mt-2 font-mono text-2xl ${valueClass}`}>{value}</p>
    {detail ? <p className="mt-1 text-xs text-slate-500">{detail}</p> : null}
  </div>
);

/**
 * Monitoring page of the Model Time Manager module.
 * Streams live delay and jitter metrics over the telemetry WebSocket, highlights
 * deadline violations and lists the violations stored by the backend.
 */
export default function MonitoringPage() {
  const [connected, setConnected] = useState(false);
  const [stream, setStream] = useState<StreamSnapshot>({
    runId: null,
    deadlineMs: null,
    nodes: {},
    history: emptyHistory(),
  });
  const [selectedNode, setSelectedNode] = useState<NodeName>('sensor-sim');
  const [alert, setAlert] = useState<string | null>(null);
  const [violations, setViolations] = useState<ViolationRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [lagDelayMs, setLagDelayMs] = useState(DEFAULT_LAG_DELAY_MS);
  const [lagDurationMs, setLagDurationMs] = useState(DEFAULT_LAG_DURATION_MS);
  const [injecting, setInjecting] = useState(false);
  const [lagMessage, setLagMessage] = useState<string | null>(null);

  // Stream buffers live outside React state so that incoming messages only mutate them
  // and a throttled flush decides when the charts need a new render.
  const buffersRef = useRef<NodeHistory>(emptyHistory());
  const nodesRef = useRef<Partial<Record<NodeName, NodeMetrics>>>({});
  const runInfoRef = useRef<RunInfo>({ runId: null, deadlineMs: null, startedAtMs: null });
  const alertTimerRef = useRef<number | null>(null);
  const lagMessageTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let flushTimer: number | null = null;
    let disposed = false;

    const flush = (): void => {
      flushTimer = null;
      const info = runInfoRef.current;
      setStream({
        runId: info.runId,
        deadlineMs: info.deadlineMs,
        nodes: nodesRef.current,
        history: {
          'sensor-sim': buffersRef.current['sensor-sim'].slice(),
          'adcs-computer': buffersRef.current['adcs-computer'].slice(),
        },
      });
    };

    const scheduleFlush = (): void => {
      if (flushTimer !== null) {
        return;
      }
      flushTimer = window.setTimeout(flush, STATE_FLUSH_INTERVAL_MS);
    };

    const clearAlert = (): void => {
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = null;
      }
      setAlert(null);
    };

    // A new run (or the end of a run) makes all buffered history meaningless.
    const resetForRun = (runId: string | null, deadlineMs: number | null): void => {
      buffersRef.current = emptyHistory();
      nodesRef.current = {};
      runInfoRef.current = {
        runId,
        deadlineMs,
        startedAtMs: runId === null ? null : Date.now(),
      };
      clearAlert();
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      flush();
    };

    const handleMessage = (event: MessageEvent<string>): void => {
      let message: TelemetryStreamMessage;
      try {
        message = JSON.parse(event.data) as TelemetryStreamMessage;
      } catch {
        return;
      }

      if (message.type === 'alert') {
        const currentRunId = runInfoRef.current.runId;
        if (currentRunId !== null && message.runId !== currentRunId) {
          return;
        }
        setAlert(
          `DEADLINE VIOLATION: ${message.sourceNode} seq ${message.sequenceNumber} ` +
            `delay ${message.delayMs.toFixed(2)} ms > ${message.deadlineMs} ms`,
        );
        if (alertTimerRef.current !== null) {
          window.clearTimeout(alertTimerRef.current);
        }
        alertTimerRef.current = window.setTimeout(() => {
          alertTimerRef.current = null;
          setAlert(null);
        }, ALERT_VISIBLE_MS);
        return;
      }

      if (message.runId !== runInfoRef.current.runId) {
        resetForRun(message.runId, message.deadlineMs);
      } else {
        runInfoRef.current.deadlineMs = message.deadlineMs;
      }

      // Without an active run the backend keeps the last metrics; the idle state shows dashes instead.
      nodesRef.current = message.runId === null ? {} : message.nodes;

      const startedAtMs = runInfoRef.current.startedAtMs;
      if (startedAtMs !== null) {
        const secondsSinceStart = (Date.now() - startedAtMs) / 1000;
        for (const node of NODES) {
          const metrics = message.nodes[node];
          if (!metrics) {
            continue;
          }
          const buffer = buffersRef.current[node];
          buffer.push({
            t: round2(secondsSinceStart),
            delayMs: round2(metrics.delayMs),
            jitterMs: round2(metrics.jitterMs),
          });
          if (buffer.length > MAX_POINTS_PER_NODE) {
            buffer.splice(0, buffer.length - MAX_POINTS_PER_NODE);
          }
        }
      }

      scheduleFlush();
    };

    const connect = (): void => {
      if (disposed) {
        return;
      }
      const ws = new WebSocket(buildWebSocketUrl('/ws/telemetry'));
      socket = ws;
      ws.onopen = (): void => {
        if (!disposed) {
          setConnected(true);
        }
      };
      ws.onmessage = handleMessage;
      ws.onerror = (): void => {
        ws.close();
      };
      ws.onclose = (): void => {
        if (disposed) {
          return;
        }
        setConnected(false);
        reconnectTimer = window.setTimeout(connect, RECONNECT_DELAY_MS);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
      }
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = null;
      }
      if (socket !== null) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, []);

  // Poll the violations of the current run; when the run ends the last rows stay visible.
  useEffect(() => {
    const runId = stream.runId;
    if (runId === null) {
      return;
    }

    let cancelled = false;
    const loadViolations = async (): Promise<void> => {
      try {
        const rows = await apiGet<ViolationRecord[]>(
          `/api/telemetry/violations?runId=${encodeURIComponent(runId)}&limit=${VIOLATIONS_LIMIT}`,
        );
        if (!cancelled) {
          setViolations(rows);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(describeError(loadError));
        }
      }
    };

    setViolations([]);
    void loadViolations();
    const timer = window.setInterval(() => {
      void loadViolations();
    }, VIOLATIONS_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [stream.runId]);

  // The lag confirmation is removed after a few seconds, like the alert strip.
  useEffect(() => {
    return () => {
      if (lagMessageTimerRef.current !== null) {
        window.clearTimeout(lagMessageTimerRef.current);
      }
    };
  }, []);

  /** Validates the inputs and publishes an inject-lag control message. */
  const handleInjectLag = useCallback(async (): Promise<void> => {
    const delayValue = Number(lagDelayMs);
    const durationValue = Number(lagDurationMs);
    if (
      !Number.isInteger(delayValue) ||
      delayValue < MIN_LAG_DELAY_MS ||
      delayValue > MAX_LAG_DELAY_MS
    ) {
      setError(`Delay must be a whole number between ${MIN_LAG_DELAY_MS} and ${MAX_LAG_DELAY_MS} ms.`);
      return;
    }
    if (
      !Number.isInteger(durationValue) ||
      durationValue < MIN_LAG_DURATION_MS ||
      durationValue > MAX_LAG_DURATION_MS
    ) {
      setError(
        `Duration must be a whole number between ${MIN_LAG_DURATION_MS} and ${MAX_LAG_DURATION_MS} ms.`,
      );
      return;
    }

    setInjecting(true);
    try {
      await apiPost<{ accepted: boolean }>('/api/telemetry/inject-lag', {
        delayMs: delayValue,
        durationMs: durationValue,
      });
      setLagMessage(`Lag injected for ${round2(durationValue / 1000)} s`);
      if (lagMessageTimerRef.current !== null) {
        window.clearTimeout(lagMessageTimerRef.current);
      }
      lagMessageTimerRef.current = window.setTimeout(() => {
        lagMessageTimerRef.current = null;
        setLagMessage(null);
      }, LAG_CONFIRMATION_MS);
    } catch (injectError) {
      setError(describeError(injectError));
    } finally {
      setInjecting(false);
    }
  }, [lagDelayMs, lagDurationMs]);

  const hasRun = stream.runId !== null;
  const nodeMetrics = stream.nodes[selectedNode];
  const nodeHistory = stream.history[selectedNode];
  const deadlineMs = stream.deadlineMs;
  const deadlineStatus = nodeMetrics?.deadlineStatus;
  const isViolating = deadlineStatus === 'VIOLATION';

  // Keep the deadline line inside the visible range, as required by the delay chart.
  const maxDelay = nodeHistory.reduce((max, point) => Math.max(max, point.delayMs), 0);
  const delayDomainMax = Math.ceil(Math.max(deadlineMs !== null ? deadlineMs * 1.3 : 0, maxDelay, 1));
  const maxJitter = nodeHistory.reduce((max, point) => Math.max(max, point.jitterMs), 0);
  const jitterDomainMax = Math.max(1, Math.ceil(maxJitter * 1.3));

  return (
    <section className="space-y-6">
      {error !== null ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Monitoring</h1>
          <p className="mt-1 text-sm text-slate-400">
            Observe live delay, jitter and deadline violations of the active run.
          </p>
        </div>
        <div className="flex items-center gap-2" role="status" aria-live="polite">
          <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          <span className={`text-xs ${connected ? 'text-emerald-400' : 'text-amber-400'}`}>
            {connected ? 'Live' : 'Reconnecting...'}
          </span>
        </div>
      </header>

      <Panel
        title="Active run"
        description="Run, deadline and source node of the telemetry shown below."
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-500">Run</p>
              <p className="mt-1 font-mono text-sm text-slate-200">
                {stream.runId === null ? '—' : shortId(stream.runId)}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-500">Deadline</p>
              <p className="mt-1 font-mono text-sm text-slate-200">
                {deadlineMs === null ? '—' : `${deadlineMs} ms`}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-500">Source node</p>
              <div
                className="mt-1 flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 p-1"
                role="group"
                aria-label="Source node"
              >
                {NODES.map((node) => {
                  const isSelected = node === selectedNode;
                  return (
                    <button
                      key={node}
                      type="button"
                      onClick={() => setSelectedNode(node)}
                      aria-pressed={isSelected}
                      className={[
                        'rounded px-3 py-1 text-xs font-medium transition-colors',
                        isSelected
                          ? 'bg-slate-800 text-cyan-300'
                          : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200',
                      ].join(' ')}
                    >
                      {node}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {!hasRun ? (
            <p className="text-sm text-slate-500">No active run. Start one in Stand Control.</p>
          ) : null}
        </div>
      </Panel>

      {alert !== null ? (
        <div
          role="alert"
          className="rounded-lg border border-red-500/60 bg-red-500/15 px-4 py-3 font-mono text-sm text-red-200"
        >
          {alert}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Delay"
          value={formatMs(nodeMetrics?.delayMs)}
          detail={`avg ${formatMs(nodeMetrics?.avgDelayMs)} ms`}
        />
        <KpiCard
          label="Jitter"
          value={formatMs(nodeMetrics?.jitterMs)}
          detail={`avg ${formatMs(nodeMetrics?.avgJitterMs)} ms`}
        />
        <KpiCard
          label="Lost packets"
          value={nodeMetrics === undefined ? '—' : String(nodeMetrics.lostCount)}
          detail={nodeMetrics === undefined ? 'No packets yet' : `${nodeMetrics.packetCount} packets received`}
        />
        <KpiCard
          label="Deadline status"
          value={deadlineStatus ?? '—'}
          detail={
            nodeMetrics === undefined
              ? 'Waiting for packets'
              : `deadline ${nodeMetrics.deadlineStatus === 'VIOLATION' ? 'exceeded' : 'met'}`
          }
          valueClass={isViolating ? 'text-red-400' : deadlineStatus === 'OK' ? 'text-emerald-400' : 'text-slate-100'}
          cardClass={
            isViolating
              ? 'border-red-500/60 bg-red-500/10'
              : 'border-slate-800 bg-slate-900/40'
          }
        />
      </div>

      <Panel
        title="Delay"
        description={`Live delay of ${NODE_LABELS[selectedNode]} in milliseconds.`}
      >
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={nodeHistory} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
              <XAxis
                dataKey="t"
                type="number"
                domain={['dataMin', 'dataMax']}
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                stroke="#334155"
                tickFormatter={(value: number) => `${value.toFixed(0)}s`}
              />
              <YAxis
                domain={[0, delayDomainMax]}
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                stroke="#334155"
                width={48}
              />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
                labelFormatter={(value) => `${Number(value).toFixed(1)} s`}
              />
              {deadlineMs !== null ? (
                <ReferenceLine
                  y={deadlineMs}
                  stroke={DEADLINE_COLOR}
                  strokeDasharray="6 4"
                  label={{
                    value: `Deadline ${deadlineMs} ms`,
                    fill: '#f87171',
                    fontSize: 11,
                    position: 'insideTopRight',
                  }}
                />
              ) : null}
              <Line
                type="monotone"
                dataKey="delayMs"
                name="Delay"
                stroke={DELAY_COLOR}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      <Panel
        title="Jitter"
        description={`Live jitter of ${NODE_LABELS[selectedNode]} in milliseconds.`}
      >
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={nodeHistory} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
              <XAxis
                dataKey="t"
                type="number"
                domain={['dataMin', 'dataMax']}
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                stroke="#334155"
                tickFormatter={(value: number) => `${value.toFixed(0)}s`}
              />
              <YAxis
                domain={[0, jitterDomainMax]}
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                stroke="#334155"
                width={48}
              />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
                labelFormatter={(value) => `${Number(value).toFixed(1)} s`}
              />
              <Line
                type="monotone"
                dataKey="jitterMs"
                name="Jitter"
                stroke={JITTER_COLOR}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      <Panel
        title="Network lag simulation"
        description="Adds an artificial delay to the sensor simulator for a limited time."
      >
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-32 space-y-1">
            <label htmlFor="lag-delay" className="block text-xs font-medium text-slate-400">
              Delay (ms)
            </label>
            <input
              id="lag-delay"
              type="number"
              min={MIN_LAG_DELAY_MS}
              max={MAX_LAG_DELAY_MS}
              step={1}
              value={lagDelayMs}
              onChange={(event) => setLagDelayMs(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="w-32 space-y-1">
            <label htmlFor="lag-duration" className="block text-xs font-medium text-slate-400">
              Duration (ms)
            </label>
            <input
              id="lag-duration"
              type="number"
              min={MIN_LAG_DURATION_MS}
              max={MAX_LAG_DURATION_MS}
              step={100}
              value={lagDurationMs}
              onChange={(event) => setLagDurationMs(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <button
            type="button"
            onClick={() => void handleInjectLag()}
            disabled={!hasRun || injecting}
            className={PRIMARY_BUTTON_CLASS}
          >
            {injecting ? 'Injecting...' : 'Simulate Network Lag'}
          </button>
          {lagMessage !== null ? (
            <p className="text-xs text-emerald-400" role="status">
              {lagMessage}
            </p>
          ) : null}
        </div>
        {!hasRun ? (
          <p className="mt-3 text-xs text-slate-500">
            Lag injection is available while a run is active.
          </p>
        ) : null}
      </Panel>

      <Panel
        title="Deadline violations"
        description={
          hasRun
            ? `Newest ${VIOLATIONS_LIMIT} records of the active run, refreshed every 2 seconds.`
            : 'Records of the last run.'
        }
      >
        {violations.length === 0 ? (
          <p className="text-sm text-slate-500">No violations recorded</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2 font-medium">Time</th>
                  <th className="px-2 py-2 font-medium">Node</th>
                  <th className="px-2 py-2 text-right font-medium">Sequence</th>
                  <th className="px-2 py-2 text-right font-medium">Delay</th>
                  <th className="px-2 py-2 text-right font-medium">Deadline</th>
                </tr>
              </thead>
              <tbody>
                {violations.map((violation) => (
                  <tr key={violation.id} className="border-t border-slate-800 text-slate-300">
                    <td className="px-2 py-2 whitespace-nowrap font-mono text-xs text-slate-400">
                      {formatTime(violation.detectedAt)}
                    </td>
                    <td className="px-2 py-2 font-mono text-xs">{violation.sourceNode}</td>
                    <td className="px-2 py-2 text-right font-mono text-xs">
                      {violation.sequenceNumber}
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-xs text-red-300">
                      {violation.delayMs.toFixed(2)} ms
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-xs">
                      {violation.deadlineMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </section>
  );
}
