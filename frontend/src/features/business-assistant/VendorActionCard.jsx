import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Check,
  CircleAlert,
  ClipboardCheck,
  ImagePlus,
  PencilLine,
  RotateCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import Button from '../../components/ui/Button.jsx';
import Link from '../../components/ui/Link.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import { formatPKR } from '../../lib/format.js';
import { linkTo } from '../../lib/routing.js';
import { inventoryApi } from '../inventory/inventory.api.js';
import { businessAiApi } from './businessAi.api.js';
import { safeLink } from './format.js';

/**
 * Batch AI-3: a confirmation card for one vendor action prepared by Flo for Business.
 * Every value shown comes from the backend proposal; nothing changes until the staff
 * member presses the confirm button, and the card then shows the real outcome.
 */

const ACTION_STATUS = {
  proposed: { label: 'Waiting for your confirmation', tone: 'warning' },
  executing: { label: 'Working…', tone: 'neutral' },
  executed: { label: 'Done', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  superseded: { label: 'Replaced by a newer version', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
  stale: { label: 'Records changed', tone: 'warning' },
  failed: { label: 'Not completed', tone: 'negative' },
};

const CLOSED_COPY = {
  cancelled: 'You cancelled this action. Nothing was changed.',
  superseded: 'A newer version of this action replaced this card. Use the latest card below.',
  expired: 'This confirmation expired before it was used. Nothing was changed.',
};

const ROW_TONES = {
  positive: 'text-success-ink',
  warning: 'text-warning-ink',
  negative: 'text-danger-ink',
  neutral: 'text-ink-soft',
};

const money = (n) => (typeof n === 'number' && Number.isFinite(n) ? formatPKR(n) : '—');

/** Refresh any open vendor pages the action may have changed. */
function useRefreshVendorData() {
  const queryClient = useQueryClient();
  return () =>
    queryClient?.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] === 'resource' &&
        q.queryKey.some((k) =>
          /reservation|rental|equipment|inventory|unit|package|finance|ledger|review|operations|dashboard|analytics|briefing|extension|payment/i.test(
            String(k),
          ),
        ),
    });
}

function Overline({ children }) {
  return (
    <p className="flex items-center gap-1.5 type-overline text-muted">
      <ClipboardCheck aria-hidden="true" className="size-3.5 text-forest" />
      {children}
    </p>
  );
}

