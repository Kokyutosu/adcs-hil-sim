import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type {
  ActiveRun,
  ContainerInfo,
  CreateExperimentRequest,
  Experiment,
  ImageInfo,
  Run,
  RunStatus,
} from '@hil/shared';
import { apiGet, apiPost, ApiError } from '../api';

/** Repository name of the sensor simulator image in Docker. */
const SENSOR_REPOSITORY = 'hil-sensor-sim';

/** Repository name of the ADCS computer image in Docker. */
const ADCS_REPOSITORY = 'hil-adcs-computer';

/** Interval of the active run poll in milliseconds. */
const ACTIVE_RUN_POLL_INTERVAL_MS = 2000;

/** Interval of the run history poll in milliseconds. */
const RUN_HISTORY_POLL_INTERVAL_MS = 5000;

/** Interval of the live elapsed timer in milliseconds. */
const ELAPSED_TICK_INTERVAL_MS = 1000;

/** Deadline preselected in the experiment form. */
const DEFAULT_DEADLINE_MS = '50';

/** Smallest deadline accepted by the form and the backend. */
const MIN_DEADLINE_MS = 1;

/** Largest deadline accepted by the form and the backend. */
const MAX_DEADLINE_MS = 10000;

/** Run with the experiment name, as returned by GET /api/runs. */
type RunHistoryEntry = Run & { experimentName: string };

/** Text and color of the run status badge for every run status. */
const RUN_STATUS_STYLES: Record<RunStatus, { badgeClass: string; label: string }> = {
  running: { badgeClass: 'bg-emerald-500/15 text-emerald-400', label: 'Running' },
  stopped: { badgeClass: 'bg-slate-700/60 text-slate-300', label: 'Stopped' },
  failed: { badgeClass: 'bg-red-500/15 text-red-400', label: 'Failed' },
};

/** Text and color of the container badge. Only a running container is green, everything else is grey. */
const CONTAINER_STATUS_STYLES: Record<ContainerInfo['status'], { badgeClass: string; label: string }> = {
  running: { badgeClass: 'bg-emerald-500/15 text-emerald-400', label: 'Running' },
  created: { badgeClass: 'bg-slate-700/60 text-slate-300', label: 'Stopped' },
  exited: { badgeClass: 'bg-slate-700/60 text-slate-300', label: 'Stopped' },
  unknown: { badgeClass: 'bg-slate-700/60 text-slate-300', label: 'Stopped' },
};

/** Readable name of each simulator node. */
const NODE_LABELS: Record<ContainerInfo['node'], string> = {
  'sensor-sim': 'Sensor simulator',
  'adcs-computer': 'ADCS computer',
};

/** Shared class names of the form controls. */
const INPUT_CLASS =
  'w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none disabled:cursor-not-allowed disabled:text-slate-500';

/** Shared class names of the primary action buttons. */
const PRIMARY_BUTTON_CLASS =
  'rounded-md bg-cyan-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-cyan-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400';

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

/** Formats an ISO timestamp as local date and time, or a dash when it is empty or invalid. */
const formatDateTime = (iso: string | null): string => {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
};

/** Formats a duration in milliseconds as m:ss or h:mm:ss. */
const formatDuration = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
};

/** Shortens a long id (run or container) for display. */
const shortId = (id: string): string => id.slice(0, 8);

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

/** Renders a colored badge with the label of a run status. */
const RunStatusBadge = ({ status }: { status: RunStatus }) => {
  const style = RUN_STATUS_STYLES[status];
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${style.badgeClass}`}>
      {style.label}
    </span>
  );
};

/** Renders a colored badge with the label of a container status. */
const ContainerStatusBadge = ({ status }: { status: ContainerInfo['status'] }) => {
  const style = CONTAINER_STATUS_STYLES[status];
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${style.badgeClass}`}>
      {style.label}
    </span>
  );
};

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

/**
 * Stand Control page of the Technology Server module.
 * Creates experiment configurations, starts and stops runs and shows
 * the active run with its real container states plus the run history.
 */
