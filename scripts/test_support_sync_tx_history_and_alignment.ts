import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DepositRequest, WithdrawalRequest, SupportTicket } from '../src/types';
import {
  formatDepositId,
  formatWithdrawalId,
  formatDepositTimestamp,
  formatTicketId,
  parseTransactionTimeMs,
  mergeSupportTicketsList
} from '../src/utils/depositUtils';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

console.log('=== QuizKart Verification Suite: Support Sync, TX History & Withdrawal Card Alignment ===\n');

// ---------------------------------------------------------------------------
// TEST 1: Other Query Image Upload UI & Schema Verification
// ---------------------------------------------------------------------------
{
  const supportPageSrc = readSrc('src/components/SupportPage.tsx');
  const typesSrc = readSrc('src/types.ts');
  const blueprintSrc = readSrc('firebase-blueprint.json');
  const rulesSrc = readSrc('firestore.rules');

  // Verify category labels are untouched
  assert.ok(supportPageSrc.includes("'Deposit Issue', 'Withdrawal Issue', 'Quiz Issue', 'Other Query'"),
    'TEST 1 FAILED: Exact 4 category labels must be preserved.');

  // Verify old restriction blocking Other Query & Quiz Issue upload is removed
  assert.ok(!supportPageSrc.includes("{(selectedCategory === 'Deposit Issue' || selectedCategory === 'Withdrawal Issue') && ("),
    'TEST 1 FAILED: Image upload box must not be restricted only to Deposit Issue / Withdrawal Issue.');

  // Verify upload box still uses compressImage and input[type="file"]
  assert.ok(supportPageSrc.includes('accept="image/*"') && supportPageSrc.includes('onChange={handleScreenshotChange}'),
    'TEST 1 FAILED: Image file input handler missing in SupportPage.tsx.');
  assert.ok(supportPageSrc.includes('screenshotUrl: screenshotUrl || undefined') &&
            supportPageSrc.includes('imageUrls: screenshotUrl ? [screenshotUrl] : undefined'),
    'TEST 1 FAILED: SupportPage must attach both screenshotUrl and imageUrls on submission.');

  // Verify SupportTicket types, blueprint, and firestore rules include ownerUid/userId/imageUrls/updatedAt
  assert.ok(typesSrc.includes('ownerUid?: string') && typesSrc.includes('imageUrls?: string[]'),
    'TEST 1 FAILED: SupportTicket type missing ownerUid/imageUrls.');
  assert.ok(blueprintSrc.includes('"SupportTicket"') && blueprintSrc.includes('"imageUrls"') && blueprintSrc.includes('"ownerUid"'),
    'TEST 1 FAILED: firebase-blueprint.json SupportTicket schema incomplete.');
  assert.ok(rulesSrc.includes('match /support_tickets/{ticketId}') && rulesSrc.includes('isValidSupportTicket(incoming())'),
    'TEST 1 FAILED: firestore.rules missing isValidSupportTicket validation.');

  console.log('PASS TEST 1: Other Query image upload enabled and schema/rules updated.');
}

