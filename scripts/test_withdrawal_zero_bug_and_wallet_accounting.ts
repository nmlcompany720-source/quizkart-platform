import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { contestBackend } from '../src/backend/contestEngine';
import { ContestEntry, QuizAttemptResult, WithdrawalRequest } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    }
  };
}

/**
 * Mirrors FIFO entry deduction in App.tsx `handleConfirmWalletEntry`:
 * Deducts from Remaining Deposited Funds first, overflowing into Settled Contest Winnings.
 */
function simulateFifoEntryDeduction(
  walletBalance: number,
  withdrawableBefore: number,
  winningsSpentOnEntriesBefore: number,
  entryFee: number
) {
  const depositedFundsBefore = Math.max(0, walletBalance - withdrawableBefore);
  const feeFromWinnings = Math.max(0, entryFee - depositedFundsBefore);
  return {
    walletBalance: Math.max(0, walletBalance - entryFee),
    winningsSpentOnEntries: Math.max(0, winningsSpentOnEntriesBefore) + feeFromWinnings,
    feeFromDeposit: Math.min(depositedFundsBefore, entryFee),
    feeFromWinnings
  };
}

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART: WITHDRAWAL ₹0 BUG, WALLET ACCOUNTING & SYNC REGRESSION VERIFICATION');
  console.log('==============================================================================\n');

  const uidA = 'QK-USR-CASE-A';
  const emailA = 'case_a@quizkart.in';

  // ============================================================================
  // TEST CASE A: Deposit ₹100 -> Entry ₹100 -> Win ₹180 Settled
  // ============================================================================
  contestBackend.resetForTesting();
  let walletA = 100; // ₹100 approved deposit
  let winningsSpentA = 0;

  let calcA = contestBackend.getWithdrawableBalance(uidA, emailA, [], 0, walletA, [], {
    entryFeesSpentOnWinnings: winningsSpentA
  });
  assert.equal(calcA.totalWalletBalance, 100);
  assert.equal(calcA.withdrawableBalance, 0);
  assert.equal(calcA.depositedNonWithdrawableBalance, 100);

  // Enter ₹100 contest (paid fully from ₹100 deposit)
  const entryA = simulateFifoEntryDeduction(walletA, calcA.withdrawableBalance, winningsSpentA, 100);
  walletA = entryA.walletBalance;
  winningsSpentA = entryA.winningsSpentOnEntries;
  assert.equal(walletA, 0);
  assert.equal(winningsSpentA, 0, 'Case A: ₹100 entry paid from ₹100 deposit must NOT consume winnings');

  // Win ₹180 settled prize
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_CASE_A_180',
    contestId: 'CONTEST_CASE_A',
    entryId: 'ENTRY_CASE_A',
    ownerUid: uidA,
    userEmail: emailA,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 18000,
    amountRupees: 180,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now()
  });
  walletA += 180;

  calcA = contestBackend.getWithdrawableBalance(uidA, emailA, [], 180, walletA, [], {
    entryFeesSpentOnWinnings: winningsSpentA
  });
  assert.equal(calcA.totalWalletBalance, 180, 'Case A: Total Wallet Balance must be ₹180');
  assert.equal(calcA.withdrawableBalance, 180, 'Case A: Withdrawable Balance must be ₹180');
  assert.equal(calcA.depositedNonWithdrawableBalance, 0, 'Case A: Remaining Deposited Funds must be ₹0');
  console.log('[PASS] Test Case A: Deposit ₹100 -> Entry ₹100 -> Win ₹180 => Wallet ₹180, Withdrawable ₹180, Deposit ₹0.');

  // ============================================================================
  // TEST CASE B: Deposit ₹200 -> Entry ₹100 -> Win ₹180 Settled -> Pending/Approved/Rejected
  // ============================================================================
  contestBackend.resetForTesting();
  const uidB = 'QK-USR-CASE-B';
  const emailB = 'case_b@quizkart.in';
  let walletB = 200; // ₹200 approved deposit
  let winningsSpentB = 0;

  const entryB = simulateFifoEntryDeduction(walletB, 0, winningsSpentB, 100);
  walletB = entryB.walletBalance; // ₹100 remaining deposit
  winningsSpentB = entryB.winningsSpentOnEntries; // 0
  assert.equal(walletB, 100);

  // Settle ₹180 winnings
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_CASE_B_180',
    contestId: 'CONTEST_CASE_B',
    entryId: 'ENTRY_CASE_B',
    ownerUid: uidB,
    userEmail: emailB,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 18000,
    amountRupees: 180,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now()
  });
  walletB += 180; // ₹280 total

  const calcB0 = contestBackend.getWithdrawableBalance(uidB, emailB, [], 180, walletB, [], {
    entryFeesSpentOnWinnings: winningsSpentB
  });
  assert.equal(calcB0.depositedNonWithdrawableBalance, 100, 'Case B initial: Deposit ₹100');
  assert.equal(calcB0.settledWinnings, 180, 'Case B initial: Settled Winnings ₹180');
  assert.equal(calcB0.totalWalletBalance, 280, 'Case B initial: Total Wallet ₹280');
  assert.equal(calcB0.withdrawableBalance, 180, 'Case B initial: Available Withdrawal ₹180');

  // Pending ₹180 reserves once: Total ₹100, Avail ₹0, Deposit ₹100
  const reqB: WithdrawalRequest = {
    id: 'QK-WTH-CASE-B',
    requestId: 'QK-WTH-CASE-B',
    ownerUid: uidB,
    userId: uidB,
    userName: 'Case B User',
    userEmail: emailB,
    email: emailB,
    phone: '9999999999',
    accountHolderName: 'Case B User',
    accountNumber: '123456789012',
    ifscCode: 'SBIN0001234',
    amount: 180,
    timestamp: '2026-11-22 | 01:00:00 PM',
    status: 'pending',
    walletDeducted: false,
    walletRefunded: false
  };
  const pendingResB = contestBackend.applyWithdrawalDeduction(walletB, reqB);
  assert.equal(pendingResB.success, true);
  assert.equal(pendingResB.nextWalletBalance, 100, 'Case B Pending: Total Wallet must be ₹100');

  const calcBPending = contestBackend.getWithdrawableBalance(
    uidB,
    emailB,
    [pendingResB.updatedWithdrawal],
    180,
    pendingResB.nextWalletBalance,
    [],
    { entryFeesSpentOnWinnings: winningsSpentB }
  );
  assert.equal(calcBPending.withdrawableBalance, 0, 'Case B Pending: Available Withdrawal must be ₹0');
  assert.equal(calcBPending.depositedNonWithdrawableBalance, 100, 'Case B Pending: Deposit stays ₹100');

  // Approved keeps Total ₹100, Avail ₹0, Deposit ₹100 (NO double deduction)
  const approvedResB = contestBackend.applyWithdrawalStatusTransition(
    pendingResB.nextWalletBalance,
    pendingResB.updatedWithdrawal,
    'approved'
  );
  assert.equal(approvedResB.changed, true);
  assert.equal(approvedResB.nextWalletBalance, 100, 'Case B Approved: Wallet must remain ₹100 (no double deduction)');
  const calcBApproved = contestBackend.getWithdrawableBalance(
    uidB,
    emailB,
    [approvedResB.updatedWithdrawal],
    180,
    approvedResB.nextWalletBalance,
    [],
    { entryFeesSpentOnWinnings: winningsSpentB }
  );
  assert.equal(calcBApproved.withdrawableBalance, 0);
  assert.equal(calcBApproved.depositedNonWithdrawableBalance, 100);

  // Rejected from pending restores Total ₹280, Avail ₹180, Deposit ₹100
  const rejectedResB = contestBackend.applyWithdrawalStatusTransition(
    pendingResB.nextWalletBalance,
    pendingResB.updatedWithdrawal,
    'rejected'
  );
  assert.equal(rejectedResB.changed, true);
  assert.equal(rejectedResB.refunded, true);
  assert.equal(rejectedResB.nextWalletBalance, 280, 'Case B Rejected: Wallet must restore to ₹280');
  const calcBRejected = contestBackend.getWithdrawableBalance(
    uidB,
    emailB,
    [rejectedResB.updatedWithdrawal],
    180,
    rejectedResB.nextWalletBalance,
    [],
    { entryFeesSpentOnWinnings: winningsSpentB }
  );
  assert.equal(calcBRejected.withdrawableBalance, 180, 'Case B Rejected: Available Withdrawal restores to ₹180');
  assert.equal(calcBRejected.depositedNonWithdrawableBalance, 100, 'Case B Rejected: Deposit stays ₹100');
  console.log('[PASS] Test Case B: Pending/Approved/Rejected transitions match exact accounting rules.');

  // ============================================================================
  // TEST C: FIFO Deposit-First + Winnings-Overflow Entry & Subsequent Deposit Isolation
  // ============================================================================
  contestBackend.resetForTesting();
  const uidC = 'QK-USR-CASE-C';
  const emailC = 'case_c@quizkart.in';
  // User has ₹100 deposit + ₹180 settled win = ₹280 wallet
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_CASE_C_180',
    contestId: 'CONTEST_CASE_C',
    entryId: 'ENTRY_CASE_C',
    ownerUid: uidC,
    userEmail: emailC,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 18000,
    amountRupees: 180,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now()
  });
  let walletC = 280;
  let spentFromWinningsC = 0;

  // User joins ₹150 contest -> ₹100 from deposit + ₹50 overflow from settled winnings!
  const step1C = simulateFifoEntryDeduction(walletC, 180, spentFromWinningsC, 150);
  walletC = step1C.walletBalance; // ₹130
  spentFromWinningsC = step1C.winningsSpentOnEntries; // ₹50
  assert.equal(step1C.feeFromDeposit, 100);
  assert.equal(step1C.feeFromWinnings, 50);

  let calcC = contestBackend.getWithdrawableBalance(uidC, emailC, [], 180, walletC, [], {
    entryFeesSpentOnWinnings: spentFromWinningsC
  });
  assert.equal(calcC.withdrawableBalance, 130, 'Case C: Remaining withdrawable winnings = ₹180 - ₹50 = ₹130');
  assert.equal(calcC.depositedNonWithdrawableBalance, 0, 'Case C: Deposit exhausted -> ₹0');

  // User then deposits ₹200 fresh funds -> MUST NOT resurrect the ₹50 spent winnings!
  walletC += 200; // ₹330 total
  calcC = contestBackend.getWithdrawableBalance(uidC, emailC, [], 180, walletC, [], {
    entryFeesSpentOnWinnings: spentFromWinningsC
  });
  assert.equal(calcC.withdrawableBalance, 130, 'Case C: Fresh ₹200 deposit must NOT become withdrawable (stays ₹130)');
  assert.equal(calcC.depositedNonWithdrawableBalance, 200, 'Case C: Fresh ₹200 deposit isolated as non-withdrawable');
  console.log('[PASS] Test C: FIFO deposit-first overflow & subsequent deposit isolation verified.');

  // ============================================================================
  // TEST D: Reproduce & Verify Fix for Exact ₹160 UI Available -> ₹0 Submit Failure Bug
  // ============================================================================
  contestBackend.resetForTesting();
  const prevStorage = (globalThis as any).localStorage;
  const memStorage = makeMemoryStorage();
  (globalThis as any).localStorage = memStorage;

  try {
    const uidD = 'QK-USR-160-BUG';
    const emailD = 'bug160@quizkart.in';

    // Simulate stale localStorage cache containing an earlier/optimistic ₹160 pending withdrawal record
    const staleLocalWth: WithdrawalRequest = {
      id: 'QK-WTH-1600',
      requestId: 'QK-WTH-1600',
      ownerUid: uidD,
      userId: uidD,
      userName: 'Bug Tester',
      userEmail: emailD,
      email: emailD,
      phone: '9999999999',
      accountHolderName: 'Bug Tester',
      accountNumber: '123456789012',
      ifscCode: 'SBIN0001234',
      amount: 160,
      timestamp: '2026-11-22 | 01:05:00 PM',
      status: 'pending',
      walletDeducted: false,
      walletRefunded: false
    };
    memStorage.setItem('quizkart_admin_withdrawals', JSON.stringify([staleLocalWth]));
    memStorage.setItem(`quizkart_user_withdrawals_permanent_${emailD}`, JSON.stringify([staleLocalWth]));

    // Simulate prize settled via Firestore `contest_entries` even when leaderboard/attempt listener hasn't loaded attempts
    const settledCloudEntry: ContestEntry = {
      entryId: 'ENTRY_160_CLOUD',
      entrySequenceNumber: 1,
      contestId: 'CONTEST_DELETED_AFTER_SETTLE',
      ownerUid: uidD,
      userName: 'Bug Tester',
      userEmail: emailD,
      entryFeePaise: 10000,
      paidAmountPaise: 10000,
      entryFeeRupees: 100,
      paymentVerified: true,
      joinedAt: new Date(Date.now() - 10000).toISOString(),
      joinedTimestampMs: Date.now() - 10000,
      isActive: true,
      isValid: true,
      isSubmitted: true,
      status: 'settled',
      score: 9,
      timeTakenSeconds: 18,
      rank: 1,
      settledPrizeRupees: 160,
      settledPrizePaise: 16000,
      settlementStatus: 'settled'
    };

    // Cloud submit path passes excludeWithdrawalIds: ['QK-WTH-1600'], ignoreLocalStorage: true, settledContestEntries: [settledCloudEntry]
    const submitValidation = contestBackend.validateAndSubmitWithdrawal(
      { id: 'QK-WTH-1600', amount: 160 },
      uidD,
      emailD,
      [staleLocalWth], // even if optimistic record slipped into list
      0,               // even if stale user doc showed 0 totalWonAmount
      160,             // walletBalance
      [],              // even if quiz_attempts empty because contest was deleted
      {
        excludeWithdrawalIds: ['QK-WTH-1600'],
        ignoreLocalStorage: true,
        settledContestEntries: [settledCloudEntry],
        entryFeesSpentOnWinnings: 0
      }
    );

    assert.equal(submitValidation.success, true, `Test D: ₹160 withdrawal must succeed (got error: ${submitValidation.error})`);
    assert.equal(submitValidation.settledWinnings, 160, 'Test D: Must recover ₹160 settled winnings from cloud contest_entries');
    assert.equal(submitValidation.withdrawableBalance, 0, 'Test D: Net remaining withdrawable after ₹160 request is ₹0');
    console.log('[PASS] Test D: Exact ₹160 bug scenario (stale localStorage + self-ID + deleted contest) now yields ₹160 & succeeds.');
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = prevStorage;
    }
  }

  // ============================================================================
  // TEST E: Failed Withdrawal & No-False-Lock / No-False-Deduction Source Verification
  // ============================================================================
  const appSrc = readSrc('src/App.tsx');
  const firebaseSrc = readSrc('src/firebase.ts');
  const withdrawalPageSrc = readSrc('src/components/WithdrawalPage.tsx');
  const withdrawModalSrc = readSrc('src/components/WithdrawModal.tsx');
  const profileWalletSrc = readSrc('src/components/ProfileWallet.tsx');
  const rulesSrc = readSrc('firestore.rules');

  // App.tsx: submitWithdrawalTransaction awaited BEFORE walletBalance / withdrawals / cache mutation
  const addWthIdx = appSrc.indexOf('const handleAddWithdrawal = useCallback(async');
  assert.ok(addWthIdx > 0, 'App.tsx must define async handleAddWithdrawal');
  const addWthBlock = appSrc.slice(addWthIdx, addWthIdx + 8500);
  const txAwaitIdx = addWthBlock.indexOf('await submitWithdrawalTransaction(fullWithdrawal, currentSnap)');
  const setProfIdx = addWthBlock.indexOf('setUserProfile(syncedProfile)');
  const setWthIdx = addWthBlock.indexOf('setWithdrawals((prev)');
  assert.ok(txAwaitIdx > 0 && txAwaitIdx < setProfIdx && txAwaitIdx < setWthIdx,
    'App.tsx handleAddWithdrawal must await submitWithdrawalTransaction BEFORE mutating walletBalance or withdrawals state');
  assert.ok(
    appSrc.includes('overflowFromWinnings') &&
    appSrc.includes('winningsSpentOnEntries: currentWinningsSpent + overflowFromWinnings'),
    'App.tsx handleConfirmWalletEntry must track FIFO winningsSpentOnEntries overflow'
  );
  assert.ok(appSrc.includes('creditWalletForSettlementWithStatus('),
    'App.tsx settleAndDisburseContest must use authoritative creditWalletForSettlementWithStatus');

  // WithdrawalPage.tsx & WithdrawModal.tsx: await submission result and check success === false before locking/success UI
  assert.ok(
    withdrawalPageSrc.includes('const submitRes = await onSubmitWithdrawal(newWithdrawal);') &&
    withdrawalPageSrc.includes('if (submitRes && submitRes.success === false)'),
    'WithdrawalPage.tsx must await onSubmitWithdrawal and prevent screen lock on failure'
  );
  assert.ok(
    withdrawModalSrc.includes('const res = await onSubmitWithdrawal({') &&
    withdrawModalSrc.includes('if (res && res.success === false)'),
    'WithdrawModal.tsx must await onSubmitWithdrawal and show error on failure'
  );
  assert.ok(
    profileWalletSrc.includes('entryFeesSpentOnWinnings: userProfile.winningsSpentOnEntries') &&
    profileWalletSrc.includes('onSubmitWithdrawal={(wth) => onAddWithdrawal?.(wth)}'),
    'ProfileWallet.tsx must pass winningsSpentOnEntries and forward promise return to WithdrawModal'
  );

  // firebase.ts: multi-doc aggregation, settled entries fetch, non-negative settlement status helper
  assert.ok(
    firebaseSrc.includes('export async function fetchUserSettledContestEntriesFromFirestore') &&
    firebaseSrc.includes('export async function creditWalletForSettlementWithStatus') &&
    firebaseSrc.includes('ignoreLocalStorage: true'),
    'firebase.ts must include cloud settled entry fallback, ignoreLocalStorage: true, and status-returning settlement credit'
  );

  // firestore.rules: non-existent doc check + email lowercase + contest_settlements/financial_ledgers owner list rules
  assert.ok(
    rulesSrc.includes('match /contest_settlements/{settlementId}') &&
    rulesSrc.includes('match /financial_ledgers/{ledgerId}') &&
    rulesSrc.includes('allow list: if isAdmin() || (isSignedIn() && (') &&
    rulesSrc.includes('resource == null ||') &&
    rulesSrc.includes('.lower()'),
    'firestore.rules must permit owner-scoped list/get on contest_settlements & financial_ledgers with resource == null handling'
  );

  console.log('[PASS] Test E: Source guards verified across App.tsx, firebase.ts, UI components, and firestore.rules.');
  console.log('\nPASS: All Withdrawal ₹0 Bug, Wallet Accounting & Settlement Sync Tests Passed!');
}

runTests().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
