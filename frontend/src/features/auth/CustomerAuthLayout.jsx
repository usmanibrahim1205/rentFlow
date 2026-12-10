import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';

/**
 * Customer sign-in / registration frame (Phase 9C): a focused form column and,
 * from `lg`, a carbon editorial panel with facts about how renting works — no
 * invented trust badges or security claims. Vendor sign-in has its own page.
 */
export default function CustomerAuthLayout({
  title,
  description,
  children,
  switchTo,
  overline = 'Customer account',
}) {
  return (
    <div className="grid gap-12 pt-6 pb-10 sm:py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16 lg:py-16">
      <section className="mx-auto w-full max-w-md lg:mx-0" aria-labelledby="auth-title">
        <p className="type-overline text-muted">{overline}</p>
        <h1 id="auth-title" className="mt-2 type-headline">
          {title}
        </h1>
        {description && (
          <p className="mt-2 text-[0.9375rem] text-ink-soft sm:mt-3 sm:text-base">{description}</p>
        )}
        <div className="mt-6 sm:mt-8">{children}</div>
        {switchTo && (
          <p className="mt-6 border-t border-line pt-5 text-sm text-ink-soft sm:mt-8 sm:pt-6">
            {switchTo.prompt}{' '}
            <Link
              {...linkTo(switchTo.to)}
              state={switchTo.state}
              className="font-medium text-ink underline underline-offset-4"
            >
              {switchTo.label}
            </Link>
          </p>
        )}
      </section>

      <aside
        data-surface="inverse"
        aria-label="About renting with RentFlow"
        className="hidden self-start bg-inverse p-10 text-on-inverse lg:block xl:p-12"
      >
        <p className="type-overline text-on-inverse-muted">rentflow.</p>
        <p className="mt-4 font-display text-4xl leading-tight font-semibold tracking-tight">
          Create more.
          <br />
          Own less<span className="text-lime">.</span>
        </p>
        <ul className="mt-10 space-y-5 text-sm text-on-inverse-muted">
          <li className="border-t border-line-inverse pt-4">
            <span className="block font-medium text-on-inverse">Your rental is kept</span>
            Items you selected before signing in stay in your rental cart.
          </li>
          <li className="border-t border-line-inverse pt-4">
            <span className="block font-medium text-on-inverse">Requests, then confirmation</span>
            The rental team confirms every reservation request. Nothing is charged online.
          </li>
          <li className="border-t border-line-inverse pt-4">
            <span className="block font-medium text-on-inverse">Everything in one place</span>
            Follow reservations, extensions, deposits, the waitlist and support from your account.
          </li>
        </ul>
      </aside>
    </div>
  );
}
