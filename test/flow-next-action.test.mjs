import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFlowNextAction as describe } from '../src/flow-next-action.mjs';

const before = nextAction => ({ nextAction, submission: 'not_attempted', creditOutcome: 'not_attempted' });
const after = (nextAction, submission) => ({ nextAction, submission, creditOutcome: 'unverified' });
const receiptAt = 1797072000000;

test('only an approved, unattempted job suggests submission, never a different job', () => {
  for (const [state, action, note] of [
    ['planned', 'check_approval'], ['approved', 'submit_same_job'], ['preparing', 'wait'],
    ['blocked', 'check_approval', 'NOT_APPROVED'], ['blocked', 'resolve_blocker', 'UI_CHANGED'],
  ]) {
    assert.deepEqual(describe({ state, uiQuote: null, maxCredits: 0, receiptAt: null, note }), before(action));
  }
});

test('a click is not a receipt; a receipt is not a charge, even for a zero quote', () => {
  for (const [state, action, submission] of [
    ['submitting', 'poll_same_job', 'unconfirmed'], ['submitted', 'poll_same_job', 'unconfirmed'],
    ['unknown', 'poll_same_job', 'unconfirmed'], ['ambiguous', 'inspect_flow', 'unconfirmed'],
    ['pending', 'poll_same_job', 'observed'], ['running', 'poll_same_job', 'observed'],
    ['completed', 'download_existing', 'observed'], ['failed', 'review_failure', 'observed'],
    ['abandoned', 'stop', 'unconfirmed'],
  ]) {
    for (const uiQuote of [0, 7]) {
      const row = Object.freeze({ state, uiQuote, maxCredits: 20, note: 'NOT_APPROVED' });
      assert.deepEqual(describe(row), after(action, submission), state);
      assert.deepEqual(describe({ ...row, receiptAt }), after(action, 'observed'), state);
    }
  }
});

test('abandon before reserve differs from abandonment after a zero quote or missing ledger data', () => {
  const state = 'abandoned';
  assert.deepEqual(describe({ state, uiQuote: null }), before('stop'));
  assert.deepEqual(describe({ state, uiQuote: 0 }), after('stop', 'unconfirmed'));
  assert.deepEqual(describe({ state }), after('stop', 'unconfirmed'));
  assert.deepEqual(describe({ state, uiQuote: null, receiptAt }), after('stop', 'observed'));
});

test('contradictory local rows never direct a second submission', () => {
  const state = 'approved';
  assert.deepEqual(describe({ state, uiQuote: 0 }), after('inspect_flow', 'unconfirmed'));
  assert.deepEqual(describe({ state, receiptAt }), after('inspect_flow', 'observed'));
  for (const maxCredits of [NaN, -1, Infinity, '0', 0.1]) {
    assert.deepEqual(describe({ state, maxCredits }), before('resolve_blocker'));
  }
  for (const invalid of [0, -1, 0.5, '1', Infinity, true]) {
    assert.deepEqual(describe({ state: 'submitted', receiptAt: invalid }), after('poll_same_job', 'unconfirmed'));
  }
});

test('unexpected values fail closed and no opaque input is returned', () => {
  for (const row of [null, undefined, { state: '__proto__' }, { state: 'constructor' },
    { state: 'future-state', note: 'private text', prompt: 'private prompt', id: 1n }]) {
    const value = describe(row);
    assert.deepEqual(value, after('inspect_flow', 'unconfirmed'));
    assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
  }
});
