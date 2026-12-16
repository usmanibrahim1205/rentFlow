import { op } from '../../../../utils/query.js';
import { Equipment } from '../../../inventory/equipment.model.js';
import { MAX_COMPONENT_QUANTITY, RentalPackage } from '../../../packages/package.model.js';
import { packageCreateSchema, packagesService } from '../../../packages/packages.js';
import { getOperationalSettings } from '../../../operations/settings.model.js';
import { freeUnits, isBookable } from '../../../reservations/availability.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { escapeRegex, pkt, resolveEquipment } from '../../common.js';
import { VendorActionProposal } from '../model.js';
import { blocked, clarify, fingerprint, needs, text } from '../common.js';

/**
 * Batch AI-4 — the intelligent package builder (`build_package`).
 *
 * Flo collects the event facts; THIS kind chooses actual catalogue equipment and quantities
 * by fixed, explainable rules, prices them from the records (a package is the sum of its
 * items — no own price, no discounts), checks stock (and, with dates, date availability),
 * fits the budget by dropping optional items / lowering quantities / choosing cheaper
 * matches, and states what the catalogue cannot establish. The draft is a normal Batch AI-3
 * proposal: refinement re-prepares it (the newest card supersedes older ones), and only the
 * staff member's click creates and publishes the package through the existing
 * `packagesService`. Execution re-checks every item's status, prices and stock. No customer
 * rental request is ever created here.
 */

const DAY_MS = 86_400_000;

/** Equipment needs: catalogue words, quantity rule (by guests), rule text shown to staff. */
export const NEED_SPECS = Object.freeze({
  camera: {
    label: 'Camera',
    words: /\b(cameras?|camcorders?|mirrorless|dslr|cinema camera)\b/i,
    qty: (g) => (g && g > 150 ? 2 : 1),
    rule: '1 camera, 2 above 150 guests',
  },
  lighting: {
    label: 'Lighting',
    words: /\b(lights?|lighting|led|panels?|spotlights?|softbox(?:es)?|uplights?|par)\b/i,
    qty: (g) => Math.min(8, Math.max(2, Math.ceil((g ?? 50) / 50))),
    rule: '1 light per 50 guests (2 to 8)',
  },
  speaker: {
    label: 'Speakers',
    words: /\b(speakers?|pa system|pa|subwoofers?|sound system|loudspeakers?)\b/i,
    qty: (g) => Math.min(6, Math.max(g && g >= 50 ? 2 : 1, Math.ceil((g ?? 50) / 100))),
    rule: '1 speaker per 100 guests (at least 2 from 50 guests, max 6)',
  },
  microphone: {
    label: 'Microphones',
    words: /\b(microphones?|mics?|lavaliers?|wireless mic)\b/i,
    qty: (g, event) =>
      event === 'conference'
        ? Math.min(4, 2 + Math.floor((g ?? 0) / 150))
        : event === 'concert'
          ? 3
          : event === 'birthday'
            ? 1
            : 2,
    rule: '2 microphones (1 for birthdays, 3 for concerts, conferences +1 per 150 guests)',
  },
  mixer: {
    label: 'Mixer',
    words: /\b(mixers?|mixing console|audio interface)\b/i,
    qty: () => 1,
    rule: '1',
  },
  tripod: {
    label: 'Tripods',
    words: /\b(tripods?|monopods?)\b/i,
    qty: () => 1,
    rule: '1 per camera',
  },
  projector: { label: 'Projector', words: /\b(projectors?)\b/i, qty: () => 1, rule: '1' },
  screen: {
    label: 'Screen',
    words: /\b(projection screens?|screens?)\b/i,
    qty: () => 1,
    rule: '1',
  },
  gimbal: { label: 'Gimbal', words: /\b(gimbals?|stabili[sz]ers?)\b/i, qty: () => 1, rule: '1' },
  drone: { label: 'Drone', words: /\b(drones?)\b/i, qty: () => 1, rule: '1' },
});

