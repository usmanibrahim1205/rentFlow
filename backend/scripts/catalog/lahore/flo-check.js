/**
 * Read-only check of Flo's catalogue tools against the imported catalogue:
 * runs the same tool functions the assistant calls (searchEquipment,
 * searchPackages, listCategories) and the event-requirements extractor for the
 * six brief scenarios, in English and Roman Urdu. Writes nothing.
 *
 *   node --env-file-if-exists=.env scripts/catalog/lahore/flo-check.js
 */
import { connectDatabase, disconnectDatabase } from '../../../src/config/database.js';
import { loadEnv } from '../../../src/config/env.js';
import { extractEventRequirements } from '../../../src/modules/ai/eventPlanner/requirements.js';
import { createToolContext, executeTool } from '../../../src/modules/ai/tools.js';

const env = loadEnv();
await connectDatabase(env.MONGODB_URI);
const storage = { urlFor: (key) => `/uploads/equipment/${key}` };
const ctx = createToolContext({ user: null, services: {}, storage, holdMinutes: 15 });

const SCENARIOS = [
  { event: 'seminar', en: 'University seminar for 80 students in an auditorium, need a projector, screen, microphones and a lectern', ur: 'university mein seminar hai 80 students, projector aur mic chahiye', searches: ['projector', 'lectern', 'wireless microphone'] },
  { event: 'birthday', en: 'Birthday party at home for 30 guests, need speakers, lights and a bouncy castle', ur: 'ghar pe birthday party hai 30 mehman, speaker aur lights chahiye', searches: ['bouncy castle', 'popcorn', 'speaker'] },
  { event: 'wedding', en: 'Wedding walima in a banquet hall for 300 guests, need chairs, stage sofa and sound', ur: 'shadi ka walima hall mein 300 log, kursiyan stage sofa aur sound system chahiye', searches: ['chiavari chair', 'stage sofa', 'chafing dish'] },
  { event: 'conference', en: 'Corporate conference with an LED wall, wireless mics and a generator for backup', ur: 'company ki conference hai, LED wall aur generator chahiye', searches: ['led video wall', 'generator', 'ups'] },
  { event: 'photography session', en: 'Photography shoot for a product launch, need a mirrorless camera, 85mm lens and flashes', ur: 'product shoot ke liye camera, lens aur flash chahiye', searches: ['sony mirrorless camera', '85mm', 'flash'] },
  { event: 'outdoor gathering', en: 'Outdoor family gathering in a lawn, need shade, misting fans and chairs', ur: 'lawn mein family gathering hai, tent, pankhe aur kursiyan chahiye', searches: ['canopy', 'misting fan', 'folding chair'] },
];

const brief = (r) => (r.ok ? (r.data.results ?? r.data.packages ?? r.data.categories ?? []).map((x) => x.name ?? x.slug) : [`ERROR ${r.error.code}`]);

const cats = await executeTool({ name: 'listCategories', args: {} }, ctx);
console.log('listCategories:', brief(cats).length, 'categories');

for (const s of SCENARIOS) {
  console.log(`\n## ${s.event}`);
  for (const [lang, text] of [['EN', s.en], ['Roman Urdu', s.ur]]) {
    const req = extractEventRequirements([text]);
    console.log(`  requirements (${lang}): type=${req.eventType} guests=${req.guestCount} venue=${req.venue} needs=${req.needs.map((n) => n.need).join(',') || '-'}`);
  }
  for (const q of s.searches) console.log(`  searchEquipment "${q}":`, brief(await executeTool({ name: 'searchEquipment', args: { query: q, limit: 3 } }, ctx)).join(' | '));
  console.log(`  searchEquipment raw Roman Urdu:`, brief(await executeTool({ name: 'searchEquipment', args: { query: s.ur.slice(0, 120), limit: 3 } }, ctx)).join(' | ') || '(none)');
  console.log(`  searchPackages "${s.event}":`, brief(await executeTool({ name: 'searchPackages', args: { query: s.event } }, ctx)).join(' | ') || '(none)');
}
await disconnectDatabase();
