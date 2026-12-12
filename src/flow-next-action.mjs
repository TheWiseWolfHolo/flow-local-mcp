// A snapshot for callers, not permission to submit. Only the controller can
// validate current approval, budget and settings. No UI receipt proves a debit.
export function describeFlowNextAction(row) {
  const { state, uiQuote, maxCredits, receiptAt, note } = row ?? {};
  const receipt = Number.isSafeInteger(receiptAt) && receiptAt > 0;
  const before = nextAction => ({ nextAction, submission: 'not_attempted', creditOutcome: 'not_attempted' });
  const after = (nextAction, observed = receipt) => ({
    nextAction, submission: observed ? 'observed' : 'unconfirmed', creditOutcome: 'unverified',
  });

  // reserve() records the attempt and quote atomically, even when quoted zero.
  // Never advise submission if a pre-dispatch state contradicts that evidence.
  if (['planned', 'approved', 'preparing', 'blocked'].includes(state)) {
    if (uiQuote != null || receiptAt != null) return after('inspect_flow');
    if (maxCredits != null && (!Number.isSafeInteger(maxCredits) || maxCredits < 0)) {
      return before('resolve_blocker');
    }
    if (state === 'preparing') return before('wait');
    if (state === 'approved') return before('submit_same_job');
    if (state === 'planned' || note === 'NOT_APPROVED') return before('check_approval');
    return before('resolve_blocker');
  }

  switch (state) {
    case 'submitting':
    case 'submitted':
    case 'unknown':
      return after('poll_same_job');
    case 'pending':
    case 'running':
      return after('poll_same_job', true);
    case 'completed':
      return after('download_existing', true);
    case 'failed':
      return after('review_failure', true);
    case 'abandoned':
      // Abandonment releases a local lock; it does not cancel work on Flow.
      return uiQuote === null && receiptAt == null ? before('stop') : after('stop');
    case 'ambiguous':
    default:
      return after('inspect_flow');
  }
}
