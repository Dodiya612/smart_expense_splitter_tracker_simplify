import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { needsSignedInUser, returnPathFor } from '../src/features/auth/utils/signedInRoutes.ts';
import {
  consumePendingJoinPath,
  setPendingJoinCode,
  setPendingReturnPath,
} from '../src/features/groups/utils/pendingJoin.ts';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

test('screens that need a signed-in user are guarded; login, signup, invites and tabs are not', () => {
  for (const name of [
    'groups/[id]', 'groups/settings', 'groups/add-expense', 'groups/create', 'group-balances',
    'expense-detail', 'add-expense', 'analytics', 'budgets', 'recurring', 'notifications',
    'notification-settings', 'assistant', 'scan-bill', 'change-password',
  ]) {
    assert.strictEqual(needsSignedInUser(name), true, name);
  }
  for (const name of ['index', '(auth)', '(tabs)', 'join/[code]', 'join/index', '+not-found']) {
    assert.strictEqual(needsSignedInUser(name), false, name);
  }
});

test('the return path keeps the page and its params', () => {
  assert.strictEqual(returnPathFor('groups/[id]', { id: 'a1b2' }), '/groups/a1b2');
  assert.strictEqual(returnPathFor('groups/settings', { groupId: 'g1' }), '/groups/settings?groupId=g1');
  assert.strictEqual(returnPathFor('analytics', undefined), '/analytics');
  assert.strictEqual(
    returnPathFor('expense-detail', { expenseId: 'e 1', from: 'a&b', __EXPO_ROUTER_key: 'k' }),
    '/expense-detail?expenseId=e%201&from=a%26b'
  );
  assert.strictEqual(returnPathFor('groups/[id]', { id: 'x/y' }), '/groups/x%2Fy');
  assert.strictEqual(returnPathFor('docs/[...rest]', { rest: ['a', 'b'] }), '/docs/a/b');
  assert.strictEqual(returnPathFor('(tabs)/home', {}), '/home');
});

test('login returns to the remembered page once, the same way as an invite code', () => {
  assert.strictEqual(consumePendingJoinPath(), null);
  setPendingReturnPath('/groups/a1b2?tab=x');
  assert.strictEqual(consumePendingJoinPath(), '/groups/a1b2?tab=x');
  assert.strictEqual(consumePendingJoinPath(), null, 'used only once');

  setPendingReturnPath('/groups/a1b2');
  setPendingJoinCode('7k3m-q9xa');
  assert.strictEqual(consumePendingJoinPath(), '/join/7K3MQ9XA', 'the latest page wins');
});

test('only in-app paths are remembered', () => {
  for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'groups/1', '']) {
    setPendingReturnPath(bad);
    assert.strictEqual(consumePendingJoinPath(), null, bad);
  }
});

test('the root Stack uses the guard and login/signup use the remembered path', () => {
  assert.match(read('../src/app/_layout.tsx'), /screenLayout=\{\(\{ route, children \}\) => <SignedInGuard route=\{route\}>/);
  const guard = read('../src/features/auth/components/SignedInGuard.tsx');
  assert.match(guard, /!isLoading && !isAuthenticated/, 'waits for the session to be restored');
  assert.match(guard, /<Redirect href=\{'\/login' as Href\} \/>/);
  for (const screen of ['LoginScreen', 'SignupScreen']) {
    assert.match(read(`../src/features/auth/screens/${screen}.tsx`), /consumePendingJoinPath\(\) \?\? '\/\(tabs\)\/home'/);
  }
});
