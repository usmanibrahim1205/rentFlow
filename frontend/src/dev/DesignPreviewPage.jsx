import {
  Archive,
  Bell,
  Bot,
  CalendarDays,
  ChartColumn,
  ClipboardList,
  Ellipsis,
  LayoutDashboard,
  Package,
  PackageOpen,
  Plus,
  Search,
  Settings,
  ShoppingBag,
  Trash2,
  User,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import ErrorState from '../components/feedback/ErrorState.jsx';
import { AiBlock, AiSource, Limitations } from '../features/vendor-ai/aiPresentation.jsx';
import LoadingState, { Skeleton } from '../components/feedback/LoadingState.jsx';
import CheckboxField from '../components/form/CheckboxField.jsx';
import DateTimeField from '../components/form/DateTimeField.jsx';
import FormMessage from '../components/form/FormMessage.jsx';
import RadioGroup from '../components/form/RadioGroup.jsx';
import SearchField from '../components/form/SearchField.jsx';
import SelectField from '../components/form/SelectField.jsx';
import TextAreaField from '../components/form/TextAreaField.jsx';
import TextField from '../components/form/TextField.jsx';
import Button from '../components/ui/Button.jsx';
import ConfirmDialog from '../components/ui/ConfirmDialog.jsx';
import DataTable from '../components/ui/DataTable.jsx';
import Dialog from '../components/ui/Dialog.jsx';
import DropdownMenu from '../components/ui/DropdownMenu.jsx';
import EmptyState from '../components/ui/EmptyState.jsx';
import IconButton from '../components/ui/IconButton.jsx';
import LoadError from '../components/ui/LoadError.jsx';
import Metric from '../components/ui/Metric.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import Pagination from '../components/ui/Pagination.jsx';
import SectionHeader from '../components/ui/SectionHeader.jsx';
import StatusBadge from '../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../components/ui/Tabs.jsx';
import { useToast } from '../components/ui/toast.js';
import ToastProvider from '../components/ui/ToastProvider.jsx';
import Tooltip from '../components/ui/Tooltip.jsx';
import {
  CHART_SERIES,
  axisProps,
  barProps,
  gridProps,
  legendProps,
  tooltipProps,
} from '../lib/chartTheme.js';
import { formatPKR, RESERVATION_STATUS_LABELS, RESERVATION_STATUS_TONES } from '../lib/format.js';

/*
 * DEVELOPMENT-ONLY design foundation preview (Phase 9A), at /dev/design.
 * The route is only registered when import.meta.env.DEV is true, so this
 * module is not part of production builds. Every element below is a real,
 * reusable component; only the sample data is invented.
 */

// Token values mirrored from styles/index.css for the swatch table.
const SWATCHES = [
  ['carbon', '#141414', 'Primary text, primary buttons, vendor sidebar'],
  ['graphite', '#262626', 'Raised dark surfaces, hover on carbon'],
  ['canvas', '#F7F7F5', 'Page background'],
  ['surface', '#FFFFFF', 'Panels, inputs, tables, dialogs'],
  ['lime', '#C8F34B', 'Brand accent — sparing; dark text only'],
  ['slate', '#737373', 'Icons, large text, text on white only'],
  ['mist', '#E5E5E2', 'Separators'],
  ['ink-soft', '#3D3D3B', 'Secondary text'],
  ['muted', '#636360', 'Hints, captions, metadata'],
  ['line-strong', '#8A8A87', 'Form-control borders (3:1 UI contrast)'],
];
const SEMANTIC = [
  ['success', '#15803D', '#166534', '#ECF5EF'],
  ['warning', '#B45309', '#92400E', '#FBF1E6'],
  ['danger', '#DC2626', '#B91C1C', '#FCEFEE'],
  ['info', '#2563EB', '#1D4ED8', '#EDF2FD'],
];

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
const ratio = (a, b) => `${contrast(a, b).toFixed(2)}:1`;

const RESERVATIONS = [
  {
    id: 1,
    ref: 'RF-7KQ2MD',
    customer: 'Ayesha Khan',
    item: 'Sony FX3 cinema kit',
    period: '28 Nov – 30 Nov',
    status: 'pending_confirmation',
    total: 18000,
  },
  {
    id: 2,
    ref: 'RF-3XN8LA',
    customer: 'Bilal Ahmed',
    item: 'Aputure 600d + softbox',
    period: '27 Nov – 28 Nov',
    status: 'ready_for_pickup',
    total: 7500,
  },
  {
    id: 3,
    ref: 'RF-9PD4TC',
    customer: 'Sana Malik',
    item: 'Canon RF 24-70mm f/2.8',
    period: '22 Nov – 25 Nov',
    status: 'overdue',
    total: 12600,
  },
  {
    id: 4,
    ref: 'RF-1HB6WE',
    customer: 'Usman Tariq',
    item: 'Wireless mic set (2)',
    period: '20 Nov – 21 Nov',
    status: 'completed',
    total: 4000,
  },
];

const CHART = [
  { day: '20 Nov', charges: 14000, cash: 9000 },
  { day: '21 Nov', charges: 8000, cash: 12000 },
  { day: '22 Nov', charges: 21000, cash: 15000 },
  { day: '23 Nov', charges: 6000, cash: 6000 },
  { day: '24 Nov', charges: 17500, cash: 11000 },
  { day: '25 Nov', charges: 9500, cash: 14500 },
  { day: '26 Nov', charges: 12000, cash: 8000 },
];

function Block({ id, title, description, children }) {
  return (
    <section id={`${id}-section`} aria-labelledby={id} className="py-10">
      <SectionHeader id={id} title={title} description={description} />
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Swatch({ name, hex, role }) {
  return (
    <li className="flex items-center gap-3 border-b border-line py-2.5">
      <span
        aria-hidden="true"
        className="size-9 shrink-0 rounded-xs border border-line"
        style={{ background: hex }}
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {name} <span className="font-mono text-xs text-muted">{hex}</span>
        </p>
        <p className="type-caption text-muted">{role}</p>
      </div>
      <p className="type-caption text-right text-ink-soft tabular-nums">
        on white {ratio(hex, '#FFFFFF')}
        <br />
        on canvas {ratio(hex, '#F7F7F5')}
      </p>
    </li>
  );
}

function TypeRow({ token, spec, children }) {
  return (
    <div className="grid gap-1 border-b border-line py-4 sm:grid-cols-[10rem_1fr] sm:gap-6">
      <div>
        <p className="font-mono text-xs text-ink">{token}</p>
        <p className="type-caption text-muted">{spec}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="secondary"
        onClick={() =>
          toast.show({ title: 'Reservation confirmed', message: 'RF-7KQ2MD · customer notified' })
        }
      >
        Show success toast
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          toast.show({
            tone: 'error',
            title: 'Payment not recorded',
            message: 'The server rejected the amount. Nothing was saved.',
          })
        }
      >
        Show error toast
      </Button>
    </div>
  );
}

function ShellSketches() {
  const vendorNav = [
    [
      'Operations',
      [
        [LayoutDashboard, 'Dashboard', true],
        [ClipboardList, 'Reservations'],
        [CalendarDays, 'Calendar'],
      ],
    ],
    [
      'Inventory',
      [
        [Package, 'Equipment'],
        [PackageOpen, 'Packages'],
        [Wrench, 'Maintenance'],
      ],
    ],
    ['Insight', [[ChartColumn, 'Analytics']]],
  ];
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <figure>
        <figcaption className="mb-2 type-caption text-muted">
          Customer shell — editorial top bar (sketch, not interactive)
        </figcaption>
        <div className="overflow-hidden border border-line bg-surface">
          <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
            <span className="font-display text-lg font-semibold tracking-tight">RentFlow</span>
            <span className="hidden gap-5 text-sm text-ink-soft sm:flex">
              <span className="font-medium text-ink">Equipment</span>
              <span>Packages</span>
              <span className="inline-flex items-center gap-1.5">
                <Bot aria-hidden="true" className="size-4" /> Ask RentFlow
              </span>
            </span>
            <span className="flex items-center gap-3 text-ink-soft">
              <Bell aria-hidden="true" className="size-5" />
              <ShoppingBag aria-hidden="true" className="size-5" />
              <User aria-hidden="true" className="size-5" />
            </span>
          </div>
          <div className="px-5 py-8">
            <p className="type-overline text-muted">Cinema · Photo · Events</p>
            <p className="mt-2 type-headline">Professional gear, booked by the hour.</p>
            <div className="mt-5 flex gap-2">
              <Button variant="accent" size="lg">
                Browse equipment
              </Button>
              <Button variant="secondary" size="lg">
                View packages
              </Button>
            </div>
          </div>
        </div>
      </figure>
      <figure>
        <figcaption className="mb-2 type-caption text-muted">
          Vendor shell — monochrome sidebar, light workspace (sketch, not interactive)
        </figcaption>
        <div className="flex min-h-72 overflow-hidden border border-line">
          <div
            data-surface="inverse"
            className="w-44 shrink-0 bg-inverse py-3 text-on-inverse-muted"
          >
            <p className="px-4 pb-3 font-display font-semibold text-on-inverse">RentFlow</p>
            {vendorNav.map(([group, items]) => (
              <div key={group} className="mt-2">
                <p className="px-4 py-1 text-[0.6875rem] font-semibold tracking-wider uppercase">
                  {group}
                </p>
                {items.map(([Icon, label, active]) => (
                  <p
                    key={label}
                    className={`flex items-center gap-2.5 border-l-2 px-4 py-1.5 text-sm ${
                      active
                        ? 'border-lime bg-inverse-raised text-on-inverse'
                        : 'border-transparent'
                    }`}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                    {label}
                  </p>
                ))}
              </div>
            ))}
          </div>
          <div className="min-w-0 flex-1 bg-canvas">
            <div className="flex h-12 items-center justify-between border-b border-line bg-surface px-4">
              <span className="text-sm text-muted">Operations / Dashboard</span>
              <span className="flex items-center gap-3 text-ink-soft">
                <Search aria-hidden="true" className="size-4" />
                <Bell aria-hidden="true" className="size-4" />
              </span>
            </div>
            <div className="p-4">
              <p className="type-title">Today’s operations</p>
              <dl className="mt-4 grid grid-cols-2 gap-4">
                <Metric label="Pickups today" value="4" />
                <Metric label="Overdue" value="1" tone="danger" />
              </dl>
            </div>
          </div>
        </div>
      </figure>
    </div>
  );
}

export default function DesignPreviewPage() {
  const [tab, setTab] = useState('overview');
  const [dialog, setDialog] = useState(null);
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState('cash');
  const [table, setTable] = useState(false);

  const columns = [
    {
      key: 'ref',
      header: 'Reference',
      render: (r) => <span className="font-mono text-xs font-medium">{r.ref}</span>,
    },
    { key: 'customer', header: 'Customer' },
    { key: 'item', header: 'Equipment', hideBelow: 'md' },
    { key: 'period', header: 'Period', hideBelow: 'sm' },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
          {RESERVATION_STATUS_LABELS[r.status]}
        </StatusBadge>
      ),
    },
    { key: 'total', header: 'Total', numeric: true, render: (r) => formatPKR(r.total) },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (r) => (
        <DropdownMenu
          label={`Actions for ${r.ref}`}
          iconOnly
          trigger={<Ellipsis aria-hidden="true" className="size-4" />}
          triggerClassName="inline-flex size-8 items-center justify-center rounded-md text-ink-soft hover:bg-hover hover:text-ink"
          items={[
            { label: 'Open reservation', icon: ClipboardList, onSelect: () => {} },
            { label: 'Archive', icon: Archive, onSelect: () => {} },
            {
              label: 'Cancel reservation',
              icon: Trash2,
              tone: 'danger',
              onSelect: () => setDialog('confirm'),
            },
          ]}
        />
      ),
    },
  ];

  return (
    <ToastProvider>
      <div className="min-h-dvh bg-canvas">
        <div className="border-b border-line bg-surface">
          <div className="mx-auto flex max-w-content items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <p className="font-display text-lg font-semibold tracking-tight">RentFlow</p>
            <StatusBadge tone="accent">Development preview — not in production builds</StatusBadge>
          </div>
        </div>

        <main className="mx-auto max-w-content px-4 pb-24 sm:px-6">
          <PageHeader
            eyebrow="Phase 9A · Design foundation"
            title="Industrial minimalism, precise and restrained"
            size="headline"
            meta={
              <span>
                Tokens, type and shared components for both portals. See docs/DESIGN-SYSTEM.md.
              </span>
            }
          />

          <Block
            id="colour"
            title="Colour tokens"
            description="Neutral foundation with one brand accent. Lime is never text on light surfaces; it carries dark text or marks a single emphasis."
          >
            <div className="grid gap-x-10 lg:grid-cols-2">
              <ul>
                {SWATCHES.slice(0, 5).map(([n, h, r]) => (
                  <Swatch key={n} name={n} hex={h} role={r} />
                ))}
              </ul>
              <ul>
                {SWATCHES.slice(5).map(([n, h, r]) => (
                  <Swatch key={n} name={n} hex={h} role={r} />
                ))}
              </ul>
            </div>
            <h3 className="mt-8 type-label">Semantic status — fill · text on tint · tint</h3>
            <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {SEMANTIC.map(([name, fill, ink, soft]) => (
                <li key={name} className="border border-line bg-surface">
                  <div className="h-10" style={{ background: fill }} aria-hidden="true" />
                  <div className="px-3 py-2" style={{ background: soft, color: ink }}>
                    <p className="text-sm font-medium capitalize">{name}</p>
                    <p className="type-caption tabular-nums">
                      text on tint {ratio(ink, soft)} · fill on white {ratio(fill, '#FFFFFF')}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Block>

          <Block
            id="type"
            title="Typography"
            description="Space Grotesk for brand headings (customer portal); Inter for everything operational. Tabular numerals for figures."
          >
            <TypeRow token="type-display" spec="Space Grotesk 600 · 40–68px">
              <p className="type-display">Rent the right kit.</p>
            </TypeRow>
            <TypeRow token="type-headline" spec="Space Grotesk 600 · 30–44px">
              <p className="type-headline">Cinema cameras</p>
            </TypeRow>
            <TypeRow token="type-title" spec="Inter 600 · 24/32 — vendor page titles">
              <p className="type-title">Reservations</p>
            </TypeRow>
            <TypeRow token="type-section" spec="Inter 600 · 18/26">
              <p className="type-section">Handover checklist</p>
            </TypeRow>
            <TypeRow token="text-base / text-sm" spec="Inter 400 · 16/24, 14/20">
              <p className="max-w-reading">
                Deposits are refundable and held separately from rental charges. Pickup and return
                times are in Pakistan time.
              </p>
              <p className="mt-1 text-sm text-ink-soft">Secondary copy at 14px in ink-soft.</p>
            </TypeRow>
            <TypeRow
              token="type-label · type-caption · type-overline"
              spec="13/20 500 · 12/16 · 12 caps"
            >
              <p className="type-label">Asset code</p>
              <p className="type-caption text-muted">Shown on the unit’s label</p>
              <p className="mt-1 type-overline text-muted">Operations</p>
            </TypeRow>
            <TypeRow token="type-metric · text-table" spec="28/34 tabular · 13/20">
              <p className="type-metric">{formatPKR(1284500)}</p>
              <p className="text-table tabular-nums">
                RF-7KQ2MD · 3 units · 48 h · {formatPKR(18000)}
              </p>
            </TypeRow>
          </Block>

          <Block
            id="buttons"
            title="Buttons"
            description="One component, six variants, three sizes. Lime appears at most once per view."
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button>Primary</Button>
              <Button variant="accent" icon={Plus}>
                Accent
              </Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="danger" icon={Trash2}>
                Danger
              </Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="link">Link-style</Button>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary">
                Small 32px
              </Button>
              <Button size="md" variant="secondary">
                Medium 40px
              </Button>
              <Button size="lg" variant="secondary">
                Large 48px
              </Button>
              <Button loading loadingLabel="Saving…">
                Save
              </Button>
              <Button disabled variant="secondary">
                Disabled
              </Button>
              <IconButton icon={Settings} label="Settings" />
              <IconButton icon={Bell} label="Notifications" size="sm" />
              <Tooltip content="Times are Pakistan time (PKT)">
                <Button variant="ghost" size="sm">
                  Hover or focus me
                </Button>
              </Tooltip>
            </div>
          </Block>

          <Block
            id="forms"
            title="Form controls"
            description="Labels above controls, hints below, errors as text with aria-invalid and aria-describedby."
          >
            <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
              <TextField label="Full name" defaultValue="Ayesha Khan" autoComplete="off" />
              <TextField
                label="Email"
                type="email"
                defaultValue="ayesha@example"
                error="Enter a valid email address."
              />
              <SelectField
                label="Category"
                defaultValue="cameras"
                options={[
                  { value: 'cameras', label: 'Cameras' },
                  { value: 'lighting', label: 'Lighting' },
                ]}
              />
              <DateTimeField label="Pickup" defaultValue="2026-11-28T10:00" />
              <TextAreaField
                label="Return notes"
                hint="Visible to staff only."
                rows={3}
                defaultValue="Lens cap missing."
              />
              <div className="space-y-4">
                <SearchField
                  label="Search reservations"
                  placeholder="Reference, customer or item"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onClear={() => setSearch('')}
                />
                <CheckboxField
                  label="Send WhatsApp reminder"
                  description="Only if the customer opted in."
                  defaultChecked
                />
                <RadioGroup
                  legend="Payment method"
                  inline
                  value={method}
                  onChange={setMethod}
                  options={[
                    { value: 'cash', label: 'Cash' },
                    { value: 'bank', label: 'Bank transfer' },
                    { value: 'card', label: 'Card' },
                  ]}
                />
              </div>
            </div>
            <div className="mt-5 max-w-lg space-y-2">
              <FormMessage>Incorrect email or password</FormMessage>
              <FormMessage tone="success">Profile saved.</FormMessage>
            </div>
          </Block>

          <Block
            id="status"
            title="Status indicators"
            description="Text label + square marker + tone. Never colour alone."
          >
            <div className="flex flex-wrap gap-2">
              {Object.keys(RESERVATION_STATUS_LABELS).map((status) => (
                <StatusBadge key={status} tone={RESERVATION_STATUS_TONES[status]}>
                  {RESERVATION_STATUS_LABELS[status]}
                </StatusBadge>
              ))}
              <StatusBadge tone="info">Scheduled</StatusBadge>
              <StatusBadge tone="accent">New</StatusBadge>
            </div>
          </Block>

          <Block
            id="data"
            title="Tabs, metrics and tables"
            description="Vendor density: compact rows, rules not cards, numeric columns right-aligned."
          >
            <Tabs
              label="Reservation views"
              idBase="preview"
              value={tab}
              onChange={setTab}
              items={[
                { id: 'overview', label: 'Overview' },
                { id: 'list', label: 'Reservations', count: RESERVATIONS.length },
                { id: 'empty', label: 'Archived', count: 0 },
              ]}
            />
            <TabPanel idBase="preview" id={tab} className="pt-6">
              {tab === 'overview' && (
                <dl className="grid grid-cols-2 gap-6 lg:grid-cols-4">
                  <Metric label="Awaiting confirmation" value="3" to="/dev/design" />
                  <Metric label="Pickups today" value="4" />
                  <Metric label="Overdue" value="1" tone="danger" hint="Past expected return" />
                  <Metric
                    label="Cash collected (30 days)"
                    value={formatPKR(284500)}
                    hint="+12% vs previous"
                  />
                </dl>
              )}
              {tab === 'list' && (
                <>
                  <DataTable
                    caption="Reservations (sample data)"
                    columns={columns}
                    rows={RESERVATIONS}
                  />
                  <Pagination
                    pagination={{ page: 1, totalPages: 3, total: 11, limit: 4 }}
                    onPageChange={() => {}}
                    label="reservations"
                  />
                </>
              )}
              {tab === 'empty' && (
                <EmptyState
                  icon={Archive}
                  title="No archived reservations"
                  action={<Button variant="secondary">Show all reservations</Button>}
                >
                  Completed and cancelled reservations appear here after 90 days.
                </EmptyState>
              )}
            </TabPanel>
          </Block>

          <Block
            id="dialogs"
            title="Dialogs and drawer"
            description="Native modal dialog: focus trapped, Escape closes, focus returns to the trigger."
          >
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setDialog('form')}>
                Open dialog
              </Button>
              <Button variant="danger" onClick={() => setDialog('confirm')}>
                Cancel reservation…
              </Button>
              <Button variant="secondary" onClick={() => setDialog('drawer')}>
                Open drawer
              </Button>
            </div>
            <Dialog
              open={dialog === 'form'}
              onClose={() => setDialog(null)}
              title="Record payment"
              description="RF-7KQ2MD · balance due Rs 18,000"
              footer={
                <>
                  <Button variant="secondary" onClick={() => setDialog(null)}>
                    Cancel
                  </Button>
                  <Button onClick={() => setDialog(null)}>Record payment</Button>
                </>
              }
            >
              <div className="space-y-4">
                <TextField
                  label="Amount (PKR)"
                  inputMode="numeric"
                  defaultValue="18000"
                  data-autofocus
                />
                <SelectField
                  label="Method"
                  options={[
                    { value: 'cash', label: 'Cash' },
                    { value: 'bank', label: 'Bank transfer' },
                  ]}
                />
              </div>
            </Dialog>
            <ConfirmDialog
              open={dialog === 'confirm'}
              onClose={() => setDialog(null)}
              onConfirm={() => new Promise((resolve) => setTimeout(resolve, 600))}
              title="Cancel reservation RF-7KQ2MD?"
              confirmLabel="Cancel reservation"
              busyLabel="Cancelling…"
              tone="danger"
            >
              The customer is notified and the units are released. This cannot be undone.
            </ConfirmDialog>
            <Dialog
              open={dialog === 'drawer'}
              onClose={() => setDialog(null)}
              title="RF-3XN8LA"
              description="Ready for pickup · Bilal Ahmed"
              placement="right"
            >
              <dl className="grid grid-cols-2 gap-4">
                <Metric label="Units" value="2" />
                <Metric label="Balance" value={formatPKR(0)} />
              </dl>
            </Dialog>
          </Block>

          <Block id="feedback" title="Loading, empty and error states">
            <div className="grid items-start gap-6 md:grid-cols-2">
              <div className="border border-line bg-surface px-4">
                <LoadingState label="Loading reservations" inline />
                <div className="space-y-2 pb-4">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                </div>
              </div>
              <EmptyState title="No equipment matches these filters">
                Clear the search or choose another category.
              </EmptyState>
              <LoadError
                what="the reservations"
                error={{ message: 'The server did not respond in time.' }}
                onRetry={() => {}}
              />
              <div className="border border-line bg-surface px-5">
                <ErrorState
                  as="h3"
                  title="This page could not be shown"
                  message="Go back and try again."
                  action={<Button variant="secondary">Back to dashboard</Button>}
                />
              </div>
            </div>
            <div className="mt-6">
              <ToastDemo />
            </div>
          </Block>

          <Block
            id="charts"
            title="Chart styling"
            description="Token colours, horizontal guides only, carbon tooltip, and a data table for every chart."
          >
            <div className="border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="type-label">Charges assessed and cash collected per day</h3>
                <Button variant="ghost" size="sm" onClick={() => setTable((t) => !t)}>
                  {table ? 'Show chart' : 'Show data table'}
                </Button>
              </div>
              {table ? (
                <div className="mt-3">
                  <DataTable
                    caption="Charges and cash per day"
                    columns={[
                      { key: 'day', header: 'Day' },
                      {
                        key: 'charges',
                        header: 'Charges',
                        numeric: true,
                        render: (r) => formatPKR(r.charges),
                      },
                      {
                        key: 'cash',
                        header: 'Cash',
                        numeric: true,
                        render: (r) => formatPKR(r.cash),
                      },
                    ]}
                    rows={CHART}
                    getRowKey={(r) => r.day}
                  />
                </div>
              ) : (
                <div
                  className="mt-3 h-64"
                  role="img"
                  aria-label="Bar chart of charges and cash per day; use Show data table for values."
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={CHART} barGap={2}>
                      <CartesianGrid {...gridProps} />
                      <XAxis dataKey="day" {...axisProps} />
                      <YAxis {...axisProps} width={56} tickFormatter={(v) => `${v / 1000}k`} />
                      <ChartTooltip {...tooltipProps} formatter={(v) => formatPKR(v)} />
                      <Legend {...legendProps} />
                      <Bar
                        dataKey="charges"
                        name="Charges assessed"
                        fill={CHART_SERIES[0]}
                        {...barProps}
                      />
                      <Bar
                        dataKey="cash"
                        name="Cash collected"
                        fill={CHART_SERIES[1]}
                        {...barProps}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </Block>

          <Block
            id="ai"
            title="AI output"
            description="AI interpretation always sits in AiBlock (info rule, overline, source and time), apart from verified figures. The mock source is always labelled."
          >
            <div className="max-w-2xl space-y-3">
              <AiBlock
                label="Example AI interpretation"
                source="mock"
                kind="insights"
                at="2026-11-29T05:00:00Z"
              >
                <p>Two rentals finished late this week; review the return reminders.</p>
                <Limitations items={['Only seven days of activity — no firm conclusion.']} />
              </AiBlock>
              <AiSource source="gemini" model="example-model" kind="answer" />
            </div>
          </Block>

          <Block
            id="shells"
            title="Portal shells"
            description="Same tokens, two experiences: CustomerShell (editorial storefront, light) and VendorShell (carbon sidebar, compact workspace). Sketch of the layout; the real shells wrap every route."
          >
            <ShellSketches />
          </Block>
        </main>
      </div>
    </ToastProvider>
  );
}
