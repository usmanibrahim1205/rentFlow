import { ArrowLeft, CalendarDays, Layers, Pause, Play, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import reception from '../../assets/storefront/auth-reception.webp';
import studio from '../../assets/storefront/auth-studio.webp';
import lounge from '../../assets/storefront/auth-lounge.webp';
import Wordmark from '../../components/storefront/Wordmark.jsx';
import Link from '../../components/ui/Link.jsx';
import { useMediaQuery } from '../../lib/useMediaQuery.js';

const slides = [
  { image: reception, label: 'Candlelit garden reception' },
  { image: studio, label: 'Film studio camera rig' },
  { image: lounge, label: 'Garden evening lounge' },
];

const benefits = [
  { icon: Layers, label: 'A wide range of equipment' },
  { icon: CalendarDays, label: 'Curated event packages' },
  { icon: Zap, label: 'Reserve equipment online' },
];

export default function AuthSlideshow() {
  const [slide, setSlide] = useState(0);
  const [playback, setPlayback] = useState(null);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const playing = playback ?? !reducedMotion;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setSlide((current) => (current + 1) % slides.length);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [playing]);

  return (
    <aside
      aria-label="Renting with RentFlow"
      data-surface="inverse"
      className="relative isolate flex min-h-57 flex-col justify-between gap-5 overflow-hidden bg-sf-hero px-5 py-4 text-ivory [padding-top:max(1rem,env(safe-area-inset-top))] sm:min-h-64 sm:px-7 lg:min-h-dvh lg:gap-10 lg:p-9"
    >
      <div aria-hidden="true" className="absolute inset-0 -z-20">
        {slides.map(({ image, label }, index) => (
          <img
            key={image}
            src={image}
            alt=""
            decoding="async"
            fetchPriority={index === 0 ? 'high' : undefined}
            data-scene={label}
            className={`absolute inset-0 size-full object-cover object-[67%_50%] motion-safe:transition-opacity motion-safe:duration-700 motion-safe:ease-in-out ${slide === index ? 'opacity-100' : 'opacity-0'}`}
          />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-[linear-gradient(90deg,rgba(6,24,15,.91),rgba(6,24,15,.54)_58%,rgba(6,24,15,.22)),linear-gradient(0deg,rgba(6,24,15,.82),transparent_48%)]"
      />
      <div className="flex items-center gap-3.5">
        <Link
          to="/"
          aria-label="Back to storefront"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-ivory/40 bg-black/20 text-ivory hover:bg-ivory/15"
        >
          <ArrowLeft aria-hidden="true" className="size-5" />
        </Link>
        <Wordmark tone="dark" className="text-[1.4rem] leading-none lg:text-[1.75rem]" />
      </div>

      <div className="max-w-[23rem]">
        <p className="font-manrope text-[clamp(1.75rem,3.5vw,3.125rem)] leading-[1.03] font-extrabold tracking-[-0.045em]">
          Rent event equipment <span className="text-sf-sage-on-dark">with ease.</span>
        </p>
        <p className="mt-2.5 max-w-60 text-sm leading-snug text-ivory lg:mt-4 lg:text-base">
          From individual equipment to complete event setups, rent everything in one place.
        </p>
        <ul className="mt-8 hidden space-y-3.5 text-sm font-medium lg:block">
          {benefits.map(({ icon: Icon, label }) => (
            <li key={label} className="flex items-center gap-3">
              <Icon aria-hidden="true" className="size-5 shrink-0 text-sf-sage-on-dark" />
              {label}
            </li>
          ))}
        </ul>
      </div>

      <div role="group" aria-label="Slideshow controls" className="flex items-center gap-1">
        {slides.map(({ label }, index) => (
          <button
            key={label}
            type="button"
            aria-label={`Show ${label.toLowerCase()}`}
            aria-pressed={index === slide}
            onClick={() => {
              setSlide(index);
              setPlayback(false);
            }}
            className="inline-flex size-8 items-center justify-center rounded-full hover:bg-ivory/15"
          >
            <span
              className={`size-2.5 rounded-full ${index === slide ? 'bg-sf-sage-on-dark' : 'bg-ivory/50'}`}
            />
          </button>
        ))}
        <button
          type="button"
          aria-label={playing ? 'Pause slideshow' : 'Play slideshow'}
          onClick={() => setPlayback(!playing)}
          className="ml-1 inline-flex size-8 items-center justify-center rounded-full border border-ivory/40 text-ivory hover:bg-ivory/15"
        >
          {playing ? (
            <Pause aria-hidden="true" className="size-3.5" />
          ) : (
            <Play aria-hidden="true" className="size-3.5" />
          )}
        </button>
      </div>
    </aside>
  );
}
