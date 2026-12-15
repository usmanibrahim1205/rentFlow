import { ApiError } from '../../../../utils/ApiError.js';
import { op } from '../../../../utils/query.js';
import { CONDITION_GRADES, EquipmentUnit } from '../../../inventory/unit.model.js';
import { unitCreateSchema, unitUpdateSchema } from '../../../inventory/inventory.schemas.js';
import { unitsService } from '../../../inventory/units.service.js';
import { upcomingReservationsHoldingUnit } from '../../../operations/attention.js';
import { MaintenanceRecord } from '../../../operations/maintenance.model.js';
import { maintenanceService } from '../../../operations/maintenance.service.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { escapeRegex, pkt, resolveEquipment } from '../../common.js';
import { blocked, clarify, fingerprint, needs, statusLabel, text } from '../common.js';

/**
 * Physical units — executed by the EXISTING `unitsService` (create, update, status) and
 * `maintenanceService` (open, complete). Units held by upcoming rentals are never taken out
 * of service or unassigned silently: Flo lists the rentals instead.
 */

const MAX_NEW_UNITS = 20;
const ACTIVE_MAINTENANCE = ['open', 'in_progress'];
const UNIT_STATUS = { available: 'In service', maintenance: 'In maintenance', retired: 'Retired' };
const unitLink = (u) => link(`Open ${u.assetCode}`, VENDOR_ROUTES.unit(String(u._id)));
const issues = (error) =>
  error.issues
    .slice(0, 4)
    .map((i) => `${i.path.join('.') || 'value'}: ${i.message}`)
    .join('; ');

async function findEquipmentDoc(query) {
  if (!query) return needs('equipment', 'Ask which equipment the units belong to.');
  const r = await resolveEquipment(query);
  if (r.matches)
    return clarify(
      'equipment',
      r.matches.map((m) => ({ name: m.name })),
    );
  if (!r.match) return needs('equipment', `No equipment is called "${text(query, 60)}".`);
  return { equipment: r.match };
}

/** A unit by asset code: exact, else a unique suffix match ("005" → "SPK-005"). */
async function findUnit(code, equipmentQuery) {
  const c = String(code ?? '')
    .trim()
    .toUpperCase();
  if (!c) return needs('unit', 'Ask for the unit asset code.');
  const exact = await EquipmentUnit.findOne({ assetCode: c }).populate('equipment', 'name');
  if (exact) return { unit: exact };
  const filter = { assetCode: new RegExp(`${escapeRegex(c)}$`, 'i') };
  if (equipmentQuery) {
    const eq = await resolveEquipment(equipmentQuery);
    if (eq.match) filter.equipment = eq.match._id;
  }
  const found = await EquipmentUnit.find(filter).populate('equipment', 'name').limit(8);
  if (found.length === 1) return { unit: found[0] };
  if (found.length > 1)
    return clarify(
      'unit',
      found.map((u) => ({ assetCode: u.assetCode, equipment: text(u.equipment?.name, 60) })),
    );
  return needs('unit', `No unit has the asset code "${text(code, 40)}".`);
}

const unitState = async (id) => {
  const u = await EquipmentUnit.findById(id).lean();
  if (!u) return 'gone';
  const upcoming = await upcomingReservationsHoldingUnit(u._id, { now: new Date() });
  const record = await MaintenanceRecord.exists({
    unit: u._id,
    status: op({ $in: ACTIVE_MAINTENANCE }),
  });
  return fingerprint({
    status: u.status,
    physical: u.physicalState,
    v: u.__v,
    upcoming: upcoming.map((r) => String(r._id)),
    record: Boolean(record),
  });
};