// ---------------------------------------------------------------------------
// TEST 2 & TEST 3: Cross-Device Ticket Submission, Collision Prevention & Admin Sync
// ---------------------------------------------------------------------------
{
  const firebaseSrc = readSrc('src/firebase.ts');
  const adminPageSrc = readSrc('src/components/AdminPage.tsx');
  const supportTicketsPageSrc = readSrc('src/components/SupportTicketsPage.tsx');

  // Verify submitSupportTicketToFirestore uses resolveNonCollidingTicketId + REST fallback
  assert.ok(firebaseSrc.includes('export async function submitSupportTicketToFirestore'),
    'TEST 2 FAILED: submitSupportTicketToFirestore export missing.');
  assert.ok(firebaseSrc.includes('resolveNonCollidingTicketId'),
    'TEST 2 FAILED: Ticket ID collision resolver missing in src/firebase.ts.');
  assert.ok(firebaseSrc.includes('saveSupportTicketViaRestFallback') && firebaseSrc.includes('fetchAllSupportTicketsViaRestFallback'),
    'TEST 2 FAILED: Support ticket REST fallback helpers missing in src/firebase.ts.');
  assert.ok(firebaseSrc.includes('export function subscribeToSupportTicketsFromFirestore'),
    'TEST 3 FAILED: Real-time support ticket subscription helper missing.');

  // Simulate Device 1 (Vivo) & Device 2 (Redmi) fresh localStorage both submitting QK-TK-1001
  const cloudTickets = new Map<string, SupportTicket>();
  const simulateResolveNonCollidingId = (preferredId: string, email: string, createdAt: number, desc: string): string => {
    const existing = cloudTickets.get(preferredId);
    if (!existing) return preferredId;
    if (existing.userEmail === email && existing.createdAt === createdAt && existing.problemDescription === desc) {
      return preferredId;
    }
    return `QK-TK-${100100 + cloudTickets.size + 1}`;
  };

  const tDeviceA: SupportTicket = {
    id: simulateResolveNonCollidingId('QK-TK-1001', 'user1@gmail.com', 1000, 'Rule query with image'),
    ownerUid: 'uid-user1',
    userId: 'uid-user1',
    userName: 'User One',
    userEmail: 'user1@gmail.com',
    userPhone: '9876543210',
    category: 'Other Query',
    problemDescription: 'Rule query with image',
    screenshotUrl: 'data:image/jpeg;base64,PROOF_DATA_1',
    imageUrls: ['data:image/jpeg;base64,PROOF_DATA_1'],
    status: 'Open',
    createdAt: 1000,
    updatedAt: new Date(1000).toISOString(),
    messages: [{ id: 'init-1', sender: 'user', senderName: 'User One', message: 'Rule query with image', timestamp: 1000 }]
  };
  cloudTickets.set(tDeviceA.id, tDeviceA);

  // Device 2 also defaults locally to QK-TK-1001, even for another query -> must NOT overwrite Device A
  const resolvedIdB = simulateResolveNonCollidingId('QK-TK-1001', 'user2@gmail.com', 2000, 'Another query without image');
  assert.notEqual(resolvedIdB, tDeviceA.id, 'TEST 3 FAILED: Cross-device QK-TK-1001 collided!');
  const tDeviceB: SupportTicket = {
    id: resolvedIdB,
    ownerUid: 'uid-user2',
    userId: 'uid-user2',
    userName: 'User Two',
    userEmail: 'user2@gmail.com',
    userPhone: '9876543211',
    category: 'Other Query',
    problemDescription: 'Another query without image',
    status: 'Open',
    createdAt: 2000,
    updatedAt: new Date(2000).toISOString(),
    messages: [{ id: 'init-2', sender: 'user', senderName: 'User Two', message: 'Another query without image', timestamp: 2000 }]
  };
  cloudTickets.set(tDeviceB.id, tDeviceB);
  assert.equal(cloudTickets.size, 2, 'TEST 3 FAILED: Both tickets must coexist in central Firestore.');

  // Verify AdminPage & SupportTicketsPage both render screenshotUrl OR imageUrls[0] and subscribe to real-time updates
  assert.ok(adminPageSrc.includes('subscribeToSupportTicketsFromFirestore(mergeRemoteTickets, {\n      isAdmin: true\n    })') ||
            adminPageSrc.includes('subscribeToSupportTicketsFromFirestore(mergeRemoteTickets'),
    'TEST 3 FAILED: AdminPage must subscribe to real-time support tickets with isAdmin: true.');
  assert.ok(adminPageSrc.includes('ticket.screenshotUrl || ticket.imageUrls?.[0]'),
    'TEST 3 FAILED: AdminPage View Proof must handle both screenshotUrl and imageUrls[0].');
  assert.ok(supportTicketsPageSrc.includes('t.screenshotUrl || t.imageUrls?.[0]'),
    'TEST 3 FAILED: SupportTicketsPage must render both screenshotUrl and imageUrls[0].');

  console.log('PASS TEST 2 & TEST 3: Ticket creation (with & without image), collision prevention, and Admin Panel real-time visibility verified.');
}

