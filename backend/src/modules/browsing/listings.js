import { op } from '../../utils/query.js';
import '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { publicEquipmentSummary } from '../inventory/serializers.js';
import { RentalPackage } from '../packages/package.model.js';
import { populateComponents, publicPackage } from '../packages/packages.js';
import { isBookable } from '../reservations/availability.js';

/**
 * Listing lookup shared by the wishlist and recently viewed (Batch A). "Published" means
 * exactly what the public catalogue shows: active equipment in an active category, and
 * active packages whose every component is bookable. Serialisation reuses the public
 * catalogue allowlists, so a saved listing can never reveal vendor-only data (units,
 * asset codes, notes, maintenance, other customers' bookings).
 */

const packagePublished = (pkg) =>
  pkg?.status === 'active' && pkg.components.every((c) => isBookable(c.equipment));

/** The published listing for `kind` + `slug`, or null. */
export async function findPublishedListing(kind, slug) {
  if (kind === 'equipment') {
    const doc = await Equipment.findOne({ slug }).populate('category', 'name slug status');
    return isBookable(doc) ? doc : null;
  }
  const doc = await RentalPackage.findOne({ slug }).populate(populateComponents);
  return packagePublished(doc) ? doc : null;
}

/** Any listing (published or not) for `kind` + `slug` — used for removals only. */
export async function findAnyListing(kind, slug) {
  const Model = kind === 'equipment' ? Equipment : RentalPackage;
  return Model.findOne({ slug }, { _id: 1 }).lean();
}

/**
 * Current catalogue data for `entries` ({ kind, target }), in the same order:
 *   { state: 'available', listing }   published — public summary with current price
 *   { state: 'unavailable', name }    archived / unpublished — name only, nothing else
 *   { state: 'removed' }              no longer exists
 */
export async function describeListings(entries, storage) {
  const ids = (kind) => entries.filter((e) => e.kind === kind).map((e) => e.target);
  const [equipment, packages] = await Promise.all([
    Equipment.find({ _id: op({ $in: ids('equipment') }) }).populate('category', 'name slug status'),
    RentalPackage.find({ _id: op({ $in: ids('package') }) }).populate(populateComponents),
  ]);
  const byId = new Map([...equipment, ...packages].map((doc) => [String(doc._id), doc]));
  return entries.map((entry) => {
    const doc = byId.get(String(entry.target));
    if (!doc) return { state: 'removed' };
    if (entry.kind === 'equipment') {
      return isBookable(doc)
        ? { state: 'available', listing: publicEquipmentSummary(doc, storage) }
        : { state: 'unavailable', name: doc.name };
    }
    return packagePublished(doc)
      ? { state: 'available', listing: publicPackage(doc, storage) }
      : { state: 'unavailable', name: doc.name };
  });
}