/** Next codes of an existing series (SPK-004 → SPK-005…), offered as a SUGGESTION only. */
async function suggestCodes(equipmentId, count) {
  const units = await EquipmentUnit.find({ equipment: equipmentId }, { assetCode: 1 }).lean();
  const parsed = units
    .map((u) => u.assetCode.match(/^(.*?)(\d+)$/))
    .filter(Boolean)
    .map((m) => ({ prefix: m[1], n: Number(m[2]), width: m[2].length }));
  if (!parsed.length) return [];
  const best = parsed.reduce((a, b) => (b.n > a.n ? b : a));
  const out = [];
  for (let i = 1; out.length < count && i < count + 50; i += 1) {
    const code = `${best.prefix}${String(best.n + i).padStart(best.width, '0')}`;
    if (!(await EquipmentUnit.exists({ assetCode: code }))) out.push(code);
  }
  return out;
}

export const addUnits = {
  kind: 'add_units',
  label: 'Register inventory units',
  confirmLabel: 'Register units',
  async prepare({ equipment: query, assetCodes, quantity, conditionGrade, serialNumbers }) {
    const found = await findEquipmentDoc(query);
    if (!found.equipment) return found;
    const e = found.equipment;
    if (e.status === 'archived')
      return blocked(
        'EQUIPMENT_ARCHIVED',
        `"${e.name}" is archived. Restore it before adding units.`,
      );
    const codes = (assetCodes ?? []).map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    if (!codes.length) {
      if (!quantity)
        return needs(
          'quantity',
          `Ask how many units of "${e.name}" to register and their asset codes.`,
        );
      const suggested = await suggestCodes(e._id, Math.min(quantity, MAX_NEW_UNITS));
      return needs(
        'assetCodes',
        suggested.length
          ? `Ask the vendor for the asset codes of the ${quantity} new unit(s), or whether to use the next codes of the existing series: ${suggested.join(', ')}. Use them only if the vendor agrees.`
          : `Ask the vendor for the asset codes of the ${quantity} new unit(s) (e.g. labels on the equipment).`,
        { suggestedCodes: suggested },
      );
    }
    if (quantity && quantity !== codes.length)
      return needs(
        'assetCodes',
        `${quantity} unit(s) were mentioned but ${codes.length} asset code(s) were given. Ask the vendor to clarify.`,
      );
    if (codes.length > MAX_NEW_UNITS)
      return needs('assetCodes', `At most ${MAX_NEW_UNITS} units can be registered at once.`);
    if (new Set(codes).size !== codes.length)
      return needs('assetCodes', 'An asset code is listed twice.');
    const rows = [];
    for (const [i, code] of codes.entries()) {
      const parsed = unitCreateSchema.safeParse({
        assetCode: code,
        serialNumber: serialNumbers?.[i] ?? '',
        conditionGrade: conditionGrade ?? 'good',
      });
      if (!parsed.success) return needs('assetCodes', `${code}: ${issues(parsed.error)}`);
      rows.push(parsed.data);
    }
    const taken = await EquipmentUnit.find(
      { assetCode: op({ $in: codes }) },
      { assetCode: 1 },
    ).lean();
    if (taken.length)
      return needs(
        'assetCodes',
        `Already in use: ${taken.map((t) => t.assetCode).join(', ')}. Ask for other codes.`,
      );
    return {
      ready: {
        subject: `equipment:${e._id}:units`,
        target: { type: 'equipment', id: String(e._id), label: e.name },
        params: {
          equipmentId: String(e._id),
          units: rows.map((r) => ({ ...r, acquiredOn: null })),
        },
        preview: {
          title: `Register ${rows.length} unit${rows.length === 1 ? '' : 's'} of "${e.name}"`,
          facts: [
            { label: 'Equipment', value: e.name },
            { label: 'New units', value: String(rows.length) },
          ],
          items: {
            title: 'Units to register',
            rows: rows.map((r) => ({
              label: r.assetCode,
              detail: [
                r.serialNumber && `Serial ${r.serialNumber}`,
                `Condition: ${r.conditionGrade}`,
              ]
                .filter(Boolean)
                .join(' · '),
            })),
          },
          effects: [
            'The units are created in service and can be booked straight away.',
            'Unit counts on the listing update automatically.',
          ],
          links: [link(`Open ${e.name}`, VENDOR_ROUTES.equipment(String(e._id)))],
        },
        baseline: fingerprint({ taken: [] }),
      },
    };
  },
  async state(proposal) {
    const taken = await EquipmentUnit.find(
      { assetCode: op({ $in: proposal.params.units.map((u) => u.assetCode) }) },
      { assetCode: 1 },
    ).lean();
    return fingerprint({ taken: taken.map((t) => t.assetCode) });
  },
  async execute(proposal) {
    const created = [];
    try {
      for (const fields of proposal.params.units) {
        await unitsService.create(proposal.params.equipmentId, {
          ...fields,
          acquiredOn: fields.acquiredOn ? new Date(fields.acquiredOn) : null,
        });
        created.push(fields.assetCode);
      }
    } catch (error) {
      if (created.length) {
        throw new ApiError(
          409,
          'PARTIALLY_APPLIED',
          `Registered ${created.join(', ')} before an error: ${text(error.message, 200)}. Check the listing before trying the rest again.`,
        );
      }
      throw error;
    }
    return {
      message: `Registered ${created.length} unit(s): ${created.join(', ')}.`,
      created,
      links: [link('Open the listing', VENDOR_ROUTES.equipment(proposal.params.equipmentId))],
    };
  },
  async recover(proposal) {
    const codes = proposal.params.units.map((u) => u.assetCode);
    const existing = await EquipmentUnit.find({
      assetCode: op({ $in: codes }),
      equipment: proposal.params.equipmentId,
    }).lean();
    if (existing.length === 0) return { applied: false };
    if (existing.length === codes.length)
      return {
        applied: true,
        result: {
          message: `Registered ${codes.length} unit(s): ${codes.join(', ')}.`,
          created: codes,
        },
      };
    return null;
  },
};

