import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore';
import { serverDb } from '../server/db';
import {
  allocateGlobalSequentialWithdrawalId as allocateViaServerService,
  extractSequentialWithdrawalNumber
} from '../server/withdrawalSequenceService';
import { apiRouter } from '../server/routes';
import {
  allocateGlobalSequentialWithdrawalIdViaFirestore,
  fetchWithdrawalsFromFirestore
} from '../src/firebase';
import { contestBackend } from '../src/backend/contestEngine';
import { formatWithdrawalId, getNextWithdrawalId, getWithdrawalStatusMeta } from '../src/utils/depositUtils';
import { WithdrawalRequest } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART FINAL FIX TEST: LIVE STATUS UI REMOVAL & GLOBAL SEQUENTIAL WTH IDS');
  console.log('==============================================================================\n');

  const txHistorySrc = readSrc('src/components/TransactionHistoryPage.tsx');
  const withdrawalPageSrc = readSrc('src/components/WithdrawalPage.tsx');
  const appSrc = readSrc('src/App.tsx');
  const firebaseSrc = readSrc('src/firebase.ts');
  const routesSrc = readSrc('server/routes.ts');

  // ============================================================================
  // TASK 1 VERIFICATION: "Live status reconnecting" & Refresh Icon Removed cleanly
  // ============================================================================
  assert.ok(
    !txHistorySrc.includes('Live status reconnecting'),
    'TransactionHistoryPage.tsx must completely remove "Live status reconnecting" text'
  );
  assert.ok(
    !txHistorySrc.includes('RefreshCw') && !txHistorySrc.includes('Refresh live status'),
    'TransactionHistoryPage.tsx must completely remove Refresh icon and Refresh button'
  );
  assert.ok(
    !txHistorySrc.includes('Unable to refresh live status from Firestore.'),
    'TransactionHistoryPage.tsx must not contain red Firestore error banner'
  );
  assert.match(txHistorySrc, /subscribeToWithdrawalsFromFirestore/, 'Real-time Firestore withdrawal listener must stay active');
  assert.match(txHistorySrc, /fetchWithdrawalsWithStatusFromFirestore/, 'Withdrawal status sync fetcher must stay active');
  assert.match(txHistorySrc, /scheduleControlledRetry/, 'Automatic background retry must stay active');
  assert.match(txHistorySrc, /handleOnlineReconnect/, 'Online reconnect sync must stay active');
  console.log('[PASS] TASK 1: "Live status reconnecting" & Refresh button/space removed; Firestore listeners & auto-sync remain active.');

  // ============================================================================
  // TASK 2 CODE ARCHITECTURE VERIFICATION: No client-side/random/timestamp IDs
  // ============================================================================
  assert.ok(
    !withdrawalPageSrc.includes('getNextWithdrawalId'),
    'WithdrawalPage.tsx must NOT generate sequential or random withdrawal IDs client-side'
  );
  assert.ok(
    !appSrc.includes('getNextWithdrawalId'),
    'App.tsx must NOT generate sequential or random withdrawal IDs client-side'
  );
  assert.ok(
    !firebaseSrc.includes('100000 + Math.floor(Math.random()') &&
    !firebaseSrc.includes('QK-WTH-${Date.now()}'),
    'firebase.ts must NOT fall back to Math.random() or Date.now() for withdrawal IDs'
  );
  assert.match(routesSrc, /\/withdrawals\/allocate-id/, 'server/routes.ts must expose POST /api/withdrawals/allocate-id');

  // Sequence extractor & legacy-ID filtering sanity checks
  assert.equal(extractSequentialWithdrawalNumber('QK-WTH-1001'), 1001);
  assert.equal(extractSequentialWithdrawalNumber('QK-WTH-1017'), 1017);
  assert.equal(extractSequentialWithdrawalNumber('QK-WTH-775504'), 0, 'Legacy 6-digit random ID must be ignored');
  assert.equal(extractSequentialWithdrawalNumber('QK-WTH-765515'), 0, 'Legacy 6-digit random ID must be ignored');
  assert.equal(extractSequentialWithdrawalNumber('WTH-765497-960'), 0, 'Legacy WTH-random ID must be ignored');
  assert.equal(extractSequentialWithdrawalNumber('QK-WTH-1789924463961'), 0, 'Legacy timestamp ID must be ignored');
  assert.equal(
    getNextWithdrawalId([{ id: 'QK-WTH-775504' }, { id: 'QK-WTH-765515' }]),
    'QK-WTH-1001',
    'Client helper fallback must also ignore 6-digit random IDs'
  );
  assert.equal(
    getNextWithdrawalId([{ id: 'QK-WTH-1017' }, { id: 'QK-WTH-765515' }]),
    'QK-WTH-1018'
  );

  // ============================================================================
  // TASK 2 TEST CASES 1–8 AGAINST REAL FIRESTORE ATOMIC TRANSACTIONS
  // Uses isolated /settings/__test_* counter docs and read-only /withdrawals checks
  // so zero fake withdrawal documents are written and production settings/withdrawal_counter is untouched.
  // ============================================================================
  const runSuffix = `${Date.now()}`;
  const cleanCounterDocId = `__test_wth_counter_clean_${runSuffix}`;
  const prodBootstrapCounterDocId = `__test_wth_counter_prod_${runSuffix}`;

  const makeWthRecord = (id: string, uid: string, email: string, amount: number): WithdrawalRequest => ({
    id,
    requestId: id,
    ownerUid: uid,
    userId: uid,
    userName: uid,
    userEmail: email,
    email,
    phone: '9876543210',
    accountHolderName: uid,
    accountNumber: '123456789012',
    ifscCode: 'SBIN0001234',
    amount,
    timestamp: '2026-11-23 | 10:00:00 AM',
    date: '2026-11-23',
    createdAt: new Date().toISOString(),
    status: 'pending',
    walletDeducted: true,
    walletRefunded: false
  });

  try {
    // Seed isolated clean baseline counter at 1000 (represents fresh counter before 1001..1005)
    await setDoc(doc(serverDb, 'settings', cleanCounterDocId), {
      lastWithdrawalNumber: 1000,
      lastAssignedId: 'QK-WTH-1000',
      updatedAt: new Date().toISOString()
    });

    // Test Case 1: Rahul submits a withdrawal request -> QK-WTH-1001
    const r1 = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: cleanCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(r1.withdrawalId, 'QK-WTH-1001', 'Case 1: Rahul first withdrawal must be QK-WTH-1001');
    const rahulReq1 = makeWthRecord(r1.withdrawalId, 'rahul_uid', 'rahul@quizkart.in', 100);
    console.log(`[PASS] Case 1: Rahul receives ${r1.withdrawalId}`);

    // Test Case 2: Vikas submits a withdrawal request -> QK-WTH-1002 (never restarts per user)
    const r2 = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: cleanCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(r2.withdrawalId, 'QK-WTH-1002', 'Case 2: Vikas withdrawal must continue globally to QK-WTH-1002');
    const vikasReq1 = makeWthRecord(r2.withdrawalId, 'vikas_uid', 'vikas@quizkart.in', 150);
    console.log(`[PASS] Case 2: Vikas receives ${r2.withdrawalId} (global sequence preserved across users)`);

    // Test Case 3: Rahul submits another withdrawal request -> QK-WTH-1003
    const r3 = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: cleanCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(r3.withdrawalId, 'QK-WTH-1003', 'Case 3: Rahul second withdrawal must be QK-WTH-1003');
    const rahulReq2 = makeWthRecord(r3.withdrawalId, 'rahul_uid', 'rahul@quizkart.in', 200);
    console.log(`[PASS] Case 3: Rahul second request receives ${r3.withdrawalId}`);

    // Test Case 4: Two users submit simultaneously via Promise.all -> distinct sequential IDs (QK-WTH-1004, QK-WTH-1005)
    const [concA, concB] = await Promise.all([
      allocateViaServerService({
        firestore: serverDb,
        counterCollection: 'settings',
        counterDocId: cleanCounterDocId,
        withdrawalsCollection: 'withdrawals'
      }),
      allocateGlobalSequentialWithdrawalIdViaFirestore({
        counterCollection: 'settings',
        counterDocId: cleanCounterDocId,
        withdrawalsCollection: 'withdrawals'
      })
    ]);
    const concIds = [concA.withdrawalId, concB.withdrawalId].sort();
    assert.deepEqual(
      concIds,
      ['QK-WTH-1004', 'QK-WTH-1005'],
      `Case 4: Concurrent requests must produce distinct sequential IDs QK-WTH-1004 & QK-WTH-1005 (got ${concIds.join(', ')})`
    );
    console.log(`[PASS] Case 4: Concurrent Promise.all requests produced distinct IDs ${concA.withdrawalId} & ${concB.withdrawalId} (zero duplicates)`);

    // Collision guard check: next after 1005 skips existing live docs QK-WTH-1006..1010 -> lands on QK-WTH-1011
    const rSkipCollision = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: cleanCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(rSkipCollision.withdrawalId, 'QK-WTH-1011', 'Collision guard must skip existing QK-WTH-1006..1010 docs');
    console.log(`[PASS] Collision Guard: Existing docs QK-WTH-1006..1010 skipped automatically -> ${rSkipCollision.withdrawalId}`);

    // Test Case 8a (Real Production Bootstrap): Uninitialized counter inspects live /withdrawals (1006..1017 + 765504..765515)
    // and starts at 1017 + 1 = QK-WTH-1018 (ignoring legacy 6-digit IDs!)
    const prodBootRes = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: prodBootstrapCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(
      prodBootRes.withdrawalId,
      'QK-WTH-1018',
      `Case 8a: Uninitialized counter alongside QK-WTH-1017 & 765504..765515 must start cleanly at QK-WTH-1018 (got ${prodBootRes.withdrawalId})`
    );
    console.log(`[PASS] Case 8a: Uninitialized production counter bootstrapped from 1017 (ignoring 6-digit 765504..765515) -> ${prodBootRes.withdrawalId}`);

    // Concurrent contention on production-bootstrapped counter (1019 & 1020)
    const [pConc1, pConc2] = await Promise.all([
      allocateViaServerService({
        firestore: serverDb,
        counterCollection: 'settings',
        counterDocId: prodBootstrapCounterDocId,
        withdrawalsCollection: 'withdrawals'
      }),
      allocateGlobalSequentialWithdrawalIdViaFirestore({
        counterCollection: 'settings',
        counterDocId: prodBootstrapCounterDocId,
        withdrawalsCollection: 'withdrawals'
      })
    ]);
    assert.deepEqual([pConc1.withdrawalId, pConc2.withdrawalId].sort(), ['QK-WTH-1019', 'QK-WTH-1020']);

    // Test Case 5: Withdrawal rejection does NOT release/reuse ID; next request still increments (1021)
    const rejTransition = contestBackend.applyWithdrawalStatusTransition(500, rahulReq2, 'rejected');
    assert.equal(rejTransition.updatedWithdrawal.id, 'QK-WTH-1003');
    assert.equal(rejTransition.updatedWithdrawal.status, 'rejected');
    assert.equal(getWithdrawalStatusMeta(rejTransition.updatedWithdrawal.status).label, 'REJECTED');
    const rAfterReject = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: prodBootstrapCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(rAfterReject.withdrawalId, 'QK-WTH-1021', 'Case 5: Next withdrawal after rejection must increment monotonically');
    console.log(`[PASS] Case 5: Rejected ID never reused; next request received ${rAfterReject.withdrawalId}`);

    // Test Case 6: Withdrawal cancellation does NOT release/reuse ID; next request still increments (1022)
    const canTransition = contestBackend.applyWithdrawalStatusTransition(500, vikasReq1, 'cancelled');
    assert.equal(canTransition.updatedWithdrawal.id, 'QK-WTH-1002');
    assert.equal(canTransition.updatedWithdrawal.status, 'cancelled');
    assert.equal(getWithdrawalStatusMeta(canTransition.updatedWithdrawal.status).label, 'CANCELLED');
    const rAfterCancel = await allocateViaServerService({
      firestore: serverDb,
      counterCollection: 'settings',
      counterDocId: prodBootstrapCounterDocId,
      withdrawalsCollection: 'withdrawals'
    });
    assert.equal(rAfterCancel.withdrawalId, 'QK-WTH-1022', 'Case 6: Next withdrawal after cancellation must increment monotonically');
    console.log(`[PASS] Case 6: Cancelled ID never reused; next request received ${rAfterCancel.withdrawalId}`);

    // Test Case 7: Admin approval preserves original ID & updates status to SUCCESS
    const appTransition = contestBackend.applyWithdrawalStatusTransition(500, rahulReq1, 'approved');
    assert.equal(appTransition.updatedWithdrawal.id, 'QK-WTH-1001', 'Case 7: Approved ID must remain unchanged');
    assert.equal(appTransition.updatedWithdrawal.status, 'approved');
    assert.equal(
      getWithdrawalStatusMeta(appTransition.updatedWithdrawal.status, appTransition.updatedWithdrawal.payoutStatus).label,
      'SUCCESS'
    );
    console.log('[PASS] Case 7: Admin approval keeps original ID QK-WTH-1001 unchanged and status updates to SUCCESS.');

    // Verify existing counter cannot be overwritten on subsequent allocation
    const persistedCounterSnap = await getDoc(doc(serverDb, 'settings', prodBootstrapCounterDocId));
    assert.equal(Number(persistedCounterSnap.data()?.lastWithdrawalNumber), 1022);

    // Test Case 8b: Live production Firestore withdrawal records & production counter remain untouched (Read-Only check)
    const liveWithdrawals = await fetchWithdrawalsFromFirestore();
    assert.ok(liveWithdrawals.length >= 20, 'Existing Firestore withdrawal records must remain intact');
    const qk1009 = liveWithdrawals.find((w) => formatWithdrawalId(w.id) === 'QK-WTH-1009');
    const qk1017 = liveWithdrawals.find((w) => formatWithdrawalId(w.id) === 'QK-WTH-1017');
    const qk765515 = liveWithdrawals.find((w) => formatWithdrawalId(w.id) === 'QK-WTH-765515');
    assert.ok(qk1009 && qk1017 && qk765515, 'All historical sequential & legacy withdrawal records remain readable and untouched');
    console.log(`[PASS] Case 8b: Live Firestore holds ${liveWithdrawals.length} untouched historical records (QK-WTH-1009, QK-WTH-1017, QK-WTH-765515 preserved).`);

    // Express API validation check (ephemeral server on random port — does not mutate live counter on 400 cases)
    const testApp = express();
    testApp.use(express.json());
    testApp.use('/api', apiRouter);
    const server = http.createServer(testApp);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as any;
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const missingUserRes = await fetch(`${baseUrl}/api/withdrawals/allocate-id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 100 })
      });
      assert.equal(missingUserRes.status, 400, 'Backend API must reject unauthenticated/empty user allocation request');

      const badAmtRes = await fetch(`${baseUrl}/api/withdrawals/allocate-id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerUid: 'u1', userEmail: 'u1@q.in', amount: 5 })
      });
      assert.equal(badAmtRes.status, 400, 'Backend API must reject invalid withdrawal amount < ₹10');
      console.log('[PASS] Express API POST /api/withdrawals/allocate-id validation checks passed cleanly.');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await deleteDoc(doc(serverDb, 'settings', cleanCounterDocId)).catch(() => {});
    await deleteDoc(doc(serverDb, 'settings', prodBootstrapCounterDocId)).catch(() => {});
  }

  console.log('\nALL TASK 1 & TASK 2 VERIFICATION TESTS PASSED CLEANLY!');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
