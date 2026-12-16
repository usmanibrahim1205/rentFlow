import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { ASSISTANT_MASCOT, BUSINESS_MASCOT, mascotSrc } from './assistantMascot.js';

/**
 * Ask RentFlow's identity mark (Flo), used everywhere the assistant appears: the
 * mini chat launcher and header, assistant messages, the full page header,
 * welcome and empty states, the thinking indicator and event plans. `state`
 * picks Flo's pose (see assistantMascot.js); it is always derived from real
 * application state by the caller. The spark icon is the automatic fallback if
 * an image fails to load or no mascot is configured. A pose change fades in,
 * which reduced-motion users do not see (index.css).
 */

const SIZES = {
  xs: 'size-6 rounded-md [&_svg]:size-3',
  sm: 'size-7 rounded-md [&_svg]:size-3.5',
  md: 'size-8 rounded-lg [&_svg]:size-4',
  lg: 'size-12 rounded-lg [&_svg]:size-6',
  xl: 'size-20 rounded-xl [&_svg]:size-8',
};
const TONES = {
  forest: 'bg-forest text-sf-lime',
  inverse: 'bg-ivory/10 text-sf-lime',
  plain: 'bg-transparent text-sf-sage-pale',
};

export default function AssistantAvatar({
  size = 'md',
  tone = 'forest',
  state = 'idle',
  className = '',
  variant = 'customer',
  mascot = variant === 'business' ? BUSINESS_MASCOT : ASSISTANT_MASCOT,
}) {
  const src = mascotSrc(mascot, state);
  // Remember which image failed, so a later pose with another file still loads.
  const [failedSrc, setFailedSrc] = useState(null);
  const useImage = Boolean(src) && failedSrc !== src;
  return (
    <span
      aria-hidden="true"
      data-assistant-avatar={useImage ? 'mascot' : 'icon'}
      data-state={state}
      data-variant={variant}
      className={`rf-assistant-avatar relative inline-flex shrink-0 items-center justify-center overflow-hidden ${SIZES[size] ?? SIZES.md} ${useImage ? 'bg-sf-lime-wash' : (TONES[tone] ?? TONES.forest)} ${className}`}
    >
      {useImage ? (
        <img
          key={src}
          src={src}
          alt=""
          draggable="false"
          className="size-full object-contain"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <Sparkles strokeWidth={1.75} />
      )}
    </span>
  );
}