export const updateUnit = {
  kind: 'update_unit',
  label: 'Update inventory unit',
  confirmLabel: 'Save unit',
  async prepare({ unit: code, equipment, changes = {} }) {
    const found = await findUnit(code, equipment);
    if (!found.unit) return found;
    const u = found.unit;
    if (!Object.keys(changes).length)
      return needs('changes', 'Ask what should change on the unit.');
    const parsed = unitUpdateSchema.safeParse(changes);
    if (!parsed.success) return needs('changes', `Invalid changes: ${issues(parsed.error)}`);
    if (
      u.status === 'retired' &&
      Object.keys(parsed.data).some((k) => !['internalNotes', 'conditionNotes'].includes(k))
    )
      return blocked('UNIT_RETIRED', `${u.assetCode} is retired; only notes can change.`);
    const LABELS = {
      assetCode: 'Asset code',
      serialNumber: 'Serial number',
      conditionGrade: 'Condition',
      conditionNotes: 'Condition notes',
      internalNotes: 'Internal notes',
      acquiredOn: 'Acquired on',
    };
    return {
      ready: {
        subject: `unit:${u._id}:details`,
        target: {
          type: 'unit',
          id: String(u._id),
          label: `${u.assetCode} · ${text(u.equipment?.name, 60)}`,
        },
        params: { unitId: String(u._id), changes: { ...parsed.data, acquiredOn: undefined } },
        preview: {
          title: `Update unit ${u.assetCode}`,
          changes: Object.entries(parsed.data)
            .filter(([k]) => k !== 'acquiredOn')
            .map(([k, v]) => ({
              label: LABELS[k] ?? k,
              current: text(u[k], 300) || '—',
              proposed: text(v, 300) || '—',
            })),
          effects: ['Only these details change. Status, assignments and rentals are unaffected.'],
          links: [unitLink(u)],
        },
        baseline: await unitState(u._id),
      },
    };
  },
  state: (proposal) => unitState(proposal.params.unitId),
  async execute(proposal) {
    const changes = Object.fromEntries(
      Object.entries(proposal.params.changes).filter(([, v]) => v !== undefined),
    );
    const u = await unitsService.update(proposal.params.unitId, changes);
    return { message: `Unit ${u.assetCode} is updated.`, links: [unitLink(u)] };
  },
  recover: async () => null,
};

