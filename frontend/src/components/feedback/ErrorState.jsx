export default function ErrorState({ title = 'Something went wrong', message, action }) {
  return (
    <div role="alert" className="max-w-xl py-16">
      <p className="text-sm font-medium text-danger">Error</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">{title}</h1>
      {message && <p className="mt-3 text-ink-soft">{message}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