const EVENTS = [
  [/\b(wedding|shaadi|shadi|mehndi|mehendi|nikah|walima|barat|baraat|valima)\b/i, 'wedding'],
  [/\b(birthday|bday|salgirah)\b/i, 'birthday'],
  [
    /\b(seminar|conference|summit|workshop|convention|symposium|lecture|university|college)\b/i,
    'conference',
  ],
  [/\b(concert|gig|live music|qawwali)\b/i, 'concert'],
  [/\b(corporate|office|company|product launch|launch)\b/i, 'corporate'],
  [/\b(photo(?:graphy|grapher)?|shoot|filming|videograph(?:y|er)|studio)\b/i, 'photography'],
  [/\b(party|reception|gathering|dinner)\b/i, 'party'],
];
// [essential needs, optional needs]
const EVENT_NEEDS = {
  wedding: [['camera', 'lighting', 'speaker', 'microphone'], ['tripod']],
  birthday: [
    ['speaker', 'lighting'],
    ['microphone', 'camera'],
  ],
  conference: [
    ['projector', 'speaker', 'microphone'],
    ['screen', 'camera', 'tripod'],
  ],
  concert: [['speaker', 'microphone', 'lighting'], ['mixer']],
  corporate: [['projector', 'speaker', 'microphone'], ['camera']],
  photography: [
    ['camera', 'lighting'],
    ['tripod', 'gimbal'],
  ],
  party: [['speaker', 'lighting'], ['microphone']],
  event: [['speaker', 'lighting'], ['camera']],
};
const GUEST_EVENTS = new Set([
  'wedding',
  'birthday',
  'conference',
  'concert',
  'corporate',
  'party',
]);
const NEED_ORDER = Object.keys(NEED_SPECS);

export function eventCategory(eventType) {
  for (const [rx, key] of EVENTS) if (rx.test(eventType ?? '')) return key;
  return 'event';
}

/** Needs from the event type and the staff member's requirements ("no lighting" excludes). */
export function needsFor(eventType, requirements = []) {
  const event = eventCategory(eventType);
  const [essential, optional] = EVENT_NEEDS[event];
  const excluded = new Set();
  const asked = new Set();
  for (const r of requirements) {
    const negative = /^\s*(no|without|exclude|except|already have|we have)\b/i.test(r);
    for (const need of NEED_ORDER)
      if (NEED_SPECS[need].words.test(r)) (negative ? excluded : asked).add(need);
  }
  const role = new Map();
  for (const n of essential) role.set(n, 'essential');
  for (const n of optional) if (!role.has(n)) role.set(n, 'optional');
  for (const n of asked) role.set(n, 'essential');
  for (const n of excluded) role.delete(n);
  return {
    event,
    needs: NEED_ORDER.filter((n) => role.has(n)).map((n) => ({ need: n, role: role.get(n) })),
    excluded: [...excluded],
  };
}

const catalogueText = (e) =>
  [
    e.name,
    e.brand,
    e.model,
    e.category?.name,
    ...(e.specifications ?? []).map((s) => `${s.key} ${s.value}`),
  ].join(' ');

/** Candidate listings for a need: bookable, matching words in name/category first. */
async function candidates(need) {
  const docs = await Equipment.find(
    { status: 'active' },
    {
      name: 1,
      brand: 1,
      model: 1,
      category: 1,
      specifications: 1,
      pricing: 1,
      unitCounts: 1,
      images: 1,
      status: 1,
      slug: 1,
    },
  )
    .populate('category', 'name status')
    .lean();
  const words = NEED_SPECS[need].words;
  return docs
    .filter(isBookable)
    .map((e) => ({
      e,
      score:
        (words.test(e.name) ? 3 : 0) +
        (words.test(e.category?.name ?? '') ? 2 : 0) +
        (words.test(catalogueText(e)) ? 1 : 0),
    }))
    .filter((c) => c.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.e.unitCounts?.available ?? 0) - (a.e.unitCounts?.available ?? 0) ||
        (a.e.pricing?.dailyRate ?? 0) - (b.e.pricing?.dailyRate ?? 0),
    )
    .map((c) => c.e);
}

function pick(list, qty, preference) {
  const enough = list.filter((e) => (e.unitCounts?.available ?? 0) >= qty);
  const pool = enough.length ? enough : list;
  if (preference === 'affordable')
    return [...pool].sort((a, b) => a.pricing.dailyRate - b.pricing.dailyRate)[0];
  if (preference === 'professional')
    return [...pool].sort((a, b) => b.pricing.dailyRate - a.pricing.dailyRate)[0];
  return pool[0];
}

const rentalDays = (startAt, endAt) =>
  startAt && endAt ? Math.max(1, Math.ceil((new Date(endAt) - new Date(startAt)) / DAY_MS)) : 1;

const lineTotal = (lines) => lines.reduce((s, l) => s + l.dailyRate * l.quantity, 0);