async function unitFacts(u, now) {
  const upcoming = await upcomingReservationsHoldingUnit(u._id, { now });
  return {
    upcoming,
    facts: [
      { label: 'Unit', value: u.assetCode },
      { label: 'Equipment', value: text(u.equipment?.name, 80) },
      { label: 'Status', value: UNIT_STATUS[u.status] ?? u.status },
      { label: 'Location', value: (u.physicalState ?? 'in_stock').replaceAll('_', ' ') },
      { label: 'Condition', value: u.conditionGrade },
    ],
  };
}

export const unitToMaintenance = {
  kind: 'unit_to_maintenance',
  label: 'Move unit to maintenance',
  confirmLabel: 'Open maintenance',
  async prepare({ unit: code, equipment, fault }, ctx) {
    const found = await findUnit(code, equipment);
    if (!found.unit) return found;
    const u = found.unit;
    const reason = text(fault, 2000);
    if (reason.length < 3)
      return needs('fault', `Ask what is wrong with ${u.assetCode} (the maintenance reason).`);
    if (u.status === 'retired') return blocked('UNIT_RETIRED', `${u.assetCode} is retired.`);
    if (u.status === 'maintenance')
      return blocked('ALREADY_IN_MAINTENANCE', `${u.assetCode} is already in maintenance.`);
    if (u.physicalState === 'checked_out')
      return blocked(
        'UNIT_IN_CUSTODY',
        `${u.assetCode} is with a customer. Record the fault at its return inspection.`,
      );
    if (u.physicalState === 'awaiting_inspection')
      return blocked(
        'UNIT_AWAITING_INSPECTION',
        `${u.assetCode} is awaiting inspection; a failed inspection opens maintenance.`,
      );
    if (await MaintenanceRecord.exists({ unit: u._id, status: op({ $in: ACTIVE_MAINTENANCE }) }))
      return blocked('MAINTENANCE_OPEN', `${u.assetCode} already has an open maintenance record.`);
    const { upcoming, facts } = await unitFacts(u, ctx.now);
    if (upcoming.length)
      return blocked(
        'UNIT_HAS_RESERVATIONS',
        `${u.assetCode} is assigned to upcoming rentals (${upcoming.map((r) => r.reference).join(', ')}). Flo will not unassign it silently: replace the unit on those rentals first, then ask again.`,
        {
          conflicts: upcoming.map((r) => ({
            label: r.reference,
            detail: `${statusLabel(r.status)} · from ${pkt(r.startAt)}`,
          })),
        },
      );
    return {
      ready: {
        subject: `unit:${u._id}:status`,
        target: {
          type: 'unit',
          id: String(u._id),
          label: `${u.assetCode} · ${text(u.equipment?.name, 60)}`,
        },
        params: { unitId: String(u._id), fault: reason },
        preview: {
          title: `Move ${u.assetCode} to maintenance`,
          facts: [...facts, { label: 'Upcoming rentals', value: 'None' }],
          changes: [
            { label: 'Unit status', current: UNIT_STATUS[u.status], proposed: 'In maintenance' },
          ],
          notes: [{ label: 'Maintenance reason', body: reason }],
          effects: [
            'A maintenance record is opened and the unit cannot be booked until it is completed.',
            'No rental is affected.',
          ],
          links: [unitLink(u)],
        },
        baseline: await unitState(u._id),
      },
    };
  },
  state: (proposal) => unitState(proposal.params.unitId),
  async execute(proposal, ctx) {
    const { record } = await maintenanceService.open(ctx.user, {
      unit: proposal.params.unitId,
      fault: proposal.params.fault,
      faultHold: false,
    });
    const u = await EquipmentUnit.findById(proposal.params.unitId).lean();
    return {
      message: `${u.assetCode} is in maintenance (record opened).`,
      links: [unitLink(u), link('Open maintenance', VENDOR_ROUTES.maintenance())],
      maintenanceId: String(record._id),
    };
  },
  async recover(proposal) {
    const record = await MaintenanceRecord.findOne({
      unit: proposal.params.unitId,
      status: op({ $in: ACTIVE_MAINTENANCE }),
      createdAt: op({ $gte: proposal.claimedAt }),
    }).lean();
    if (record)
      return { applied: true, result: { message: 'The unit is in maintenance (record opened).' } };
    const u = await EquipmentUnit.findById(proposal.params.unitId).lean();
    return u?.status === 'available' ? { applied: false } : null;
  },
};

