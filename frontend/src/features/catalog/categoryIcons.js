import { Aperture, AudioLines, Box, Camera, Drone, Lightbulb, Mic, Video } from 'lucide-react';

/**
 * Icons for catalogue categories, matched on the category's slug or name
 * (vendors name categories freely, so unknown ones get a neutral box).
 */
const RULES = [
  [/audio|sound|mic/, AudioLines],
  [/cinema|video|camcorder/, Video],
  [/drone|aerial/, Drone],
  [/lens|optic/, Aperture],
  [/light/, Lightbulb],
  [/camera|photo/, Camera],
  [/voice|podcast/, Mic],
];

export function categoryIcon(category) {
  const key = `${category?.slug ?? ''} ${category?.name ?? ''}`.toLowerCase();
  return RULES.find(([pattern]) => pattern.test(key))?.[1] ?? Box;
}