/** Fits the selection into the budget; returns notes on what was changed. */
async function fitBudget(lines, budget, days) {
  const notes = [];
  if (!budget) return notes;
  const over = () => lineTotal(lines) * days > budget;
  // 1) drop optional items, most expensive first
  for (const l of [...lines]
    .filter((x) => x.role === 'optional')
    .sort((a, b) => b.dailyRate * b.quantity - a.dailyRate * a.quantity)) {
    if (!over()) break;
    lines.splice(lines.indexOf(l), 1);
    notes.push(`Left out optional ${l.name} to stay within the budget.`);
  }
  // 2) cheaper matching listings
  for (const l of lines) {
    if (!over()) break;
    if (!l.need) continue;
    const cheaper = (await candidates(l.need)).filter(
      (e) =>
        e.pricing.dailyRate < l.dailyRate &&
        (e.unitCounts?.available ?? 0) >= l.quantity &&
        !lines.some((x) => x.equipmentId === String(e._id)),
    );
    const alt = cheaper.sort((a, b) => a.pricing.dailyRate - b.pricing.dailyRate)[0];
    if (alt) {
      notes.push(`Chose ${alt.name} instead of ${l.name} (lower daily rate).`);
      Object.assign(l, lineFrom(alt, l.quantity, l.need, l.role));
    }
  }
  // 3) lower quantities (to at least 1), most expensive line first
  while (over()) {
    const l = [...lines].filter((x) => x.quantity > 1).sort((a, b) => b.dailyRate - a.dailyRate)[0];
    if (!l) break;
    l.quantity -= 1;
    l.reduced = true;
  }
  for (const l of lines.filter((x) => x.reduced))
    notes.push(`Reduced ${l.name} to ${l.quantity} to stay within the budget.`);
  return notes;
}

function lineFrom(e, quantity, need = null, role = 'essential') {
  return {
    equipmentId: String(e._id),
    name: e.name,
    need,
    role,
    quantity,
    dailyRate: e.pricing?.dailyRate ?? 0,
    deposit: e.pricing?.securityDeposit ?? 0,
    inService: e.unitCounts?.available ?? 0,
    status: e.status,
    bookable: isBookable(e),
    image: e.images?.[0]?.key ?? null,
  };
}

async function loadLines(components) {
  const docs = await Equipment.find({ _id: op({ $in: components.map((c) => c.equipmentId) }) })
    .populate('category', 'name status')
    .lean();
  return components.map((c) => {
    const e = docs.find((d) => String(d._id) === c.equipmentId);
    return e
      ? lineFrom(e, c.quantity, c.need ?? null, c.role ?? 'essential')
      : { ...c, missing: true };
  });
}

async function resolveOne(query) {
  const r = await resolveEquipment(query);
  if (r.matches)
    return {
      clarify: clarify(
        'equipment',
        r.matches.map((m) => ({ name: m.name, status: m.status })),
        `"${text(query, 60)}" matches several listings. Ask which one.`,
      ),
    };
  if (!r.match)
    return {
      error: needs(
        'equipment',
        `No equipment is called "${text(query, 60)}". Ask the vendor to check the name.`,
      ),
    };
  return { doc: await Equipment.findById(r.match._id).populate('category', 'name status').lean() };
}

/** The newest package draft of this staff member in this conversation (refinement base). */
async function latestDraft(user, conversation) {
  if (!conversation) return null;
  return VendorActionProposal.findOne({ owner: user._id, conversation, kind: 'build_package' })
    .sort({ createdAt: -1, _id: -1 })
    .lean();
}

const title = (s) => String(s).replace(/\b\w/g, (c) => c.toUpperCase());

