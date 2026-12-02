import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import FormMessage from '../../components/form/FormMessage.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { Plus } from 'lucide-react';
import Button from '../../components/ui/Button.jsx';
import { buttonClass, inputStyles } from '../../components/ui/styles.js';
import ProductImage from '../catalog/ProductImage.jsx';
import QuoteSummary from '../rental/QuoteSummary.jsx';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import { useRentalCart } from '../rental/RentalCartContext.js';
import { actionHref, SUPPORT_CATEGORY_LABELS, supportApi, toCartPeriod } from './assistant.api.js';

/**
 * Renders a validated assistant answer. Everything here is plain text from
 * the server (React escapes it); prices, images and availability come from
 * verified RentFlow data, and navigation uses allowlisted internal routes.
 * Nothing is added to the cart or submitted without an explicit click.
 */

/** Date-specific availability as verified by the server — or explicitly "not checked". */
function Availability({ availability }) {
  if (!availability || availability.status === 'unchecked') {
    return (
      <StatusBadge tone="neutral" wrap>
        Availability not checked
      </StatusBadge>
    );
  }
  return availability.status === 'available' ? (
    <StatusBadge tone="positive" wrap>
      Available for the checked dates
    </StatusBadge>
  ) : (
    <StatusBadge tone="negative" wrap>
      Not available ({availability.availableQuantity} of {availability.requestedQuantity} free)
    </StatusBadge>
  );
}

/**
 * One recommended / alternative item in the storefront's visual language:
 * real catalogue photo (ProductImage, with fallback), real name and link, and
 * the VERIFIED catalogue price — never a model-written figure.
 */
function EquipmentCard({ equipment, children, footer }) {
  return (
    <li className="flex min-w-0 gap-3 border-t border-line pt-3">
      <ProductImage
        image={equipment.imageUrl ? { url: equipment.imageUrl } : null}
        alt=""
        ratio="aspect-square"
        sizes="80px"
        className="w-20 shrink-0 [&_span]:hidden"
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <Link
          to={`/equipment/${equipment.slug}`}
          className="block font-medium break-words underline-offset-4 hover:underline"
        >
          {equipment.name}
        </Link>
        <p className="text-xs text-ink-soft tabular-nums">
          <span className="font-semibold text-ink">{formatPKR(equipment.pricing.dailyRate)}</span> /
          day · {formatPKR(equipment.pricing.securityDeposit)} refundable deposit
        </p>
        {children}
        {footer}
      </div>
    </li>
  );
}

/** Explicit add-to-cart. Nothing is added automatically; the cart re-quotes everything. */
function AddToCartButton({ items, period, label = 'Add to rental cart' }) {
  const cart = useRentalCart();
  const [added, setAdded] = useState(false);
  function add() {
    // The cart's existing (shared) period wins; an empty cart takes the checked period.
    if (period && !cart.period.start && !cart.period.end) {
      cart.setPeriod(toCartPeriod(period.startAt, period.endAt));
    }
    for (const item of items) cart.addItem({ slug: item.slug, name: item.name }, item.quantity);
    setAdded(true);
  }
  return added ? (
    <p role="status" className="text-xs text-success-ink">
      Added.{' '}
      <Link to="/rental" className="font-medium underline underline-offset-2">
        Review your rental
      </Link>{' '}
      — the price and availability are checked again there.
    </p>
  ) : (
    <Button variant="secondary" size="sm" icon={Plus} onClick={add} disabled={!items.length}>
      {label}
    </Button>
  );
}

function Recommendations({ list }) {
  return (
    <section aria-label="Recommended equipment">
      <ul className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {list.map((r) => (
          <EquipmentCard
            key={r.equipment.slug}
            equipment={r.equipment}
            footer={
              <AddToCartButton
                items={[{ ...r.equipment, quantity: r.equipment.quantity ?? 1 }]}
                period={r.availability?.status !== 'unchecked' ? r.availability : null}
              />
            }
          >
            {r.reason && <p className="text-sm text-ink-soft">{r.reason}</p>}
            <Availability availability={r.availability} />
          </EquipmentCard>
        ))}
      </ul>
    </section>
  );
}

