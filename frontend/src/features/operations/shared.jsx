import ActionError from '../../components/ui/ActionError.jsx';

/** Section wrapper used by every lifecycle panel. */
export function Panel({ title, children, actions, id }) {
  return (
    <section className="border-t border-line pt-6" aria-labelledby={id}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** API error with any per-field validation messages listed under it. */
export function OperationError({ error }) {
  if (!error) return null;
  const fieldMessages = Array.isArray(error.details)
    ? error.details.filter((d) => d && d.path && d.message)
    : [];
  return (
    <div className="space-y-1">
      <ActionError error={error} />
      {fieldMessages.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-danger">
          {fieldMessages.map((d) => (
            <li key={`${d.path}-${d.message}`}>{d.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
