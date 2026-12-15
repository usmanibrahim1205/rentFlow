import { op } from '../../../../utils/query.js';
import { Equipment } from '../../../inventory/equipment.model.js';
import { equipmentService } from '../../../inventory/equipment.service.js';
import {
  equipmentCreateSchema,
  equipmentUpdateSchema,
} from '../../../inventory/inventory.schemas.js';
import { activeReservationsFor } from '../../../reservations/integrity.js';
import { RentalPackage } from '../../../packages/package.model.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { escapeRegex, resolveCategory, resolveEquipment, resolvePackage } from '../../common.js';
import { blocked, clarify, fingerprint, needs, text } from '../common.js';

/**
 * Equipment listings and prices — executed by the EXISTING `equipmentService`
 * (create / update / archive / restore). Flo never invents specifications, condition or
 * quantities: every field comes from the vendor's words; missing mandatory fields are asked.
 * Price edits never touch existing reservations (they keep their booked price snapshots).
 */

const equipmentLink = (e) => link(`Open ${e.name}`, VENDOR_ROUTES.equipment(String(e._id)));
const issues = (error) =>
  error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || 'value'}: ${i.message}`)
    .join('; ');

async function findEquipment(query) {
  if (!query) return needs('equipment', 'Ask which equipment listing is meant.');
  const r = await resolveEquipment(query);
  if (r.matches)
    return clarify(
      'equipment',
      r.matches.map((m) => ({ name: m.name, status: m.status })),
    );
  if (!r.match)
    return needs(
      'equipment',
      `No equipment is called "${text(query, 60)}". Ask the vendor to check the name.`,
    );
  return { equipment: await Equipment.findById(r.match._id).populate('category', 'name status') };
}

const equipmentState = async (id) => {
  const e = await Equipment.findById(id).lean();
  return e ? fingerprint({ updated: e.updatedAt, status: e.status, pricing: e.pricing }) : 'gone';
};

const specsView = (specs = []) =>
  specs.map((s) => `${text(s.key, 60)}: ${text(s.value, 200)}`).join(' · ');

const rs = (n) =>
  n === null || n === undefined ? 'Not set' : `Rs ${Number(n).toLocaleString('en-US')}`;

export const createEquipment = {
  kind: 'create_equipment',
  label: 'Create equipment listing',
  confirmLabel: 'Create listing',
  async prepare(args) {
    const missing = [];
    if (!args.name) missing.push('name');
    if (!args.category) missing.push('category');
    if (args.dailyRate === undefined) missing.push('daily rental price');
    if (args.securityDeposit === undefined) missing.push('refundable deposit');
    if (missing.length)
      return needs(
        missing,
        `Ask the vendor for: ${missing.join(', ')}. Do not invent them (or any specification).`,
      );
    const category = await resolveCategory(args.category);
    if (category.matches)
      return clarify(
        'category',
        category.matches.map((m) => ({ name: m.name })),
      );
    if (!category.match || category.match.status !== 'active')
      return needs(
        'category',
        `No active category is called "${text(args.category, 60)}". Ask which category to use.`,
      );
    const payload = {
      name: args.name,
      category: String(category.match._id),
      brand: args.brand ?? '',
      model: args.model ?? '',
      description: args.description ?? '',
      specifications: args.specifications ?? [],
      includedAccessories: args.includedAccessories ?? [],
      pricing: {
        dailyRate: args.dailyRate,
        hourlyRate: args.hourlyRate ?? null,
        securityDeposit: args.securityDeposit,
      },
    };
    const parsed = equipmentCreateSchema.safeParse(payload);
    if (!parsed.success) return needs('fields', `Invalid listing details: ${issues(parsed.error)}`);
    const duplicate = await Equipment.exists({
      name: new RegExp(`^${escapeRegex(parsed.data.name)}$`, 'i'),
    });
    const d = parsed.data;
    return {
      ready: {
        subject: 'equipment:new',
        target: { type: 'equipment', id: null, label: d.name },
        params: { payload: d },
        preview: {
          title: `Create the listing "${d.name}"`,
          facts: [
            { label: 'Name', value: d.name },
            { label: 'Category', value: category.match.name },
            { label: 'Brand', value: d.brand || '—' },
            { label: 'Model', value: d.model || '—' },
          ],
          notes: [
            ...(d.description ? [{ label: 'Description', body: d.description }] : []),
            ...(d.specifications.length
              ? [{ label: 'Specifications', body: specsView(d.specifications) }]
              : []),
            ...(d.includedAccessories.length
              ? [{ label: 'Included accessories', body: d.includedAccessories.join(', ') }]
              : []),
          ],
          money: [
            { label: 'Daily rental price', amount: d.pricing.dailyRate, strong: true },
            ...(d.pricing.hourlyRate !== null
              ? [{ label: 'Hourly rental price', amount: d.pricing.hourlyRate }]
              : []),
            { label: 'Refundable deposit', amount: d.pricing.securityDeposit },
          ],
          warnings: [
            ...(duplicate ? [`A listing called "${d.name}" already exists.`] : []),
            ...(d.specifications.length ? [] : ['No specifications were given.']),
          ],
          effects: [
            'Creates an active listing. It becomes rentable once it has in-service units.',
            'Add photos on this card after creating it (or on the listing page).',
          ],
        },
        baseline: fingerprint({ duplicate: Boolean(duplicate) }),
      },
    };
  },
  async state(proposal) {
    const duplicate = await Equipment.exists({
      name: new RegExp(`^${escapeRegex(proposal.params.payload.name)}$`, 'i'),
      createdAt: op({ $lt: proposal.createdAt }),
    });
    return fingerprint({ duplicate: Boolean(duplicate) });
  },
  async execute(proposal) {
    const e = await equipmentService.create({ ...proposal.params.payload });
    return {
      message: `The listing "${e.name}" is created. Add photos and units to make it rentable.`,
      equipmentId: String(e._id),
      uploadImages: { equipmentId: String(e._id) },
      links: [equipmentLink(e)],
    };
  },
  async recover(proposal) {
    const e = await Equipment.findOne({
      name: proposal.params.payload.name,
      createdAt: op({ $gte: proposal.claimedAt }),
    }).lean();
    return e
      ? {
          applied: true,
          result: {
            message: `The listing "${e.name}" is created.`,
            equipmentId: String(e._id),
            uploadImages: { equipmentId: String(e._id) },
            links: [equipmentLink(e)],
          },
        }
      : { applied: false };
  },
};

const FIELD_LABELS = {
  name: 'Name',
  brand: 'Brand',
  model: 'Model',
  description: 'Description',
  specifications: 'Specifications',
  includedAccessories: 'Included accessories',
  category: 'Category',
};

export const updateEquipment = {
  kind: 'update_equipment',
  label: 'Edit equipment listing',
  confirmLabel: 'Save changes',
  async prepare({ equipment: query, changes = {} }) {
    const found = await findEquipment(query);
    if (!found.equipment) return found;
    const e = found.equipment;
    const update = { ...changes };
    let categoryName = null;
    if (update.category) {
      const c = await resolveCategory(update.category);
      if (c.matches)
        return clarify(
          'category',
          c.matches.map((m) => ({ name: m.name })),
        );
      if (!c.match || c.match.status !== 'active')
        return needs('category', `No active category is called "${text(update.category, 60)}".`);
      update.category = String(c.match._id);
      categoryName = c.match.name;
    }
    if (!Object.keys(update).length)
      return needs('changes', 'Ask what should change on the listing.');
    const parsed = equipmentUpdateSchema.safeParse(update);
    if (!parsed.success) return needs('changes', `Invalid changes: ${issues(parsed.error)}`);
    const show = (key, value) =>
      key === 'specifications'
        ? specsView(value) || '—'
        : key === 'includedAccessories'
          ? value.join(', ') || '—'
          : key === 'category'
            ? (categoryName ?? e.category?.name)
            : text(value, 400) || '—';
    const rows = Object.entries(parsed.data).map(([key, value]) => ({
      label: FIELD_LABELS[key] ?? key,
      current: key === 'category' ? e.category?.name : show(key, e[key] ?? ''),
      proposed: show(key, value),
    }));
    return {
      ready: {
        subject: `equipment:${e._id}:details`,
        target: { type: 'equipment', id: String(e._id), label: e.name },
        params: { equipmentId: String(e._id), changes: parsed.data },
        preview: {
          title: `Edit the listing "${e.name}"`,
          changes: rows,
          effects: [
            'Only the fields listed change. Prices, units and existing rentals are unaffected.',
          ],
          links: [equipmentLink(e)],
        },
        baseline: await equipmentState(e._id),
      },
    };
  },
  state: (proposal) => equipmentState(proposal.params.equipmentId),
  async execute(proposal) {
    const e = await equipmentService.update(proposal.params.equipmentId, proposal.params.changes);
    return { message: `"${e.name}" is updated.`, links: [equipmentLink(e)] };
  },
  recover: async () => null,
};

export const setEquipmentStatus = {
  kind: 'set_equipment_status',
  label: 'Change listing status',
  confirmLabel: 'Change status',
  async prepare({ equipment: query, status }, ctx) {
    if (!['active', 'archived'].includes(status))
      return needs('status', 'Ask whether to archive (hide) or restore (publish) the listing.');
    const found = await findEquipment(query);
    if (!found.equipment) return found;
    const e = found.equipment;
    if (e.status === status)
      return blocked(
        'UNCHANGED',
        `"${e.name}" is already ${status === 'active' ? 'published' : 'archived'}.`,
      );
    if (status === 'archived') {
      const affected = await activeReservationsFor({ equipmentIds: [e._id] }, { now: ctx.now });
      if (affected.length)
        return blocked(
          'EQUIPMENT_HAS_RESERVATIONS',
          `"${e.name}" has upcoming reservations, so it cannot be archived. Resolve them first.`,
          { conflicts: affected.map((r) => ({ label: r.reference, detail: r.status })) },
        );
    } else if (e.category?.status !== 'active') {
      return blocked(
        'CATEGORY_ARCHIVED',
        `The category of "${e.name}" is archived. Restore it first.`,
      );
    }
    const label = (s) => (s === 'active' ? 'Published (active)' : 'Archived (hidden)');
    return {
      ready: {
        subject: `equipment:${e._id}:status`,
        target: { type: 'equipment', id: String(e._id), label: e.name },
        params: { equipmentId: String(e._id), status },
        preview: {
          title: `${status === 'archived' ? 'Archive' : 'Restore'} the listing "${e.name}"`,
          changes: [{ label: 'Listing status', current: label(e.status), proposed: label(status) }],
          effects:
            status === 'archived'
              ? [
                  'The listing is hidden from customers and cannot be booked. Nothing is deleted; it can be restored.',
                ]
              : ['The listing is visible and bookable again.'],
          links: [equipmentLink(e)],
        },
        baseline: await equipmentState(e._id),
      },
    };
  },
  state: (proposal) => equipmentState(proposal.params.equipmentId),
  async execute(proposal) {
    const e =
      proposal.params.status === 'archived'
        ? await equipmentService.archive(proposal.params.equipmentId)
        : await equipmentService.restore(proposal.params.equipmentId);
    return {
      message: `"${e.name}" is ${e.status === 'archived' ? 'archived' : 'published again'}.`,
      links: [equipmentLink(e)],
    };
  },
  async recover(proposal) {
    const e = await Equipment.findById(proposal.params.equipmentId).lean();
    if (!e) return null;
    return e.status === proposal.params.status
      ? { applied: true, result: { message: `"${e.name}" is ${e.status}.` } }
      : { applied: false };
  },
};

/** Package prices are derived (sum of component prices): the honest explanation. */
async function packagePriceExplanation(query) {
  const r = await resolvePackage(query);
  if (!r.match) return null;
  const p = r.match;
  const day = p.components.reduce(
    (s, c) => s + (c.equipment?.pricing?.dailyRate ?? 0) * c.quantity,
    0,
  );
  const deposit = p.components.reduce(
    (s, c) => s + (c.equipment?.pricing?.securityDeposit ?? 0) * c.quantity,
    0,
  );
  return blocked(
    'PACKAGE_PRICE_DERIVED',
    `RentFlow prices the package "${p.name}" as the sum of its items (currently Rs ${day.toLocaleString('en-US')} per day, refundable deposit Rs ${deposit.toLocaleString('en-US')}). A separate package price cannot be set; change the item prices or the package contents instead.`,
    { dailyTotal: day, depositTotal: deposit },
  );
}

export const changePrice = {
  kind: 'change_price',
  label: 'Change rental price',
  confirmLabel: 'Update prices',
  async prepare({ equipment: query, package: pkg, dailyRate, hourlyRate, securityDeposit }, ctx) {
    if (pkg && !query) {
      const explained = await packagePriceExplanation(pkg);
      return explained ?? needs('package', `No package is called "${text(pkg, 60)}".`);
    }
    if (dailyRate === undefined && hourlyRate === undefined && securityDeposit === undefined)
      return needs('price', 'Ask which price should change and the new amount in rupees.');
    const found = await findEquipment(query);
    if (!found.equipment) {
      if (
        found.needs &&
        query &&
        (await RentalPackage.exists({ name: new RegExp(`^${escapeRegex(query)}$`, 'i') }))
      ) {
        return (await packagePriceExplanation(query)) ?? found;
      }
      return found;
    }
    const e = found.equipment;
    const pricing = {
      ...(dailyRate !== undefined && { dailyRate }),
      ...(hourlyRate !== undefined && { hourlyRate }),
      ...(securityDeposit !== undefined && { securityDeposit }),
    };
    const parsed = equipmentUpdateSchema.safeParse({ pricing });
    if (!parsed.success) return needs('price', `Invalid price: ${issues(parsed.error)}`);
    const next = {
      dailyRate: e.pricing.dailyRate,
      hourlyRate: e.pricing.hourlyRate ?? null,
      securityDeposit: e.pricing.securityDeposit,
      ...parsed.data.pricing,
    };
    const rows = [
      ['dailyRate', 'Daily rental price'],
      ['hourlyRate', 'Hourly rental price'],
      ['securityDeposit', 'Refundable deposit'],
    ]
      .filter(([k]) => k in parsed.data.pricing)
      .map(([k, label]) => ({ label, current: rs(e.pricing[k]), proposed: rs(next[k]) }));
    if (rows.every((r) => r.current === r.proposed))
      return blocked('UNCHANGED', `"${e.name}" already has these prices.`);
    const warnings = [];
    for (const k of ['dailyRate', 'securityDeposit']) {
      const before = e.pricing[k];
      const after = next[k];
      if (before > 0 && k in parsed.data.pricing && (after >= before * 2 || after <= before / 2))
        warnings.push(
          `${k === 'dailyRate' ? 'The daily price' : 'The deposit'} changes by more than half (${rs(before)} → ${rs(after)}). Check the amount.`,
        );
    }
    const upcoming = await activeReservationsFor(
      { equipmentIds: [e._id] },
      { now: ctx.now, limit: 50 },
    );
    return {
      ready: {
        subject: `equipment:${e._id}:pricing`,
        target: { type: 'equipment', id: String(e._id), label: e.name },
        params: { equipmentId: String(e._id), pricing: parsed.data.pricing },
        preview: {
          title: `Change the prices of "${e.name}"`,
          changes: rows,
          warnings,
          effects: [
            'New quotations and requests use the new prices.',
            upcoming.length
              ? `${upcoming.length} existing booking(s) keep the prices agreed when they were made; their charges do not change.`
              : 'No existing booking is affected; agreed charges, invoices and receipts never change.',
            'Packages containing this item are priced from the new price for new quotations.',
          ],
          links: [equipmentLink(e)],
        },
        baseline: await equipmentState(e._id),
      },
    };
  },
  state: (proposal) => equipmentState(proposal.params.equipmentId),
  async execute(proposal) {
    const e = await equipmentService.update(proposal.params.equipmentId, {
      pricing: proposal.params.pricing,
    });
    return {
      message: `Prices of "${e.name}" updated: daily ${rs(e.pricing.dailyRate)}, deposit ${rs(e.pricing.securityDeposit)}. Existing bookings keep their agreed prices.`,
      links: [equipmentLink(e)],
    };
  },
  async recover(proposal) {
    const e = await Equipment.findById(proposal.params.equipmentId).lean();
    if (!e) return null;
    const done = Object.entries(proposal.params.pricing).every(([k, v]) => e.pricing[k] === v);
    return done ? { applied: true, result: { message: `Prices of "${e.name}" updated.` } } : null;
  },
};
