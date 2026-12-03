import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/theme';

type IconName = keyof typeof Ionicons.glyphMap;

/** Presentation only: an outline icon per form category id (see CATEGORIES). */
const CATEGORY_ICONS: Record<string, IconName> = {
  food: 'restaurant-outline',
  transport: 'car-outline',
  groceries: 'basket-outline',
  health: 'medkit-outline',
  entertainment: 'film-outline',
  utilities: 'flash-outline',
  shopping: 'bag-handle-outline',
  rent: 'home-outline',
  education: 'school-outline',
  personal_care: 'sparkles-outline',
  gifts: 'gift-outline',
  other: 'ellipsis-horizontal',
};

export interface CategoryIconProps {
  categoryId?: string;
  size?: number;
}

/** Neutral circular category glyph used in expense rows (decorative; rows carry the label). */
export function CategoryIcon({ categoryId, size = 40 }: CategoryIconProps) {
  const theme = useTheme();
  const name = (categoryId && CATEGORY_ICONS[categoryId]) || 'receipt-outline';
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.circle,
        { width: size, height: size, borderRadius: theme.radii.pill, backgroundColor: theme.colors.actionSoft },
      ]}>
      <Ionicons name={name} size={Math.round(size * 0.45)} color={theme.colors.textPrimary} />
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center' },
});
