/**
 * The 16 event packages. Components are [equipmentSlug, quantity]; every
 * quantity is within that listing's stock (validated by import-catalogue.js).
 * RentFlow prices a package as the sum of its components, so no package
 * discount is claimed anywhere.
 */
const EXCLUDED =
  'Not included: delivery and collection, installation, operators or technicians, fuel, food and drink, and on-site styling. RentFlow is an equipment hire platform; arrange these services separately.';
const PRICE =
  'The package price is the sum of the day rates of the items listed, and each item keeps its own refundable security deposit. There is no package discount.';
const DEMO =
  'Demonstration package: RentFlow is a university project and no paid hire takes place.';

const text = (intro, fit) => [intro, fit, EXCLUDED, PRICE, DEMO].join('\n\n');

export const PACKAGES = [
  {
    slug: 'wedding-essentials',
    name: 'Wedding Essentials',
    description: text(
      'The core hire for a modest baraat or walima in a hall or lawn: seating for twenty guests at four dressed tables, a draped stage with a sofa for the couple, a red carpet entrance, a small PA for the nikah khawan and speeches, fairy lights, and buffet chafing dishes.',
      'Sized for about 20 seated guests at the head tables; add chairs and tables from the catalogue for larger guest lists.'),
    components: [
      ['banquet-chair-with-satin-cover', 20], ['round-banquet-table-150cm', 4], ['round-white-tablecloth-305cm', 4],
      ['floral-table-centrepiece', 4], ['draped-wedding-stage-backdrop-6x3m', 1], ['carved-gold-stage-sofa', 1],
      ['red-carpet-runner-10m', 1], ['behringer-eurolive-b212d-powered-speaker', 2], ['behringer-xenyx-x1204usb-mixer', 1],
      ['shure-pg-wireless-handheld-microphone', 1], ['warm-white-fairy-light-string-20m', 10],
      ['stainless-chafing-dish-9l', 6], ['round-roll-top-chafing-dish-6l', 4], ['skirted-buffet-station-2-4m', 1],
    ],
  },
  {
    slug: 'premium-wedding-setup',
    name: 'Premium Wedding Setup',
    description: text(
      'A fuller wedding production: Chiavari seating at six styled tables, a draped stage with sofa, floral arch, rose flower wall with a neon sign, red carpet with brass stanchions, an LED video wall for the couple’s slideshow and live feed, colour uplighting, a mixer-based PA with two wireless microphones, buffet stations, and a silent generator with distribution for backup power.',
      'Sized for about 20 head-table guests; the generator and distribution unit need a qualified electrician to connect them.'),
    components: [
      ['gold-chiavari-chair-with-cushion', 20], ['round-banquet-table-150cm', 6], ['round-white-tablecloth-305cm', 6],
      ['floral-table-centrepiece', 6], ['draped-wedding-stage-backdrop-6x3m', 1],
      ['carved-gold-stage-sofa', 1], ['floral-wedding-arch', 1], ['artificial-rose-flower-wall-2-4m', 1],
      ['led-neon-sign-better-together', 1], ['red-carpet-runner-10m', 2],
      ['brass-stanchion-with-red-velvet-rope', 4], ['indoor-led-video-wall-per-square-metre', 6],
      ['rgb-led-par-can', 12], ['behringer-eurolive-b212d-powered-speaker', 4],
      ['yamaha-mg16xu-mixer', 1], ['shure-pg-wireless-handheld-microphone', 2], ['round-roll-top-chafing-dish-6l', 8],
      ['skirted-buffet-station-2-4m', 2], ['silent-diesel-generator-20kva', 1], ['portable-power-distribution-unit-32a', 1],
    ],
  },
  {
    slug: 'mehndi-night',
    name: 'Mehndi Night',
    description: text(
      'A colourful mehndi or dholki setup under two printed shamianas: lounge sofas and banquet chairs, brass lanterns, fairy lights and flower-filled urlis, a floral arch for photos, a dance floor with colour lights, and a DJ controller with a PA for the music. Pedestal fans and extension reels keep the evening comfortable.',
      'Suits about 20 seated guests plus a dance floor of roughly 23 m²; ground and lawn conditions must suit the shamiana poles.'),
    components: [
      ['traditional-printed-shamiana-6x6m', 2], ['white-lounge-sofa-three-seater', 2], ['banquet-chair-with-satin-cover', 20],
      ['brass-moroccan-lantern', 10], ['warm-white-fairy-light-string-20m', 15], ['large-brass-urli-bowl', 2],
      ['floral-wedding-arch', 1], ['portable-dance-floor-panel-1-2m', 16], ['rgb-led-par-can', 8],
      ['behringer-eurolive-b212d-powered-speaker', 2], ['pioneer-ddj-400-dj-controller', 1],
      ['industrial-pedestal-fan-24in', 4], ['heavy-duty-extension-reel-25m', 4],
    ],
  },
  {
    slug: 'intimate-nikah-setup',
    name: 'Intimate Nikah Setup',
    description: text(
      'A calm, elegant setting for a small nikah at home, in a courtyard or a garden: Chiavari chairs at three dressed tables, a floral arch and a lounge sofa for the couple, a welcome easel, vases, a wireless microphone with a small speaker pair for the nikah khawan, and a silent power station in case of load-shedding.',
      'Sized for about 20 close family guests.'),
    components: [
      ['gold-chiavari-chair-with-cushion', 20], ['round-banquet-table-150cm', 3], ['round-white-tablecloth-305cm', 3],
      ['floral-table-centrepiece', 3], ['floral-wedding-arch', 1], ['white-lounge-sofa-three-seater', 1],
      ['wooden-welcome-sign-easel', 1], ['glass-cylinder-vase-set-of-3', 3],
      ['sennheiser-evolution-wireless-handheld-microphone', 1], ['behringer-eurolive-b212d-powered-speaker', 2],
      ['behringer-xenyx-x1204usb-mixer', 1], ['jackery-explorer-1000-power-station', 1], ['industrial-pedestal-fan-24in', 4],
    ],
  },
  {
    slug: 'birthday-essentials',
    name: 'Birthday Essentials',
    description: text(
      'Everything for a home or rooftop birthday: folding chairs and three dressed tables, a speaker pair with a DJ controller for the playlist, colour lights, cake and dessert stands, drinks dispensers, popcorn and candy floss machines, and a ring light for the photo corner.',
      'Sized for about 20 guests. Popcorn kernels, sugar and other consumables are not included.'),
    components: [
      ['white-folding-chair', 20], ['round-banquet-table-150cm', 3], ['round-white-tablecloth-305cm', 3],
      ['behringer-eurolive-b212d-powered-speaker', 2], ['pioneer-ddj-flx4-dj-controller', 1], ['rgb-led-par-can', 4],
      ['three-tier-cake-and-dessert-stand', 2], ['glass-beverage-dispenser-8l', 2], ['popcorn-machine-on-cart', 1],
      ['candy-floss-machine', 1], ['led-ring-light-with-stand', 1],
    ],
  },
  {
    slug: 'premium-birthday-celebration',
    name: 'Premium Birthday Celebration',
    description: text(
      'A bigger birthday with an LED dance floor and DMX colour lighting, Chiavari seating at styled tables, a bouncy castle for the children, a selfie photo booth, a chocolate fountain, dessert stands, popcorn and candy floss, and a DJ controller with a PA.',
      'Sized for about 20 seated guests plus children’s play. The bouncy castle must be supervised by an adult at all times. Consumables are not included.'),
    components: [
      ['gold-chiavari-chair-with-cushion', 20], ['round-banquet-table-150cm', 4], ['round-white-tablecloth-305cm', 4],
      ['floral-table-centrepiece', 4], ['led-dance-floor-panel-1x1m', 9], ['rgb-led-par-can', 8],
      ['stairville-dmx-master-i-controller', 1], ['behringer-eurolive-b212d-powered-speaker', 2],
      ['pioneer-ddj-flx4-dj-controller', 1], ['inflatable-bouncy-castle-4x4m', 1], ['digital-selfie-photo-booth-kiosk', 1],
      ['three-tier-chocolate-fountain', 1], ['three-tier-cake-and-dessert-stand', 3], ['popcorn-machine-on-cart', 1],
      ['candy-floss-machine', 1],
    ],
  },
  {
    slug: 'dj-and-dance-party',
    name: 'DJ & Dance Party',
    description: text(
      'A club-style party rig: a four-channel DJ controller into a mixer and four powered speakers, beam moving heads and LED wash lighting on a truss goalpost, a 3 × 3 m LED dance floor, a microphone for the MC, and bar stools.',
      'The beam lights look best with haze, which RentFlow does not hire. A DJ and a lighting operator are not included.'),
    components: [
      ['pioneer-ddj-rx-dj-controller', 1], ['behringer-xenyx-x1204usb-mixer', 1], ['behringer-eurolive-b212d-powered-speaker', 4],
      ['shure-sm58-vocal-microphone', 1], ['beam-moving-head-light', 4], ['rgb-led-par-can', 8], ['rgb-led-wall-wash-bar', 4],
      ['stairville-dmx-master-i-controller', 1], ['aluminium-box-truss-3m', 4], ['led-dance-floor-panel-1x1m', 9],
      ['adjustable-bar-stool', 6],
    ],
  },
  {
    slug: 'outdoor-gathering',
    name: 'Outdoor Gathering',
    description: text(
      'For a lawn lunch, family get-together or community event: pop-up canopies and parasols for shade, folding chairs and dressed tables, misting fans for the heat, a small PA with a microphone, fairy lights for the evening, a buffet line and drinks dispensers, and a petrol generator with extension reels where there is no power.',
      'Sized for about 20 seated guests. The generator must stand at least 5 m from guests.'),
    components: [
      ['pop-up-canopy-3x3m', 3], ['market-umbrella-2-7m-with-base', 4], ['white-folding-chair', 20],
      ['round-banquet-table-150cm', 4], ['round-white-tablecloth-305cm', 4], ['outdoor-misting-fan-26in', 4],
      ['behringer-eurolive-b212d-powered-speaker', 2], ['behringer-xenyx-x1204usb-mixer', 1], ['shure-sm58-vocal-microphone', 1],
      ['warm-white-fairy-light-string-20m', 10], ['skirted-buffet-station-2-4m', 1], ['stainless-chafing-dish-9l', 4],
      ['glass-beverage-dispenser-8l', 3], ['open-frame-petrol-generator-2kva', 1], ['heavy-duty-extension-reel-25m', 3],
    ],
  },
  {
    slug: 'corporate-meeting',
    name: 'Corporate Meeting',
    description: text(
      'A presentation setup for a board meeting, client briefing or training session: a Full HD projector with a tripod screen, a lectern with a wireless microphone and a compact PA, banquet seating around two tables, a UPS to ride through load-shedding, and water service.',
      'Sized for about 12 attendees.'),
    components: [
      ['epson-eb-u04-projector', 1], ['tripod-projector-screen', 1], ['wooden-lectern-podium', 1],
      ['sennheiser-evolution-wireless-handheld-microphone', 1], ['behringer-xenyx-x1204usb-mixer', 1],
      ['behringer-eurolive-b212d-powered-speaker', 2], ['banquet-chair-with-satin-cover', 12],
      ['round-banquet-table-150cm', 2], ['round-white-tablecloth-305cm', 2], ['apc-tower-ups-1-5kva', 1],
      ['glass-tumbler-set-of-12', 1], ['glass-beverage-dispenser-8l', 1],
    ],
  },
  {
    slug: 'corporate-conference',
    name: 'Corporate Conference',
    description: text(
      'A conference stage: a 4 × 3 m LED video wall on truss, a lectern and lounge sofas for panels, a mixer with four wireless and two wired microphones into four speakers, profile spots and colour wash lighting, a red carpet entrance with stanchions, audience seating, portable air conditioning for the green room, and backup power with UPS protection.',
      'The chairs cover the front rows (20); add more from the catalogue. The LED wall, truss and generator need qualified technicians, who are not included.'),
    components: [
      ['indoor-led-video-wall-per-square-metre', 12], ['aluminium-box-truss-3m', 6], ['wooden-lectern-podium', 1],
      ['white-lounge-sofa-three-seater', 2], ['yamaha-mg16xu-mixer', 1], ['shure-pg-wireless-handheld-microphone', 4],
      ['shure-sm58-vocal-microphone', 2], ['behringer-eurolive-b212d-powered-speaker', 4],
      ['etc-source-four-ellipsoidal-spotlight', 2], ['rgb-led-par-can', 8], ['rgb-led-wall-wash-bar', 4],
      ['stairville-dmx-master-i-controller', 1], ['red-carpet-runner-10m', 1], ['brass-stanchion-with-red-velvet-rope', 6],
      ['banquet-chair-with-satin-cover', 20], ['black-and-decker-portable-air-conditioner', 2],
      ['apc-tower-ups-1-5kva', 2], ['silent-diesel-generator-20kva', 1], ['portable-power-distribution-unit-32a', 1],
    ],
  },
  {
    slug: 'university-seminar',
    name: 'University Seminar',
    description: text(
      'For a guest lecture, society seminar or thesis defence: projector and screen, a lectern, wired and wireless microphones with a compact PA, folding chairs, a UPS for the laptop and projector, and a camera on a video tripod to record the talk.',
      'Seats 20; add folding chairs from the catalogue for a larger hall.'),
    components: [
      ['epson-eb-u04-projector', 1], ['tripod-projector-screen', 1], ['wooden-lectern-podium', 1],
      ['shure-sm58-vocal-microphone', 1], ['shure-pg-wireless-handheld-microphone', 2],
      ['behringer-xenyx-x1204usb-mixer', 1], ['behringer-eurolive-b212d-powered-speaker', 2],
      ['white-folding-chair', 20], ['apc-tower-ups-1-5kva', 1], ['sony-a7-iii', 1],
      ['sigma-24-70mm-f2-8-dg-dn-art', 1], ['fluid-head-video-tripod', 1],
    ],
  },
  {
    slug: 'university-concert',
    name: 'University Concert',
    description: text(
      'An open-air or auditorium concert rig: an X32 digital console, eight powered speakers, vocal and wireless microphones, beam moving heads, LED PARs and wash bars on truss, two follow spots, crowd-control barriers at the front of stage, and a silent generator with distribution and cable reels.',
      'Needs a sound engineer, a lighting operator, follow-spot operators and an electrician, none of which are included. The beam lights look best with haze, which RentFlow does not hire.'),
    components: [
      ['behringer-x32-digital-mixer', 1], ['behringer-eurolive-b212d-powered-speaker', 8], ['shure-sm58-vocal-microphone', 4],
      ['shure-pg-wireless-handheld-microphone', 2], ['beam-moving-head-light', 6], ['rgb-led-par-can', 16],
      ['rgb-led-wall-wash-bar', 6], ['follow-spot-light', 2], ['stairville-dmx-master-i-controller', 1],
      ['aluminium-box-truss-3m', 8], ['steel-crowd-control-barrier-2-5m', 16], ['silent-diesel-generator-20kva', 1],
      ['portable-power-distribution-unit-32a', 1], ['heavy-duty-extension-reel-25m', 6],
    ],
  },
  {
    slug: 'content-creator-starter-kit',
    name: 'Content Creator Starter Kit',
    description: text(
      'A complete kit for reels, vlogs and YouTube: a Sony a7 IV with a 24-70 mm zoom, a gimbal for walking shots, wireless lavalier mics for interviews and an on-camera mic, a ring light and a softbox kit for talking-head videos, and a tripod.',
      'Memory cards and batteries come with the camera; editing software is not included.'),
    components: [
      ['sony-a7-iv', 1], ['sigma-24-70mm-f2-8-dg-dn-art', 1], ['dji-ronin-sc-gimbal', 1], ['rode-wireless-go-ii', 1],
      ['rode-videomic-go-ii', 1], ['led-ring-light-with-stand', 1], ['photosel-ls21e52-softbox-kit', 1],
      ['manfrotto-photo-tripod', 1],
    ],
  },
  {
    slug: 'professional-photography-kit',
    name: 'Professional Photography Kit',
    description: text(
      'A wedding and portrait photographer’s bag: a Sony a7 IV with the 24-70 mm GM II, 70-200 mm GM II and 85 mm GM lenses, two portable flashes for off-camera light, a softbox kit for indoor portraits and a tripod.',
      'Flash triggers for your camera system can be added on request.'),
    components: [
      ['sony-a7-iv', 1], ['sony-fe-24-70mm-f2-8-gm-ii', 1], ['sony-fe-70-200mm-f2-8-gm-oss-ii', 1],
      ['sony-fe-85mm-f1-4-gm', 1], ['godox-ad200pro-flash', 2], ['photosel-ls21e52-softbox-kit', 1],
      ['manfrotto-photo-tripod', 1],
    ],
  },
  {
    slug: 'cinematic-videography-kit',
    name: 'Cinematic Videography Kit',
    description: text(
      'For wedding films, music videos and commercials: a Sony FX3 cinema camera with the 24-70 mm GM II and 35 mm GM lenses, a DJI RS 2 gimbal, a fluid-head video tripod, a wireless interview kit and two-person wireless mics, a softbox kit for interviews, and a power station for charging on location.',
      'A crew is not included.'),
    components: [
      ['sony-fx3-cinema-camera', 1], ['sony-fe-24-70mm-f2-8-gm-ii', 1], ['sony-fe-35mm-f1-4-gm', 1],
      ['dji-rs-2-gimbal', 1], ['fluid-head-video-tripod', 1], ['sennheiser-ew-100-g3-wireless-reporter-kit', 1],
      ['rode-wireless-go-ii', 1], ['photosel-ls21e52-softbox-kit', 1], ['jackery-explorer-1000-power-station', 1],
    ],
  },
  {
    slug: 'exhibition-and-product-launch',
    name: 'Exhibition & Product Launch',
    description: text(
      'A launch or exhibition stand: a 3 × 3 m LED video wall on truss, wash and PAR lighting in brand colours, a lectern with wireless microphones and PA, a lounge area with sofas and bar stools, a red carpet with stanchions, welcome easels, a selfie photo booth for visitors, and a UPS for the show laptop.',
      'Exhibition-hall power rules apply; the LED wall and truss need qualified technicians, who are not included.'),
    components: [
      ['indoor-led-video-wall-per-square-metre', 9], ['aluminium-box-truss-3m', 4], ['rgb-led-wall-wash-bar', 4],
      ['rgb-led-par-can', 6], ['stairville-dmx-master-i-controller', 1], ['wooden-lectern-podium', 1],
      ['shure-pg-wireless-handheld-microphone', 2], ['behringer-xenyx-x1204usb-mixer', 1],
      ['behringer-eurolive-b212d-powered-speaker', 2], ['white-lounge-sofa-three-seater', 2], ['adjustable-bar-stool', 6],
      ['red-carpet-runner-10m', 1], ['brass-stanchion-with-red-velvet-rope', 6], ['wooden-welcome-sign-easel', 2],
      ['digital-selfie-photo-booth-kiosk', 1], ['apc-tower-ups-1-5kva', 1],
    ],
  },
];
