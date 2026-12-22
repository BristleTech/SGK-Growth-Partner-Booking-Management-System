/** Shown while a screen loads its data, so a click always gets an instant answer instead of a blank page. */
export function PageLoading({ label = 'Loading…', full = false }: { label?: string; full?: boolean }) {
  return (
    <div className={`page-loading${full ? ' full' : ''}`} role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
