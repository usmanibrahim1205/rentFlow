import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as lucide from 'lucide-react';
import sharp from 'sharp';

const icons = JSON.parse(readFileSync(new URL('./illustrations.json', import.meta.url)));
const catalogue = JSON.parse(readFileSync(new URL('./catalogue.json', import.meta.url)));
const folder = new URL('./illustrations/', import.meta.url);
mkdirSync(folder, { recursive: true });

const palette = {
  green: { stroke: '#276749', circle: '#E8EFE3' },
  forest: { stroke: '#153D2B', circle: '#E8EFE3' },
  red: { stroke: '#B42318', circle: '#FBE9E7' },
  amber: { stroke: '#854E0A', circle: '#FAEFDD' },
};
if (Object.keys(catalogue).length !== Object.keys(icons).length) {
  throw new Error('Illustrations must cover the full email catalogue');
}

await Promise.all(
  Object.keys(catalogue).map(async (key) => {
    const [name, tone] = icons[key];
    const { stroke, circle } = palette[tone];
    const Icon = lucide[name];
    if (!Icon) throw new Error(`Unknown Lucide illustration ${name}`);
    const artwork = renderToStaticMarkup(
      createElement(Icon, { size: 36, color: stroke, strokeWidth: 1.8 }),
    );
    const canvas = `<svg xmlns="http://www.w3.org/2000/svg" width="304" height="304" viewBox="0 0 76 76">
    <circle cx="38" cy="38" r="38" fill="${circle}"/>
    <g transform="translate(20 20)">${artwork}</g></svg>`;
    await sharp(Buffer.from(canvas))
      .png({ palette: true, colours: 128, dither: 0 })
      .toFile(fileURLToPath(new URL(`rf-email-${key.replaceAll(/[._]/g, '-')}.png`, folder)));
  }),
);
console.log(`Generated ${Object.keys(icons).length} Lucide PNGs at 4× resolution`);
