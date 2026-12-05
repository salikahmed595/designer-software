/** see-everything: anything that had to be cut to fit a limit is shown to the designer, never dropped silently. */
export function CutWarnings({ warnings }: { warnings: string[] | undefined }) {
  if (!warnings?.length) return null;
  return (
    <section className="orch-note" role="status" aria-label="Cut to fit">
      <strong>Cut to fit (check nothing important was lost):</strong>
      <ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
    </section>
  );
}
