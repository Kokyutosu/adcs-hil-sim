/**
 * Placeholder of the stand control section.
 * The experiment form, active run card and run history are added in Part B.
 */
export default function OrchestratorPage() {
  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-100">Stand Control</h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure experiments, start a simulation run and control the simulator containers.
        </p>
      </header>
      <div className="min-h-64 rounded-lg border border-slate-800 bg-slate-900/40" />
    </section>
  );
}
