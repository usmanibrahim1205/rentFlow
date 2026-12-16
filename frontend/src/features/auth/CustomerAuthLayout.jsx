import Wordmark from '../../components/storefront/Wordmark.jsx';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import AuthReactionPanel from './AuthReactionPanel.jsx';

export default function CustomerAuthLayout({
  title,
  description,
  children,
  switchTo,
  backTo,
  reaction,
  embedded = false,
}) {
  const fullScreen = embedded || Boolean(reaction);
  const panel = (
    <section
      aria-labelledby="auth-title"
      className={`relative isolate flex min-w-0 flex-col justify-center overflow-hidden bg-porcelain px-5 py-8 sm:p-10 ${fullScreen ? 'lg:p-12' : ''}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      >
        <div className="absolute -top-29 -right-28 h-52 w-60 rotate-32 rounded-[45%] bg-sf-lime-wash" />
        <div className="absolute -top-31 -right-29 h-51 w-56 rotate-35 rounded-[45%] bg-sf-lime-soft" />
        <div className="absolute -right-17 -bottom-27 h-39 w-58 -rotate-21 rounded-[45%] bg-sf-lime-wash" />
      </div>
      <div className="mx-auto w-full max-w-[27rem]">
        {!fullScreen && (
          <div className="mb-6 flex min-h-10 items-center justify-center">
            <Wordmark className="text-[1.625rem] leading-none" />
          </div>
        )}
        <div>
          <h1
            id="auth-title"
            className="font-manrope text-[clamp(1.6rem,4vw,2.2rem)] leading-[1.1] font-extrabold tracking-[-0.04em] text-ink"
          >
            {title}
          </h1>
          {description && (
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">{description}</p>
          )}
        </div>
        <div className="mt-6">{children}</div>
        {switchTo && (
          <p className="mt-6 text-center text-sm text-ink-soft">
            {switchTo.prompt}{' '}
            <Link
              {...linkTo(switchTo.to)}
              state={switchTo.state}
              resetScroll={!embedded}
              className="font-bold text-forest underline-offset-4 hover:underline"
            >
              {switchTo.label}
            </Link>
          </p>
        )}
      </div>
    </section>
  );

  if (reaction) {
    return (
      <>
        <AuthReactionPanel reaction={reaction} backTo={backTo} />
        {panel}
      </>
    );
  }

  return embedded ? (
    panel
  ) : (
    <div className="mx-auto w-full py-5 sm:py-9 lg:py-12">
      <div className="mx-auto max-w-[30rem] overflow-hidden rounded-[1.375rem] border border-linen bg-porcelain shadow-card">
        {panel}
      </div>
    </div>
  );
}
