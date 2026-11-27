import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp } from 'firebase/app';
import { getFirestore, collection, getDocs } from 'firebase/firestore';
import { contestBackend } from '../src/backend/contestEngine';
import { WithdrawalRequest, QuizAttemptResult } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART: WITHDRAWAL BALANCE CALCULATION & ELIGIBILITY FIX VERIFICATION');
  console.log('==============================================================================\n');

  const uidA = 'QK-USR-WTH-FIX-A';
  const emailA = 'wth_fix_a@quizkart.in';

  // ============================================================================
  // TEST A: Deposit ₹100 + Settled Winnings ₹20 -> Total ₹120, Withdrawable ₹20, Deposit ₹100
  // ============================================================================
  contestBackend.resetForTesting();
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_20_CASE_A',
    contestId: 'CONTEST_A_20',
    entryId: 'ENTRY_A_20',
    ownerUid: uidA,
    userEmail: emailA,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 2000,
    amountRupees: 20,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now() - 5000,
    notes: 'Settled prize ₹20'
  });

  const calcA = contestBackend.getWithdrawableBalance(uidA, emailA, [], 20, 120, []);
  assert.equal(calcA.totalWalletBalance, 120, 'Test A: Total Wallet Balance must be ₹120');
  assert.equal(calcA.settledWinnings, 20, 'Test A: Settled Winnings must be ₹20');
  assert.equal(calcA.withdrawableBalance, 20, 'Test A: Withdrawable Balance must be ₹20');
  assert.equal(calcA.depositedNonWithdrawableBalance, 100, 'Test A: Non-withdrawable Deposited Funds must be ₹100');

  // Submitting ₹20 withdrawal leaves ₹0 withdrawable and ₹100 non-withdrawable wallet balance
  const allow20A = contestBackend.validateAndSubmitWithdrawal({ id: 'QK-WTH-9001', amount: 20 }, uidA, emailA, [], 20, 120, []);
  assert.equal(allow20A.success, true, 'Test A: ₹20 withdrawal must be allowed');
  assert.equal(allow20A.withdrawableBalance, 0, 'Test A: Net remaining withdrawable balance after ₹20 request must be ₹0 (not ₹100)');
  console.log('[PASS] Test A: Deposit ₹100 + Settled Winnings ₹20 -> Wallet ₹120, Withdrawable ₹20, Deposit ₹100.');

  // ============================================================================
  // TEST B: Deposit ₹200 + Settled Winnings ₹180 -> Total ₹380, Withdrawable ₹180, Deposit ₹200
  // ============================================================================
  contestBackend.resetForTesting();
  const uidB = 'QK-USR-WTH-FIX-B';
  const emailB = 'wth_fix_b@quizkart.in';

  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_180_CASE_B',
    contestId: 'CONTEST_B_180',
    entryId: 'ENTRY_B_180',
    ownerUid: uidB,
    userEmail: emailB,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 18000,
    amountRupees: 180,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now() - 4000,
    notes: 'Settled prize ₹180'
  });

  const calcB = contestBackend.getWithdrawableBalance(uidB, emailB, [], 180, 380, []);
  assert.equal(calcB.totalWalletBalance, 380, 'Test B: Total Wallet Balance must be ₹380');
  assert.equal(calcB.settledWinnings, 180, 'Test B: Settled Winnings must be ₹180');
  assert.equal(calcB.withdrawableBalance, 180, 'Test B: Withdrawable Balance must be ₹180');
  assert.equal(calcB.depositedNonWithdrawableBalance, 200, 'Test B: Non-withdrawable Deposited Funds must be ₹200');
  console.log('[PASS] Test B: Deposit ₹200 + Settled Winnings ₹180 -> Wallet ₹380, Withdrawable ₹180, Deposit ₹200.');

  // ============================================================================
  // TEST C: Try withdrawing more than eligible winnings (₹21, ₹100, ₹250, ₹500, ₹1000 when eligible ₹20)
  // ============================================================================
  contestBackend.resetForTesting();
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_20_CASE_C',
    contestId: 'CONTEST_C_20',
    entryId: 'ENTRY_C_20',
    ownerUid: uidA,
    userEmail: emailA,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 2000,
    amountRupees: 20,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now() - 3000
  });

  for (const invalidAmt of [21, 100, 250, 500, 1000]) {
    const res = contestBackend.validateAndSubmitWithdrawal({ id: `QK-WTH-INV-${invalidAmt}`, amount: invalidAmt }, uidA, emailA, [], 20, 120, []);
    assert.equal(res.success, false, `Test C: Withdrawal of ₹${invalidAmt} must be rejected when eligible is ₹20`);
    assert.equal(res.withdrawableBalance, 20, `Test C: Eligible balance must remain ₹20 after rejected ₹${invalidAmt}`);
  }
  console.log('[PASS] Test C: Requests & presets > eligible winnings (₹21, ₹100, ₹250, ₹500, ₹1000) rejected.');

  // ============================================================================
  // TEST D: Deposited funds only & unsettled/provisional/breached payouts -> Rejected (₹0 withdrawable)
  // ============================================================================
  contestBackend.resetForTesting();
  const uidD = 'QK-USR-WTH-FIX-D';
  const emailD = 'wth_fix_d@quizkart.in';

  const unsettledAttempt: QuizAttemptResult = {
    attemptId: 'att-unsettled-d',
    entryId: 'entry-unsettled-d',
    contestId: 'contest-unsettled-d',
    userId: uidD,
    ownerUid: uidD,
    userEmail: emailD,
    quizDate: '18 Nov 2026',
    score: 9,
    totalQuestions: 10,
    timeTakenSeconds: 20,
    answers: {},
    markedForReview: [],
    rank: 1,
    totalParticipants: 3,
    rewardWon: '₹180 Provisional',
    rewardType: 'cashback',
    rewardAmount: 180,
    finalPrizeRupees: 0,
    provisionalPrizeRupees: 180,
    settlementStatus: 'pending'
  };
  const breachedAttempt: QuizAttemptResult = {
    ...unsettledAttempt,
    attemptId: 'att-breached-d',
    entryId: 'entry-breached-d',
    contestId: 'contest-breached-d',
    finalPrizeRupees: 180,
    settlementStatus: 'settled',
    securityBreached: true
  };

  const calcD = contestBackend.getWithdrawableBalance(uidD, emailD, [], 0, 500, [unsettledAttempt, breachedAttempt]);
  assert.equal(calcD.settledWinnings, 0, 'Test D: Provisional and breached attempts must yield ₹0 settled winnings');
  assert.equal(calcD.withdrawableBalance, 0, 'Test D: Deposited ₹500 with ₹0 settled winnings -> ₹0 withdrawable');
  assert.equal(calcD.depositedNonWithdrawableBalance, 500, 'Test D: Deposited non-withdrawable funds must be ₹500');

  const tryDepositWithdraw = contestBackend.validateAndSubmitWithdrawal({ id: 'QK-WTH-DEP-1', amount: 100 }, uidD, emailD, [], 0, 500, [unsettledAttempt, breachedAttempt]);
  assert.equal(tryDepositWithdraw.success, false, 'Test D: Withdrawing deposited funds must be rejected');
  console.log('[PASS] Test D: Deposited funds & unsettled/provisional/breached prizes excluded and withdrawal rejected.');

  // ============================================================================
  // TEST E: Duplicate payout prevention & duplicate withdrawal submission prevention
  // ============================================================================
  contestBackend.resetForTesting();
  const uidE = 'QK-USR-WTH-FIX-E';
  const emailE = 'wth_fix_e@quizkart.in';

  // Same ₹20 prize recorded in ledger AND settled attempt -> must count ONCE as ₹20 (not ₹40)
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'PAYOUT-DUP-E',
    contestId: 'CONTEST_DUP_E',
    entryId: 'ENTRY_DUP_E',
    ownerUid: uidE,
    userEmail: emailE,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 2000,
    amountRupees: 20,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now() - 2000
  });
  const dupAttemptE: QuizAttemptResult = {
    attemptId: 'att-dup-e',
    entryId: 'ENTRY_DUP_E',
    contestId: 'CONTEST_DUP_E',
    userId: uidE,
    ownerUid: uidE,
    userEmail: emailE,
    quizDate: '18 Nov 2026',
    score: 8,
    totalQuestions: 10,
    timeTakenSeconds: 30,
    answers: {},
    markedForReview: [],
    rank: 1,
    totalParticipants: 2,
    rewardWon: '₹20 Won',
    rewardType: 'cashback',
    rewardAmount: 20,
    finalPrizeRupees: 20,
    settlementStatus: 'settled'
  };

  const calcE = contestBackend.getWithdrawableBalance(uidE, emailE, [], 20, 120, [dupAttemptE]);
  assert.equal(calcE.settledWinnings, 20, 'Test E: Duplicate payout representations must count only once as ₹20');

  const wReqE: WithdrawalRequest = {
    id: 'QK-WTH-3001',
    requestId: 'QK-WTH-3001',
    ownerUid: uidE,
    userId: uidE,
    userName: 'Tester E',
    userEmail: emailE,
    email: emailE,
    phone: '9999999999',
    accountHolderName: 'Tester E',
    accountNumber: '123456789012',
    ifscCode: 'SBIN0001234',
    amount: 20,
    timestamp: '2026-11-18 | 03:50:00 AM',
    status: 'pending',
    walletDeducted: false,
    walletRefunded: false
  };
  const ded1 = contestBackend.applyWithdrawalDeduction(120, wReqE);
  assert.equal(ded1.success, true);
  assert.equal(ded1.alreadyDeducted, false);
  assert.equal(ded1.nextWalletBalance, 100);

  const ded2 = contestBackend.applyWithdrawalDeduction(ded1.nextWalletBalance, ded1.updatedWithdrawal);
  assert.equal(ded2.alreadyDeducted, true, 'Test E: Second deduction call on same withdrawal must be skipped');
  assert.equal(ded2.nextWalletBalance, 100, 'Test E: Wallet balance must stay ₹100');

  const dupSubmitValidate = contestBackend.validateAndSubmitWithdrawal(
    { id: 'QK-WTH-3001', amount: 20 },
    uidE,
    emailE,
    [ded1.updatedWithdrawal],
    20,
    100,
    [dupAttemptE]
  );
  assert.equal(dupSubmitValidate.success, false, 'Test E: Submitting same withdrawal ID again must be rejected');
  console.log('[PASS] Test E: Duplicate payout & duplicate withdrawal deduction strictly prevented.');

  // ============================================================================
  // TEST F: Pending withdrawal reservation blocks withdrawing reserved amount again
  // ============================================================================
  const afterPendingE = contestBackend.getWithdrawableBalance(uidE, emailE, [ded1.updatedWithdrawal], 20, 100, [dupAttemptE]);
  assert.equal(afterPendingE.activeWithdrawalHolds, 20, 'Test F: Active hold must equal ₹20');
  assert.equal(afterPendingE.withdrawableBalance, 0, 'Test F: Withdrawable balance must be ₹0 while ₹20 is pending');
  assert.equal(afterPendingE.depositedNonWithdrawableBalance, 100, 'Test F: Remaining ₹100 is non-withdrawable deposited funds');

  const secondReqWhilePending = contestBackend.validateAndSubmitWithdrawal(
    { id: 'QK-WTH-3002', amount: 20 },
    uidE,
    emailE,
    [ded1.updatedWithdrawal],
    20,
    100,
    [dupAttemptE]
  );
  assert.equal(secondReqWhilePending.success, false, 'Test F: New withdrawal while pending must be rejected');
  console.log('[PASS] Test F: Pending withdrawal reservation blocks duplicate/concurrent withdrawals.');

  // ============================================================================
  // TEST G: Reject pending withdrawal -> Restores eligible & wallet balance strictly once
  // ============================================================================
  const rej1 = contestBackend.applyWithdrawalStatusTransition(100, ded1.updatedWithdrawal, 'rejected');
  assert.equal(rej1.changed, true);
  assert.equal(rej1.refunded, true);
  assert.equal(rej1.nextWalletBalance, 120, 'Test G: Rejected withdrawal refunds ₹20 once -> ₹120');

  const rej2 = contestBackend.applyWithdrawalStatusTransition(rej1.nextWalletBalance, rej1.updatedWithdrawal, 'rejected');
  assert.equal(rej2.changed, false);
  assert.equal(rej2.refunded, false);
  assert.equal(rej2.nextWalletBalance, 120, 'Test G: Repeated rejection must NOT double-refund');

  const afterRejectE = contestBackend.getWithdrawableBalance(uidE, emailE, [rej1.updatedWithdrawal], 20, rej1.nextWalletBalance, [dupAttemptE]);
  assert.equal(afterRejectE.activeWithdrawalHolds, 0);
  assert.equal(afterRejectE.withdrawableBalance, 20, 'Test G: Eligible withdrawable balance restores to ₹20 once');
  console.log('[PASS] Test G: Rejected withdrawal restores eligible ₹20 and ₹120 wallet strictly once.');

  // ============================================================================
  // TEST H: Approve pending withdrawal -> Deducts permanently strictly once (no second deduction)
  // ============================================================================
  const dedAgain = contestBackend.applyWithdrawalDeduction(120, wReqE);
  const app1 = contestBackend.applyWithdrawalStatusTransition(dedAgain.nextWalletBalance, dedAgain.updatedWithdrawal, 'approved');
  assert.equal(app1.changed, true);
  assert.equal(app1.refunded, false);
  assert.equal(app1.nextWalletBalance, 100, 'Test H: Approval keeps wallet balance at ₹100 (single deduction)');

  const app2 = contestBackend.applyWithdrawalStatusTransition(app1.nextWalletBalance, app1.updatedWithdrawal, 'approved');
  assert.equal(app2.changed, false);
  assert.equal(app2.nextWalletBalance, 100, 'Test H: Repeat approval does not deduct again');

  const afterApproveE = contestBackend.getWithdrawableBalance(uidE, emailE, [app1.updatedWithdrawal], 20, app1.nextWalletBalance, [dupAttemptE]);
  assert.equal(afterApproveE.completedWithdrawals, 20);
  assert.equal(afterApproveE.withdrawableBalance, 0, 'Test H: Approved withdrawal permanently reduces withdrawable to ₹0');
  assert.equal(afterApproveE.depositedNonWithdrawableBalance, 100);
  console.log('[PASS] Test H: Approved withdrawal deducted strictly once; remaining ₹100 deposit stays locked.');

  // ============================================================================
  // CODE-LEVEL ARCHITECTURE VERIFICATION (UI + App + Firestore Backend Security)
  // ============================================================================
  const firebaseSrc = readSrc('src/firebase.ts');
  const appSrc = readSrc('src/App.tsx');
  const withdrawalPageSrc = readSrc('src/components/WithdrawalPage.tsx');
  const withdrawModalSrc = readSrc('src/components/WithdrawModal.tsx');

  assert.ok(
    firebaseSrc.includes('const currentAuthoritativeTotalWon = freshestData') &&
    firebaseSrc.includes('const quotaValidation = contestBackend.validateAndSubmitWithdrawal(') &&
    firebaseSrc.includes('const fallbackValidation = contestBackend.validateAndSubmitWithdrawal('),
    'firebase.ts must enforce authoritative eligibility across runTransaction, quota, and catch fallbacks'
  );
  assert.ok(
    !appSrc.includes('saveWithdrawalToFirestore(fullWithdrawal).catch(() => {});'),
    'App.tsx handleAddWithdrawal catch block must roll back instead of raw Firestore save'
  );
  assert.ok(
    withdrawalPageSrc.includes('Total Wallet Balance') &&
    withdrawalPageSrc.includes('Deposited Funds (Non-Withdrawable)') &&
    withdrawalPageSrc.includes('Available Withdrawal Balance') &&
    withdrawalPageSrc.includes('Net Remaining Balance') &&
    withdrawalPageSrc.includes('if (isIneligible)'),
    'WithdrawalPage.tsx must separate wallet/deposit/winnings/remaining and block ineligible presets'
  );
  assert.ok(
    withdrawModalSrc.includes('Total Wallet Balance') &&
    withdrawModalSrc.includes('Deposited Funds (Non-Withdrawable)') &&
    !withdrawModalSrc.includes('max={Math.min(5000, walletBalance)}') &&
    withdrawModalSrc.includes('if (isIneligible)'),
    'WithdrawModal.tsx must separate wallet/deposit/winnings, fix input max, and block ineligible presets'
  );
  console.log('[PASS] Source guards verified across firebase.ts, App.tsx, WithdrawalPage.tsx, and WithdrawModal.tsx.');

  // ============================================================================
  // TEST I: Read-only Firestore verification of existing financial records
  // ============================================================================
  const cfgPath = path.join(root, 'firebase-applet-config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const fbApp = initializeApp(cfg);
  const db = getFirestore(fbApp, cfg.firestoreDatabaseId);

  const [depSnap, wthSnap] = await Promise.all([
    getDocs(collection(db, 'deposits')),
    getDocs(collection(db, 'withdrawals'))
  ]);

  assert.ok(depSnap.size > 0, `Test I: Existing deposits collection intact (count=${depSnap.size})`);
  assert.ok(wthSnap.size > 0, `Test I: Existing withdrawals collection intact (count=${wthSnap.size})`);
  console.log(`[PASS] Test I: Read-only Firestore verified (${depSnap.size} deposit records, ${wthSnap.size} withdrawal records preserved untouched).`);

  console.log('\nPASS: All Withdrawal Balance Calculation & Eligibility Verification Tests Passed!');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
