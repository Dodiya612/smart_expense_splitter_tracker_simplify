import test from 'node:test';
import assert from 'node:assert';
import {
  buildSettlementPayload,
  checkSettlementAmount,
  createSettlementKeyTracker,
  runSettlement,
  SETTLE_FAILED_MESSAGE,
  settlementSignature,
  toSettleError,
} from '../src/features/balances/utils/settlementSubmission.ts';
import { ApiError } from '../src/services/api/types.ts';

// Settle Up rules (US-10, US-34) at the edges. test-balances.mjs covers the main paths.

const PAYMENT = Object.freeze({
  payerId: 'blair',
  payeeId: 'alex',
  amountPaise: 100000,
  isFullSettlement: true,
  paymentMethod: 'upi',
});

function keys() {
  let n = 0;
  return createSettlementKeyTracker(() => `key-${++n}`);
}

// ── Amount ───────────────────────────────────────────────────────────────────

test('amounts from one paisa up to exactly what is owed are accepted', () => {
  const cases = [
    ['0.01', 100000, 1],
    ['0.1', 100000, 10],
    ['5.', 100000, 500],
    ['  250.50 ', 100000, 25050],
    ['1000', 100000, 100000],
    ['0.01', 1, 1],
    ['9,99,99,999.99', 9_999_999_999, 9_999_999_999],
  ];
  for (const [raw, outstanding, amountPaise] of cases) {
    assert.deepStrictEqual(checkSettlementAmount(raw, outstanding), { ok: true, amountPaise }, raw);
  }
});

test('₹0, empty, negative and unreadable amounts are refused', () => {
  const refused = { ok: false, message: 'Enter an amount greater than ₹0, with at most 2 decimals.' };
  for (const raw of ['', '   ', '0', '0.00', '-5', '+5', '1.234', '1e3', '₹500', '.5', '1.2.3', 'NaN']) {
    assert.deepStrictEqual(checkSettlementAmount(raw, 100000), refused, raw);
  }
});

test('one paisa more than what is owed is refused, and the message names the amount owed', () => {
  const tooMuch = (owed) => ({ ok: false, message: `The amount cannot be more than ${owed}, which is what is owed.` });
  assert.deepStrictEqual(checkSettlementAmount('1234.57', 123456), tooMuch('₹1,234.56'));
  assert.deepStrictEqual(checkSettlementAmount('100000.01', 10_000_000), tooMuch('₹1,00,000.00'));
  assert.deepStrictEqual(checkSettlementAmount('0.01', 0), tooMuch('₹0.00'));
});

// ── Request ──────────────────────────────────────────────────────────────────

const build = (changes) =>
  buildSettlementPayload({
    payerId: 'blair',
    payeeId: 'alex',
    amountPaise: 100000,
    outstandingPaise: 100000,
    paymentMethod: 'upi',
    notes: '',
    ...changes,
  });

test('the request is a full settlement only when the amount is exactly what is owed', () => {
  assert.deepStrictEqual(build({}), PAYMENT);
  assert.deepStrictEqual(build({ amountPaise: 99999 }), { ...PAYMENT, amountPaise: 99999, isFullSettlement: false });
});

test('notes are trimmed, and left out when blank', () => {
  assert.deepStrictEqual(build({ notes: '  for rent \n' }), { ...PAYMENT, notes: 'for rent' });
  assert.deepStrictEqual(build({ notes: '  \n ' }), PAYMENT);
});

// ── Same submission or a new one ─────────────────────────────────────────────

test('every value that is sent is part of the submission', () => {
  const changes = [
    {},
    { payerId: 'casey' },
    { payeeId: 'casey' },
    { payerId: 'alex', payeeId: 'blair' }, // the other way round
    { amountPaise: 99999 },
    { isFullSettlement: false },
    { paymentMethod: 'cash' },
    { notes: 'rent' },
    { settlementDate: '2026-11-30' },
  ];
  const signatures = changes.map((change) => settlementSignature({ ...PAYMENT, ...change }));
  assert.strictEqual(new Set(signatures).size, changes.length);
});

test('missing and blank optional values are the same submission, but ₹0 is not "no amount"', () => {
  const signature = (changes) => settlementSignature({ ...PAYMENT, ...changes });
  assert.strictEqual(signature({ notes: undefined, settlementDate: undefined }), signature({}));
  assert.strictEqual(signature({ notes: '   ' }), signature({}));
  assert.strictEqual(signature({ notes: ' rent ' }), signature({ notes: 'rent' }));
  assert.notStrictEqual(signature({ amountPaise: 0 }), signature({ amountPaise: undefined }));
});

test('a key is kept for a retry and replaced after a change or a success', () => {
  const tracker = keys();
  assert.strictEqual(tracker.keyFor(PAYMENT), 'key-1');
  assert.strictEqual(tracker.keyFor({ ...PAYMENT }), 'key-1');
  assert.strictEqual(tracker.keyFor({ ...PAYMENT, amountPaise: 500, isFullSettlement: false }), 'key-2');
  assert.strictEqual(tracker.keyFor(PAYMENT), 'key-3'); // going back is a change too
  tracker.reset();
  assert.strictEqual(tracker.keyFor(PAYMENT), 'key-4');
});

// ── Saving ───────────────────────────────────────────────────────────────────

test('a saved settlement returns what the server sent and the key that was used', async () => {
  const calls = [];
  const outcome = await runSettlement(PAYMENT, keys(), async (...args) => {
    calls.push(args);
    return { id: 's1' };
  });
  assert.deepStrictEqual(outcome, { ok: true, saved: { id: 's1' }, idempotencyKey: 'key-1' });
  assert.deepStrictEqual(calls, [[PAYMENT, 'key-1']]);
});

test('a failed save is returned, not thrown, and the retry uses the same key', async () => {
  const tracker = keys();
  const offline = new ApiError('NETWORK_ERROR', 'offline', true);
  const first = await runSettlement(PAYMENT, tracker, async () => {
    throw offline;
  });
  assert.strictEqual(first.ok, false);
  assert.strictEqual(first.error, offline);
  assert.strictEqual(first.idempotencyKey, 'key-1');
  const retry = await runSettlement(PAYMENT, tracker, async () => 'saved');
  assert.deepStrictEqual(retry, { ok: true, saved: 'saved', idempotencyKey: 'key-1' });
});

test('a save that fails before sending anything is handled the same way', async () => {
  const outcome = await runSettlement(PAYMENT, keys(), () => {
    throw new TypeError('boom');
  });
  assert.strictEqual(outcome.ok, false);
  assert.strictEqual(outcome.error.code, 'SETTLEMENT_FAILED');
});

test('server errors keep their own message; anything else becomes a "try again" message', () => {
  const mismatch = new ApiError('AMOUNT_MISMATCH', 'The balance changed', false);
  assert.strictEqual(toSettleError(mismatch), mismatch);
  for (const err of [new Error('internal detail'), 'text', null, undefined]) {
    const shown = toSettleError(err);
    assert.ok(shown instanceof ApiError);
    assert.deepStrictEqual(
      [shown.code, shown.message, shown.isRetryable],
      ['SETTLEMENT_FAILED', SETTLE_FAILED_MESSAGE, true]
    );
  }
});
