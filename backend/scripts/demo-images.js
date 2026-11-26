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
};

export async function productImage(shape, tone) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
    <rect width="1200" height="900" fill="${tone}"/>
    <rect y="760" width="1200" height="140" fill="#000" opacity="0.06"/>${SHAPES[shape]}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}
