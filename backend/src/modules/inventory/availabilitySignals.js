import { recordEvent } from '../automation/events.js';

/**
 * Batch A — availability alerts. Records an `inventory.available` event when stock may
 * have grown for customers: a unit returned to service or added, equipment / a category /
 * a package restored. The automation worker then re-evaluates the alerts for exactly
 * that equipment (bounded, see evaluateWaitlist). The event carries equipment ids only.
 *
 * Recorded after the change committed and best effort: if it cannot be written the
 * periodic alert reconciliation (every few minutes) still picks the change up, so the
 * inventory operation itself never fails because of it.
 */
export async function signalInventoryAvailable(equipmentIds, { reason, actor = null } = {}) {
  const equipment = [...new Set((equipmentIds ?? []).map(String))].slice(0, 200);
  if (equipment.length === 0) return null;
  try {
    return await recordEvent(null, {
      type: 'inventory.available',
      entity: { kind: 'equipment', id: equipment.length === 1 ? equipment[0] : null },
      actorType: actor ? 'vendor' : 'system',
      actor,
      data: { equipment, reason },
    });
  } catch (error) {
    console.warn(`[availability-alerts] could not record inventory.available: ${error.message}`);
    return null;
  }
}