export const unitReturnToService = {
  kind: 'unit_return_to_service',
  label: 'Return unit to service',
  confirmLabel: 'Return to service',
  async prepare({ unit: code, equipment, conditionGrade, notes = '' }, ctx) {
    const found = await findUnit(code, equipment);
    if (!found.unit) return found;
    const u = found.unit;
    if (u.status !== 'maintenance')
      return blocked(
        'NOT_IN_MAINTENANCE',
        `${u.assetCode} is not in maintenance (${UNIT_STATUS[u.status] ?? u.status}).`,
      );
    if ((u.physicalState ?? 'in_stock') !== 'in_stock')
      return blocked('UNIT_IN_CUSTODY', `${u.assetCode} is not on the shelf.`);
    const record = await MaintenanceRecord.findOne({
      unit: u._id,
      status: op({ $in: ACTIVE_MAINTENANCE }),
    }).lean();
    if (record && !CONDITION_GRADES.includes(conditionGrade))
      return needs(
        'conditionGrade',
        `${u.assetCode} has an open maintenance record. Ask the vendor to confirm it was checked and its condition (new, excellent, good, fair or poor).`,
      );
    const { facts } = await unitFacts(u, ctx.now);
    return {
      ready: {
        subject: `unit:${u._id}:status`,
        target: {
          type: 'unit',
          id: String(u._id),
          label: `${u.assetCode} · ${text(u.equipment?.name, 60)}`,
        },
        params: {
          unitId: String(u._id),
          recordId: record ? String(record._id) : null,
          conditionGrade: conditionGrade ?? null,
          notes: text(notes, 1000),
        },
        preview: {
          title: `Return ${u.assetCode} to service`,
          facts: [
            ...facts,
            ...(record ? [{ label: 'Maintenance reason', value: text(record.fault, 200) }] : []),
          ],
          changes: [
            { label: 'Unit status', current: 'In maintenance', proposed: 'In service' },
            ...(record
              ? [
                  {
                    label: 'Verified condition',
                    current: u.conditionGrade,
                    proposed: conditionGrade,
                  },
                ]
              : []),
          ],
          warnings: record
            ? ['By confirming you state that the unit was checked and is in the condition shown.']
            : [],
          effects: [
            ...(record ? ['The open maintenance record is completed as "restored".'] : []),
            'The unit can be booked again.',
          ],
          links: [unitLink(u)],
        },
        baseline: await unitState(u._id),
      },
    };
  },
  state: (proposal) => unitState(proposal.params.unitId),
  async execute(proposal, ctx) {
    const p = proposal.params;
    if (p.recordId) {
      await maintenanceService.complete(p.recordId, ctx.user, {
        conditionVerified: true,
        conditionGrade: p.conditionGrade,
        notes: p.notes,
        outcome: 'restore',
      });
    } else {
      await unitsService.changeStatus(p.unitId, { status: 'available' });
    }
    const u = await EquipmentUnit.findById(p.unitId).lean();
    return { message: `${u.assetCode} is back in service.`, links: [unitLink(u)] };
  },
  async recover(proposal) {
    const u = await EquipmentUnit.findById(proposal.params.unitId).lean();
    if (!u) return null;
    if (u.status === 'available')
      return { applied: true, result: { message: `${u.assetCode} is back in service.` } };
    return u.status === 'maintenance' ? { applied: false } : null;
  },
};
