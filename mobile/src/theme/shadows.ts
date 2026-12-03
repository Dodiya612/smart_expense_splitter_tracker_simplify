/**
 * Elevation tokens. The design is flat: every token keeps its keys (so existing
 * `...theme.shadows.x` spreads still type-check) but casts no shadow.
 * Separation comes from whitespace and `colors.border` dividers instead.
 */
const flat = {
  shadowColor: 'transparent',
  shadowOpacity: 0,
  shadowRadius: 0,
  shadowOffset: { width: 0, height: 0 },
  elevation: 0,
} as const;

export const shadows = {
  card: flat,
  floating: flat,
  button: flat,
} as const;

export type ShadowTokens = typeof shadows;
