import {
  changePrice,
  createEquipment,
  setEquipmentStatus,
  updateEquipment,
} from './kinds/catalog.js';
import { approveExtension, rejectExtension } from './kinds/extensions.js';
import { addUnits, unitReturnToService, unitToMaintenance, updateUnit } from './kinds/inventory.js';
import { recordPayment } from './kinds/money.js';
import { createPackage, updatePackage } from './kinds/packages.js';
import { buildPackage } from './kinds/packageBuilder.js';
import { prepareUnitsKind } from './kinds/preparation.js';
import { sendReminder } from './kinds/reminders.js';
import { approveRental, rejectRental } from './kinds/rentals.js';
import { replyReview } from './kinds/reviews.js';

/**
 * Batch AI-3 — the EXPLICIT allowlist of vendor actions Flo for Business can prepare. Each
 * kind wraps one existing service call: `prepare` validates and builds the preview,
 * `state` fingerprints the target records (stale detection), `execute` calls the existing
 * service, `recover` decides whether an interrupted execution already took effect.
 * Anything not listed here cannot be executed — there is no generic write path.
 */
export const VENDOR_ACTION_KINDS = Object.freeze(
  Object.fromEntries(
    [
      approveRental,
      rejectRental,
      prepareUnitsKind,
      approveExtension,
      rejectExtension,
      createEquipment,
      updateEquipment,
      setEquipmentStatus,
      changePrice,
      addUnits,
      updateUnit,
      unitToMaintenance,
      unitReturnToService,
      createPackage,
      updatePackage,
      buildPackage,
      recordPayment,
      sendReminder,
      replyReview,
    ].map((k) => [k.kind, Object.freeze(k)]),
  ),
);

export const isVendorActionKind = (kind) =>
  Object.prototype.hasOwnProperty.call(VENDOR_ACTION_KINDS, kind);
