import { op } from '../../../../utils/query.js';
import { Equipment } from '../../../inventory/equipment.model.js';
import { MAX_COMPONENT_QUANTITY, RentalPackage } from '../../../packages/package.model.js';
import {
  packageCreateSchema,
  packagesService,
  packageUpdateSchema,
} from '../../../packages/packages.js';
import { isBookable } from '../../../reservations/availability.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { escapeRegex, resolveEquipment, resolvePackage } from '../../common.js';
import { blocked, clarify, fingerprint, needs, text } from '../common.js';

/**
 * Packages — executed by the EXISTING `packagesService` (create / update / archive /
 * restore). A package has no price of its own in RentFlow: it is priced as the sum of its
 * items, so Flo shows that total and explains a requested package price cannot be set.
 * No AI package recommendations here (Batch AI-4).
 */

const issues = (error) =>
  error.issues
    .slice(0, 4)
    .map((i) => `${i.path.join('.') || 'value'}: ${i.message}`)
    .join('; ');
const packagesLink = link('Open packages', VENDOR_ROUTES.packages());

/** Resolves [{equipment: name, quantity}] to catalogue records (clarify, never guess). */
async function resolveComponents(list) {
  const out = [];
  for (const c of list ?? []) {
    const r = await resolveEquipment(c.equipment);
    if (r.matches)
      return clarify(
        'equipment',
        r.matches.map((m) => ({ name: m.name, status: m.status })),
        `"${text(c.equipment, 60)}" matches several equipment listings. Ask which one.`,
      );
    if (!r.match)
      return needs(
        'components',
        `No equipment is called "${text(c.equipment, 60)}". Ask the vendor to check the name.`,
      );
    if (!Number.isInteger(c.quantity) || c.quantity < 1 || c.quantity > MAX_COMPONENT_QUANTITY)
      return needs(
        'components',
        `The quantity of "${r.match.name}" must be a whole number from 1 to ${MAX_COMPONENT_QUANTITY}.`,
      );
    out.push({ equipment: r.match, quantity: c.quantity });
  }
  return { components: out };
}

/** Item lines, daily total, deposit total and how many complete packages the stock allows. */
function packageSummary(components) {
  const rows = components.map((c) => ({
    label: `${c.quantity} × ${text(c.equipment.name, 80)}`,
    detail: `Rs ${(c.equipment.pricing?.dailyRate ?? 0).toLocaleString('en-US')}/day each${
      isBookable(c.equipment) ? '' : ' · NOT bookable (archived)'
    }`,
    amount: (c.equipment.pricing?.dailyRate ?? 0) * c.quantity,
  }));
  const day = rows.reduce((s, r) => s + r.amount, 0);
  const deposit = components.reduce(
    (s, c) => s + (c.equipment.pricing?.securityDeposit ?? 0) * c.quantity,
    0,
  );
  const capacity = Math.min(
    ...components.map((c) => Math.floor((c.equipment.unitCounts?.available ?? 0) / c.quantity)),
  );
  return { rows, day, deposit, capacity };
}

const priceNote = (price, day) =>
  price !== undefined
    ? [
        `A separate package price (Rs ${Number(price).toLocaleString('en-US')}) cannot be set: RentFlow prices a package as the sum of its items (Rs ${day.toLocaleString('en-US')} per day for this selection).`,
      ]
    : [];

async function withEquipmentDetails(componentIds) {
  const docs = await Equipment.find({ _id: op({ $in: componentIds.map((c) => c.equipment) }) })
    .populate('category', 'status')
    .lean();
  return componentIds.map((c) => ({
    equipment: docs.find((d) => String(d._id) === String(c.equipment)) ?? {
      name: 'Unknown',
      pricing: {},
    },
    quantity: c.quantity,
  }));
}

const packageState = async (id) => {
  const p = await RentalPackage.findById(id).lean();
  return p
    ? fingerprint({ updated: p.updatedAt, status: p.status, components: p.components })
    : 'gone';
};

function summaryPreview(summary, price) {
  return {
    items: { title: 'Equipment in the package', rows: summary.rows },
    money: [
      { label: 'Package price per day (sum of items)', amount: summary.day, strong: true },
      { label: 'Refundable deposit (sum of items)', amount: summary.deposit },
    ],
    facts: [
      {
        label: 'Capacity',
        value:
          summary.capacity > 0
            ? `${summary.capacity} complete package(s) from units in service today`
            : 'Not enough units in service for one complete package',
      },
    ],
    warnings: [
      ...priceNote(price, summary.day),
      ...(summary.capacity > 0
        ? []
        : ['There are not enough in-service units for one complete package.']),
    ],
  };
}

