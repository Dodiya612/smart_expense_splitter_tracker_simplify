/** Forgot password route (US-04): /forgot-password, reachable while signed out. */

import React from 'react';
import { ForgotPasswordScreen } from '@/features/auth/screens/ForgotPasswordScreen';

export default function ForgotPasswordRoute() {
  return <ForgotPasswordScreen />;
}
