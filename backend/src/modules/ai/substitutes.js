/**
 * Batch AI-1 — intelligent equipment substitution (pure scoring helpers).
 *
 * A substitute must do the same JOB as the requested item. Neither the category nor generic
 * specification keys (rental unit, power, weight, material, size…) say that: a vocal
 * microphone and a powered speaker share "Type", a camera and a lens share "Mount", a tripod
 * and a banquet table share "Legs". So the rule is, in order:
 *
 *   1. Each item gets a PRODUCT KIND from its name (else its description) through a small
 *      synonym lexicon (camera / DSLR / mirrorless → camera; mic / microphone → microphone…).
 *      Two known, different kinds are never substitutes.
 *   2. Same kind → a substitute when it is in the same category or shares a distinctive
 *      specification value; ranked by shared distinctive specifications and name words.
 *   3. Unknown kind on either side → only with strong evidence: same category AND two shared
 *      distinctive specifications with at least one matching value.
 *
 * Compatibility is claimed only from catalogue facts (an identical mount / connector
 * specification); otherwise it is "unknown". Availability, prices and deposits come from the
 * reservation service's quote (tools.js), never from here.
 */

const STOP = new Set(
  'a an and the for with of to in on kit set pack rental hire new pro plus mk ii iii iv v'.split(
    ' ',
  ),
);

const norm = (v) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Function words of a text (no numbers-only tokens, no stop words). */
export function functionWords(value) {
  return new Set(
    norm(value)
      .split(/[^a-z؀-ۿ]+/)
      .filter((t) => t.length >= 3 && !STOP.has(t)),
  );
}

const specMap = (doc) =>
  new Map((doc.specifications ?? []).map((s) => [norm(s.key), norm(s.value)]).filter(([k]) => k));

const MOUNT_KEY = /mount|fit|connector|interface|socket/;

/** Physical / commercial keys that many unrelated products share: never evidence of function. */
const GENERIC_KEY =
  /^(rental unit|unit|type|model|brand|power|power supply|weight|size|overall size|dimensions?|height|width|length|depth|diameter|material|finish|colou?r|frame|base|legs?|noise|packing|use|site needed|safety|protection|mobility|capacity|warranty|included|accessories|condition)$/;

// Product kinds: phrase → kind. Multi-word phrases are matched before single words.
const KIND_SYNONYMS = {
  camera: ['camera', 'camcorder', 'dslr', 'mirrorless', 'cinema line'],
  lens: ['lens', 'lenses'],
  microphone: ['microphone', 'mic', 'lavalier', 'lapel mic'],
  speaker: ['speaker', 'subwoofer', 'pa system'],
  mixer: ['mixer', 'mixing desk', 'mixing console'],
  dj_controller: ['dj controller'],
  light_controller: ['lighting controller', 'dmx controller', 'lighting console'],
  flash: ['flash', 'speedlight', 'strobe'],
  light: [
    'light',
    'lighting',
    'par can',
    'par',
    'spotlight',
    'floodlight',
    'wash bar',
    'softbox',
    'ring light',
    'led panel',
    'moving head',
    'fresnel',
  ],
  decor_light: ['fairy light', 'string light', 'neon sign'],
  tripod: ['tripod', 'monopod'],
  gimbal: ['gimbal', 'stabiliser', 'stabilizer'],
  drone: ['drone'],
  projector: ['projector'],
  screen: ['projector screen', 'screen'],
  video_wall: ['video wall', 'led wall'],
  monitor: ['monitor', 'television', 'tv'],
  memory: ['memory card', 'sd card', 'cfexpress'],
  battery: ['battery', 'power bank'],
  chair: ['chair', 'stool'],
  table: ['table'],
  sofa: ['sofa', 'couch'],
  tent: ['tent', 'marquee', 'canopy', 'shamiana', 'gazebo'],
  generator: ['generator'],
  power_station: ['power station'],
  ups: ['ups'],
  fan: ['fan'],
  cooler: ['air cooler', 'cooler'],
  air_conditioner: ['air conditioner'],
  heater: ['heater'],
  extension: ['extension reel', 'extension cord', 'extension cable', 'extension'],
  power_distribution: ['power distribution unit', 'distribution unit', 'distribution board'],
  photo_booth: ['photo booth', 'kiosk'],
  dance_floor: ['dance floor'],
  truss: ['truss'],
  barrier: ['barrier', 'stanchion'],
  lectern: ['lectern', 'podium'],
  umbrella: ['umbrella', 'parasol'],
  arch: ['arch'],
  backdrop: ['backdrop', 'flower wall'],
  lantern: ['lantern'],
  sign: ['sign', 'easel'],
  carpet: ['carpet', 'runner'],
  tablecloth: ['tablecloth', 'table cover'],
  vase: ['vase'],
  bowl: ['bowl', 'urli'],
  centrepiece: ['centrepiece', 'centerpiece'],
  buffet_station: ['buffet station'],
  chafing_dish: ['chafing dish'],
  dinnerware: ['dinnerware', 'crockery', 'cutlery'],
  glassware: ['tumbler', 'glassware'],
  dispenser: ['dispenser'],
  dessert_stand: ['cake stand', 'dessert stand'],
  chocolate_fountain: ['chocolate fountain'],
  popcorn_machine: ['popcorn machine'],
  candy_floss_machine: ['candy floss machine', 'cotton candy machine'],
  inflatable: ['bouncy castle', 'inflatable'],
};
const KIND_PHRASES = Object.entries(KIND_SYNONYMS)
  .flatMap(([kind, phrases]) => phrases.map((phrase) => ({ kind, phrase })))
  .sort((a, b) => b.phrase.length - a.phrase.length);

