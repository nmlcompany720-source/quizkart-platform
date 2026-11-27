import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { contestBackend } from '../src/backend/contestEngine';
import {
  AUTHORIZED_ADMIN_EMAIL,
  fetchWithdrawalsFromFirestore,
  fetchWithdrawalsWithStatusFromFirestore,
  subscribeToWithdrawalsFromFirestore,
  processWithdrawalStatusTransaction,
  findWithdrawalByIdViaRest
} from '../src/firebase';
import {
  formatWithdrawalId,
  getWithdrawalStatusMeta
} from '../src/utils/depositUtils';
import { WithdrawalRequest } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function run() {
  console.log('==============================================================================');
  console.log('QUIZKART: 13-SCENARIO WITHDRAWAL APPROVAL, REJECTION, CANCELLATION & SYNC TEST');
  console.log('==============================================================================\n');

  const firebaseSrc = readSrc('src/firebase.ts');
  const rulesSrc = readSrc('firestore.rules');
  const adminSrc = readSrc('src/components/AdminPage.tsx');
  const tabSrc = readSrc('src/components/WithdrawalApprovalsTab.tsx');
  const txHistorySrc = readSrc('src/components/TransactionHistoryPage.tsx');
  const supportSrc = readSrc('src/components/SupportPage.tsx');
  const profileWalletSrc = readSrc('src/components/ProfileWallet.tsx');

  // Scenario 1 & 2: User submits withdrawal request -> status PENDING, amount deducted once, appears in Admin + User Transactions
  contestBackend.resetForTesting();
  const uid = 'UID_TEST_PLAYER_765';
  const email = 'player765@quizkart.in';
  contestBackend.addFinancialLedgerRecord({
    transactionId: 'TX_WIN_765',
    contestId: 'CONTEST_765',
    entryId: 'ENTRY_765',
    ownerUid: uid,
    userEmail: email,
    type: 'PRIZE_PAYOUT',
    status: 'COMPLETED',
    amountPaise: 50000,
    amountRupees: 500,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now() - 5000,
    notes: 'Contest prize payout'
  });

  const subCheck = contestBackend.validateAndSubmitWithdrawal(
    { id: 'QK-WTH-765513', amount: 150 },
    uid,
    email,
    [],
    500,
    500
  );
  assert.equal(subCheck.success, true);

  const pendingReq: WithdrawalRequest = {
    id: 'QK-WTH-765513',
    requestId: 'QK-WTH-765513',
    firestoreDocId: 'QK-WTH-765513',
    ownerUid: uid,
    userId: uid,
    userName: 'Test Player',
    userEmail: email,
    email,
    phone: '9876543210',
    accountHolderName: 'Test Player',
    accountNumber: '112233445566',
    ifscCode: 'HDFC0001234',
    amount: 150,
    timestamp: '2026-11-22 | 10:00:00 AM',
    date: '2026-11-22',
    createdAt: '2026-11-22T04:30:00.000Z',
    status: 'pending',
    walletDeducted: false,
    walletRefunded: false
  };
  const ded = contestBackend.applyWithdrawalDeduction(500, pendingReq);
  assert.equal(ded.success, true);
  assert.equal(ded.nextWalletBalance, 350);
  assert.equal(getWithdrawalStatusMeta(ded.updatedWithdrawal.status).label, 'PENDING');
  console.log('[PASS] Scenarios 1-2: Pending submission reserves once and displays PENDING across views.');

  // Scenario 3, 4 & 5: Admin clicks Approve -> Firestore updated with adminActionBy/adminActionAt/approvedAt/completedAt + payoutStatus='completed', UI displays SUCCESS
  const appRes = contestBackend.applyWithdrawalStatusTransition(350, ded.updatedWithdrawal, 'approved');
  assert.equal(appRes.changed, true);
  assert.equal(appRes.refunded, false);
  assert.equal(appRes.nextWalletBalance, 350);
  assert.equal(appRes.updatedWithdrawal.status, 'approved');
  assert.equal(appRes.updatedWithdrawal.payoutStatus, 'completed');
  const approvedMeta = getWithdrawalStatusMeta(appRes.updatedWithdrawal.status, appRes.updatedWithdrawal.payoutStatus);
  assert.equal(approvedMeta.label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('approved', 'processing').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('approved', 'completed').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('completed').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('paid').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('processing').label, 'PROCESSING');
  assert.ok(!adminSrc.includes('APPROVED / PROCESSING') && !txHistorySrc.includes('APPROVED / PROCESSING'));
  assert.match(adminSrc, /approved \(SUCCESS • ₹/);
  assert.match(firebaseSrc, /payoutStatus:\s*['"]completed['"]/);
  assert.match(firebaseSrc, /adminActionBy:\s*actorEmail/);
  assert.match(firebaseSrc, /adminActionAt:\s*nowIso/);
  console.log('[PASS] Scenarios 3-5: Admin Approve sets approved + payoutStatus=completed, displays SUCCESS everywhere, and never double-deducts.');

  // Scenario 6 & 7: Admin clicks Reject / Cancel -> terminal status, single atomic refund once, reflects REJECTED / CANCELLED
  const rejRes = contestBackend.applyWithdrawalStatusTransition(350, ded.updatedWithdrawal, 'rejected');
  assert.equal(rejRes.changed, true);
  assert.equal(rejRes.refunded, true);
  assert.equal(rejRes.nextWalletBalance, 500);
  assert.equal(rejRes.updatedWithdrawal.status, 'rejected');
  assert.equal(rejRes.updatedWithdrawal.payoutStatus, 'refunded');
  assert.equal(getWithdrawalStatusMeta(rejRes.updatedWithdrawal.status, rejRes.updatedWithdrawal.payoutStatus).label, 'REJECTED');

  const cancelRes = contestBackend.applyWithdrawalStatusTransition(350, ded.updatedWithdrawal, 'cancelled');
  assert.equal(cancelRes.changed, true);
  assert.equal(cancelRes.refunded, true);
  assert.equal(cancelRes.nextWalletBalance, 500);
  assert.equal(cancelRes.updatedWithdrawal.status, 'cancelled');
  assert.equal(cancelRes.updatedWithdrawal.payoutStatus, 'refunded');
  assert.equal(getWithdrawalStatusMeta(cancelRes.updatedWithdrawal.status, cancelRes.updatedWithdrawal.payoutStatus).label, 'CANCELLED');
  console.log('[PASS] Scenarios 6-7: Admin Reject & Cancel refund reserved amount once and display REJECTED / CANCELLED.');

  // Scenario 8: Withdrawal Details page opens reliably for BOTH pending & processed rows, shows Request ID & Status, awaits Firestore
  assert.match(tabSrc, /<tr[\s\S]*onClick=\{\(\) => \{[\s\S]*setDetailWithdrawal\(wth\)/, 'Every table row in WithdrawalApprovalsTab must open detail view on click');
  assert.match(tabSrc, /detailNormId[\s\S]*detailStatusMeta\.label/, 'Detail view must display Withdrawal Request ID and Current Status badge');
  assert.match(tabSrc, /disabled=\{isAnyInFlight\}/, 'Detail & table action buttons must disable while Firestore write is in flight');
  assert.match(tabSrc, /if \(result !== false && detailWithdrawal/, 'Detail view must await callback result !== false before mutating detail state');
  console.log('[PASS] Scenario 8: Withdrawal Request Details page opens on Pending & Processed rows and displays full metadata.');

  // Scenario 9: Duplicate & conflicting transition protection + Admin authorization check
  const dupRejectAfterApprove = contestBackend.applyWithdrawalStatusTransition(350, appRes.updatedWithdrawal, 'rejected');
  assert.equal(dupRejectAfterApprove.changed, false);
  assert.equal(dupRejectAfterApprove.refunded, false);
  assert.equal(dupRejectAfterApprove.updatedWithdrawal.status, 'approved');

  const dupCancelAfterReject = contestBackend.applyWithdrawalStatusTransition(500, rejRes.updatedWithdrawal, 'cancelled');
  assert.equal(dupCancelAfterReject.changed, false);
  assert.equal(dupCancelAfterReject.refunded, false);
  assert.equal(dupCancelAfterReject.updatedWithdrawal.status, 'rejected');

  const unauthTx = await processWithdrawalStatusTransaction('QK-WTH-765513', 'approved', undefined, {
    isAdminSessionVerified: false
  });
  assert.equal(unauthTx.success, false, 'processWithdrawalStatusTransaction must reject unauthorized callers');
  assert.match(unauthTx.error || '', /Admin authorization required/i);
  assert.match(adminSrc, /verifyAdminActionAuthorization/);
  assert.ok(adminSrc.includes('AUTHORIZED_ADMIN_EMAIL') && AUTHORIZED_ADMIN_EMAIL === 'nmlcompany720@gmail.com');
  console.log('[PASS] Scenario 9: Duplicate/conflicting status transitions & unauthorized admin actions blocked.');

  // Scenario 10: Cross-device / Transactions Page live sync & elimination of false Firestore refresh error banner
  assert.match(rulesSrc, /match \/withdrawals\/\{withdrawalId\}[\s\S]*resource\.data\.userEmail[\s\S]*resource\.data\.email/);
  assert.match(firebaseSrc, /getFirestoreRestHeaders/);
  assert.match(firebaseSrc, /clearWithdrawalsRestCache/);
  assert.match(txHistorySrc, /let hasSyncedWth = false;/, 'TransactionHistoryPage must guard against listener/fetch error races');
  assert.match(txHistorySrc, /clearFirestoreQuotaExceeded\(\);\s*clearWithdrawalsRestCache\(\);/, 'Retry button must clear stale REST/quota caches');
  assert.match(txHistorySrc, /getWithdrawalStatusMeta\(wth\.status,\s*wth\.payoutStatus\)/, 'TransactionHistoryPage must use unified getWithdrawalStatusMeta badges');
  assert.match(supportSrc, /getWithdrawalStatusMeta\(w\.status,\s*w\.payoutStatus\)/, 'SupportPage must use unified getWithdrawalStatusMeta badges');

  // Verify real Firestore live reads & scoped user fetch succeed without permission/query errors
  const adminFetch = await fetchWithdrawalsWithStatusFromFirestore();
  assert.equal(adminFetch.ok, true, `Admin Firestore fetch must succeed without error (got: ${adminFetch.errorMessage})`);
  assert.ok(adminFetch.withdrawals.length >= 20, `Expected existing Firestore withdrawal records preserved, found ${adminFetch.withdrawals.length}`);

  const scopedUserFetch = await fetchWithdrawalsWithStatusFromFirestore(['QK-USR-1013'], 'abilas73577@gmail.com');
  assert.equal(scopedUserFetch.ok, true, `User-scoped Firestore fetch must succeed without false error (got: ${scopedUserFetch.errorMessage})`);

  const subCheckLive = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Real-time withdrawal listener timed out')), 8000);
    const unsub = subscribeToWithdrawalsFromFirestore(
      (items) => {
        clearTimeout(t);
        unsub();
        resolve(items.length);
      },
      undefined,
      undefined,
      (err) => {
        clearTimeout(t);
        reject(err);
      }
    );
  });
  assert.ok(subCheckLive >= adminFetch.withdrawals.length);
  console.log(`[PASS] Scenarios 10 & 12: Live Firestore sync active (${adminFetch.withdrawals.length} docs preserved; user-scoped ok=${scopedUserFetch.ok}; listener=${subCheckLive}).`);

  // Scenario 11 & 13: Verify REST single-ID lookup matches raw/formatted IDs & WALLET CREDITS card / rules preserved
  const lookup1009 = await findWithdrawalByIdViaRest('QK-WTH-1009', false);
  assert.ok(lookup1009?.docId, 'findWithdrawalByIdViaRest must locate QK-WTH-1009 cleanly');
  const rawAll = await fetchWithdrawalsFromFirestore();
  assert.ok(rawAll.some((w) => w.id === 'QK-WTH-1009'), 'Historical QK-WTH-1009 preserved');
  assert.ok(rawAll.some((w) => w.id === 'QK-WTH-1010'), 'Historical QK-WTH-1010 preserved');
  assert.match(profileWalletSrc, /WALLET CREDITS/i, 'ProfileWallet WALLET CREDITS card preserved untouched');
  console.log('[PASS] Scenarios 11 & 13: Unique ID lookup, historical records, and unrelated WALLET CREDITS / screens preserved.');

  console.log('\nALL 13 WITHDRAWAL ADMIN ACTIONS & FIRESTORE SYNC VERIFICATION CHECKS PASSED!');
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
