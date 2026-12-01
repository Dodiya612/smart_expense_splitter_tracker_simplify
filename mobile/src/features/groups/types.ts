/**
 * Group types for the groups feature (T-29 / US-17).
 * Aligned with backend/app/schemas/group.py (camelCase on the wire).
 */

export const GROUP_TYPES = ['friends', 'flat', 'trip', 'family'] as const;
export type GroupType = (typeof GROUP_TYPES)[number];

export type GroupRole = 'admin' | 'member' | string;

export interface GroupSummary {
  id: string;
  name: string;
  description?: string;
  type: string;
  createdBy: string;
  createdAt: string;
  memberCount: number;
  currentUserRole: GroupRole;
  /** Set once an admin archives the group (B15); the group is then read-only. */
  archivedAt?: string;
}

export interface GroupMember {
  userId: string;
  name: string;
  email: string;
  role: GroupRole;
  status: string;
  joinedAt: string;
}

export interface GroupDetail {
  id: string;
  name: string;
  description?: string;
  type: string;
  createdBy: string;
  createdAt: string;
  members: GroupMember[];
  currentUserRole?: GroupRole;
  /** Only present right after creating a group; the server keeps just a hash. */
  joinCode?: string;
  /** Set once an admin archives the group (B15); the group is then read-only. */
  archivedAt?: string;
}

/** One row of a group's expense history (read-only list, B15). */
export interface GroupExpenseSummary {
  id: string;
  description: string;
  amountPaise: number;
  expenseDate: string;
  payerIds: string[];
}

export interface JoinCode {
  groupId: string;
  code: string;
  expiresAt: string;
}

/** PATCH /groups/:id body (T-59): only the fields that changed. */
export interface GroupUpdateInput {
  name?: string;
  description?: string;
}

export interface CreateGroupInput {
  name: string;
  description?: string;
  type: GroupType;
}
