const TONES = {
  error: 'border-danger bg-danger-soft text-danger-ink',
  success: 'border-success bg-success-soft text-success-ink',
};

/** Form-level message (e.g. "Incorrect email or password"), announced to screen readers. */
export default function FormMessage({ tone = 'error', children }) {
  if (!children) return null;
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`border-l-2 px-3 py-2 text-sm ${TONES[tone]}`}
    >
      {children}
    </p>
  );
}
