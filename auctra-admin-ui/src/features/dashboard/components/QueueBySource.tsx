type SourceCount = {
  sourceCode: string;
  count: number;
};

type QueueBySourceProps = {
  rows: SourceCount[];
};

/** Source breakdown computed from open list rows (not workflowMetrics). */
export function QueueBySource({ rows }: QueueBySourceProps) {
  const max = Math.max(1, ...rows.map((row) => row.count));

  return (
    <section className="rounded-xl border border-border bg-card px-4 py-4">
      <h3 className="text-sm font-semibold text-foreground">Queue by source</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        API facet totals for open review cases by primary source
      </p>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">No open cases.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.sourceCode}>
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-foreground">{row.sourceCode}</span>
                <span className="tabular-nums text-muted-foreground">{row.count}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${(row.count / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
