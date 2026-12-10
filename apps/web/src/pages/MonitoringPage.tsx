/**
 * Placeholder of the monitoring section.
 * The KPI cards, live charts and violation table are added in Part C.
 */
export default function MonitoringPage() {
  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-100">Monitoring</h1>
        <p className="mt-1 text-sm text-slate-400">
          Observe live delay, jitter and deadline violations of the active run.
        </p>
      </header>
      <div className="min-h-64 rounded-lg border border-slate-800 bg-slate-900/40" />
    </section>
  );
}
