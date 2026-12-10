import { Aperture } from 'lucide-react';
import { IVORY_GRAIN } from './assets.js';

/**
 * Stand-in for a missing or failed photograph: warm linen with the ivory grain
 * and a quiet line icon, so a listing without a photo still sits comfortably
 * among photographed ones. `label` is visible text (e.g. "Photo coming soon");
 * `icon` lets a category tile show its own glyph; `tone="dark"` for forest bands.
 */
export default function ImageFallback({
  icon: Icon = Aperture,
  label = 'Photo coming soon',
  tone = 'light',
  className = '',
}) {
  const dark = tone === 'dark';
  return (
    <div
      className={`sf-grain flex size-full flex-col items-center justify-center gap-2.5 ${
        dark ? 'bg-forest text-ivory/70' : 'bg-sf-well text-sf-fallback-ink'
      } ${className}`}
      style={dark ? undefined : { '--sf-grain': `url(${IVORY_GRAIN})` }}
    >
      <Icon aria-hidden="true" strokeWidth={1.1} className="size-9" />
      {label && <span className="text-xs font-medium tracking-wide">{label}</span>}
    </div>
  );
}