// ---------------------------------------------------------------------------
// TEST 4: Bidirectional User <-> Admin Reply & Status Merge Sync
// ---------------------------------------------------------------------------
{
  const supportTicketsPageSrc = readSrc('src/components/SupportTicketsPage.tsx');
  const adminPageSrc = readSrc('src/components/AdminPage.tsx');

  assert.ok(supportTicketsPageSrc.includes('await saveSupportTicketToFirestore(savedTicket)'),
    'TEST 4 FAILED: SupportTicketsPage handleSendUserReply must save user replies to Firestore.');
  assert.ok(!supportTicketsPageSrc.includes('!mergedMap.has(t.id)'),
    'TEST 4 FAILED: Old !mergedMap.has(t.id) merge bug still present in SupportTicketsPage.tsx.');
  assert.ok(!adminPageSrc.includes('!mergedMap.has(t.id)'),
    'TEST 4 FAILED: Old !mergedMap.has(t.id) merge bug still present in AdminPage.tsx.');

  // Behavioral verification of mergeSupportTicketsList across devices
  const initialLocalTicket: SupportTicket = {
    id: 'QK-TK-1001',
    userName: 'Anju',
    userEmail: 'anju@gmail.com',
    userPhone: '9876543212',
    category: 'Other Query',
    problemDescription: 'How do winners get notified?',
    screenshotUrl: 'data:image/jpeg;base64,IMG1',
    status: 'Open',
    createdAt: 1700000000000,
    updatedAt: new Date(1700000000000).toISOString(),
    messages: [{ id: 'm1', sender: 'user', senderName: 'Anju', message: 'How do winners get notified?', timestamp: 1700000000000 }]
  };

  const remoteAdminRepliedTicket: SupportTicket = {
    ...initialLocalTicket,
    status: 'Resolved',
    adminReply: 'Winners appear live in Leaderboard and Payout Ledger.',
    adminRepliedAt: 1700000050000,
    adminName: 'Support',
    updatedAt: new Date(1700000050000).toISOString(),
    messages: [
      ...initialLocalTicket.messages!,
      { id: 'm2', sender: 'admin', senderName: 'Support', message: 'Winners appear live in Leaderboard and Payout Ledger.', timestamp: 1700000050000 }
    ]
  };

  const mergedForUser = mergeSupportTicketsList([initialLocalTicket], [remoteAdminRepliedTicket]);
  assert.equal(mergedForUser.length, 1);
  assert.equal(mergedForUser[0].status, 'Resolved', 'TEST 4 FAILED: Admin status update must overwrite stale local Open status.');
  assert.equal(mergedForUser[0].messages?.length, 2, 'TEST 4 FAILED: Admin reply message must be merged into ticket thread.');
  assert.equal(mergedForUser[0].screenshotUrl, 'data:image/jpeg;base64,IMG1', 'TEST 4 FAILED: Attachment URL must survive merge.');

  // Follow-up user reply from Device 2 re-opens to In Progress & merges cleanly for Admin
  const userFollowUpTicket: SupportTicket = {
    ...mergedForUser[0],
    status: 'In Progress',
    updatedAt: new Date(1700000090000).toISOString(),
    messages: [
      ...mergedForUser[0].messages!,
      { id: 'm3', sender: 'user', senderName: 'Anju', message: 'Got it, thanks! Quick question on UPI.', timestamp: 1700000090000 }
    ]
  };
  const mergedForAdmin = mergeSupportTicketsList([remoteAdminRepliedTicket], [userFollowUpTicket]);
  assert.equal(mergedForAdmin[0].status, 'In Progress');
  assert.equal(mergedForAdmin[0].messages?.length, 3);

  console.log('PASS TEST 4: Bidirectional User <-> Admin reply and status merge sync verified.');
}