async function buildPreview(spec, lines, notes, storage) {
  const days = rentalDays(spec.startAt, spec.endAt);
  const day = lineTotal(lines);
  const deposit = lines.reduce((s, l) => s + l.deposit * l.quantity, 0);
  const capacity = lines.length
    ? Math.min(...lines.map((l) => Math.floor(l.inService / l.quantity)))
    : 0;
  const warnings = [...notes];
  let dated = null;
  if (spec.startAt && spec.endAt) {
    const { turnaroundMinutes = 0 } = await getOperationalSettings().catch(() => ({}));
    dated = [];
    for (const l of lines) {
      const free = await freeUnits({
        equipmentId: l.equipmentId,
        startAt: new Date(spec.startAt),
        endAt: new Date(spec.endAt),
        bufferMs: turnaroundMinutes * 60_000,
      });
      dated.push({ id: l.equipmentId, free: free.length });
      if (free.length < l.quantity)
        warnings.push(
          `${l.name}: only ${free.length} of ${l.quantity} free for the requested dates.`,
        );
    }
  }
  const unbookable = lines.filter((l) => !l.bookable);
  if (unbookable.length)
    warnings.push(
      `${unbookable.map((l) => l.name).join(', ')} cannot be booked (archived or category hidden).`,
    );
  if (capacity < 1) warnings.push('Not enough in-service units for one complete package today.');
  if (spec.budget && day * days > spec.budget)
    warnings.push(
      `The lowest-priced suitable selection costs Rs ${(day * days).toLocaleString('en-US')}, above the budget of Rs ${spec.budget.toLocaleString('en-US')}.`,
    );
  const limitations = [
    'Suitability is based on equipment type and quantity rules; the catalogue does not record audience coverage or venue size.',
    'Technical compatibility between items (connectors, mounts, wireless systems) is not recorded; check before publishing.',
  ];
  const used = new Set(lines.map((l) => l.need).filter(Boolean));
  if (spec.needs?.some((n) => used.has(n.need)))
    limitations.push(
      `Quantity rules: ${spec.needs
        .filter((n) => used.has(n.need))
        .map((n) => `${NEED_SPECS[n.need].label.toLowerCase()} ${NEED_SPECS[n.need].rule}`)
        .join('; ')}.`,
    );
  const sameAs = await RentalPackage.find({ status: 'active' }, { name: 1, components: 1 }).lean();
  const ids = new Set(lines.map((l) => l.equipmentId));
  const similar = sameAs.filter(
    (p) =>
      p.components.length === ids.size && p.components.every((c) => ids.has(String(c.equipment))),
  );
  if (similar.length)
    warnings.push(
      `An existing package has the same equipment: ${similar.map((p) => p.name).join(', ')}.`,
    );
  return {
    title: `Package draft: ${spec.name}`,
    items: {
      title: 'Recommended equipment',
      rows: lines.map((l) => {
        const d = dated?.find((x) => x.id === l.equipmentId);
        return {
          label: `${l.quantity} × ${text(l.name, 80)}`,
          detail: `Rs ${l.dailyRate.toLocaleString('en-US')}/day each · deposit Rs ${l.deposit.toLocaleString('en-US')} each · ${l.inService} in service${d ? ` · ${d.free} free on the dates` : ''}${l.role === 'optional' ? ' · optional' : ''}`,
          amount: l.dailyRate * l.quantity,
          image: l.image && storage?.urlFor ? storage.urlFor(l.image) : null,
          link: VENDOR_ROUTES.equipment(l.equipmentId),
        };
      }),
    },
    money: [
      { label: 'Package price per day (sum of items)', amount: day, strong: true },
      ...(days > 1 ? [{ label: `Rental charges for ${days} days`, amount: day * days }] : []),
      { label: 'Refundable deposit (sum of items, not revenue)', amount: deposit },
    ],
    facts: [
      { label: 'Name', value: spec.name },
      {
        label: 'Event',
        value: `${title(spec.eventType)}${spec.guestCount ? ` · ${spec.guestCount} guests` : ''}`,
      },
      ...(spec.budget
        ? [
            {
              label: 'Budget',
              value: `Rs ${spec.budget.toLocaleString('en-US')} (rental charges${days > 1 ? `, ${days} days` : ', per day'})`,
            },
          ]
        : []),
      ...(spec.startAt && spec.endAt
        ? [{ label: 'Dates checked', value: `${pkt(spec.startAt)} → ${pkt(spec.endAt)}` }]
        : []),
      {
        label: 'Capacity',
        value:
          capacity > 0
            ? `${capacity} complete package(s) from units in service today`
            : 'Not enough units for one complete package',
      },
    ],
    notes: spec.description ? [{ label: 'Description', body: spec.description }] : [],
    warnings: [...warnings, ...limitations],
    effects: [
      'The package is created and published (active); customers can book it and each booking re-checks availability.',
      'Its price always follows the item prices. No customer rental request is created.',
    ],
    links: [link('Open packages', VENDOR_ROUTES.packages())],
  };
}

