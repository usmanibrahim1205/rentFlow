/**
 * Editorial imagery for the customer storefront (Phase C1). Sources are the
 * approved art-direction files, converted to AVIF/WebP at several widths in
 * src/assets/storefront/ (`<name>-<width>.<format>`). These photographs set the
 * mood of a category or package; they are never presented as the exact item a
 * customer rents — product listings always use their real catalogue photos.
 */
const files = import.meta.glob('../../assets/storefront/*.{avif,webp}', {
  eager: true,
  query: '?url',
  import: 'default',
});

/** { avif, webp, src, width, height } for one optimized image family. */
function imageSet(name, ratio) {
  const byFormat = { avif: [], webp: [] };
  for (const [path, url] of Object.entries(files)) {
    const match = path.match(/\/([a-z-]+)-(\d+)\.(avif|webp)$/);
    if (match && match[1] === name) byFormat[match[3]].push([url, Number(match[2])]);
  }
  const srcset = (list) =>
    list
      .sort((a, b) => a[1] - b[1])
      .map(([url, width]) => `${url} ${width}w`)
      .join(', ');
  const webp = byFormat.webp.sort((a, b) => a[1] - b[1]);
  const largest = webp[webp.length - 1] ?? [undefined, 0];
  return {
    avif: byFormat.avif.length ? srcset(byFormat.avif) : undefined,
    webp: srcset(webp),
    src: largest[0],
    width: largest[1],
    height: Math.round(largest[1] / ratio),
  };
}

export const HERO_IMAGE = imageSet('hero-cinema-camera', 2);
export const AI_BACKDROP = imageSet('ai-forest-atmosphere', 16 / 9);
/** Catalogue intro art (approved C4 reference): a cut-out cinema rig, shown faded. */
export const CATALOGUE_ART = imageSet('catalogue-camera', 1867 / 842);
export const IVORY_GRAIN = imageSet('texture-ivory-grain', 16 / 9).src;

const CATEGORY_IMAGES = {
  cameras: imageSet('category-cinema-cameras', 3 / 2),
  lenses: imageSet('category-lenses', 3 / 2),
  lighting: imageSet('category-lighting', 3 / 2),
  audio: imageSet('category-audio', 3 / 2),
  drones: imageSet('category-drones', 3 / 2),
};

const PACKAGE_IMAGES = {
  eventLighting: imageSet('package-event-lighting-kit', 16 / 9),
  interview: imageSet('package-interview-kit', 16 / 9),
};

// Support gear, media and power share words with cameras and lighting but have
// no editorial cover: they fall back to a real catalogue photo or a plain tile.
const NO_COVER =
  /\b(support|tripods?|accessor\w*|media|power|batter\w*|storage|cards?|grips?|rigs?)\b/;
const CATEGORY_RULES = [
  ['lenses', /\blens/],
  ['drones', /drone|aerial|\buav\b/],
  ['audio', /audio|sound|micro|\bmics?\b|record/],
  ['lighting', /light|\bled\b|strobe|flash/],
  ['cameras', /camera|cinema/],
];

/** Editorial cover for a catalogue category, matched on its slug and name; null if none. */
export function categoryCover(category) {
  const text = `${category?.slug ?? ''} ${category?.name ?? ''}`.toLowerCase();
  if (!text.trim() || NO_COVER.test(text)) return null;
  const rule = CATEGORY_RULES.find(([, pattern]) => pattern.test(text));
  return rule ? CATEGORY_IMAGES[rule[0]] : null;
}

/** Editorial cover for a package, matched on its slug and name; null if none. */
export function packageCover(pkg) {
  const text = `${pkg?.slug ?? ''} ${pkg?.name ?? ''}`.toLowerCase();
  if (/interview|podcast|talking.?head/.test(text)) return PACKAGE_IMAGES.interview;
  if (/event|stage|lighting/.test(text)) return PACKAGE_IMAGES.eventLighting;
  return null;
}
