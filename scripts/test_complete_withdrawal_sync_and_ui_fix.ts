import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { contestBackend } from '../src/backend/contestEngine';
import {
  fetchWithdrawalsFromFirestore,
  fetchWithdrawalsWithStatusFromFirestore,
  subscribeToWithdrawalsFromFirestore
} from '../src/firebase';
import { getWithdrawalStatusMeta, formatWithdrawalId } from '../src/utils/depositUtils';
import { WithdrawalRequest } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART: COMPLETE WITHDRAWAL SYNC, BADGE NORMALIZATION & UI LAYOUT TEST (A–I)');
  console.log('==============================================================================\n');

  const depositUtilsSrc = readSrc('src/utils/depositUtils.ts');
  const txHistorySrc = readSrc('src/components/TransactionHistoryPage.tsx');
  const adminSrc = readSrc('src/components/AdminPage.tsx');
  const tabSrc = readSrc('src/components/WithdrawalApprovalsTab.tsx');
  const firebaseSrc = readSrc('src/firebase.ts');

  const uid = 'UID_COMPLETE_TEST_1';
  const email = 'completeuser@quizkart.in';

  const makePendingWth = (id: string, amount: number): WithdrawalRequest => ({
    id,
    requestId: id,
    firestoreDocId: id,
    ownerUid: uid,
    userId: uid,
    userName: 'Complete User',
    userEmail: email,
    email,
    phone: '9876543210',
    accountHolderName: 'Complete User',
    accountNumber: '123456789012',
    ifscCode: 'SBIN0001234',
    amount,
    timestamp: '2026-11-22 | 12:30:10 PM',
    date: '2026-11-22',
    createdAt: '2026-11-22T07:00:10.000Z',
    status: 'pending',
    walletDeducted: true,
    walletRefunded: false
  });

  // ============================================================================
  // TEST A: User Submits New Withdrawal Request -> PENDING (Yellow Badge)
  // ============================================================================
  contestBackend.resetForTesting();
  const pendingMeta = getWithdrawalStatusMeta('pending');
  assert.equal(pendingMeta.label, 'PENDING');
  assert.match(pendingMeta.badgeClass, /bg-amber-100/);
  assert.match(pendingMeta.badgeClass, /text-amber-900/);
  console.log('[PASS] TEST A: Newly submitted withdrawal displays PENDING in yellow badge.');

  // ============================================================================
  // TEST B: Admin Clicks Approve -> Firestore SUCCESS + Green Badge, Zero "APPROVED / PROCESSING"
  // ============================================================================
  const pendingReq = makePendingWth('QK-WTH-765515', 100);
  const approveRes = contestBackend.applyWithdrawalStatusTransition(400, pendingReq, 'approved');
  assert.equal(approveRes.changed, true);
  assert.equal(approveRes.refunded, false);
  assert.equal(approveRes.nextWalletBalance, 400, 'Approval must not deduct wallet twice');
  assert.equal(approveRes.updatedWithdrawal.status, 'approved');
  assert.equal(approveRes.updatedWithdrawal.payoutStatus, 'completed');
  assert.ok(Boolean(approveRes.updatedWithdrawal.approvedAt));
  assert.ok(Boolean(approveRes.updatedWithdrawal.completedAt));

  const successMeta = getWithdrawalStatusMeta(
    approveRes.updatedWithdrawal.status,
    approveRes.updatedWithdrawal.payoutStatus
  );
  assert.equal(successMeta.label, 'SUCCESS');
  assert.match(successMeta.badgeClass, /bg-emerald-100/);
  assert.match(successMeta.badgeClass, /text-emerald-800/);

  // Ensure legacy 'approved' + 'processing' records ALSO normalize cleanly to SUCCESS
  const legacyApprovedMeta = getWithdrawalStatusMeta('approved', 'processing');
  assert.equal(legacyApprovedMeta.label, 'SUCCESS');
  assert.match(legacyApprovedMeta.badgeClass, /bg-emerald-100/);
  assert.equal(getWithdrawalStatusMeta('completed').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('success').label, 'SUCCESS');
  assert.equal(getWithdrawalStatusMeta('paid').label, 'SUCCESS');
  assert.ok(
    !depositUtilsSrc.includes('APPROVED / PROCESSING') &&
    !txHistorySrc.includes('APPROVED / PROCESSING') &&
    !adminSrc.includes('APPROVED / PROCESSING') &&
    !tabSrc.includes('APPROVED / PROCESSING'),
    'APPROVED / PROCESSING must not exist anywhere in UI/mapping'
  );
  console.log('[PASS] TEST B: Admin Approve maps to SUCCESS (light-green bg / dark-green text) & removes APPROVED / PROCESSING.');

  // ============================================================================
  // TEST C: Admin Clicks Reject -> REJECTED (Red Badge) + Single Refund
  // ============================================================================
  const rejectRes = contestBackend.applyWithdrawalStatusTransition(400, pendingReq, 'rejected');
  assert.equal(rejectRes.changed, true);
  assert.equal(rejectRes.refunded, true);
  assert.equal(rejectRes.nextWalletBalance, 500);
  assert.equal(rejectRes.updatedWithdrawal.status, 'rejected');
  const rejectMeta = getWithdrawalStatusMeta(rejectRes.updatedWithdrawal.status, rejectRes.updatedWithdrawal.payoutStatus);
  assert.equal(rejectMeta.label, 'REJECTED');
  assert.match(rejectMeta.badgeClass, /bg-rose-100/);
  assert.match(rejectMeta.badgeClass, /text-rose-800/);
  console.log('[PASS] TEST C: Admin Reject displays REJECTED in red badge & refunds once.');

  // ============================================================================
  // TEST D: Admin Clicks Cancel -> CANCELLED (Neutral Grey Badge) + Single Refund
  // ============================================================================
  const cancelRes = contestBackend.applyWithdrawalStatusTransition(400, pendingReq, 'cancelled');
  assert.equal(cancelRes.changed, true);
  assert.equal(cancelRes.refunded, true);
  assert.equal(cancelRes.nextWalletBalance, 500);
  assert.equal(cancelRes.updatedWithdrawal.status, 'cancelled');
  const cancelMeta = getWithdrawalStatusMeta(cancelRes.updatedWithdrawal.status, cancelRes.updatedWithdrawal.payoutStatus);
  assert.equal(cancelMeta.label, 'CANCELLED');
  assert.match(cancelMeta.badgeClass, /bg-slate-100/);
  assert.match(cancelMeta.badgeClass, /text-slate-700/);
  console.log('[PASS] TEST D: Admin Cancel displays CANCELLED in neutral grey badge & refunds once.');

  // ============================================================================
  // TEST E & F: Live Firestore Sync + Reconnect Backoff + Persistence Check
  // ============================================================================
  assert.match(firebaseSrc, /scheduleControlledRetry/);
  assert.match(firebaseSrc, /addEventListener\('online'/);
  assert.match(firebaseSrc, /removeEventListener\('online'/);
  assert.match(firebaseSrc, /clearRetryTimer/);
  assert.match(firebaseSrc, /executeScopedRestRunQuery[\s\S]*401[\s\S]*403/);
  assert.match(firebaseSrc, /if \(isScoped && !isSignedAdmin\)[\s\S]*return \{ withdrawals: \[\], ok: false \}/);

  const liveAll = await fetchWithdrawalsFromFirestore();
  assert.ok(Array.isArray(liveAll) && liveAll.length >= 20, 'Live Firestore withdrawals must remain intact');

  const liveUserFetch = await fetchWithdrawalsWithStatusFromFirestore(['QK-USR-1013'], 'abilas73577@gmail.com');
  assert.equal(liveUserFetch.ok, true, `Scoped user fetch succeeded cleanly (${liveUserFetch.errorMessage || 'ok'})`);

  const listenerCount = await new Promise<number>((resolve, reject) => {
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
  assert.ok(listenerCount >= 20);
  console.log(`[PASS] TEST E & F: Live Firestore sync & scoped query rules active (${liveAll.length} docs, listener=${listenerCount}).`);

  // ============================================================================
  // TEST G: Existing Historical Records Preservation Check
  // ============================================================================
  const qk1009 = liveAll.find((w) => w.id === 'QK-WTH-1009');
  const qk1010 = liveAll.find((w) => w.id === 'QK-WTH-1010');
  assert.ok(qk1009 && qk1010, 'Historical withdrawal records QK-WTH-1009 and QK-WTH-1010 must remain untouched');
  assert.equal(formatWithdrawalId(qk1009.id), 'QK-WTH-1009');
  console.log(`[PASS] TEST G: Historical records preserved intact (1009=${qk1009.status}, 1010=${qk1010.status}).`);

  // ============================================================================
  // TEST H: Withdrawal Card Dimensions & Status Alignment Match Deposit Card Reference
  // ============================================================================
  const depTabSection = txHistorySrc.slice(
    txHistorySrc.indexOf('paginatedList.map((dep, idx)'),
    txHistorySrc.indexOf('paginatedList.map((wth, idx)')
  );
  const wthTabSection = txHistorySrc.slice(txHistorySrc.indexOf('paginatedList.map((wth, idx)'));
  assert.ok(
    depTabSection.includes('p-3.5 sm:p-4 rounded-2xl border border-slate-200 bg-white hover:bg-white hover:border-slate-300 transition-all flex items-center justify-between gap-2.5 sm:gap-4') &&
    wthTabSection.includes('p-3.5 sm:p-4 rounded-2xl border border-slate-200 bg-white hover:bg-white hover:border-slate-300 transition-all flex items-center justify-between gap-2.5 sm:gap-4'),
    'Withdrawal card outer container must match Deposit card padding, radius, border, and flex layout exactly'
  );
  assert.ok(
    depTabSection.includes('space-y-1.5 min-w-0 flex-1') &&
    wthTabSection.includes('space-y-1.5 min-w-0 flex-1') &&
    depTabSection.includes('flex flex-wrap items-center gap-x-2 gap-y-1') &&
    wthTabSection.includes('flex flex-wrap items-center gap-x-2 gap-y-1') &&
    wthTabSection.includes('shrink-0 flex items-center') &&
    wthTabSection.includes('inline-flex items-center justify-center px-2.5 sm:px-3 py-1 rounded-full text-[10px] sm:text-[11px] font-black uppercase tracking-wider whitespace-nowrap select-none'),
    'Withdrawal card spacing and badge alignment must match Deposit card reference cleanly'
  );
  console.log('[PASS] TEST H: Withdrawal card dimensions, internal spacing, and badge alignment match Deposit card layout.');

  // ============================================================================
  // TEST I: Zero Persistent Red "Unable to refresh live status from Firestore." Banner
  // ============================================================================
  assert.ok(
    !txHistorySrc.includes('Unable to refresh live status from Firestore.'),
    'Red error banner string must be completely removed from TransactionHistoryPage'
  );
  assert.match(txHistorySrc, /scheduleControlledRetry/, 'TransactionHistoryPage must auto-retry transient disconnects smoothly');
  assert.match(txHistorySrc, /window\.addEventListener\('online', handleOnlineReconnect\)/, 'TransactionHistoryPage must auto-recover on network reconnect');
  console.log('[PASS] TEST I: Red Firestore error banner eliminated & automatic silent reconnect recovery verified.');

  console.log('\nALL COMPLETE WITHDRAWAL SYNCHRONIZATION & UI TESTS PASSED (A–I)!');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
