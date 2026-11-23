import { escapeRegex } from '../../utils/query.js';
import { ApiError } from '../../utils/ApiError.js';

export function slugify(input, maxLength) {
  const slug = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
  return slug.length >= 2 ? slug : `item-${slug}`.replace(/-$/, '') || 'item';
}

export const slugInUse = (slug) =>
  new ApiError(409, 'SLUG_IN_USE', `The identifier "${slug}" is already in use`, [
    { location: 'body', path: 'slug', message: `The identifier "${slug}" is already in use` },
  ]);

/**
 * Picks a free slug: an explicit one must be unused (409 otherwise); a
 * generated one gets a numeric suffix (`canon-eos-r6-2`) when needed.
 * Uses a single query. The unique index remains the final guard against races.
 */
export async function chooseSlug(Model, { explicit, source, maxLength }) {
  if (explicit) {
    if (await Model.exists({ slug: explicit })) throw slugInUse(explicit);
    return explicit;
  }

  const base = slugify(source, maxLength - 4);
  const pattern = new RegExp(`^${escapeRegex(base)}(?:-(\\d+))?$`);
  const taken = await Model.find({ slug: pattern }, { slug: 1, _id: 0 }).lean();
  if (!taken.some((doc) => doc.slug === base)) return base;

  const highest = Math.max(1, ...taken.map((doc) => Number(doc.slug.match(pattern)?.[1] ?? 1)));
  return `${base}-${highest + 1}`;
}
