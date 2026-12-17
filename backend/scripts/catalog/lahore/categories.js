/**
 * The 12 RentFlow catalogue categories. `code` prefixes every inventory asset
 * code in the category (e.g. PHO-A7III-001). Slugs are the stable match keys
 * used by the importer (never renamed once live).
 */
export const CATEGORIES = [
  {
    slug: 'audio-sound',
    code: 'AUD',
    name: 'Audio & Sound',
    description:
      'Powered PA speakers, wired and wireless microphones, wireless camera and interview kits, analogue and digital mixers and DJ controllers for speeches, nikahs, mehndi music, DJ nights and live sets.',
  },
  {
    slug: 'lighting',
    code: 'LGT',
    name: 'Lighting',
    description:
      'LED PAR washes, beam moving heads, a profile spotlight, LED wall wash bars, fairy lights, follow spots and a DMX controller for stages, dance floors and venue decor.',
  },
  {
    slug: 'visual-display',
    code: 'VIS',
    name: 'Visual & Display',
    description:
      'Full HD and short-throw projectors, tripod projection screens and modular indoor LED video wall, priced per square metre.',
  },
  {
    slug: 'photography-videography',
    code: 'PHO',
    name: 'Photography & Videography',
    description:
      'Mirrorless, DSLR and cinema cameras, Sony, Canon and Sigma lenses, photo and video tripods, gimbals, flashes, softbox and ring lights, and on-camera microphones.',
  },
  {
    slug: 'furniture-seating',
    code: 'FUR',
    name: 'Furniture & Seating',
    description:
      'Chiavari, banquet and folding chairs, round banquet tables, lounge and stage sofas, bar stools and a lectern, priced per piece.',
  },
  {
    slug: 'tents-structures',
    code: 'TNT',
    name: 'Tents & Structures',
    description:
      'Frame marquees, pagoda tents, pop-up canopies, traditional printed shamianas and market umbrellas. Structure hire only; erection is arranged separately.',
  },
  {
    slug: 'staging-rigging',
    code: 'STG',
    name: 'Staging & Rigging',
    description:
      'Aluminium box truss, portable and LED dance floor panels, steel crowd-control barriers and queue stanchions.',
  },
  {
    slug: 'decor-styling',
    code: 'DEC',
    name: 'Decor & Styling',
    description:
      'Floral arches, draped stage backdrops, flower walls, brass lanterns and urlis, table centrepieces, vases, welcome easels, a neon sign, table linen and red carpet.',
  },
  {
    slug: 'catering-dining',
    code: 'CAT',
    name: 'Catering & Dining',
    description:
      'Chafing dishes, skirted buffet stations, dinnerware and glassware sets, beverage dispensers, chocolate fountains and cake stands. Equipment only; no food or service staff.',
  },
  {
    slug: 'power-electrical',
    code: 'PWR',
    name: 'Power & Electrical',
    description:
      'Petrol and silent diesel generators, a portable power station, UPS units, extension reels and power distribution units. Fuel and electricians are not included.',
  },
  {
    slug: 'cooling-heating',
    code: 'CLM',
    name: 'Cooling & Heating',
    description:
      'Portable air conditioners, evaporative air coolers, pedestal and misting fans, gas patio heaters and oil-filled radiators for indoor halls and outdoor lawns.',
  },
  {
    slug: 'entertainment-effects',
    code: 'ENT',
    name: 'Entertainment & Special Effects',
    description:
      'A selfie photo booth kiosk, popcorn and candy-floss machines and an inflatable bouncy castle for birthdays and family events. Consumables and supervision are not included.',
  },
];
