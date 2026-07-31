import type { copy } from './copy';

/**
 * The preset windows, in minutes. Labels live in copy, values here — and neither lives
 * in the component, so the fast-refresh boundary stays components-only.
 */
export const PRESETS: Array<{ key: keyof typeof copy.controls.presets; minutes: number }> = [
  { key: 'm15', minutes: 15 },
  { key: 'h1', minutes: 60 },
  { key: 'h6', minutes: 360 },
  { key: 'h24', minutes: 1440 },
  { key: 'd7', minutes: 10080 },
];
