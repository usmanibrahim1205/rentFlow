const PAGES = {
  '': ['dashboard', 'Dashboard', ['period']],
  reservations: ['rentals', 'Reservations', ['status', 'queue', 'from', 'to']],
  calendar: ['calendar', 'Calendar', ['from']],
  inventory: ['inventory', 'Equipment', ['status', 'stock', 'category']],
  units: ['unit', 'Equipment unit'],
  overview: ['stock', 'Stock summary'],
  categories: ['categories', 'Categories'],
  packages: ['packages', 'Packages', ['status']],
  reviews: ['reviews', 'Reviews', ['status', 'targetType']],
  analytics: ['analytics', 'Analytics', ['preset', 'from', 'to', 'category', 'tab']],
  maintenance: ['maintenance', 'Maintenance', ['tab', 'status']],
  messages: ['messages', 'Messages'],
  support: ['support', 'Support'],
  moderation: ['moderation', 'Moderation'],
  automation: ['automation', 'Automation'],
  settings: ['settings', 'Settings'],
  notifications: ['notifications', 'Notifications'],
  account: ['account', 'Profile'],
};

const RENTAL_TABS = {
  operations: ['preparation', 'Rental operations'],
  charges: ['payments', 'Rental payments'],
};

const RECORD_ID = /^[a-f\d]{24}$/i;
const FILTER_VALUE = /^[a-z\d_-]{1,40}$/;
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/;

export const CONTEXT_QUESTIONS = {
  dashboard: ['What needs my attention today?', 'How is my business performing in this period?'],
  rental: ['Is this rental ready for pickup?', 'What is the outstanding payment for this rental?'],
  preparation: [
    'Is this rental ready for pickup?',
    'Mark all remaining eligible units as prepared.',
    'Does this rental have an extension request?',
  ],
  payments: [
    'What is the outstanding payment for this rental?',
    'How much has this customer spent?',
  ],
  extensions: ['Does this rental have an extension request?'],
  equipment: ['Is this equipment underutilized?', 'How much revenue has this equipment generated?'],
  inventory: ['Which equipment is underutilized?', 'Which equipment generates the most revenue?'],
  package: ['How could I make this package more affordable?'],
  review: ['Draft a reply to this review.'],
  reviews: ['Summarize recent customer feedback.'],
  rentals: ['What rentals need preparation today?'],
};

export const isBusinessWorkspace = (path) => /^\/vendor\/flo\/?$/.test(path);

export function resolveVendorPageContext(pathname, searchStr = '', selection) {
  const [, portal, section = '', recordId] = pathname.replace(/\/$/, '').split('/');
  if (portal !== 'vendor' || !Object.hasOwn(PAGES, section)) return null;
  const search = new URLSearchParams(searchStr);
  let [page, label, fields = []] = PAGES[section];
  let record;
  if (RECORD_ID.test(recordId ?? '')) {
    if (section === 'reservations') {
      [page, label] = Object.hasOwn(RENTAL_TABS, search.get('tab'))
        ? RENTAL_TABS[search.get('tab')]
        : ['rental', 'Rental details'];
      record = { kind: 'rental', id: recordId };
      fields = ['tab'];
    }
    if (section === 'inventory') {
      [page, label] = ['equipment', 'Equipment details'];
      record = { kind: 'equipment', id: recordId };
      fields = ['tab'];
    }
    if (section === 'units') record = { kind: 'unit', id: recordId };
  }
  const calendarEquipment = search.get('equipment');
  if (section === 'calendar' && RECORD_ID.test(calendarEquipment ?? '')) {
    record = { kind: 'equipment', id: calendarEquipment };
  }
  if (
    selection &&
    RECORD_ID.test(selection.id) &&
    ((section === 'packages' && selection.kind === 'package') ||
      (section === 'reviews' && selection.kind === 'review'))
  ) {
    record = { id: selection.id, kind: selection.kind };
    page = selection.kind;
    label = selection.label;
  }
  const filters = Object.fromEntries(
    fields.flatMap((key) => {
      const value = search.get(key) ?? (key === 'period' || key === 'preset' ? '30d' : null);
      if (
        (key === 'period' || key === 'preset') &&
        !['7d', '30d', '90d', 'month', 'custom'].includes(value)
      )
        return [];
      if (
        key === 'category' &&
        (page === 'inventory'
          ? !RECORD_ID.test(value ?? '')
          : !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(value ?? ''))
      )
        return [];
      const allowed =
        key === 'from' || key === 'to'
          ? DATE_VALUE
          : key === 'category'
            ? /^[a-z0-9][a-z0-9_-]{0,79}$/
            : FILTER_VALUE;
      if (!value || !allowed.test(value)) return [];
      if (allowed === DATE_VALUE) {
        const date = new Date(value);
        if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) return [];
      }
      return [[key, value]];
    }),
  );
  if (filters.from && filters.to && filters.from > filters.to) {
    delete filters.from;
    delete filters.to;
  }
  const createsEquipment = section === 'inventory' && recordId === 'new';
  const linkedRecord = recordId && record?.id === recordId;
  const route =
    linkedRecord || createsEquipment
      ? pathname.replace(/\/$/, '')
      : section
        ? `/vendor/${section}`
        : '/vendor';
  return {
    label,
    context: {
      page,
      route,
      ...(record && { record }),
      ...(Object.keys(filters).length > 0 && { filters }),
    },
    suggestions: CONTEXT_QUESTIONS[page],
  };
}
