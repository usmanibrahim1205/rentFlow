/** Narrow, unadorned column used by the sign-in and registration screens. */
export default function AuthCard({ eyebrow, title, description, children, footer }) {
  return (
    <section className="mx-auto w-full max-w-sm py-16">
      {eyebrow && <p className="text-sm font-medium text-accent">{eyebrow}</p>}
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">{title}</h1>
      {description && <p className="mt-2 text-sm text-ink-soft">{description}</p>}
      <div className="mt-8">{children}</div>
      {footer && <div className="mt-6 text-sm text-ink-soft">{footer}</div>}
    </section>
  );
}