function Bundle({ bundle }) {
  const [rows, setRows] = useState(() =>
    bundle.items.map((i) => ({
      ...i.equipment,
      quantity: i.quantity,
      purpose: i.purpose,
      availability: i.availability,
      keep: true,
    })),
  );
  const kept = rows.filter((r) => r.keep);
  const edited = rows.some((r, i) => !r.keep || r.quantity !== bundle.items[i].quantity);
  const update = (slug, patch) =>
    setRows((list) => list.map((r) => (r.slug === slug ? { ...r, ...patch } : r)));
  const quote = bundle.quote;
  return (
    <section aria-label="Suggested bundle" className="border border-line bg-surface p-4">
      <p className="type-overline text-muted">AI-suggested bundle</p>
      <h3 className="mt-1 type-section break-words">{bundle.title}</h3>
      <p className="text-xs text-muted">
        A temporary suggestion built from the catalogue — not a shop package and not a reservation.
      </p>
      <ul className="mt-3 divide-y divide-line">
        {rows.map((r) => (
          <li
            key={r.slug}
            className={`flex flex-wrap items-center gap-3 py-3 ${r.keep ? '' : 'opacity-50'}`}
          >
            <div className="min-w-0 flex-1">
              <Link
                to={`/equipment/${r.slug}`}
                className="text-sm font-medium underline-offset-4 hover:underline"
              >
                {r.name}
              </Link>
              <p className="text-xs text-ink-soft">{r.purpose}</p>
              <div className="mt-1">
                <Availability availability={r.availability} />
              </div>
            </div>
            <label className="flex items-center gap-1 text-xs text-muted">
              Qty
              <input
                type="number"
                min={1}
                max={20}
                value={r.quantity}
                aria-label={`Quantity for ${r.name}`}
                disabled={!r.keep}
                onChange={(e) =>
                  update(r.slug, {
                    quantity: Math.max(1, Math.min(20, Number(e.target.value) || 1)),
                  })
                }
                className={`${inputStyles} min-h-9! w-16 py-1`}
              />
            </label>
            <button
              type="button"
              className={buttonClass('ghost', 'sm')}
              onClick={() => update(r.slug, { keep: !r.keep })}
              aria-label={`${r.keep ? 'Remove' : 'Restore'} ${r.name}`}
            >
              {r.keep ? 'Remove' : 'Restore'}
            </button>
          </li>
        ))}
      </ul>
      {quote && (
        <div className="mt-3 text-sm">
          <QuoteSummary pricing={quote.totals} />
          <p className="mt-2 text-xs text-muted">
            Quote for {formatDateTime(quote.startAt)} → {formatDateTime(quote.endAt)}
            {edited
              ? ' (for the original selection — your edited bundle is re-quoted in the cart)'
              : ''}
            .
          </p>
        </div>
      )}
      <div className="mt-3">
        <AddToCartButton
          items={kept}
          period={quote ? { startAt: quote.startAt, endAt: quote.endAt } : null}
          label={`Add ${kept.length} item${kept.length === 1 ? '' : 's'} to rental cart`}
        />
      </div>
    </section>
  );
}

