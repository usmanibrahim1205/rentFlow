/**
 * Generated product DRAWINGS for local demo data and design-review screenshots
 * (not photographs and not real inventory). Shared by seed-demo.js and
 * e2e-screens/storefront.spec.js.
 */
import sharp from 'sharp';

export const SHAPES = {
  camera: `<rect x="250" y="250" width="700" height="420" rx="36" fill="#1d1d1d"/>
    <rect x="330" y="200" width="200" height="80" rx="14" fill="#2b2b2b"/>
    <circle cx="640" cy="460" r="170" fill="#2f2f2f"/><circle cx="640" cy="460" r="120" fill="#111"/>
    <circle cx="640" cy="460" r="60" fill="#30343a"/><circle cx="600" cy="420" r="18" fill="#5b6470"/>`,
  lens: `<rect x="330" y="300" width="540" height="300" rx="40" fill="#1d1d1d"/>
    <rect x="300" y="330" width="40" height="240" fill="#2c2c2c"/>
    <rect x="450" y="300" width="40" height="300" fill="#c8f34b"/>
    <ellipse cx="870" cy="450" rx="60" ry="150" fill="#2f2f2f"/><ellipse cx="870" cy="450" rx="38" ry="110" fill="#30343a"/>`,
  light: `<rect x="380" y="200" width="440" height="360" rx="20" fill="#1d1d1d"/>
    <rect x="410" y="230" width="380" height="300" rx="10" fill="#f4f1e6"/>
    <rect x="585" y="560" width="30" height="220" fill="#2b2b2b"/>
    <path d="M480 800 L600 760 L720 800" stroke="#2b2b2b" stroke-width="22" fill="none"/>`,
  audio: `<rect x="560" y="180" width="80" height="420" rx="40" fill="#1d1d1d"/>
    <rect x="575" y="200" width="50" height="160" rx="25" fill="#3a3a3a"/>
    <rect x="420" y="560" width="360" height="200" rx="24" fill="#262626"/>
    <circle cx="520" cy="660" r="34" fill="#c8f34b"/><rect x="600" y="630" width="130" height="18" fill="#555"/>`,
  drone: `<rect x="500" y="400" width="200" height="110" rx="24" fill="#1d1d1d"/>
    <path d="M520 420 L330 300 M680 420 L870 300 M520 490 L330 610 M680 490 L870 610" stroke="#2b2b2b" stroke-width="22"/>
    <ellipse cx="330" cy="300" rx="110" ry="18" fill="#3a3a3a"/><ellipse cx="870" cy="300" rx="110" ry="18" fill="#3a3a3a"/>
    <ellipse cx="330" cy="610" rx="110" ry="18" fill="#3a3a3a"/><ellipse cx="870" cy="610" rx="110" ry="18" fill="#3a3a3a"/>`,
  // Phase 10D accessories.
  card: `<rect x="450" y="230" width="300" height="400" rx="18" fill="#1d1d1d"/>
    <path d="M450 300 L520 230 L450 230 Z" fill="${'#e9e6df'}"/>
    <rect x="480" y="300" width="240" height="120" rx="8" fill="#c8f34b"/>
    <rect x="490" y="560" width="22" height="50" fill="#d9b44a"/><rect x="525" y="560" width="22" height="50" fill="#d9b44a"/>
    <rect x="560" y="560" width="22" height="50" fill="#d9b44a"/><rect x="595" y="560" width="22" height="50" fill="#d9b44a"/>`,
  battery: `<rect x="400" y="300" width="400" height="260" rx="22" fill="#1d1d1d"/>
    <rect x="430" y="330" width="200" height="60" rx="8" fill="#3a3a3a"/>
    <rect x="700" y="520" width="60" height="30" fill="#5b6470"/><circle cx="470" cy="500" r="18" fill="#c8f34b"/>`,
  tripod: `<rect x="520" y="200" width="160" height="90" rx="14" fill="#1d1d1d"/>
    <rect x="680" y="230" width="190" height="22" rx="11" fill="#2b2b2b"/>
    <path d="M600 290 L420 780 M600 290 L600 790 M600 290 L780 780" stroke="#2b2b2b" stroke-width="26" stroke-linecap="round"/>`,
};

/**
 * A 1200 × 900 JPEG drawing. `label` (default on) prints "ILLUSTRATION" on the
 * picture so demo pictures are never mistaken for photographs of real units.
 */
export async function productImage(shape, tone, { label = true } = {}) {
  const caption = label
    ? `<rect x="24" y="24" width="270" height="56" rx="10" fill="#000" opacity="0.55"/>
       <text x="159" y="61" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
         font-size="26" font-weight="700" letter-spacing="3" fill="#fff">ILLUSTRATION</text>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
    <rect width="1200" height="900" fill="${tone}"/>
    <rect y="760" width="1200" height="140" fill="#000" opacity="0.06"/>${SHAPES[shape]}${caption}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}