async function itemState(components, name, createdAt) {
  const docs = await Equipment.find(
    { _id: op({ $in: components.map((c) => c.equipment) }) },
    { status: 1, pricing: 1, unitCounts: 1 },
  ).lean();
  const duplicate = await RentalPackage.exists({
    name: new RegExp(`^${escapeRegex(name)}$`, 'i'),
    ...(createdAt && { createdAt: op({ $lt: createdAt }) }),
  });
  return fingerprint({
    duplicate: Boolean(duplicate),
    items: components.map((c) => {
      const e = docs.find((d) => String(d._id) === String(c.equipment));
      return e
        ? [
            String(e._id),
            e.status,
            e.pricing?.dailyRate,
            e.pricing?.securityDeposit,
            (e.unitCounts?.available ?? 0) >= c.quantity,
          ]
        : [String(c.equipment), 'gone'];
    }),
  });
}

export const buildPackage = {
  kind: 'build_package',
  label: 'Package draft',
  confirmLabel: 'Create and publish package',
  async prepare(args, { user, conversation, storage }) {
    let spec;
    let lines;
    const notes = [];
    if (args.refine) {
      const base = await latestDraft(user, conversation);
      if (!base)
        return needs(
          'draft',
          'There is no package draft in this conversation yet. Ask for the event details first.',
        );
      spec = { ...base.params.draft.spec };
      for (const k of ['name', 'description', 'budget', 'startAt', 'endAt', 'guestCount'])
        if (args[k] !== undefined) spec[k] = args[k];
      // An auto-written description follows the contents; a staff-written one is kept.
      if (spec.autoDescription && args.description === undefined) spec.description = null;
      if (args.description !== undefined) spec.autoDescription = false;
      lines = await loadLines(base.params.draft.components);
      for (const q of args.remove ?? []) {
        const r = await resolveOne(q);
        if (!r.doc) return r.clarify ?? r.error;
        const i = lines.findIndex((l) => l.equipmentId === String(r.doc._id));
        if (i < 0) return needs('remove', `${r.doc.name} is not in the draft.`);
        lines.splice(i, 1);
      }
      for (const rep of args.replace ?? []) {
        const from = await resolveOne(rep.from);
        if (!from.doc) return from.clarify ?? from.error;
        const to = await resolveOne(rep.to);
        if (!to.doc) return to.clarify ?? to.error;
        const i = lines.findIndex((l) => l.equipmentId === String(from.doc._id));
        if (i < 0) return needs('replace', `${from.doc.name} is not in the draft.`);
        lines[i] = lineFrom(
          to.doc,
          rep.quantity ?? lines[i].quantity,
          lines[i].need,
          lines[i].role,
        );
      }
      for (const a of [...(args.add ?? []), ...(args.setQuantities ?? [])]) {
        const r = await resolveOne(a.equipment);
        if (!r.doc) return r.clarify ?? r.error;
        const existing = lines.find((l) => l.equipmentId === String(r.doc._id));
        const isSet = (args.setQuantities ?? []).includes(a);
        if (existing) existing.quantity = isSet ? a.quantity : existing.quantity + a.quantity;
        else if (isSet)
          return needs('setQuantities', `${r.doc.name} is not in the draft; add it instead.`);
        else lines.push(lineFrom(r.doc, a.quantity, null, 'essential'));
      }
      if (args.budget !== undefined)
        notes.push(...(await fitBudget(lines, spec.budget, rentalDays(spec.startAt, spec.endAt))));
    } else if (args.components?.length) {
      // Re-preparation of an earlier draft ("Prepare again"): exact items, current records.
      spec = args.spec;
      lines = await loadLines(args.components);
    } else {
      if (!args.eventType) return needs('eventType', 'Ask what kind of event the package is for.');
      const { event, needs: wanted, excluded } = needsFor(args.eventType, args.requirements ?? []);
      if (GUEST_EVENTS.has(event) && !args.guestCount)
        return needs(
          'guestCount',
          'Ask roughly how many guests or attendees the package should serve.',
        );
      if ((args.startAt && !args.endAt) || (!args.startAt && args.endAt))
        return needs(
          'dates',
          'Ask for both the start and end of the rental to check date availability.',
        );
      if (args.startAt && new Date(args.endAt) <= new Date(args.startAt))
        return needs('dates', 'The end must be after the start.');
      const preference = /\b(affordable|cheap|budget|low[- ]cost|economical)\b/i.test(
        [args.eventType, ...(args.requirements ?? [])].join(' '),
      )
        ? 'affordable'
        : /\b(professional|pro|premium|high[- ]end)\b/i.test(
              [args.eventType, ...(args.requirements ?? [])].join(' '),
            )
          ? 'professional'
          : null;
      spec = {
        eventType: text(args.eventType, 60),
        event,
        guestCount: args.guestCount ?? null,
        budget: args.budget ?? null,
        requirements: (args.requirements ?? []).map((r) => text(r, 120)),
        startAt: args.startAt ?? null,
        endAt: args.endAt ?? null,
        needs: wanted,
        name:
          args.name ??
          `${title(args.eventType)} package${args.guestCount ? ` for ${args.guestCount} guests` : ''}`.slice(
            0,
            120,
          ),
        description: args.description ?? null,
      };
      lines = [];
      const unmatched = [];
      for (const { need, role } of wanted) {
        let qty = NEED_SPECS[need].qty(args.guestCount, event);
        if (need === 'tripod')
          qty = Math.max(1, lines.find((l) => l.need === 'camera')?.quantity ?? 1);
        const list = await candidates(need);
        const chosen = pick(
          list.filter((e) => !lines.some((l) => l.equipmentId === String(e._id))),
          qty,
          preference,
        );
        if (!chosen) {
          unmatched.push(NEED_SPECS[need].label);
          continue;
        }
        const available = chosen.unitCounts?.available ?? 0;
        if (available < qty && available > 0) {
          notes.push(
            `${chosen.name}: ${qty} suggested but only ${available} in service; quantity set to ${available}.`,
          );
          qty = available;
        }
        lines.push(
          lineFrom(chosen, Math.min(Math.max(qty, 1), MAX_COMPONENT_QUANTITY), need, role),
        );
      }
      if (unmatched.length)
        notes.push(`No suitable listing in the catalogue for: ${unmatched.join(', ')}.`);
      if (excluded.length)
        notes.push(
          `Excluded as requested: ${excluded.map((n) => NEED_SPECS[n].label.toLowerCase()).join(', ')}.`,
        );
      notes.push(...(await fitBudget(lines, spec.budget, rentalDays(spec.startAt, spec.endAt))));
    }
    if (!lines.length)
      return blocked(
        'NO_MATCHING_EQUIPMENT',
        'No catalogue equipment matches this request, so no package can be drafted.',
      );
    const missing = lines.filter((l) => l.missing);
    if (missing.length)
      return blocked(
        'EQUIPMENT_GONE',
        'Some equipment in the draft no longer exists. Ask Flo to build the draft again.',
      );
    if (!spec.description) {
      spec.autoDescription = true;
      spec.description =
        `Equipment for a ${spec.eventType}${spec.guestCount ? ` of about ${spec.guestCount} guests` : ''}: ${lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')}.`.slice(
          0,
          2000,
        );
    }
    const payload = {
      name: spec.name,
      description: spec.description,
      components: lines.map((l) => ({ equipment: l.equipmentId, quantity: l.quantity })),
    };
    const parsed = packageCreateSchema.safeParse(payload);
    if (!parsed.success)
      return needs(
        'fields',
        `Invalid package: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    const archived = lines.filter((l) => l.status === 'archived');
    if (archived.length)
      return blocked(
        'EQUIPMENT_ARCHIVED',
        `${archived.map((l) => l.name).join(', ')} is archived and cannot be in a package.`,
      );
    const components = lines.map(({ equipmentId, quantity, need, role }) => ({
      equipmentId,
      quantity,
      need,
      role,
    }));
    const preview = await buildPreview(spec, lines, notes, storage);
    return {
      ready: {
        subject: 'package:new',
        target: { type: 'package', id: null, label: parsed.data.name },
        // Self-contained request: "Prepare again" rebuilds exactly this draft from current records.
        request: { spec, components },
        params: { payload: parsed.data, draft: { spec, components } },
        preview,
        baseline: await itemState(parsed.data.components, parsed.data.name),
      },
    };
  },
  state: (proposal) =>
    itemState(proposal.params.payload.components, proposal.params.payload.name, proposal.createdAt),
  async execute(proposal) {
    const p = await packagesService.create({ ...proposal.params.payload });
    return {
      message: `The package "${p.name}" is created and published.`,
      packageId: String(p._id),
      links: [link('Open packages', VENDOR_ROUTES.packages())],
    };
  },
  async recover(proposal) {
    const p = await RentalPackage.findOne({
      name: proposal.params.payload.name,
      createdAt: op({ $gte: proposal.claimedAt }),
    }).lean();
    return p
      ? { applied: true, result: { message: `The package "${p.name}" is created.` } }
      : { applied: false };
  },
};
