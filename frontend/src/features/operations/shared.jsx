import { createContext, useContext } from 'react';
import ActionError from '../../components/ui/ActionError.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';

/**
 * How lifecycle panels are framed: 'rule' (default — a top hairline; the fallback
 * outside a <PanelStyle>) or 'card' (Phase R3 vendor reservation
 * workspace — each panel is one vendor Card). Set with <PanelStyle value="card">.
 */
const PanelStyleContext = createContext('rule');
export const PanelStyle = PanelStyleContext.Provider;

/** Section wrapper used by every lifecycle panel. */
export function Panel({ title, description, children, actions, id }) {
  const style = useContext(PanelStyleContext);
  if (style === 'card') {
    return (
      <Card aria-labelledby={id} className="p-4 sm:p-5">
        <CardHeader
          id={id}
          title={title}
          description={description}
          actions={actions}
          className="mb-4"
        />
        {children}
      </Card>
    );
  }
  return (
    <section className="min-w-0 border-t border-line pt-6" aria-labelledby={id}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id={id} className="type-section">
          {title}
        </h2>
        {actions}
      </div>
      {description && <p className="-mt-2 mb-4 text-sm text-ink-soft">{description}</p>}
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
        <ul className="list-disc pl-5 text-xs text-danger-ink">
          {fieldMessages.map((d) => (
            <li key={`${d.path}-${d.message}`}>{d.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
