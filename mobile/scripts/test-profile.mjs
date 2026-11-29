import test from 'node:test';
import assert from 'node:assert';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PROFILE_MENU,
  SIGN_OUT_DIALOG,
  SIGNED_OUT_ROUTE,
  profileRefreshError,
} from '../src/features/profile/utils/profileMenu.ts';
import { initials } from '../src/features/groups/utils/groupDisplay.ts';

const APP_DIR = fileURLToPath(new URL('../src/app/', import.meta.url));

/** An Expo Router path such as /change-password or /login maps to a file in src/app. */
function routeFileExists(route) {
  const name = route.replace(/^\//, '');
  return [`${name}.tsx`, `${name}/index.tsx`, `(auth)/${name}.tsx`, `(tabs)/${name}.tsx`].some((f) =>
    existsSync(APP_DIR + f)
  );
}

test('B6: the Profile menu has the five links, in order, each to a route that exists', () => {
  assert.deepStrictEqual(
    PROFILE_MENU.map((m) => m.label),
    ['Change password', 'Notification settings', 'Recurring expenses', 'Budgets', 'Analytics']
  );
  for (const item of PROFILE_MENU) {
    assert.ok(routeFileExists(item.route), `${item.route} has no file in src/app`);
    assert.match(item.icon, /-outline$/, 'outline icons only');
    assert.ok(item.hint.length > 0, `${item.label} needs a hint for screen readers`);
  }
  assert.strictEqual(new Set(PROFILE_MENU.map((m) => m.key)).size, PROFILE_MENU.length);
});

test('B6: the Profile tab route itself exists', () => {
  assert.ok(existsSync(APP_DIR + '(tabs)/profile.tsx'));
});

test('B6: sign out confirms first and lands on the login route', () => {
  assert.strictEqual(SIGN_OUT_DIALOG.title, 'Sign out?');
  assert.strictEqual(SIGN_OUT_DIALOG.confirmLabel, 'Sign out');
  assert.strictEqual(SIGN_OUT_DIALOG.cancelLabel, 'Cancel');
  assert.strictEqual(SIGNED_OUT_ROUTE, '/login');
  assert.ok(routeFileExists(SIGNED_OUT_ROUTE));
});

test('copy is sentence case (only the first word capitalised)', () => {
  const labels = [...PROFILE_MENU.map((m) => m.label), SIGN_OUT_DIALOG.confirmLabel];
  for (const label of labels) {
    const [, ...rest] = label.split(' ');
    assert.ok(rest.every((w) => w === w.toLowerCase()), `"${label}" is not sentence case`);
  }
});

test('header avatar uses the shared initials helper', () => {
  assert.strictEqual(initials('Jay Vaghela'), 'JV');
  assert.strictEqual(initials('vivek'), 'V');
  assert.strictEqual(initials('  '), '?');
});

test('a failed profile refresh gives a plain message', () => {
  assert.match(profileRefreshError(true), /connection/);
  assert.match(profileRefreshError(false), /Try again/);
});
