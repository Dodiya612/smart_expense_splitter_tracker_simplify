/**
 * Notification centre types (T-36 / US-38).
 *
 * Mirror the backend schemas in backend/openapi.json (snake_case on the wire,
 * mapped to camelCase by utils/parseNotifications.ts).
 */

export const NOTIFICATION_KINDS = [
  'group_expense_created',
  'group_expense_updated',
  'group_expense_deleted',
  'settlement_recorded',
  'member_joined',
  'invitation_received',
  'invitation_accepted',
  'invitation_declined',
  'member_removed',
  'member_left',
  // T-50 security notice: always on (the server reports can_disable: false).
  'password_changed',
  // T-44 / T-45 recurring expenses: the day-before reminder, and a date that was skipped.
  'recurring_expense_upcoming',
  'recurring_expense_skipped',
  // T-48 budgets: 80% and 100% of a limit.
  'budget_warning',
  'budget_exceeded',
  // T-59 group settings.
  'group_updated',
  'member_role_changed',
  'group_archived',
  'group_deleted',
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationItem {
  id: string;
  kind: NotificationKind | string;
  title: string;
  body: string;
  groupId: string | null;
  groupName: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationPage {
  items: NotificationItem[];
  nextCursor: string | null;
  unreadCount: number;
}

export interface NotificationPreference {
  kind: NotificationKind | string;
  enabled: boolean;
  canDisable: boolean;
}
