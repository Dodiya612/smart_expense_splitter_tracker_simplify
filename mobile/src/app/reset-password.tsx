/** Reset password route (US-04): /reset-password?token=..., reachable while signed out. */

import React from 'react';
import { ResetPasswordScreen } from '@/features/auth/screens/ResetPasswordScreen';

export default function ResetPasswordRoute() {
  return <ResetPasswordScreen />;
}
