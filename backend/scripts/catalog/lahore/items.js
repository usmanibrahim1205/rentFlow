/**
 * All catalogue listings, with their processed images (from images.json, the
 * provenance manifest), the demonstration notice and photo credits appended to
 * every description. See README.md for the field reference.
 */
import { readFileSync } from 'node:fs';
import { EVENT_ITEMS } from './items-events.js';
import { MEDIA_ITEMS } from './items-media.js';
import { SERVICE_ITEMS } from './items-services.js';

export const DEMO_NOTICE =
  'Demonstration listing: RentFlow is a university project. Stock levels and prices are illustrative estimates, not verified commercial inventory, and no paid hire takes place.';

const IMAGES = JSON.parse(readFileSync(new URL('./images.json', import.meta.url), 'utf8'));

/** Attribution line for the listing's photos (CC licences require credit). */
export function photoCredits(images) {
  if (!images.length) return '';
  const parts = images.map((image) => image.host === 'Pexels'
    ? `Pexels photo ${image.sourcePage.match(/(\d+)\/?$/)?.[1] ?? ''} (Pexels License)`
    : `"${image.title.replace(/\.(jpe?g|png|webp)$/i, '')}" by ${image.creator} (${image.license}, ${image.host})`);
  return `Photos: ${[...new Set(parts)].join('; ')}. Images resized and placed on a neutral background.`;
}

export const ITEMS = [...MEDIA_ITEMS, ...EVENT_ITEMS, ...SERVICE_ITEMS].map((item) => {
  const images = IMAGES[item.slug] ?? [];
  return {
    ...item,
    description: [item.description.trim(), DEMO_NOTICE, photoCredits(images)].filter(Boolean).join('\n\n'),
    images: images.map((image) => image.file),
  };
});
