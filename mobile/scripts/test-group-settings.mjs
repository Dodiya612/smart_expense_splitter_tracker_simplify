import test from 'node:test';
import assert from 'node:assert';
import {
  canManageGroup,
  deleteBlockFor,
  deleteBlockText,
  groupSettingsErrorMessage,
  isGroupOwner,
  roleActionFor,
  roleLabel,
  toGroupUpdate,
  validateGroupDetails,
} from '../src/features/groups/utils/groupSettings.ts';
import {
  archiveGroup,
  changeMemberRole,
  deleteGroup,
  updateGroup,
} from '../src/features/groups/services/groupsApi.ts';
import { fastApiClient } from '../src/services/api/fastApiClient.ts';

const member = (userId, name, role) => ({
  userId,
  name,
  email: `${userId}@example.com`,
  role,
  status: 'active',
  joinedAt: '2026-11-01T00:00:00Z',
});

const group = (members, extra = {}) => ({
  id: 'g1',
  name: 'Flat Expenses',
  description: 'Rent and bills',
  type: 'flat',
  createdBy: 'alex',
  createdAt: '2026-11-01T00:00:00Z',
  members,
  currentUserRole: 'admin',
  ...extra,
});

const alex = member('alex', 'Alex', 'admin');
const blair = member('blair', 'Blair', 'member');
const casey = member('casey', 'Casey', 'admin');

test('T-59 / US-21: only changed fields are sent; unchanged form sends nothing', () => {
  const g = group([alex]);
  assert.strictEqual(toGroupUpdate({ name: 'Flat Expenses', description: 'Rent and bills' }, g), null);
  assert.strictEqual(toGroupUpdate({ name: '  Flat Expenses ', description: ' Rent and bills ' }, g), null);
  assert.deepStrictEqual(toGroupUpdate({ name: 'Flat 4B', description: 'Rent and bills' }, g), { name: 'Flat 4B' });
  // Emptying the description sends "" so the backend clears it.
  assert.deepStrictEqual(toGroupUpdate({ name: 'Flat Expenses', description: '  ' }, g), { description: '' });
  const noDescription = group([alex], { description: undefined });
  assert.deepStrictEqual(toGroupUpdate({ name: 'Flat Expenses', description: 'New' }, noDescription), {
    description: 'New',
  });
});

test('T-59: name and description validation mirrors the backend limits', () => {
  assert.deepStrictEqual(validateGroupDetails({ name: 'Flat 4B', description: '' }), {});
  assert.strictEqual(validateGroupDetails({ name: '   ', description: '' }).name, 'Enter a group name.');
  assert.match(validateGroupDetails({ name: 'x'.repeat(101), description: '' }).name, /under 100/);
  assert.match(validateGroupDetails({ name: 'ok', description: 'x'.repeat(501) }).description, /under 500/);
  assert.deepStrictEqual(validateGroupDetails({ name: 'x'.repeat(100), description: 'x'.repeat(500) }), {});
});

test('T-59: the owner is never demoted and at least one admin remains', () => {
  const g = group([alex, blair, casey]);
  assert.deepStrictEqual(roleActionFor(alex, g), { kind: 'none', note: 'Owner' });
  assert.deepStrictEqual(roleActionFor(blair, g), { kind: 'promote', label: 'Make co-admin' });
  assert.deepStrictEqual(roleActionFor(casey, g), { kind: 'demote', label: 'Remove co-admin' });

  // If the only admin is not the owner (owner row demoted by an old bug), it still cannot be demoted.
  const lone = group([member('alex', 'Alex', 'member'), casey]);
  assert.deepStrictEqual(roleActionFor(casey, lone), { kind: 'none', note: 'Only admin' });

  assert.strictEqual(roleLabel(alex, g), 'Owner');
  assert.strictEqual(roleLabel(casey, g), 'Co-admin');
  assert.strictEqual(roleLabel(blair, g), 'Member');
});

test('T-59: only admins manage the group; owner check uses createdBy', () => {
  assert.strictEqual(canManageGroup(group([alex])), true);
  assert.strictEqual(canManageGroup(group([alex], { currentUserRole: 'member' })), false);
  assert.strictEqual(canManageGroup(group([alex], { currentUserRole: undefined })), false);
  assert.strictEqual(isGroupOwner(group([alex]), 'alex'), true);
  assert.strictEqual(isGroupOwner(group([alex]), 'blair'), false);
  assert.strictEqual(isGroupOwner(group([alex]), undefined), false);
});

test('T-59 Done when: unsettled balances or history block delete and offer Archive', () => {
  assert.strictEqual(deleteBlockFor('GROUP_HAS_UNSETTLED_BALANCES'), 'unsettled');
  assert.strictEqual(deleteBlockFor('GROUP_HAS_HISTORY'), 'history');
  assert.strictEqual(deleteBlockFor('INSUFFICIENT_PERMISSIONS'), null);

  const unsettled = deleteBlockText('unsettled', 'Goa Trip');
  assert.strictEqual(unsettled.title, "Balances aren't settled");
  assert.match(unsettled.message, /"Goa Trip" still has money owed/);
  assert.match(unsettled.message, /archive it instead/);
  assert.match(unsettled.message, /history is kept/);
  assert.match(deleteBlockText('history', 'Goa Trip').message, /expenses or settlements/);
});

test('T-59: backend error codes become plain messages', () => {
  assert.match(groupSettingsErrorMessage('INSUFFICIENT_PERMISSIONS', 'x'), /Only group admins/);
  assert.match(groupSettingsErrorMessage('CANNOT_DEMOTE_OWNER', 'x'), /owner is always an admin/);
  assert.match(groupSettingsErrorMessage('LAST_ADMIN', 'x'), /at least one admin/);
  assert.match(groupSettingsErrorMessage('GROUP_NOT_FOUND', 'x'), /no longer exists/);
  assert.strictEqual(groupSettingsErrorMessage('SOMETHING_ELSE', 'Fallback.'), 'Fallback.');
});

test('T-59: API calls hit the group settings endpoints', async () => {
  const calls = [];
  const original = { patch: fastApiClient.patch, post: fastApiClient.post, delete: fastApiClient.delete };
  const detail = { id: 'g 1', name: 'Flat 4B', type: 'flat', createdBy: 'alex', members: [] };
  fastApiClient.patch = async (endpoint, body) => {
    calls.push(['PATCH', endpoint, body]);
    return detail;
  };
  fastApiClient.post = async (endpoint, body) => {
    calls.push(['POST', endpoint, body]);
    return detail;
  };
  fastApiClient.delete = async (endpoint) => {
    calls.push(['DELETE', endpoint]);
    return undefined;
  };
  try {
    const renamed = await updateGroup('g 1', { name: 'Flat 4B' });
    assert.strictEqual(renamed.name, 'Flat 4B');
    await changeMemberRole('g 1', 'blair', 'admin');
    await archiveGroup('g 1');
    await deleteGroup('g 1');
  } finally {
    Object.assign(fastApiClient, original);
  }
  assert.deepStrictEqual(calls, [
    ['PATCH', '/api/v1/groups/g%201', { name: 'Flat 4B' }],
    ['PATCH', '/api/v1/groups/g%201/members/blair', { role: 'admin' }],
    ['POST', '/api/v1/groups/g%201/archive', undefined],
    ['DELETE', '/api/v1/groups/g%201'],
  ]);
});