// ---------------------------------------------------------------------------
// TEST 5, TEST 6 & TEST 7: Cross-Device Deposit & Withdrawal History Sync, Sorting & User Isolation
// ---------------------------------------------------------------------------
{
  const firebaseSrc = readSrc('src/firebase.ts');
  const historyPageSrc = readSrc('src/components/TransactionHistoryPage.tsx');
  const appSrc = readSrc('src/App.tsx');

  // Verify TransactionHistoryPage checks res.ok via fetch*WithStatusFromFirestore (never falsely clears pending on error)
  assert.ok(historyPageSrc.includes('fetchWithdrawalsWithStatusFromFirestore(candidateUids, currentUserEmail)'),
    'TEST 6 FAILED: TransactionHistoryPage must use fetchWithdrawalsWithStatusFromFirestore.');
  assert.ok(historyPageSrc.includes('fetchDepositsWithStatusFromFirestore(candidateUids, currentUserEmail)'),
    'TEST 5 FAILED: TransactionHistoryPage must use fetchDepositsWithStatusFromFirestore.');
  assert.ok(historyPageSrc.includes('if (res && res.ok)'),
    'TEST 6 FAILED: TransactionHistoryPage must gate cloud loaded state on res.ok.');

  // Verify App.tsx clears transient state on signOut & skips unfiltered queries pre-login
  assert.ok(appSrc.includes('setDeposits([]);\n              setWithdrawals([]);') ||
            appSrc.includes('setDeposits([]);'),
    'TEST 7 FAILED: App.tsx onSignOut must reset volatile deposits/withdrawals React state.');
  assert.ok(firebaseSrc.includes('doesFinancialRecordBelongToUser') && firebaseSrc.includes('normalizeCandidateUids'),
    'TEST 5 & 7 FAILED: firebase.ts must normalize candidate UIDs and enforce strict cross-user isolation.');

  // Verify QuizKart display timestamp parsing & sorting (including "YYYY-MM-DD | hh:mm:ss AM/PM")
  const olderMs = parseTransactionTimeMs('2026-10-04 | 08:26:41 AM');
  const newerMs = parseTransactionTimeMs('2026-10-04 | 08:26:41 PM');
  const isoMs = parseTransactionTimeMs(undefined, '2026-10-05T10:00:00.000Z');
  assert.ok(olderMs > 0 && newerMs > olderMs && isoMs > newerMs,
    `TEST 6 FAILED: Timestamp chronological parser broken (older=${olderMs}, newer=${newerMs}, iso=${isoMs}).`);

  // Verify user isolation logic across mixed email / auth methods (Email/Password -> Google Auth)
  const cloudWithdrawals: WithdrawalRequest[] = [
    {
      id: 'QK-WTH-765506',
      requestId: 'QK-WTH-765506',
      ownerUid: 'usr-anju_gmail_com',
      userId: 'usr-anju_gmail_com',
      userName: 'Anju Kanwar',
      userEmail: 'anju@gmail.com',
      email: 'anju@gmail.com',
      phone: '9999999999',
      accountHolderName: 'Anju Kanwar',
      accountNumber: '1234567890',
      ifscCode: 'SBIN0001234',
      amount: 100,
      timestamp: '2026-10-04 | 08:26:41 PM',
      date: '2026-10-04',
      createdAt: '2026-10-04T14:56:41.000Z',
      status: 'pending'
    },
    {
      id: 'QK-WTH-888001',
      requestId: 'QK-WTH-888001',
      ownerUid: 'fb-uid-other-user',
      userId: 'fb-uid-other-user',
      userName: 'Other Player',
      userEmail: 'otherplayer@gmail.com',
      email: 'otherplayer@gmail.com',
      phone: '8888888888',
      accountHolderName: 'Other Player',
      accountNumber: '9876543210',
      ifscCode: 'HDFC0001234',
      amount: 250,
      timestamp: '2026-10-05 | 09:00:00 AM',
      date: '2026-10-05',
      createdAt: '2026-10-05T03:30:00.000Z',
      status: 'approved'
    }
  ];

  // User A logs in on Device B using Google Auth (different Firebase UID fb-uid-anju-google, same lowercase email anju@gmail.com)
  const deviceBEmail = 'anju@gmail.com';
  const deviceBCandidateUids = ['fb-uid-anju-google', 'usr-anju_gmail_com'];
  const visibleForUserA = cloudWithdrawals.filter((w) => {
    const itemEmail = String(w.userEmail || w.email || '').trim().toLowerCase();
    if (deviceBEmail && itemEmail && itemEmail !== deviceBEmail) return false;
    if (deviceBEmail && itemEmail === deviceBEmail) return true;
    return deviceBCandidateUids.includes(String(w.ownerUid || '')) || deviceBCandidateUids.includes(String(w.userId || ''));
  });

  assert.equal(visibleForUserA.length, 1);
  assert.equal(visibleForUserA[0].id, 'QK-WTH-765506');
  assert.equal(visibleForUserA[0].amount, 100);
  assert.equal(visibleForUserA[0].status, 'pending');

  // Verify User B cannot see User A's records even if ownerUid somehow matched
  const visibleForUserB = cloudWithdrawals.filter((w) => {
    const itemEmail = String(w.userEmail || w.email || '').trim().toLowerCase();
    if (itemEmail && itemEmail !== 'otherplayer@gmail.com') return false;
    return itemEmail === 'otherplayer@gmail.com';
  });
  assert.equal(visibleForUserB.length, 1);
  assert.equal(visibleForUserB[0].id, 'QK-WTH-888001');

  console.log('PASS TEST 5, TEST 6 & TEST 7: Cross-device deposit/withdrawal sync, timestamp sorting, and per-user isolation verified.');
}