function Comparison({ comparison }) {
  const { items, rows, notes, recommended, reasoning } = comparison;
  return (
    <section aria-label="Equipment comparison" className="space-y-3">
      <div
        className="overflow-x-auto focus-visible:outline-offset-4"
        role="region"
        aria-label="Comparison table (scrolls sideways on small screens)"
        tabIndex={0}
      >
        <table className="w-full min-w-[28rem] border-collapse text-sm">
          <caption className="pb-2 text-left text-xs text-muted">
            Catalogue facts. “Unknown” means the catalogue does not list it.
          </caption>
          <thead>
            <tr className="border-b border-ink text-left">
              <th scope="col" className="py-2 pr-3 font-medium text-muted">
                Feature
              </th>
              {items.map((i) => (
                <th key={i.slug} scope="col" className="py-2 pr-3 font-medium">
                  <Link to={`/equipment/${i.slug}`} className="underline-offset-4 hover:underline">
                    {i.name}
                  </Link>
                  {recommended === i.slug && (
                    <span className="ml-1">
                      <StatusBadge tone="positive">Suggested</StatusBadge>
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-line align-top">
                <th scope="row" className="py-2 pr-3 text-left font-normal text-muted">
                  {row.key}
                </th>
                {row.values.map((v, idx) => (
                  <td key={items[idx].slug} className="py-2 pr-3">
                    {v === null ? (
                      <span className="text-muted italic">Unknown</span>
                    ) : typeof v === 'number' ? (
                      formatPKR(v)
                    ) : (
                      v
                    )}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="align-top">
              <th scope="row" className="py-2 pr-3 text-left font-normal text-muted">
                Availability
              </th>
              {items.map((i) => (
                <td key={i.slug} className="py-2 pr-3">
                  <Availability availability={i.availability} />
                  {i.periodPrice && (
                    <p className="mt-1 text-xs text-ink-soft">
                      {formatPKR(i.periodPrice.rentalCharge)} for the period
                    </p>
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {(notes.length > 0 || reasoning) && (
        <div className="border-l-2 border-line-strong pl-3 text-sm">
          <p className="type-overline text-muted">Assistant’s interpretation</p>
          {notes.map((n) => {
            const item = items.find((i) => i.slug === n.equipment);
            return (
              <p key={n.equipment} className="mt-1">
                <span className="font-medium">{item?.name}:</span>{' '}
                {[...n.strengths.map((s) => `+ ${s}`), ...n.limitations.map((s) => `− ${s}`)].join(
                  ' · ',
                ) || '—'}
                {n.bestFor && <span className="text-ink-soft"> (best for {n.bestFor})</span>}
              </p>
            );
          })}
          {reasoning && <p className="mt-1 text-ink-soft">{reasoning}</p>}
        </div>
      )}
    </section>
  );
}

const LEVEL_TONES = { essential: 'negative', recommended: 'warning', optional: 'neutral' };

function MissingEssentials({ list }) {
  const [dismissed, setDismissed] = useState([]);
  const visible = list.filter((m) => !dismissed.includes(m.need));
  if (!visible.length) return <p className="text-sm text-muted">All suggestions dismissed.</p>;
  return (
    <section aria-label="Possibly missing essentials">
      <ul className="space-y-2">
        {visible.map((m) => (
          <li key={m.need} className="border-t border-line pt-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{m.need}</span>
              <span className="flex items-center gap-2">
                <StatusBadge tone={LEVEL_TONES[m.level]}>{m.level}</StatusBadge>
                <button
                  type="button"
                  className={buttonClass('ghost', 'sm')}
                  onClick={() => setDismissed((d) => [...d, m.need])}
                  aria-label={`Dismiss ${m.need}`}
                >
                  Dismiss
                </button>
              </span>
            </div>
            <p className="mt-1 text-ink-soft">{m.reason}</p>
            {m.equipment ? (
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <Link
                  to={`/equipment/${m.equipment.slug}`}
                  className="underline underline-offset-2"
                >
                  {m.equipment.name}
                </Link>
                <span className="text-xs text-muted">
                  {formatPKR(m.equipment.pricing.dailyRate)} per day
                </span>
                <AddToCartButton items={[{ ...m.equipment, quantity: 1 }]} />
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">No matching item in the catalogue.</p>
            )}
            <p className="mt-1 text-xs text-muted">
              {m.compatibility === 'confirmed_by_catalogue'
                ? 'Compatibility is stated in the catalogue.'
                : 'Compatibility not confirmed by the catalogue — please check.'}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Alternatives({ list }) {
  return (
    <section aria-label="Alternatives">
      <ul className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {list.map((a) => (
          <EquipmentCard
            key={a.equipment.slug}
            equipment={a.equipment}
            footer={
              <AddToCartButton
                items={[{ ...a.equipment, quantity: a.availability?.requestedQuantity ?? 1 }]}
                period={a.availability?.status === 'available' ? a.availability : null}
              />
            }
          >
            {a.reason && <p className="text-sm text-ink-soft">{a.reason}</p>}
            {a.tradeoffs && <p className="text-xs text-muted">Trade-offs: {a.tradeoffs}</p>}
            <Availability availability={a.availability} />
          </EquipmentCard>
        ))}
      </ul>
    </section>
  );
}

function SupportEscalation({ suggestion }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    category: suggestion.category,
    description: suggestion.summary,
    reservation: suggestion.reference ?? '',
  });
  const [state, setState] = useState({ busy: false, error: null });

  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      const { issue } = await supportApi.create({
        category: form.category,
        description: form.description,
        aiSummary: suggestion.summary,
        ...(form.reservation && { reservation: form.reservation }),
      });
      navigate({ to: `/account/support/${issue.reference}`, state: { justCreated: true } });
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  if (!open) {
    return (
      <div className="border border-dashed border-line p-3 text-sm">
        <p>The assistant suggests contacting the shop about this.</p>
        <button
          type="button"
          className={`${buttonClass('secondary')} mt-2`}
          onClick={() => setOpen(true)}
        >
          Review support request
        </button>
      </div>
    );
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-3 border border-line p-3 text-sm"
      aria-label="Support request"
    >
      <p className="text-xs text-muted">
        Review and edit before sending. Only this description is shared with the shop — not your
        conversation.
      </p>
      <label className="block">
        <span className="text-xs font-medium">Category</span>
        <select
          className={`${inputStyles} mt-1`}
          value={form.category}
          onChange={(e) => setForm({ ...form, category: e.target.value })}
        >
          {Object.entries(SUPPORT_CATEGORY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-xs font-medium">Describe the problem</span>
        <textarea
          className={`${inputStyles} mt-1`}
          rows={4}
          maxLength={3000}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </label>
      {form.reservation && <p className="text-xs text-ink-soft">Reservation: {form.reservation}</p>}
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <div className="flex gap-2">
        <button type="submit" className={buttonClass('primary')} disabled={state.busy}>
          {state.busy ? 'Sending…' : 'Submit support request'}
        </button>
        <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Actions({ actions }) {
  const links = actions
    .filter((a) => a.type !== 'join_waitlist')
    .map((a) => ({ ...a, href: actionHref(a) }));
  const waitlist = actions.find((a) => a.type === 'join_waitlist');
  return (
    <div className="space-y-2">
      {links.some((l) => l.href) && (
        <ul className="flex flex-wrap gap-2" aria-label="Suggested next steps">
          {links
            .filter((l) => l.href)
            .map((l) => (
              <li key={`${l.type}-${l.href}`}>
                <Link
                  {...linkTo(l.href)}
                  className={`${buttonClass('secondary', 'sm')} h-auto py-1.5 text-left whitespace-normal!`}
                >
                  {l.label}
                </Link>
              </li>
            ))}
        </ul>
      )}
      {waitlist && /^[a-z0-9-]+$/.test(waitlist.params.equipment ?? '') && (
        <JoinWaitlistButton
          selection={{
            startAt: waitlist.params.startAt,
            endAt: waitlist.params.endAt,
            items: [
              { equipment: waitlist.params.equipment, quantity: waitlist.params.quantity ?? 1 },
            ],
            packages: [],
          }}
        />
      )}
    </div>
  );
}

export default function StructuredAnswer({ answer, onFollowUp }) {
  const s = answer.structured;
  if (!s) return null;
  return (
    <div className="mt-4 space-y-6">
      {s.facts?.length > 0 && (
        <ul
          aria-label="Verified facts"
          className="space-y-1 border-l-2 border-success pl-3 text-sm text-ink"
        >
          {s.facts.map((f) => (
            <li key={f.text} data-kind={f.kind}>
              {f.text}
            </li>
          ))}
        </ul>
      )}
      {s.verification?.incomplete?.includes('availability_not_checked_no_dates') && (
        <p className="text-xs text-muted">
          Availability was not checked because no rental dates were given.
        </p>
      )}
      {s.recommendations?.length > 0 && <Recommendations list={s.recommendations} />}
      {s.bundle && <Bundle bundle={s.bundle} />}
      {s.comparison && <Comparison comparison={s.comparison} />}
      {s.missingEssentials?.length > 0 && <MissingEssentials list={s.missingEssentials} />}
      {s.alternatives?.length > 0 && <Alternatives list={s.alternatives} />}
      {s.extensionQuote && (
        <p className="border border-line p-3 text-sm">
          Extension to {formatDateTime(s.extensionQuote.toEndAt)}:{' '}
          {formatPKR(s.extensionQuote.totalCharge)} extra
          {s.extensionQuote.available ? '' : ' — not available for that time'}. This is a quote
          only; request it on the reservation page.
        </p>
      )}
      {s.supportEscalation && <SupportEscalation suggestion={s.supportEscalation} />}
      {s.actions?.length > 0 && <Actions actions={s.actions} />}
      {s.followUpQuestions?.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Suggested replies">
          {s.followUpQuestions.map((q) => (
            <li key={q}>
              <button
                type="button"
                dir="auto"
                className={`${buttonClass('ghost', 'sm')} h-auto border border-line py-1.5 text-left whitespace-normal!`}
                onClick={() => onFollowUp?.(q)}
              >
                {q}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(s.recommendations?.length > 0 || s.bundle || s.alternatives?.length > 0) && (
        <p className="text-xs text-muted">
          Recommendations are not reservations. Prices and availability are confirmed again when you
          submit a reservation request.
        </p>
      )}
    </div>
  );
}