/** Kind matched closest to the END of a text (the head noun: "Tripod Projector Screen"). */
function lastKind(text) {
  const t = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
  let best = null;
  for (const { kind, phrase } of KIND_PHRASES) {
    const re = new RegExp(` ${phrase}s? `, 'g');
    for (const m of t.matchAll(re)) {
      const end = m.index + m[0].length;
      if (!best || end > best.end) best = { kind, end };
    }
  }
  return best?.kind ?? null;
}

/**
 * The product kind of a catalogue item, or null when the catalogue text does not say.
 * Uses the name's head (before "with", "for", a comma or brackets), then the whole name,
 * then the description's opening sentence.
 */
export function productKind(doc) {
  const name = String(doc.name ?? '');
  const head = name.split(/\s+(?:with|for|on|incl\.?|including)\s+|[,(]/i)[0];
  return (
    lastKind(head) ??
    lastKind(name) ??
    // The description's subject: its opening clause, before "with", "that", "for"…
    lastKind(
      String(doc.description ?? '').split(
        /[.!?\n,;:]|\s(?:with|that|which|for|used|on|over|into|to|in|at|from)\s/i,
      )[0],
    ) ??
    null
  );
}

/**
 * Similarity of a candidate to the original: score, the facts that matched (for the card),
 * the functional evidence, the kinds and whether the candidate qualifies at all.
 */
export function similarity(original, candidate) {
  const a = specMap(original);
  const b = specMap(candidate);
  const rawValue = (doc, key) =>
    String(doc.specifications?.find((x) => norm(x.key) === key)?.value ?? '').slice(0, 120);
  const rawKey = (doc, key) => doc.specifications?.find((x) => norm(x.key) === key)?.key ?? key;
  const matched = [];
  let specEvidence = 0;
  let sharedKeys = 0; // distinctive keys present on both
  let sharedValues = 0; // ... of which the values match or overlap
  let mountBonus = 0;
  for (const [key, value] of a) {
    if (!b.has(key)) continue;
    const other = b.get(key);
    const same = Boolean(value) && value === other;
    if (MOUNT_KEY.test(key)) {
      // Compatibility attribute, not function: never evidence of doing the same job.
      if (same) mountBonus = 1;
      matched.push({ key: rawKey(candidate, key), value: rawValue(candidate, key), same });
      continue;
    }
    if (GENERIC_KEY.test(key)) continue;
    sharedKeys += 1;
    const words = functionWords(value);
    const overlap = same || [...functionWords(other)].some((w) => words.has(w));
    if (overlap) sharedValues += 1;
    specEvidence += same ? 2 : overlap ? 2 : 1;
    matched.push({ key: rawKey(candidate, key), value: rawValue(candidate, key), same });
  }
  const nameA = functionWords(`${original.name} ${original.description ?? ''}`);
  const nameB = functionWords(`${candidate.name} ${candidate.description ?? ''}`);
  for (const brandWord of functionWords(`${original.brand} ${original.model}`)) {
    nameA.delete(brandWord);
  }
  let shared = 0;
  for (const w of nameB) if (nameA.has(w)) shared += 1;
  const wordEvidence = Math.min(shared, 2);
  const functional = specEvidence + wordEvidence;
  const sameCategory =
    String(original.category?._id ?? original.category) ===
    String(candidate.category?._id ?? candidate.category);
  const sameBrand = Boolean(norm(original.brand)) && norm(original.brand) === norm(candidate.brand);
  const kind = productKind(original);
  const candidateKind = productKind(candidate);
  const sameKind = Boolean(kind) && kind === candidateKind;

  let eligible;
  if (kind && candidateKind) {
    // Known kinds: they must match; a different category then needs a matching value.
    eligible = sameKind && (sameCategory || sharedValues >= 1);
  } else {
    // Kind unknown on either side: same category AND two shared distinctive specifications,
    // at least one with a matching value.
    eligible = sameCategory && sharedKeys >= 2 && sharedValues >= 1;
  }
  const score =
    functional + (sameKind ? 3 : 0) + mountBonus + (sameCategory ? 1 : 0) + (sameBrand ? 1 : 0);
  // Functional facts first; the mount line last.
  matched.sort((x, y) => Number(MOUNT_KEY.test(norm(x.key))) - Number(MOUNT_KEY.test(norm(y.key))));
  return {
    score,
    functional,
    eligible,
    kind,
    candidateKind,
    matched: matched.slice(0, 4),
    sameCategory,
    sameBrand,
  };
}

/**
 * Compatibility of a candidate with the rest of the customer's selection, from catalogue
 * facts only. `others` are the other selected equipment documents.
 */
export function compatibility(original, candidate, others = []) {
  const mountOf = (doc) => {
    for (const s of doc.specifications ?? []) {
      if (MOUNT_KEY.test(norm(s.key))) return { key: s.key, value: norm(s.value), raw: s.value };
    }
    return null;
  };
  const from = mountOf(original);
  const to = mountOf(candidate);
  if (!from) {
    return {
      status: 'unknown',
      note: 'The catalogue lists no mount or connector for the requested item, so compatibility with your other equipment cannot be verified.',
    };
  }
  if (!to) {
    return {
      status: 'unknown',
      note: `The catalogue does not list a ${from.key.toLowerCase()} for this item, so compatibility cannot be verified.`,
    };
  }
  if (to.value === from.value) {
    return {
      status: 'confirmed',
      note: `Same ${from.key.toLowerCase()} (${to.raw}) as the requested item, according to the catalogue.`,
    };
  }
  // A different mount matters when another selected item shares the ORIGINAL mount.
  const dependent = others.find((o) => mountOf(o)?.value === from.value);
  if (dependent) {
    return {
      status: 'conflict',
      note: `${to.raw} differs from the ${from.raw} of ${String(dependent.name).slice(0, 80)} in your selection — they may not work together.`,
    };
  }
  return {
    status: 'different',
    note: `Uses ${to.raw} instead of ${from.raw}. Check that your other gear supports it.`,
  };
}

/** Ranks candidate documents; drops those without functional evidence. */
export function rankSubstitutes(original, candidates, { maxDailyRate = null } = {}) {
  return candidates
    .filter((c) => String(c._id) !== String(original._id))
    .filter((c) => !maxDailyRate || c.pricing.dailyRate <= maxDailyRate)
    .map((c) => ({ doc: c, ...similarity(original, c) }))
    .filter((r) => r.eligible)
    .sort(
      (x, y) =>
        y.score - x.score ||
        Math.abs(x.doc.pricing.dailyRate - original.pricing.dailyRate) -
          Math.abs(y.doc.pricing.dailyRate - original.pricing.dailyRate),
    );
}
