/**
 * Route: /assistant – AI chat about your spending (T-58 / US-24).
 * Opened from the "Ask AI" button in the Home header.
 */

import React from 'react';
import { AssistantScreen } from '@/features/assistant/screens/AssistantScreen';

export default function AssistantRoute() {
  return <AssistantScreen />;
}