export const createPackage = {
  kind: 'create_package',
  label: 'Create package',
  confirmLabel: 'Create package',
  async prepare({ name, description = '', components, price }) {
    const missing = [];
    if (!name) missing.push('package name');
    if (!components?.length) missing.push('equipment and quantities');
    if (missing.length) return needs(missing, `Ask the vendor for: ${missing.join(', ')}.`);
    const resolved = await resolveComponents(components);
    if (!resolved.components) return resolved;
    const ids = resolved.components.map((c) => ({
      equipment: String(c.equipment._id),
      quantity: c.quantity,
    }));
    const merged = new Map();
    for (const c of ids) merged.set(c.equipment, (merged.get(c.equipment) ?? 0) + c.quantity);
    const payload = {
      name,
      description,
      components: [...merged].map(([equipment, quantity]) => ({ equipment, quantity })),
    };
    const parsed = packageCreateSchema.safeParse(payload);
    if (!parsed.success) return needs('fields', `Invalid package: ${issues(parsed.error)}`);
    const unbookable = resolved.components.filter((c) => c.equipment.status === 'archived');
    if (unbookable.length)
      return blocked(
        'EQUIPMENT_ARCHIVED',
        `${unbookable.map((c) => c.equipment.name).join(', ')} is archived and cannot be in a package.`,
      );
    const details = await withEquipmentDetails(parsed.data.components);
    const summary = packageSummary(details);
    const duplicate = await RentalPackage.exists({
      name: new RegExp(`^${escapeRegex(parsed.data.name)}$`, 'i'),
    });
    const base = summaryPreview(summary, price);
    return {
      ready: {
        subject: 'package:new',
        target: { type: 'package', id: null, label: parsed.data.name },
        params: { payload: parsed.data },
        preview: {
          title: `Create the package "${parsed.data.name}"`,
          ...base,
          facts: [{ label: 'Name', value: parsed.data.name }, ...base.facts],
          notes: parsed.data.description
            ? [{ label: 'Description', body: parsed.data.description }]
            : [],
          warnings: [
            ...base.warnings,
            ...(duplicate ? [`A package called "${parsed.data.name}" already exists.`] : []),
          ],
          effects: [
            'The package is published (active) and customers can book it; each booking re-checks availability.',
            'Its price always follows the item prices.',
          ],
          links: [packagesLink],
        },
        baseline: fingerprint({ duplicate: Boolean(duplicate) }),
      },
    };
  },
  async state(proposal) {
    const duplicate = await RentalPackage.exists({
      name: new RegExp(`^${escapeRegex(proposal.params.payload.name)}$`, 'i'),
      createdAt: op({ $lt: proposal.createdAt }),
    });
    return fingerprint({ duplicate: Boolean(duplicate) });
  },
  async execute(proposal) {
    const p = await packagesService.create({ ...proposal.params.payload });
    return {
      message: `The package "${p.name}" is created and published.`,
      packageId: String(p._id),
      links: [packagesLink],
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

export const updatePackage = {
  kind: 'update_package',
  label: 'Edit package',
  confirmLabel: 'Save package',
  async prepare({ package: query, name, description, add, remove, setQuantities, status, price }) {
    if (!query) return needs('package', 'Ask which package is meant.');
    const r = await resolvePackage(query);
    if (r.matches)
      return clarify(
        'package',
        r.matches.map((m) => ({ name: m.name, status: m.status })),
      );
    if (!r.match) return needs('package', `No package is called "${text(query, 60)}".`);
    const pkg = r.match;
    const current = pkg.components.map((c) => ({
      equipment: String(c.equipment?._id ?? c.equipment),
      quantity: c.quantity,
    }));
    if (status && (name || description !== undefined || add || remove || setQuantities))
      return needs('changes', 'Change the listing status separately from the contents.');
    if (status) {
      if (!['active', 'archived'].includes(status))
        return needs('status', 'Use publish (active) or archive.');
      if (pkg.status === status) return blocked('UNCHANGED', `"${pkg.name}" is already ${status}.`);
      return {
        ready: {
          subject: `package:${pkg._id}:status`,
          target: { type: 'package', id: String(pkg._id), label: pkg.name },
          params: { packageId: String(pkg._id), status },
          preview: {
            title: `${status === 'archived' ? 'Archive' : 'Publish'} the package "${pkg.name}"`,
            changes: [{ label: 'Status', current: pkg.status, proposed: status }],
            effects:
              status === 'archived'
                ? [
                    'Customers can no longer book the package. Existing bookings are unaffected. Nothing is deleted.',
                  ]
                : ['Customers can book the package again.'],
            links: [packagesLink],
          },
          baseline: await packageState(pkg._id),
        },
      };
    }
    const next = new Map(current.map((c) => [c.equipment, c.quantity]));
    if (add?.length || setQuantities?.length) {
      const resolved = await resolveComponents([...(add ?? []), ...(setQuantities ?? [])]);
      if (!resolved.components) return resolved;
      const addCount = add?.length ?? 0;
      resolved.components.forEach((c, i) => {
        const id = String(c.equipment._id);
        next.set(id, i < addCount ? (next.get(id) ?? 0) + c.quantity : c.quantity);
      });
    }
    for (const item of remove ?? []) {
      const rr = await resolveEquipment(item);
      const id = rr.match ? String(rr.match._id) : null;
      if (!id || !next.has(id))
        return needs('remove', `"${text(item, 60)}" is not in the package "${pkg.name}".`);
      next.delete(id);
    }
    const components = [...next].map(([equipment, quantity]) => ({ equipment, quantity }));
    const changes = {
      ...(name && { name }),
      ...(description !== undefined && { description }),
      ...(JSON.stringify(components) !== JSON.stringify(current) && { components }),
    };
    if (!Object.keys(changes).length) {
      if (price !== undefined) {
        const summary = packageSummary(await withEquipmentDetails(current));
        return blocked(
          'PACKAGE_PRICE_DERIVED',
          priceNote(price, summary.day)[0] +
            ' Change the item prices or the package contents instead.',
        );
      }
      return needs('changes', 'Ask what should change in the package.');
    }
    const parsed = packageUpdateSchema.safeParse(changes);
    if (!parsed.success)
      return needs('changes', `Invalid package changes: ${issues(parsed.error)}`);
    const before = packageSummary(await withEquipmentDetails(current));
    const after = packageSummary(await withEquipmentDetails(components));
    const base = summaryPreview(after, price);
    const rows = [];
    if (parsed.data.name)
      rows.push({ label: 'Name', current: pkg.name, proposed: parsed.data.name });
    if (parsed.data.description !== undefined)
      rows.push({
        label: 'Description',
        current: text(pkg.description, 300) || '—',
        proposed: text(parsed.data.description, 300) || '—',
      });
    if (parsed.data.components) {
      rows.push({
        label: 'Contents',
        current: before.rows.map((x) => x.label).join(', '),
        proposed: after.rows.map((x) => x.label).join(', '),
      });
      rows.push({
        label: 'Price per day (sum of items)',
        current: `Rs ${before.day.toLocaleString('en-US')}`,
        proposed: `Rs ${after.day.toLocaleString('en-US')}`,
      });
      rows.push({
        label: 'Refundable deposit',
        current: `Rs ${before.deposit.toLocaleString('en-US')}`,
        proposed: `Rs ${after.deposit.toLocaleString('en-US')}`,
      });
    }
    return {
      ready: {
        subject: `package:${pkg._id}:details`,
        target: { type: 'package', id: String(pkg._id), label: pkg.name },
        params: { packageId: String(pkg._id), changes: parsed.data },
        preview: {
          title: `Edit the package "${pkg.name}"`,
          changes: rows,
          ...base,
          effects: [
            'New quotations and requests use the updated package.',
            'Existing bookings keep the items and prices they were booked with.',
          ],
          links: [packagesLink],
        },
        baseline: await packageState(pkg._id),
      },
    };
  },
  state: (proposal) => packageState(proposal.params.packageId),
  async execute(proposal) {
    const p = proposal.params;
    const pkg = p.status
      ? p.status === 'archived'
        ? await packagesService.archive(p.packageId)
        : await packagesService.restore(p.packageId)
      : await packagesService.update(p.packageId, p.changes);
    return {
      message: `The package "${pkg.name}" is ${p.status ? (p.status === 'archived' ? 'archived' : 'published') : 'updated'}.`,
      links: [packagesLink],
    };
  },
  recover: async () => null,
};
