export default function LoadingState({ label = 'Loading' }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 py-16 text-muted">
      <span
        aria-hidden="true"
        className="size-4 animate-spin rounded-full border-2 border-line border-t-ink-soft"
      />
      <span className="text-sm">{label}…</span>
    </div>
  );
}
