import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { contestBackend } from '../src/backend/contestEngine';
import { submitWithdrawalTransaction } from '../src/firebase';
import { apiRouter } from '../server/routes';
import { WithdrawalRequest } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART VERIFICATION: POLICY LOCATION REMOVAL & MINIMUM WITHDRAWAL ₹100');
  console.log('==============================================================================\n');

  const legalSrc = readSrc('src/components/LegalPolicyPage.tsx');
  const withdrawalPageSrc = readSrc('src/components/WithdrawalPage.tsx');
  const withdrawModalSrc = readSrc('src/components/WithdrawModal.tsx');
  const contestEngineSrc = readSrc('src/backend/contestEngine.ts');
  const firebaseSrc = readSrc('src/firebase.ts');
  const appSrc = readSrc('src/App.tsx');

  // ============================================================================
  // CHECK 1–3: Privacy Policy & Terms & Conditions location removal + intact clauses
  // ============================================================================
  assert.ok(!legalSrc.includes('Jaipur'), 'LegalPolicyPage.tsx must contain no Jaipur reference');
  assert.ok(!legalSrc.includes('Rajasthan'), 'LegalPolicyPage.tsx must contain no Rajasthan reference');
  assert.ok(!legalSrc.includes('जयपुर'), 'LegalPolicyPage.tsx must contain no जयपुर reference');
  assert.ok(!legalSrc.includes('राजस्थान'), 'LegalPolicyPage.tsx must contain no राजस्थान reference');

  // Preserve key policy sections & headings in both EN and HI
  assert.ok(legalSrc.includes('Skill-Gaming Certification & Legal Status'));
  assert.ok(legalSrc.includes('Restricted States Statutory Notice & Forfeiture Policy'));
  assert.ok(legalSrc.includes('Account Deletion, 30-Day Lock & Governing Law'));
  assert.ok(legalSrc.includes('Strict Data Privacy, Encryption & Zero Marketing Sharing'));
  assert.ok(legalSrc.includes('Legal Compliance & Grievance Redressal'));
  assert.ok(legalSrc.includes('Please visit Customer Support and create a ticket to reach out to us.') || legalSrc.includes('please visit Customer Support and create a ticket to reach out to us.'));
  assert.ok(legalSrc.includes('exclusive jurisdiction of competent courts.'));
  assert.ok(legalSrc.includes('सक्षम न्यायालय होंगे।'));
  console.log('[PASS] Checks 1–3: Location references removed from Terms & Privacy Policy (EN/HI); all other clauses preserved.');

  // ============================================================================
  // CHECK 4: Min ₹100 - Max ₹5000 Display & Zero Legacy Min ₹10 Strings
  // ============================================================================
  assert.ok(withdrawalPageSrc.includes('Min ₹100 - Max ₹5000'), 'WithdrawalPage must display Min ₹100 - Max ₹5000');
  assert.ok(withdrawModalSrc.includes('Min ₹100 - Max ₹5000'), 'WithdrawModal must display Min ₹100 - Max ₹5000');
  assert.ok(!withdrawalPageSrc.includes('Min ₹10 - Max ₹5000'), 'WithdrawalPage must NOT display Min ₹10 - Max ₹5000');
  assert.ok(!withdrawModalSrc.includes('Min ₹10 - Max ₹5000'), 'WithdrawModal must NOT display Min ₹10 - Max ₹5000');
  assert.ok(!withdrawalPageSrc.includes('Minimum withdrawal amount is ₹10.'));
  assert.ok(!withdrawModalSrc.includes('Minimum withdrawal amount is ₹10.'));
  assert.ok(!firebaseSrc.includes('Minimum withdrawal amount is ₹10.'));
  assert.ok(!appSrc.includes('Minimum withdrawal amount is ₹10.'));
  assert.equal(contestBackend.MINIMUM_WITHDRAWAL_RUPEES, 100);
  assert.equal(contestBackend.MAXIMUM_WITHDRAWAL_RUPEES, 5000);
  console.log('[PASS] Check 4: UI and backend limit updated to Min ₹100 - Max ₹5000.');

  const uid = 'UID_MIN100_TEST';
  const email = 'min100tester@quizkart.in';

  // Helper to seed confirmed ₹300 settled prize
  const seedWinnings = (amountRupees: number) => {
    contestBackend.resetForTesting();
    contestBackend.addFinancialLedgerRecord({
      transactionId: `PAYOUT-TEST-${amountRupees}`,
      contestId: `CONTEST-${amountRupees}`,
      entryId: `ENTRY-${amountRupees}`,
      ownerUid: uid,
      userEmail: email,
      type: 'PRIZE_PAYOUT',
      status: 'COMPLETED',
      amountPaise: Math.round(amountRupees * 100),
      amountRupees,
      timestamp: new Date().toISOString(),
      timestampMs: Date.now() - 1000
    });
  };

  // ============================================================================
  // CHECK 5: Requests below ₹100 (₹10, ₹20, ₹50, ₹99) rejected everywhere
  // ============================================================================
  seedWinnings(300);
  for (const invalidAmt of [10, 20, 50, 99]) {
    const res = contestBackend.validateAndSubmitWithdrawal({ amount: invalidAmt }, uid, email, [], 300, 300);
    assert.equal(res.success, false, `₹${invalidAmt} must be rejected`);
    assert.equal(res.error, 'Minimum withdrawal amount is ₹100.');

    const dedRes = contestBackend.applyWithdrawalDeduction(300, {
      id: '',
      userName: 'Tester',
      userEmail: email,
      phone: '9999999999',
      accountHolderName: 'Tester',
      accountNumber: '123456789012',
      ifscCode: 'SBIN0001234',
      amount: invalidAmt,
      timestamp: 'now',
      status: 'pending'
    });
    assert.equal(dedRes.success, false, `applyWithdrawalDeduction must reject ₹${invalidAmt}`);
    assert.equal(dedRes.nextWalletBalance, 300, `Wallet must remain ₹300 when ₹${invalidAmt} is rejected`);
  }

  // Trusted Firestore transaction entrypoint rejects ₹99 without touching Firestore
  const txReject99 = await submitWithdrawalTransaction(
    {
      id: '',
      ownerUid: uid,
      userId: uid,
      userName: 'Tester',
      userEmail: email,
      email,
      phone: '9999999999',
      accountHolderName: 'Tester',
      accountNumber: '123456789012',
      ifscCode: 'SBIN0001234',
      amount: 99,
      timestamp: '2026-11-23 | 10:00:00 AM',
      status: 'pending'
    },
    { uid, email, walletBalance: 300, totalWonAmount: 300 }
  );
  assert.equal(txReject99.success, false);
  assert.equal(txReject99.error, 'Minimum withdrawal amount is ₹100.');
  console.log('[PASS] Check 5: ₹10, ₹20, ₹50, ₹99 requests strictly rejected cleanly without wallet deduction.');

  // ============================================================================
  // CHECK 6 & 7: ₹100 and ₹150 accepted when eligible winnings >= requested amount
  // ============================================================================
  seedWinnings(100);
  const res100Exact = contestBackend.validateAndSubmitWithdrawal({ amount: 100 }, uid, email, [], 100, 100);
  assert.equal(res100Exact.success, true, '₹100 request with ₹100 eligible winnings must succeed');
  const ded100 = contestBackend.applyWithdrawalDeduction(100, {
    id: 'QK-WTH-9001',
    userName: 'Tester',
    userEmail: email,
    phone: '9999999999',
    accountHolderName: 'Tester',
    accountNumber: '123456789012',
    ifscCode: 'SBIN0001234',
    amount: 100,
    timestamp: 'now',
    status: 'pending'
  });
  assert.equal(ded100.success, true);
  assert.equal(ded100.nextWalletBalance, 0);

  seedWinnings(300);
  const res150 = contestBackend.validateAndSubmitWithdrawal({ amount: 150 }, uid, email, [], 300, 300);
  assert.equal(res150.success, true, '₹150 request with ₹300 eligible winnings must succeed');

  seedWinnings(6000);
  const res5000 = contestBackend.validateAndSubmitWithdrawal({ amount: 5000 }, uid, email, [], 6000, 6000);
  assert.equal(res5000.success, true, '₹5000 max request must succeed');
  const res5001 = contestBackend.validateAndSubmitWithdrawal({ amount: 5001 }, uid, email, [], 6000, 6000);
  assert.equal(res5001.success, false, '₹5001 above max must be rejected');
  console.log('[PASS] Checks 6–7: ₹100, ₹150, and ₹5000 accepted with sufficient winnings; ₹5001 rejected.');

  // ============================================================================
  // CHECK 8 & 9: Eligible balance <= ₹99 rejected + Deposited funds non-withdrawable
  // ============================================================================
  seedWinnings(80);
  const resLowBal100 = contestBackend.validateAndSubmitWithdrawal({ amount: 100 }, uid, email, [], 80, 280); // ₹200 deposit + ₹80 won
  assert.equal(resLowBal100.success, false, '₹100 request with only ₹80 eligible winnings (+₹200 deposit) must fail');
  assert.equal(resLowBal100.error, 'Minimum ₹100 eligible winnings are required to withdraw.');

  seedWinnings(99);
  const resLowBal99 = contestBackend.validateAndSubmitWithdrawal({ amount: 100 }, uid, email, [], 99, 99);
  assert.equal(resLowBal99.success, false, '₹100 request with ₹99 eligible winnings must fail');
  assert.equal(resLowBal99.error, 'Minimum ₹100 eligible winnings are required to withdraw.');

  // Pure deposit ₹1000, ₹0 winnings
  contestBackend.resetForTesting();
  const depOnlyRes = contestBackend.validateAndSubmitWithdrawal({ amount: 100 }, uid, email, [], 0, 1000);
  assert.equal(depOnlyRes.success, false, 'Pure deposit wallet cannot withdraw ₹100');
  assert.equal(depOnlyRes.error, 'Minimum ₹100 eligible winnings are required to withdraw.');
  console.log('[PASS] Checks 8–9: Eligible balance <= ₹99 rejected cleanly & deposited funds remain non-withdrawable.');

  // ============================================================================
  // CHECK 10: Quick buttons [100, 250, 500, 1000] & Express API validation >= ₹100
  // ============================================================================
  assert.ok(withdrawalPageSrc.includes('[100, 250, 500, 1000]'));
  assert.ok(withdrawModalSrc.includes('[100, 250, 500, 1000]'));
  assert.ok(withdrawalPageSrc.includes('Minimum ₹100 eligible winnings are required to withdraw.'));
  assert.ok(withdrawModalSrc.includes('Minimum ₹100 eligible winnings are required to withdraw.'));
  assert.ok(contestEngineSrc.includes('MINIMUM_WITHDRAWAL_RUPEES = 100'));

  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api', apiRouter);
  const server = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = server.address() as any;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const res99 = await fetch(`${baseUrl}/api/withdrawals/allocate-id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerUid: uid, userEmail: email, amount: 99 })
    });
    assert.equal(res99.status, 400, 'Express backend route must reject ₹99 withdrawal allocation request');
    const json99 = await res99.json() as any;
    assert.match(String(json99.error || ''), /₹100/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log('[PASS] Check 10: Quick preset buttons preserved and server route /api/withdrawals/allocate-id rejects ₹99.');

  console.log('\nALL POLICY LOCATION REMOVAL & MINIMUM ₹100 WITHDRAWAL CHECKS PASSED!');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
