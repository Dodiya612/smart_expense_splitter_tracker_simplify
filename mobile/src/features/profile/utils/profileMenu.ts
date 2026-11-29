/**
 * Profile tab content (US-05 / audit B6). Pure; unit-tested in scripts/test-profile.mjs.
 *
 * Every route here must exist in src/app (the test checks the files).
 */

export type ProfileIconName =
  | 'key-outline'
  | 'notifications-outline'
  | 'repeat-outline'
  | 'wallet-outline'
  | 'bar-chart-outline';

export interface ProfileMenuItem {
  key: string;
  label: string;
  hint: string;
  icon: ProfileIconName;
  route: string;
}

export const PROFILE_MENU: readonly ProfileMenuItem[] = [
  {
    key: 'change-password',
    label: 'Change password',
    hint: 'Signs you out on your other devices',
    icon: 'key-outline',
    route: '/change-password',
  },
  {
    key: 'notification-settings',
    label: 'Notification settings',
    hint: 'Choose which updates you get',
    icon: 'notifications-outline',
    route: '/notification-settings',
  },
  {
    key: 'recurring',
    label: 'Recurring expenses',
    hint: 'Rent, subscriptions and other repeats',
    icon: 'repeat-outline',
    route: '/recurring',
  },
  {
    key: 'budgets',
    label: 'Budgets',
    hint: 'Monthly and weekly limits',
    icon: 'wallet-outline',
    route: '/budgets',
  },
  {
    key: 'analytics',
    label: 'Analytics',
    hint: 'Spending by category and over time',
    icon: 'bar-chart-outline',
    route: '/analytics',
  },
];

export const SIGN_OUT_DIALOG = {
  title: 'Sign out?',
  message: 'You will need your email and password to sign in again on this device.',
  confirmLabel: 'Sign out',
  cancelLabel: 'Cancel',
} as const;

/** Where the app goes after signing out (the same login route app/index.tsx redirects to). */
export const SIGNED_OUT_ROUTE = '/login';

/** A short message for a failed profile refresh; the cached name and email stay on screen. */
export function profileRefreshError(isRetryable: boolean): string {
  return isRetryable
    ? "Couldn't refresh your details. Check your connection and try again."
    : "Couldn't load your details. Try again.";
}
