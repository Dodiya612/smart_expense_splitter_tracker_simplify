import type { TextStyle } from 'react-native';

/** Inter via @expo-google-fonts/inter. Keys must match the font names loaded at app start. */
export const fontFamily = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;

/** Tabular numerals keep amounts aligned in lists. */
const tabularNums: TextStyle['fontVariant'] = ['tabular-nums'];

/**
 * Type scale. Minimum size is 12. Use the `money*` styles for every financial figure.
 * Spec: amount 44/700, screen title 28/600, section 12/700 uppercase, body 16/500, caption 13/400.
 */
export const typography = {
  display: { fontFamily: fontFamily.semibold, fontSize: 28, lineHeight: 34 },
  title: { fontFamily: fontFamily.semibold, fontSize: 28, lineHeight: 34 },
  heading: { fontFamily: fontFamily.semibold, fontSize: 18, lineHeight: 24 },
  section: { fontFamily: fontFamily.bold, fontSize: 12, lineHeight: 16, letterSpacing: 0.8, textTransform: 'uppercase' },
  body: { fontFamily: fontFamily.medium, fontSize: 16, lineHeight: 22 },
  bodyStrong: { fontFamily: fontFamily.semibold, fontSize: 16, lineHeight: 22 },
  small: { fontFamily: fontFamily.regular, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fontFamily.regular, fontSize: 13, lineHeight: 18 },
  moneyLarge: { fontFamily: fontFamily.bold, fontSize: 44, lineHeight: 52, letterSpacing: -0.5, fontVariant: tabularNums },
  money: { fontFamily: fontFamily.semibold, fontSize: 16, lineHeight: 22, fontVariant: tabularNums },
} as const;