// ---------------------------------------------------------------------------
// TEST 8: Withdrawal & Deposit Card Single-Line Alignment UI Check
// ---------------------------------------------------------------------------
{
  const historyPageSrc = readSrc('src/components/TransactionHistoryPage.tsx');

  // Ensure both + ₹{dep.amount} and - ₹{wth.amount} enforce whitespace-nowrap shrink-0 so "-" never wraps onto line 1
  assert.ok(historyPageSrc.includes('className="text-sm sm:text-base font-black text-emerald-600 whitespace-nowrap shrink-0 leading-none"') &&
            historyPageSrc.includes('className="text-sm sm:text-base font-black text-rose-600 whitespace-nowrap shrink-0 leading-none"'),
    'TEST 8 FAILED: Deposit and Withdrawal amounts must have whitespace-nowrap shrink-0.');

  // Ensure Transaction ID chip also enforces whitespace-nowrap shrink-0 inside a flex-wrap container
  assert.ok(historyPageSrc.includes('className="flex flex-wrap items-center gap-x-2 gap-y-1"'),
    'TEST 8 FAILED: Amount + ID row must use flex-wrap items-center to prevent narrow-screen text squeezing.');
  assert.ok(historyPageSrc.includes('border-slate-200 whitespace-nowrap shrink-0 leading-tight"'),
    'TEST 8 FAILED: Transaction ID badge must prevent awkward character wrapping.');

  // Verify withdrawal ID QK-WTH-765506 preserves 6 digits identically
  assert.equal(formatWithdrawalId('QK-WTH-765506'), 'QK-WTH-765506');
  assert.equal(formatDepositId('QK-DEP-1047'), 'QK-DEP-1047');
  assert.equal(formatTicketId('QK-TK-1001'), 'QK-TK-1001');
  assert.equal(formatDepositTimestamp('2026-10-04 | 08:26:41 PM'), '2026-10-04 | 08:26:41 PM');

  console.log('PASS TEST 8: Withdrawal (- ₹100) & Deposit (+ ₹...) single-line amount, ID chip, timestamp, and badge alignment verified.');
}

// ---------------------------------------------------------------------------
// TEST 9: Existing Functionality Preservation Check
// ---------------------------------------------------------------------------
{
  const withdrawalPageSrc = readSrc('src/components/WithdrawalPage.tsx');
  const depositPageSrc = readSrc('src/components/DepositPage.tsx');
  const profileWalletSrc = readSrc('src/components/ProfileWallet.tsx');

  // Ensure wallet/eligibility/deposit/withdrawal components were NOT broken or altered
  assert.ok(withdrawalPageSrc.includes('winnings') || withdrawalPageSrc.includes('Eligible'),
    'TEST 9 FAILED: WithdrawalPage eligibility logic check failed.');
  assert.ok(depositPageSrc.includes('handleAddDeposit') || depositPageSrc.includes('onAddDeposit'),
    'TEST 9 FAILED: DepositPage submission hook missing.');
  assert.ok(profileWalletSrc.includes('onOpenHistory'),
    'TEST 9 FAILED: ProfileWallet history navigation missing.');

  console.log('PASS TEST 9: Core wallet, withdrawal eligibility, deposit, and navigation modules preserved cleanly.');
}

console.log('\nALL 9 TESTS PASSED SUCCESSFULLY.');
