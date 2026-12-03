import { useWindowDimensions } from 'react-native';

/** Width (dp) from which screens switch to their roomier desktop presentation. */
export const WIDE_LAYOUT_MIN_WIDTH = 900;

/** Presentation only: true on wide windows (desktop web). Never use it to change behaviour. */
export function useIsWideLayout(): boolean {
  const { width } = useWindowDimensions();
  return width >= WIDE_LAYOUT_MIN_WIDTH;
}