function Facts({ facts }) {
  if (!facts?.length) return null;
  return (
    <dl className="mt-3 grid gap-x-5 gap-y-2 rounded-xl bg-ivory p-3 text-xs sm:grid-cols-2">
      {facts.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-muted">{f.label}</dt>
          <dd className="font-semibold break-words text-ink">{f.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function Progress({ progress }) {
  if (!progress?.total) return null;
  const pct = (n) => Math.round((Math.min(n, progress.total) / progress.total) * 100);
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="font-semibold text-ink">{progress.label ?? 'Progress'}</span>
        <span className="tabular-nums text-ink-soft">
          {progress.current} of {progress.total}
          {progress.proposed !== undefined && progress.proposed !== progress.current && (
            <>
              {' '}
              → <strong className="text-forest">{progress.proposed}</strong> of {progress.total}
            </>
          )}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={progress.label ?? 'Progress'}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.current}
        className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-linen"
      >
        {progress.proposed !== undefined && (
          <span
            className="absolute inset-y-0 left-0 rounded-full bg-sage"
            style={{ width: `${pct(progress.proposed)}%` }}
          />
        )}
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-forest"
          style={{ width: `${pct(progress.current)}%` }}
        />
      </div>
    </div>
  );
}

function Changes({ changes }) {
  if (!changes?.length) return null;
  return (
    <div className="mt-3 overflow-x-auto max-md:stack-table">
      <table role="table" className="w-full min-w-[20rem] text-left text-xs">
        <caption className="sr-only">Current and proposed values</caption>
        <thead role="rowgroup">
          <tr role="row" className="text-muted">
            <th role="columnheader" scope="col" className="py-1 pr-3 font-medium">
              Field
            </th>
            <th role="columnheader" scope="col" className="py-1 pr-3 font-medium">
              Current
            </th>
            <th role="columnheader" scope="col" className="py-1 font-medium">
              Proposed
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {changes.map((c) => (
            <tr key={c.label} role="row" className="border-t border-linen align-top">
              <th role="rowheader" scope="row" className="py-1.5 pr-3 font-medium text-ink-soft">
                {c.label}
              </th>
              <td role="cell" className="py-1.5 pr-3 break-words text-ink-soft">
                <span className="table-stack-label hidden" aria-hidden="true">
                  Current
                </span>
                <span className="table-stack-value contents">
                  {typeof c.current === 'number' ? money(c.current) : (c.current ?? '—')}
                </span>
              </td>
              <td role="cell" className="py-1.5 font-semibold break-words text-ink">
                <span className="table-stack-label hidden" aria-hidden="true">
                  Proposed
                </span>
                <span className="table-stack-value contents">
                  {typeof c.proposed === 'number' ? money(c.proposed) : (c.proposed ?? '—')}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Items({ items }) {
  if (!items?.rows?.length) return null;
  return (
    <div className="mt-3">
      {items.title && <p className="text-xs font-semibold text-ink">{items.title}</p>}
      <ul className="mt-1 divide-y divide-linen rounded-xl border border-linen bg-surface">
        {items.rows.map((r, i) => (
          <li
            key={`${r.label}-${i}`}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2 text-xs"
          >
            <span className="flex min-w-0 items-center gap-2 break-words text-ink">
              {r.image && (
                <img
                  src={r.image}
                  alt=""
                  loading="lazy"
                  className="size-9 shrink-0 rounded-lg border border-linen object-cover"
                />
              )}
              <span className="min-w-0">
                {r.link && safeLink({ to: r.link }) ? (
                  <Link to={r.link} className="hover:underline">
                    {r.label}
                  </Link>
                ) : (
                  r.label
                )}
                {r.detail && <span className="block text-[0.6875rem] text-muted">{r.detail}</span>}
              </span>
            </span>
            {r.amount !== undefined ? (
              <span className="tabular-nums text-ink">{money(r.amount)}</span>
            ) : (
              <span className={`text-right ${ROW_TONES[r.tone] ?? 'text-ink-soft'}`}>
                {r.current && r.proposed && r.current !== r.proposed ? (
                  <>
                    <span className="text-muted">{r.current}</span> → {r.proposed}
                  </>
                ) : (
                  (r.proposed ?? r.current ?? '')
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function MoneyList({ rows }) {
  if (!rows?.length) return null;
  return (
    <dl className="mt-3 rounded-xl border border-linen bg-surface px-3 py-1.5">
      {rows.map((m) => (
        <div key={m.label} className="flex items-baseline justify-between gap-3 py-1">
          <dt className={m.strong ? 'font-semibold text-ink' : 'text-ink-soft'}>
            {m.label}
            {m.hint && <span className="block text-xs font-normal text-muted">{m.hint}</span>}
          </dt>
          <dd className={`tabular-nums ${m.strong ? 'font-semibold text-ink' : 'text-ink'}`}>
            {money(m.amount)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Notes({ notes }) {
  if (!notes?.length) return null;
  return (
    <div className="mt-3 space-y-2">
      {notes.map((n) => (
        <div key={n.label} className="rounded-xl bg-ivory px-3 py-2 text-xs">
          <p className="font-semibold text-ink">{n.label}</p>
          <p className="mt-0.5 whitespace-pre-line break-words text-ink-soft">{n.body}</p>
        </div>
      ))}
    </div>
  );
}

function Bullets({ title, rows, tone }) {
  if (!rows?.length) return null;
  const warn = tone === 'warning';
  return (
    <div
      className={`mt-3 rounded-xl px-3 py-2 text-xs ${warn ? 'bg-warning-soft text-warning-ink' : 'bg-sf-tint text-ink-soft'}`}
    >
      <p className="flex items-center gap-1.5 font-semibold">
        {warn ? (
          <CircleAlert aria-hidden="true" className="size-3.5" />
        ) : (
          <ShieldCheck aria-hidden="true" className="size-3.5 text-forest" />
        )}
        {title}
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {rows.map((r, i) => (
          <li key={i}>
            {typeof r === 'string' ? r : `${r.label}${r.detail ? ` — ${r.detail}` : ''}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Links({ links }) {
  const safe = (links ?? []).map(safeLink).filter(Boolean);
  if (!safe.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {safe.map((l) => (
        <Link
          key={l.to}
          {...linkTo(l.to)}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-forest/25 bg-surface px-3.5 text-xs font-medium text-forest hover:border-forest hover:bg-sf-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
        >
          {l.label}
          <ArrowRight aria-hidden="true" className="size-3" />
        </Link>
      ))}
    </div>
  );
}

/** After a listing is created: add real photos through the existing upload endpoint. */
function PhotoUpload({ equipmentId }) {
  const input = useRef(null);
  const [state, setState] = useState({ busy: false, added: 0, error: '' });
  const upload = async (files) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    let added = 0;
    try {
      for (const file of files) {
        await inventoryApi.uploadImage(equipmentId, file);
        added += 1;
      }
      setState((s) => ({ busy: false, added: s.added + added, error: '' }));
    } catch (error) {
      setState((s) => ({
        busy: false,
        added: s.added + added,
        error: error?.message ?? 'The photo could not be uploaded.',
      }));
    }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) upload(files);
        }}
      />
      <Button
        variant="secondary"
        size="sm"
        icon={ImagePlus}
        loading={state.busy}
        loadingLabel="Uploading…"
        onClick={() => input.current?.click()}
      >
        Add photos
      </Button>
      {state.added > 0 && (
        <span role="status" className="text-xs text-success-ink">
          {state.added} photo{state.added === 1 ? '' : 's'} added.
        </span>
      )}
      {state.error && (
        <span role="alert" className="text-xs text-danger-ink">
          {state.error}
        </span>
      )}
    </div>
  );
}

function Result({ result }) {
  if (!result) return null;
  return (
    <div className="mt-3 rounded-xl border border-success/30 bg-success-soft px-3 py-2 text-xs text-success-ink">
      <p className="flex items-start gap-1.5 font-semibold">
        <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>{result.message}</span>
      </p>
      {result.skipped?.length > 0 && (
        <ul className="mt-1 list-disc pl-6">
          {result.skipped.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {result.notice && <p className="mt-1">{result.notice}</p>}
    </div>
  );
}

export default function VendorActionCard({
  action: initial,
  onRefine,
  busy = false,
  onActionStatus,
}) {
  const [action, setAction] = useState(initial);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null); // { kind, message }
  const [replacement, setReplacement] = useState(null);
  const inFlight = useRef(false);
  const headingId = useId();
  const refresh = useRefreshVendorData();
  const [seen, setSeen] = useState(initial);
  // A newer server copy (conversation refetch) replaces the local one.
  if (initial !== seen) {
    setSeen(initial);
    setAction(initial);
  }

  const p = action.preview ?? {};
  const status = ACTION_STATUS[action.status] ?? ACTION_STATUS.failed;
  const open = action.status === 'proposed';
  const working = pending !== null || action.status === 'executing';
  const liveStatus =
    pending === 'confirm'
      ? 'executing'
      : error?.kind === 'confirm' && action.status === 'proposed'
        ? 'failed'
        : action.status;
  useEffect(() => {
    onActionStatus?.(action.id, liveStatus);
  }, [action.id, liveStatus, onActionStatus]);
  useEffect(() => () => onActionStatus?.(action.id, undefined), [action.id, onActionStatus]);

  const run = async (kind, fn) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(kind);
    setError(null);
    try {
      const res = await fn();
      if (res?.action) {
        if (kind === 'refresh') {
          setReplacement(res.action);
          setAction((a) => ({
            ...a,
            status: 'superseded',
            confirmable: false,
            refreshable: false,
          }));
        } else setAction(res.action);
      }
      if (kind === 'confirm' && res?.action?.status === 'executed') refresh();
    } catch (err) {
      setError({ kind, message: err?.message ?? 'Something went wrong. Nothing was changed.' });
      // Re-read the card so it shows the true state (failed, stale, executed elsewhere…).
      const fresh = await businessAiApi.action(action.id).catch(() => null);
      if (fresh?.action) {
        setAction(fresh.action);
        if (fresh.action.status === 'executed') refresh();
      }
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  return (
    <>
      <section
        aria-labelledby={headingId}
        className={`rf-card-in rounded-2xl border bg-porcelain p-3.5 text-sm sm:p-4 ${
          open ? 'border-forest/25 shadow-card' : 'border-linen'
        } ${['cancelled', 'superseded', 'expired'].includes(action.status) ? 'opacity-90' : ''}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Overline>{action.label}</Overline>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        </div>
        <h3 id={headingId} className="mt-1.5 font-display text-base font-semibold text-ink">
          {p.title ?? action.label}
        </h3>
        <Facts facts={p.facts} />
        <Progress
          progress={
            action.status === 'executed' && action.result?.progress
              ? {
                  label: p.progress?.label,
                  current: action.result.progress.prepared,
                  total: action.result.progress.total,
                }
              : p.progress
          }
        />
        <Changes changes={p.changes} />
        <Items items={p.items} />
        <MoneyList rows={p.money} />
        <Notes notes={p.notes} />
        {open && <Bullets title="Check before confirming" rows={p.warnings} tone="warning" />}
        {open && <Bullets title="Conflicts" rows={p.conflicts} tone="warning" />}
        {open && <Bullets title="What happens when you confirm" rows={p.effects} />}

        {action.status === 'executed' && <Result result={action.result} />}
        {action.status === 'executed' && action.result?.uploadImages?.equipmentId && (
          <PhotoUpload equipmentId={action.result.uploadImages.equipmentId} />
        )}
        {CLOSED_COPY[action.status] && (
          <p className="mt-3 text-xs text-ink-soft">{CLOSED_COPY[action.status]}</p>
        )}
        {action.status === 'stale' && (
          <p className="mt-3 rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning-ink">
            {action.staleReason ??
              'The records changed since this preview, so it can no longer be confirmed.'}{' '}
            Nothing was changed.
          </p>
        )}
        {action.status === 'failed' && action.failure && (
          <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-ink">
            {action.failure.message}
          </p>
        )}
        {/* The card already explains a failed or stale confirm; a refused refresh needs its own message. */}
        {error && (error.kind === 'refresh' || !['failed', 'stale'].includes(action.status)) && (
          <div className="mt-3">
            <FormMessage>{error.message}</FormMessage>
          </div>
        )}

        <Links links={action.status === 'executed' ? (action.result?.links ?? p.links) : p.links} />

        {open && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              variant={action.tone === 'danger' ? 'danger' : 'primary'}
              size="sm"
              icon={Check}
              loading={pending === 'confirm'}
              loadingLabel="Working…"
              disabled={working}
              onClick={() =>
                run('confirm', () => businessAiApi.confirmAction(action.id, action.version))
              }
            >
              {action.confirmLabel}
            </Button>
            {onRefine && (
              <Button
                variant="secondary"
                size="sm"
                icon={PencilLine}
                disabled={working || busy}
                onClick={() => onRefine('Change this: ')}
              >
                Refine
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              loading={pending === 'dismiss'}
              disabled={working}
              onClick={() => run('dismiss', () => businessAiApi.dismissAction(action.id))}
            >
              Cancel
            </Button>
          </div>
        )}
        {action.refreshable && !replacement && (
          <div className="mt-4">
            <Button
              variant="secondary"
              size="sm"
              icon={RotateCw}
              loading={pending === 'refresh'}
              loadingLabel="Checking records…"
              disabled={working}
              onClick={() => run('refresh', () => businessAiApi.refreshAction(action.id))}
            >
              Prepare again
            </Button>
          </div>
        )}
        {open && action.expiresAt && (
          <p className="mt-2 text-[0.6875rem] text-muted">
            Valid until{' '}
            {new Date(action.expiresAt).toLocaleTimeString('en-PK', {
              hour: 'numeric',
              minute: '2-digit',
              timeZone: 'Asia/Karachi',
            })}{' '}
            PKT. Nothing changes until you confirm.
          </p>
        )}
      </section>
      {replacement && (
        <div className="mt-3">
          <VendorActionCard
            action={replacement}
            onRefine={onRefine}
            busy={busy}
            onActionStatus={onActionStatus}
          />
        </div>
      )}
    </>
  );
}
