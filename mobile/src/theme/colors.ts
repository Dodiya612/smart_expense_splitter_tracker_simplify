/**
 * Color tokens: light mode only (dark mode is a later phase).
 * Screens must NEVER import this file directly. Use `useTheme()` from `src/theme`.
 *
 * Contrast rule (checked against WCAG AA, 4.5:1 for small text):
 *  - `text`  variants are dark enough for small text on white AND on `background`.
 *  - `fill`  variants are for chart segments, icons, bars and badges.
 *  - `soft`  variants are tinted backgrounds for chips/badges. Pair with the `text` variant.
 */
export const lightColors = {
  background: '#F1EFEC', // warm off-white: every screen
  surface: '#FFFFFF', // reserved for inputs, search fields and selectable options
  surfaceMuted: '#E2E1DF', // opaque equivalent of actionSoft on background (skeletons, chips, quiet fills)

  border: '#E2DED8', // divider: separators and row borders
  borderStrong: '#9A958D', // input outlines and interactive edges (>= 3:1 on white)

  textPrimary: '#2E3239',
  textSecondary: '#5A5F68',
  textOnPrimary: '#FFFFFF',

  primary: '#3A3F47', // charcoal: primary buttons and outlines
  primaryPressed: '#2A2E34',

  actionSoft: 'rgba(58, 63, 71, 0.08)', // soft (secondary) action backgrounds
  actionSoftPressed: 'rgba(58, 63, 71, 0.14)',
  selected: '#E3DFD8', // selected navigation items and tabs

  // Financial status. Always pair color with a sign, label or icon (never color alone).
  positive: { text: '#067647', fill: '#067647', soft: '#E1ECE4' }, // you're owed / under budget
  negative: { text: '#B42318', fill: '#B42318', soft: '#F4E1DD' }, // you owe / over budget
  warning: { text: '#B54708', fill: '#B54708', soft: '#F5E6D9' }, // near budget limit
  // No separate accent: informational emphasis uses the charcoal primary.
  info: { text: '#3A3F47', fill: '#3A3F47', soft: '#E3DFD8' },

  overlay: 'rgba(46, 50, 57, 0.4)',
} as const;

export type ColorTokens = typeof lightColors;

/**
 * PROPOSAL: category / chart palette. Assignment of categories to entries is done in
 * feature code, keyed by category id. Category ids are PROVISIONAL until the backend agrees.
 * Every chart segment must also be identifiable by label and amount, not by color alone.
 */
export const categoryPalette = [
  { fill: '#B07A3F', soft: '#F0E6DA' }, // ochre
  { fill: '#4F6D8C', soft: '#E2E7EC' }, // slate blue
  { fill: '#5B8A6E', soft: '#E3ECE5' }, // sage
  { fill: '#B0604F', soft: '#F2E3DF' }, // terracotta
  { fill: '#7A6A9A', soft: '#E9E5EF' }, // muted violet
  { fill: '#4D8A8F', soft: '#E0EBEB' }, // teal grey
  { fill: '#A65F7E', soft: '#F1E3E9' }, // dusty rose
  { fill: '#A8913F', soft: '#F0EBD9' }, // olive gold
  { fill: '#8A857D', soft: '#E9E6E1' }, // warm grey (use for "Other")
] as const;
