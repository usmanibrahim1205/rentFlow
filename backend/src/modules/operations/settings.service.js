import { ApiError } from '../../utils/ApiError.js';
import { BusinessSettings, getOperationalSettings } from './settings.model.js';

/**
 * Vendor-editable operational policy. Updates use the version as an
 * optimistic lock (a stale form gets 409) and append the new policy to the
 * history. Existing reservations keep the policy snapshotted on them.
 */
export const settingsService = {
  get: () => getOperationalSettings(),

  async update(vendor, { version, turnaroundMinutes, lateFee }) {
    await getOperationalSettings();
    const now = new Date();
    const updated = await BusinessSettings.findOneAndUpdate(
      { _id: 'operations', version },
      {
        $set: { turnaroundMinutes, lateFee, updatedBy: vendor._id },
        $inc: { version: 1, __v: 1 },
        $push: {
          history: {
            $each: [
              {
                version: version + 1,
                turnaroundMinutes,
                lateFee,
                changedBy: vendor._id,
                changedAt: now,
              },
            ],
            $slice: -100,
          },
        },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) {
      throw new ApiError(
        409,
        'SETTINGS_CHANGED',
        'The settings were changed by someone else. Reload and try again.',
        { settings: await getOperationalSettings() },
      );
    }
    return updated;
  },
};
