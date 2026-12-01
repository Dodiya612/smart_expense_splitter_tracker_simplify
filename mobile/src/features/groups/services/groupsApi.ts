/**
 * Groups API service (T-29 / US-17).
 *
 * Calls the T-28 endpoints (see backend/app/api/v1/endpoints/groups.py):
 * - GET    /api/v1/groups                     list my groups (?archived=true: archived ones, B15)
 * - GET    /api/v1/groups/:groupId/expenses   the group's expenses (also for archived groups, B15)
 * - POST   /api/v1/groups                     create (returns a one-time join code)
 * - GET    /api/v1/groups/:groupId            details + active members
 * - POST   /api/v1/groups/join                join with a code
 * - POST   /api/v1/groups/:groupId/join-code  new code (revokes the old one; admin only)
 * - DELETE /api/v1/groups/:groupId/join-code  revoke the active code (admin only)
 * - DELETE /api/v1/groups/:groupId/members/:me leave the group (T-35; status becomes 'left')
 * - PATCH  /api/v1/groups/:groupId            rename / description (T-59; admin only)
 * - PATCH  /api/v1/groups/:groupId/members/:userId  make or remove a co-admin (T-59; admin only)
 * - POST   /api/v1/groups/:groupId/archive    archive, history kept (T-59; admin only)
 * - DELETE /api/v1/groups/:groupId            delete an empty group (T-59; admin only)
 *
 * The backend sends camelCase; snake_case fallbacks are kept, matching balancesApi.ts.
 */

import { fastApiClient } from '@/services/api/fastApiClient';
import { mapGroupExpense } from '../utils/archivedGroups';
import type {
  CreateGroupInput,
  GroupDetail,
  GroupExpenseSummary,
  GroupMember,
  GroupSummary,
  GroupUpdateInput,
  JoinCode,
} from '../types';

type Raw = Record<string, unknown>;

function str(raw: Raw, camel: string, snake: string): string {
  const value = raw[camel] ?? raw[snake];
  return typeof value === 'string' ? value : '';
}

function optStr(raw: Raw, camel: string, snake: string): string | undefined {
  const value = raw[camel] ?? raw[snake];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function mapGroupSummary(raw: Raw): GroupSummary {
  const count = raw.memberCount ?? raw.member_count;
  return {
    id: str(raw, 'id', 'id'),
    name: str(raw, 'name', 'name'),
    description: optStr(raw, 'description', 'description'),
    type: str(raw, 'type', 'type'),
    createdBy: str(raw, 'createdBy', 'created_by'),
    createdAt: str(raw, 'createdAt', 'created_at'),
    memberCount: typeof count === 'number' ? count : 0,
    currentUserRole: str(raw, 'currentUserRole', 'current_user_role') || 'member',
    archivedAt: optStr(raw, 'archivedAt', 'archived_at'),
  };
}

export function mapGroupMember(raw: Raw): GroupMember {
  return {
    userId: str(raw, 'userId', 'user_id'),
    name: str(raw, 'name', 'name'),
    email: str(raw, 'email', 'email'),
    role: str(raw, 'role', 'role') || 'member',
    status: str(raw, 'status', 'status'),
    joinedAt: str(raw, 'joinedAt', 'joined_at'),
  };
}

export function mapGroupDetail(raw: Raw): GroupDetail {
  const members = Array.isArray(raw.members) ? (raw.members as Raw[]) : [];
  return {
    id: str(raw, 'id', 'id'),
    name: str(raw, 'name', 'name'),
    description: optStr(raw, 'description', 'description'),
    type: str(raw, 'type', 'type'),
    createdBy: str(raw, 'createdBy', 'created_by'),
    createdAt: str(raw, 'createdAt', 'created_at'),
    members: members.map(mapGroupMember),
    currentUserRole: optStr(raw, 'currentUserRole', 'current_user_role'),
    joinCode: optStr(raw, 'joinCode', 'join_code'),
    archivedAt: optStr(raw, 'archivedAt', 'archived_at'),
  };
}

export function mapJoinCode(raw: Raw): JoinCode {
  return {
    groupId: str(raw, 'groupId', 'group_id'),
    code: str(raw, 'code', 'code'),
    expiresAt: str(raw, 'expiresAt', 'expires_at'),
  };
}

/** My groups; with archived=true only the archived ones (read-only, B15). */
export async function listGroups(archived = false): Promise<GroupSummary[]> {
  const list = await fastApiClient.get<Raw[]>(archived ? '/api/v1/groups?archived=true' : '/api/v1/groups');
  return (Array.isArray(list) ? list : []).map(mapGroupSummary);
}

/** The group's expenses, newest first (read-only list for archived groups, B15). */
export async function listGroupExpenses(groupId: string): Promise<GroupExpenseSummary[]> {
  const list = await fastApiClient.get<Raw[]>(`/api/v1/groups/${encodeURIComponent(groupId)}/expenses`);
  return (Array.isArray(list) ? list : []).map(mapGroupExpense);
}

export async function getGroup(groupId: string): Promise<GroupDetail> {
  const raw = await fastApiClient.get<Raw>(`/api/v1/groups/${encodeURIComponent(groupId)}`);
  return mapGroupDetail(raw);
}

export async function createGroup(input: CreateGroupInput): Promise<GroupDetail> {
  const raw = await fastApiClient.post<Raw>('/api/v1/groups', {
    name: input.name,
    description: input.description,
    type: input.type,
  });
  return mapGroupDetail(raw);
}

export async function joinGroupByCode(code: string): Promise<GroupDetail> {
  const raw = await fastApiClient.post<Raw>('/api/v1/groups/join', { code });
  const group = (raw.group ?? {}) as Raw;
  return mapGroupDetail(group);
}

export async function rotateJoinCode(groupId: string): Promise<JoinCode> {
  const raw = await fastApiClient.post<Raw>(
    `/api/v1/groups/${encodeURIComponent(groupId)}/join-code`
  );
  return mapJoinCode(raw);
}

export async function revokeJoinCode(groupId: string): Promise<void> {
  await fastApiClient.delete<void>(`/api/v1/groups/${encodeURIComponent(groupId)}/join-code`);
}

/** Leave a group: the member removes themselves (T-35 / US-22). */
export async function leaveGroup(groupId: string, currentUserId: string): Promise<void> {
  await fastApiClient.delete<void>(
    `/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(currentUserId)}`
  );
}

function groupPath(groupId: string): string {
  return `/api/v1/groups/${encodeURIComponent(groupId)}`;
}

/** Rename or change the description (T-59 / US-21). Send only changed fields. */
export async function updateGroup(groupId: string, input: GroupUpdateInput): Promise<GroupDetail> {
  return mapGroupDetail(await fastApiClient.patch<Raw>(groupPath(groupId), input));
}

/** Make a member a co-admin ('admin') or back to 'member' (T-59 / US-21). */
export async function changeMemberRole(
  groupId: string,
  userId: string,
  role: 'admin' | 'member'
): Promise<GroupDetail> {
  const raw = await fastApiClient.patch<Raw>(
    `${groupPath(groupId)}/members/${encodeURIComponent(userId)}`,
    { role }
  );
  return mapGroupDetail(raw);
}

/** Archive: moves to everyone's Archived groups list, read-only, history kept (T-59, B15). */
export async function archiveGroup(groupId: string): Promise<void> {
  await fastApiClient.post<Raw>(`${groupPath(groupId)}/archive`);
}

/** Delete a group with no expenses or settlements (T-59 / US-21). */
export async function deleteGroup(groupId: string): Promise<void> {
  await fastApiClient.delete<void>(groupPath(groupId));
}
