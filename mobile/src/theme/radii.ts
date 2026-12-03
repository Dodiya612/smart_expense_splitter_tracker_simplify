/** Radii differ by element so hierarchy is visible (not one radius everywhere). */
export const radii = {
  sm: 8, // chips, small badges
  input: 10, // top corners of input fields (bottom corners are square)
  md: 12, // small containers
  lg: 16, // cards
  xl: 24, // bottom sheets, modals
  pill: 999, // buttons, avatars, pills, the Add button
} as const;