export default function OrchestratorPage() {
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null);
  const [runs, setRuns] = useState<RunHistoryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [elapsedNow, setElapsedNow] = useState(() => Date.now());

  const [name, setName] = useState('');
  const [sensorVersion, setSensorVersion] = useState('');
  const [adcsVersion, setAdcsVersion] = useState('');
  const [deadlineMs, setDeadlineMs] = useState(DEFAULT_DEADLINE_MS);
  const [creating, setCreating] = useState(false);

  const [startingExperimentId, setStartingExperimentId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  /** Loads the locally available simulator image tags and reports a failure in the banner. */
  const loadImages = useCallback(async (): Promise<void> => {
    try {
      setImages(await apiGet<ImageInfo[]>('/api/images'));
    } catch (loadError) {
      setError(describeError(loadError));
    }
  }, []);

  /** Loads the saved experiment configurations, newest first. */
  const loadExperiments = useCallback(async (): Promise<void> => {
    try {
      setExperiments(await apiGet<Experiment[]>('/api/experiments'));
    } catch (loadError) {
      setError(describeError(loadError));
    }
  }, []);

  /** Loads the active run including the real container statuses. */
  const loadActiveRun = useCallback(async (): Promise<void> => {
    try {
      setActiveRun(await apiGet<ActiveRun | null>('/api/runs/active'));
    } catch (loadError) {
      setError(describeError(loadError));
    }
  }, []);

  /** Loads the run history with the experiment names. */
  const loadRuns = useCallback(async (): Promise<void> => {
    try {
      setRuns(await apiGet<RunHistoryEntry[]>('/api/runs'));
    } catch (loadError) {
      setError(describeError(loadError));
    }
  }, []);

  // First load of all panels; the loading flag only covers this initial request.
  useEffect(() => {
    let cancelled = false;

    const loadInitialData = async (): Promise<void> => {
      await Promise.all([loadImages(), loadExperiments(), loadActiveRun(), loadRuns()]);
      if (!cancelled) {
        setLoading(false);
      }
    };

    void loadInitialData();

    return () => {
      cancelled = true;
    };
  }, [loadImages, loadExperiments, loadActiveRun, loadRuns]);

  // Poll the active run so container states and the Stop button stay current.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadActiveRun();
    }, ACTIVE_RUN_POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [loadActiveRun]);

  // Poll the run history so finished runs show up without a manual refresh.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadRuns();
    }, RUN_HISTORY_POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [loadRuns]);

  const activeRunId = activeRun ? activeRun.id : null;

  // Ticks only while a run is active; the timer is removed when the run ends or the page unmounts.
  useEffect(() => {
    if (activeRunId === null) {
      return;
    }
    setElapsedNow(Date.now());
    const timer = window.setInterval(() => {
      setElapsedNow(Date.now());
    }, ELAPSED_TICK_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activeRunId]);

  const sensorTags = useMemo(
    () =>
      images
        .filter((image) => image.repository === SENSOR_REPOSITORY)
        .map((image) => image.tag)
        .sort(),
    [images],
  );

  const adcsTags = useMemo(
    () =>
      images
        .filter((image) => image.repository === ADCS_REPOSITORY)
        .map((image) => image.tag)
        .sort(),
    [images],
  );

  // Keep a valid selection whenever the local image list changes (for example after a rebuild).
  useEffect(() => {
    if (sensorTags.length > 0 && !sensorTags.includes(sensorVersion)) {
      setSensorVersion(sensorTags[0]);
    }
  }, [sensorTags, sensorVersion]);

  useEffect(() => {
    if (adcsTags.length > 0 && !adcsTags.includes(adcsVersion)) {
      setAdcsVersion(adcsTags[0]);
    }
  }, [adcsTags, adcsVersion]);

  const imagesMissing = sensorTags.length === 0 || adcsTags.length === 0;
  const startDisabled = loading || startingExperimentId !== null || activeRunId !== null;

  /** Validates the form and stores a new experiment configuration. */
  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setError('Enter a name for the experiment.');
      return;
    }
    if (sensorVersion.length === 0 || adcsVersion.length === 0) {
      setError('Select both a sensor version and an ADCS version.');
      return;
    }
    const deadlineValue = Number(deadlineMs);
    if (
      !Number.isInteger(deadlineValue) ||
      deadlineValue < MIN_DEADLINE_MS ||
      deadlineValue > MAX_DEADLINE_MS
    ) {
      setError(`Deadline must be a whole number between ${MIN_DEADLINE_MS} and ${MAX_DEADLINE_MS} ms.`);
      return;
    }

    const body: CreateExperimentRequest = {
      name: trimmedName,
      sensorVersion,
      adcsVersion,
      deadlineMs: deadlineValue,
    };

    setCreating(true);
    try {
      await apiPost<Experiment>('/api/experiments', body);
      setName('');
      await loadExperiments();
    } catch (createError) {
      setError(describeError(createError));
    } finally {
      setCreating(false);
    }
  };

  /** Starts a run for the given experiment and refreshes the active run and the history. */
  const handleStart = async (experimentId: string): Promise<void> => {
    setStartingExperimentId(experimentId);
    try {
      await apiPost<Run>(`/api/experiments/${experimentId}/start`);
      await Promise.all([loadActiveRun(), loadRuns()]);
    } catch (startError) {
      setError(describeError(startError));
    } finally {
      setStartingExperimentId(null);
    }
  };

  /** Stops the active run and refreshes the active run and the history. */
  const handleStop = async (): Promise<void> => {
    if (activeRunId === null) {
      return;
    }
    setStopping(true);
    try {
      await apiPost<Run>(`/api/runs/${activeRunId}/stop`);
      await Promise.all([loadActiveRun(), loadRuns()]);
    } catch (stopError) {
      setError(describeError(stopError));
    } finally {
      setStopping(false);
    }
  };

  const activeExperimentName = activeRun
    ? experiments.find((experiment) => experiment.id === activeRun.experimentId)?.name ?? '—'
    : '—';

  return (
    <section className="space-y-6">
      {error !== null ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <header>
        <h1 className="text-xl font-semibold text-slate-100">Stand Control</h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure experiments, start a simulation run and control the simulator containers.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Create experiment" description="Choose the simulator image versions and the timing deadline.">
          <form className="space-y-4" onSubmit={handleCreate}>
            <div className="space-y-1">
              <label htmlFor="experiment-name" className="block text-xs font-medium text-slate-400">
                Name
              </label>
              <input
                id="experiment-name"
                type="text"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Baseline run"
                className={INPUT_CLASS}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="sensor-version" className="block text-xs font-medium text-slate-400">
                  Sensor version
                </label>
                <select
                  id="sensor-version"
                  value={sensorVersion}
                  onChange={(event) => setSensorVersion(event.target.value)}
                  className={INPUT_CLASS}
                >
                  {sensorTags.length === 0 ? <option value="">No local images</option> : null}
                  {sensorTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="adcs-version" className="block text-xs font-medium text-slate-400">
                  ADCS version
                </label>
                <select
                  id="adcs-version"
                  value={adcsVersion}
                  onChange={(event) => setAdcsVersion(event.target.value)}
                  className={INPUT_CLASS}
                >
                  {adcsTags.length === 0 ? <option value="">No local images</option> : null}
                  {adcsTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {imagesMissing && !loading ? (
              <p className="text-xs text-amber-400">
                No local simulator images found. Build them with <code>npm run build:images</code> first.
              </p>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="deadline-ms" className="block text-xs font-medium text-slate-400">
                Deadline (ms)
              </label>
              <input
                id="deadline-ms"
                type="number"
                min={MIN_DEADLINE_MS}
                max={MAX_DEADLINE_MS}
                step={1}
                required
                value={deadlineMs}
                onChange={(event) => setDeadlineMs(event.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <button
              type="submit"
              disabled={creating || imagesMissing}
              className={`${PRIMARY_BUTTON_CLASS} w-full sm:w-auto`}
            >
              {creating ? 'Creating...' : 'Create experiment'}
            </button>
          </form>
        </Panel>

        <Panel title="Saved experiments" description="Start a saved configuration as a new run.">
          {loading ? (
            <p className="text-sm text-slate-500">Loading...</p>
          ) : experiments.length === 0 ? (
            <p className="text-sm text-slate-500">No experiments saved yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="px-2 py-2 font-medium">Name</th>
                    <th className="px-2 py-2 font-medium">Sensor</th>
                    <th className="px-2 py-2 font-medium">ADCS</th>
                    <th className="px-2 py-2 font-medium">Deadline</th>
                    <th className="px-2 py-2 font-medium">Created</th>
                    <th className="px-2 py-2 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {experiments.map((experiment) => (
                    <tr key={experiment.id} className="border-t border-slate-800 text-slate-300">
                      <td className="px-2 py-2 font-medium text-slate-200">{experiment.name}</td>
                      <td className="px-2 py-2 font-mono text-xs">{experiment.sensorVersion}</td>
                      <td className="px-2 py-2 font-mono text-xs">{experiment.adcsVersion}</td>
                      <td className="px-2 py-2 whitespace-nowrap">{experiment.deadlineMs} ms</td>
                      <td className="px-2 py-2 whitespace-nowrap text-xs text-slate-400">
                        {formatDateTime(experiment.createdAt)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void handleStart(experiment.id)}
                          disabled={startDisabled}
                          className="rounded-md bg-cyan-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-cyan-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
                        >
                          {startingExperimentId === experiment.id ? 'Starting...' : 'Start'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Active run" description="Refreshed every 2 seconds with the real container states.">
        {loading ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : activeRun === null ? (
          <p className="text-sm text-slate-500">No active run</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <p className="text-base font-semibold text-slate-100">{activeExperimentName}</p>
                <p className="text-xs text-slate-400">
                  Run <span className="font-mono text-slate-300">{shortId(activeRun.id)}</span>
                  <span className="mx-2 text-slate-600">•</span>
                  Started {formatDateTime(activeRun.startedAt)}
                  <span className="mx-2 text-slate-600">•</span>
                  Elapsed{' '}
                  <span className="font-mono text-cyan-300">
                    {formatDuration(elapsedNow - new Date(activeRun.startedAt).getTime())}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleStop()}
                disabled={stopping}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
              >
                {stopping ? 'Stopping...' : 'Stop'}
              </button>
            </div>

            {activeRun.containers.length === 0 ? (
              <p className="text-sm text-slate-500">No containers reported for this run.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {activeRun.containers.map((container) => (
                  <div
                    key={container.containerId}
                    className="rounded-md border border-slate-800 bg-slate-950/60 px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm font-medium text-slate-200">{NODE_LABELS[container.node]}</p>
                      <ContainerStatusBadge status={container.status} />
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-slate-400">{container.containerName}</p>
                    <p className="mt-1 text-xs text-slate-500">Container {shortId(container.containerId)}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel title="Run history" description="Refreshed every 5 seconds and after every start or stop.">
        {loading ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : runs.length === 0 ? (
          <p className="text-sm text-slate-500">No runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2 font-medium">Experiment</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 font-medium">Started</th>
                  <th className="px-2 py-2 font-medium">Stopped</th>
                  <th className="px-2 py-2 font-medium">Duration</th>
                  <th className="px-2 py-2 text-right font-medium">Violations</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const startedAtMs = new Date(run.startedAt).getTime();
                  const stoppedAtMs = run.stoppedAt ? new Date(run.stoppedAt).getTime() : null;
                  const durationMs = (stoppedAtMs ?? elapsedNow) - startedAtMs;
                  return (
                    <tr key={run.id} className="border-t border-slate-800 text-slate-300">
                      <td className="px-2 py-2 font-medium text-slate-200">{run.experimentName}</td>
                      <td className="px-2 py-2">
                        <RunStatusBadge status={run.status} />
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-xs text-slate-400">
                        {formatDateTime(run.startedAt)}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-xs text-slate-400">
                        {formatDateTime(run.stoppedAt)}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap font-mono text-xs">
                        {formatDuration(durationMs)}
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-xs">{run.violationCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </section>
  );
}
