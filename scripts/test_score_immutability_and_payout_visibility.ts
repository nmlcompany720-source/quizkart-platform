import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { contestBackend } from '../src/backend/contestEngine';
import {
  resolvePayoutBannerState,
  doesRecordBelongToResultUser,
  NON_WINNER_PAYOUT_MESSAGE
} from '../src/components/QuizResult';
import { Question, QuizAttemptResult, ContestEntry } from '../src/types';

const TEST_QUESTIONS: Question[] = Array.from({ length: 10 }, (_, idx) => ({
  id: 9001 + idx,
  question: `Test Question ${idx + 1}`,
  options: ['Option A', 'Option B', 'Option C', 'Option D'],
  correctIndex: 0,
  category: 'General',
  explanation: 'Option A is correct.',
  difficulty: 'Medium'
}));

function buildAnswers(correctCount: number, wrongCount: number): Record<number, number> {
  const answers: Record<number, number> = {};
  for (let i = 0; i < correctCount; i++) {
    answers[TEST_QUESTIONS[i].id] = 0; // correct
  }
  for (let i = correctCount; i < correctCount + wrongCount; i++) {
    if (i < TEST_QUESTIONS.length) {
      answers[TEST_QUESTIONS[i].id] = 1; // wrong
    }
  }
  return answers;
}

console.log('====================================================================');
console.log('QUIZKART VERIFICATION SUITE: SCORE IMMUTABILITY, COMPETITION');
console.log('ISOLATION & PAYOUT STATUS VISIBILITY (TESTS 1 - 10)');
console.log('====================================================================\n');

// Clean test contest IDs
const C1 = 'cnt_imm_test_1';
const C2 = 'cnt_imm_test_2';
const C3 = 'cnt_imm_comp_a';
const C4 = 'cnt_imm_comp_b';
const C5 = 'cnt_imm_multi_a';
const C6 = 'cnt_imm_multi_b';
const C7 = 'cnt_imm_tie_break';

[C1, C2, C3, C4, C5, C6, C7].forEach(c => contestBackend.clearContestEntries(c));

// ---------------------------------------------------------------------------
// TEST 1: Single User Submission Test
// ---------------------------------------------------------------------------
console.log('--- TEST 1: Single User Submission Test ---');
const t1Join = contestBackend.joinContest({
  contestId: C1,
  ownerUid: 'user-a-001',
  userEmail: 'usera@quizkart.in',
  userName: 'User Alpha',
  entryFeeRupees: 100
});
assert.strictEqual(t1Join.success, true, '1.1: User A joins C1');

const t1Answers = buildAnswers(8, 1); // 8 correct, 1 wrong, 1 skipped -> 8 - 0.33 = 7.67; accuracy = round(8/9 * 100) = 89%
const t1Submit = contestBackend.submitQuiz({
  contestId: C1,
  entryId: t1Join.entry.entryId,
  ownerUid: 'user-a-001',
  answers: t1Answers,
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 42,
  quizId: C1,
  attemptId: 'att-c1-user-a-001'
});

assert.strictEqual(t1Submit.success, true, '1.2: User A submission succeeds');
assert.strictEqual(t1Submit.entry?.score, 7.67, '1.3: Exact score (7.67) saved');
assert.strictEqual(t1Submit.entry?.correctCount, 8, '1.4: Exact correctCount (8) saved');
assert.strictEqual(t1Submit.entry?.wrongCount, 1, '1.5: Exact wrongCount (1) saved');
assert.strictEqual(t1Submit.entry?.totalQuestions, 10, '1.6: Exact totalQuestions (10) saved');
assert.strictEqual(t1Submit.entry?.accuracy, 89, '1.7: Exact attempt-based accuracy (89%) saved');
assert.strictEqual(t1Submit.entry?.timeTakenSeconds, 42, '1.8: Exact completion time (42s) saved');
assert.strictEqual(t1Submit.entry?.quizId, C1, '1.9: Competition/Quiz ID preserved');
assert.strictEqual(t1Submit.entry?.attemptId, 'att-c1-user-a-001', '1.10: attemptId preserved');

// Simulate cross-device reload via Firestore snapshot hydration
const t1Serialized: ContestEntry[] = JSON.parse(JSON.stringify(contestBackend.getContestEntries(C1)));
contestBackend.clearContestEntries(C1);
contestBackend.loadContestEntries(C1, t1Serialized);
const t1Reloaded = contestBackend.getActiveUserEntry(C1, 'user-a-001');
assert.strictEqual(t1Reloaded?.score, 7.67, '1.11: Reload preserves exact score 7.67');
assert.strictEqual(t1Reloaded?.accuracy, 89, '1.12: Reload preserves exact accuracy 89%');
assert.strictEqual(t1Reloaded?.timeTakenSeconds, 42, '1.13: Reload preserves exact timeTakenSeconds 42');
console.log('  ✓ [PASS] TEST 1: Single User Submission stored & preserved permanently');

// ---------------------------------------------------------------------------
// TEST 2: Multi-User Isolation Test (including concurrent ENTRY-001 collision)
// ---------------------------------------------------------------------------
console.log('\n--- TEST 2: Multi-User Isolation Test ---');
// Simulate multi-device concurrent first joins both generating ENTRY-001 on separate devices!
const nowMs = Date.now();
const deviceAEntry: ContestEntry = {
  entryId: 'ENTRY-001',
  entrySequenceNumber: 1,
  contestId: C2,
  ownerUid: 'user-a-multi',
  userEmail: 'alpha@quizkart.in',
  userName: 'Alpha Player',
  paidAmountPaise: 10000,
  entryFeePaise: 10000,
  paymentVerified: true,
  joinedAt: new Date(nowMs).toISOString(),
  joinedTimestampMs: nowMs,
  status: 'active',
  isActive: true,
  isValid: true,
  isSubmitted: false
};
const deviceBEntry: ContestEntry = {
  entryId: 'ENTRY-001', // Exact colliding ENTRY-001 from concurrent device!
  entrySequenceNumber: 1,
  contestId: C2,
  ownerUid: 'user-b-multi',
  userEmail: 'beta@quizkart.in',
  userName: 'Beta Player',
  paidAmountPaise: 10000,
  entryFeePaise: 10000,
  paymentVerified: true,
  joinedAt: new Date(nowMs + 10).toISOString(),
  joinedTimestampMs: nowMs + 10,
  status: 'active',
  isActive: true,
  isValid: true,
  isSubmitted: false
};
contestBackend.loadContestEntries(C2, [deviceAEntry, deviceBEntry]);

const userCJoin = contestBackend.joinContest({
  contestId: C2,
  ownerUid: 'user-c-multi',
  userEmail: 'gamma@quizkart.in',
  userName: 'Gamma Player',
  entryFeeRupees: 100
});
assert.notStrictEqual(userCJoin.entry.entryId, 'ENTRY-001', '2.1: Sequential join advances past existing max seq 1');

const subA = contestBackend.submitQuiz({
  contestId: C2,
  entryId: 'ENTRY-001',
  ownerUid: 'user-a-multi',
  answers: buildAnswers(9, 0),
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 30,
  quizId: C2,
  attemptId: 'att-c2-a'
});
const subB = contestBackend.submitQuiz({
  contestId: C2,
  entryId: 'ENTRY-001',
  ownerUid: 'user-b-multi',
  answers: buildAnswers(4, 0),
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 25,
  quizId: C2,
  attemptId: 'att-c2-b'
});
const subC = contestBackend.submitQuiz({
  contestId: C2,
  entryId: userCJoin.entry.entryId,
  ownerUid: 'user-c-multi',
  answers: buildAnswers(6, 0),
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 28,
  quizId: C2,
  attemptId: 'att-c2-c'
});

assert.strictEqual(subA.success && subB.success && subC.success, true, '2.2: All three users submit cleanly');
const activeC2 = contestBackend.getActiveEntries(C2);
assert.strictEqual(activeC2.length, 3, '2.3: All 3 active entries exist even though A and B both had ENTRY-001');
const finalA = activeC2.find(e => e.ownerUid === 'user-a-multi')!;
const finalB = activeC2.find(e => e.ownerUid === 'user-b-multi')!;
const finalC = activeC2.find(e => e.ownerUid === 'user-c-multi')!;
assert.strictEqual(finalA.score, 9, '2.4: User A score (9) untouched by User B ENTRY-001 submission');
assert.strictEqual(finalB.score, 4, '2.5: User B score (4) untouched by User A or User C');
assert.strictEqual(finalC.score, 6, '2.6: User C score (6) untouched');
assert.strictEqual(finalA.rank, 1, '2.7: User A ranked #1');
assert.strictEqual(finalC.rank, 2, '2.8: User C ranked #2');
assert.strictEqual(finalB.rank, 3, '2.9: User B ranked #3');
console.log('  ✓ [PASS] TEST 2: Multi-user isolation & concurrent ENTRY-001 collision immunity verified');

// ---------------------------------------------------------------------------
// TEST 3: Refresh & Cross-Device Consistency Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 3: Refresh & Cross-Device Consistency Test ---');
// Simulate stale/unsubmitted cloud snapshot arriving AFTER User A submitted on Device 1, PLUS a new User D scoring 10/10
contestBackend.loadEntriesFromFirestore([{ ...deviceAEntry, isSubmitted: false, score: 0 }]);
const afterStaleA = contestBackend.getActiveUserEntry(C2, 'user-a-multi')!;
assert.strictEqual(afterStaleA.score, 9, '3.1: Stale unsubmitted snapshot cannot overwrite submitted score 9');
assert.strictEqual(afterStaleA.isSubmitted, true, '3.2: Submitted state preserved across snapshot reload');

const userDJoin = contestBackend.joinContest({
  contestId: C2,
  ownerUid: 'user-d-multi',
  userEmail: 'delta@quizkart.in',
  userName: 'Delta Player',
  entryFeeRupees: 100
});
contestBackend.submitQuiz({
  contestId: C2,
  entryId: userDJoin.entry.entryId,
  ownerUid: 'user-d-multi',
  answers: buildAnswers(10, 0),
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 20,
  quizId: C2,
  attemptId: 'att-c2-d'
});

const refreshedA = contestBackend.getActiveUserEntry(C2, 'user-a-multi')!;
assert.strictEqual(refreshedA.score, 9, '3.3: User A score stays 9 when User D submits higher');
assert.strictEqual(refreshedA.timeTakenSeconds, 30, '3.4: User A completion time stays 30s');
assert.strictEqual(refreshedA.rank, 2, '3.5: ONLY rank changes (1 -> 2) when valid higher submission arrives');
console.log('  ✓ [PASS] TEST 3: Cross-device refresh keeps immutable scores and updates only ranks');

// ---------------------------------------------------------------------------
// TEST 4: Duplicate Submission Prevention Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 4: Duplicate Submission Prevention Test ---');
const dupSubmit = contestBackend.submitQuiz({
  contestId: C2,
  entryId: 'ENTRY-001',
  ownerUid: 'user-a-multi',
  answers: buildAnswers(0, 10), // Attempt to overwrite 9/10 with 0/10!
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 999,
  securityBreached: true,
  quizId: C2,
  attemptId: 'att-c2-a-dup'
});
assert.strictEqual(dupSubmit.success, true, '4.1: Duplicate submit resolves gracefully without erroring');
assert.strictEqual(dupSubmit.alreadySubmitted, true, '4.2: Flags alreadySubmitted=true');
assert.strictEqual(dupSubmit.entry?.score, 9, '4.3: Score remains locked at 9 (not overwritten by 0)');
assert.strictEqual(dupSubmit.entry?.timeTakenSeconds, 30, '4.4: Completion time remains locked at 30s');
assert.strictEqual(dupSubmit.entry?.attemptId, 'att-c2-a', '4.5: Original attemptId remains locked');
assert.strictEqual(dupSubmit.entry?.securityBreached, false, '4.6: Security status cannot be overwritten on duplicate call');

contestBackend.submitEntryQuiz(C2, 'ENTRY-001', { score: 1, timeTakenSeconds: 120 }, 'user-a-multi');
assert.strictEqual(contestBackend.getActiveUserEntry(C2, 'user-a-multi')?.score, 9, '4.7: submitEntryQuiz also enforces immutability');
console.log('  ✓ [PASS] TEST 4: Duplicate submission score mutation blocked');

// ---------------------------------------------------------------------------
// TEST 5: Multiple Competition Score Isolation Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 5: Multiple Competition Score Isolation Test ---');
const joinCompA = contestBackend.joinContest({
  contestId: C3,
  ownerUid: 'user-single-multi-comp',
  userEmail: 'multi@quizkart.in',
  userName: 'Multi Comp User',
  entryFeeRupees: 100
});
const joinCompB = contestBackend.joinContest({
  contestId: C4,
  ownerUid: 'user-single-multi-comp',
  userEmail: 'multi@quizkart.in',
  userName: 'Multi Comp User',
  entryFeeRupees: 100
});

contestBackend.submitQuiz({
  contestId: C3,
  entryId: joinCompA.entry.entryId,
  ownerUid: 'user-single-multi-comp',
  answers: buildAnswers(5, 5), // 5 - 1.65 = 3.35, accuracy 50%
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 55,
  quizId: C3,
  attemptId: 'att-comp-a-1'
});
contestBackend.submitQuiz({
  contestId: C4,
  entryId: joinCompB.entry.entryId,
  ownerUid: 'user-single-multi-comp',
  answers: buildAnswers(8, 2), // 8 - 0.66 = 7.34, accuracy 80%
  questions: TEST_QUESTIONS,
  timeTakenSeconds: 30,
  quizId: C4,
  attemptId: 'att-comp-b-1'
});

const savedCompA = contestBackend.getActiveUserEntry(C3, 'user-single-multi-comp')!;
const savedCompB = contestBackend.getActiveUserEntry(C4, 'user-single-multi-comp')!;
assert.strictEqual(savedCompA.contestId, C3, '5.1: Competition A ID isolated');
assert.strictEqual(savedCompB.contestId, C4, '5.2: Competition B ID isolated');
assert.strictEqual(savedCompA.score, 3.35, '5.3: Competition A score (3.35) preserved after Competition B submission');
assert.strictEqual(savedCompA.accuracy, 50, '5.4: Competition A accuracy (50%) preserved');
assert.strictEqual(savedCompB.score, 7.34, '5.5: Competition B score (7.34) stored independently');
assert.strictEqual(savedCompB.accuracy, 80, '5.6: Competition B accuracy (80%) stored independently');
assert.strictEqual(savedCompA.attemptId, 'att-comp-a-1', '5.7: Competition A attemptId distinct');
assert.strictEqual(savedCompB.attemptId, 'att-comp-b-1', '5.8: Competition B attemptId distinct');
console.log('  ✓ [PASS] TEST 5: Same user stores isolated independent scores per competition');

// ---------------------------------------------------------------------------
// TEST 6: Multi-User + Multi-Competition Combined Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 6: Multi-User + Multi-Competition Combined Test ---');
const users = [
  { uid: 'u1', name: 'P1', scoreA: 9, timeA: 40, scoreB: 3, timeB: 50 },
  { uid: 'u2', name: 'P2', scoreA: 6, timeA: 35, scoreB: 10, timeB: 25 },
  { uid: 'u3', name: 'P3', scoreA: 4, timeA: 20, scoreB: 7, timeB: 30 }
];
users.forEach(u => {
  const jA = contestBackend.joinContest({ contestId: C5, ownerUid: u.uid, userName: u.name, entryFeeRupees: 100 });
  const jB = contestBackend.joinContest({ contestId: C6, ownerUid: u.uid, userName: u.name, entryFeeRupees: 100 });
  contestBackend.submitQuiz({
    contestId: C5, entryId: jA.entry.entryId, ownerUid: u.uid,
    answers: buildAnswers(u.scoreA, 0), questions: TEST_QUESTIONS, timeTakenSeconds: u.timeA, quizId: C5
  });
  contestBackend.submitQuiz({
    contestId: C6, entryId: jB.entry.entryId, ownerUid: u.uid,
    answers: buildAnswers(u.scoreB, 0), questions: TEST_QUESTIONS, timeTakenSeconds: u.timeB, quizId: C6
  });
});

users.forEach(u => {
  const eA = contestBackend.getActiveUserEntry(C5, u.uid)!;
  const eB = contestBackend.getActiveUserEntry(C6, u.uid)!;
  assert.strictEqual(eA.score, u.scoreA, `6.1: ${u.uid} Comp A score=${u.scoreA}`);
  assert.strictEqual(eB.score, u.scoreB, `6.2: ${u.uid} Comp B score=${u.scoreB}`);
});
assert.strictEqual(contestBackend.getActiveUserEntry(C5, 'u1')?.rank, 1, '6.3: u1 Rank 1 in Comp A');
assert.strictEqual(contestBackend.getActiveUserEntry(C6, 'u2')?.rank, 1, '6.4: u2 Rank 1 in Comp B');
assert.strictEqual(contestBackend.getActiveUserEntry(C5, 'u2')?.rank, 2, '6.5: u2 Rank 2 in Comp A');
assert.strictEqual(contestBackend.getActiveUserEntry(C6, 'u1')?.rank, 3, '6.6: u1 Rank 3 in Comp B');
console.log('  ✓ [PASS] TEST 6: Multi-user + multi-competition matrix fully isolated and ranked');

// ---------------------------------------------------------------------------
// TEST 7: Same Score / Tie-Break Integrity Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 7: Same Score / Tie-Break Integrity Test ---');
const tieJoin1 = contestBackend.joinContest({ contestId: C7, ownerUid: 'tie-u1', userName: 'Fast Player', entryFeeRupees: 100 });
const tieJoin2 = contestBackend.joinContest({ contestId: C7, ownerUid: 'tie-u2', userName: 'Slower Player', entryFeeRupees: 100 });
contestBackend.submitQuiz({
  contestId: C7, entryId: tieJoin1.entry.entryId, ownerUid: 'tie-u1',
  answers: buildAnswers(8, 0), questions: TEST_QUESTIONS, timeTakenSeconds: 30
});
contestBackend.submitQuiz({
  contestId: C7, entryId: tieJoin2.entry.entryId, ownerUid: 'tie-u2',
  answers: buildAnswers(8, 0), questions: TEST_QUESTIONS, timeTakenSeconds: 50
});

const tieEntry1 = contestBackend.getActiveUserEntry(C7, 'tie-u1')!;
const tieEntry2 = contestBackend.getActiveUserEntry(C7, 'tie-u2')!;
assert.strictEqual(tieEntry1.score, 8, '7.1: Tie Player 1 keeps actual score 8');
assert.strictEqual(tieEntry2.score, 8, '7.2: Tie Player 2 keeps actual score 8');
assert.strictEqual(tieEntry1.rank, 1, '7.3: Faster completion time (30s) ranks #1');
assert.strictEqual(tieEntry2.rank, 2, '7.4: Slower completion time (50s) ranks #2');
console.log('  ✓ [PASS] TEST 7: Tie-breaker ranks by time while keeping identical scores immutable');

// ---------------------------------------------------------------------------
// TEST 8: Winning Result Payout UI Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 8: Winning Result Payout UI Test ---');
// Rank 2 provisional winner (₹60 prize) -> MUST show green message
const rank2Provisional: Partial<QuizAttemptResult> = {
  attemptId: 'att-w-1',
  entryId: 'ENTRY-002',
  ownerUid: 'win-u2',
  contestId: C2,
  rank: 2,
  score: 8,
  rewardType: 'cashback',
  rewardAmount: 0,
  finalPrizeRupees: 0,
  settlementStatus: 'pending',
  provisionalPrizeRupees: 60,
  selectedMessageOption: 1
};
const resRank2Prov = resolvePayoutBannerState(rank2Provisional);
assert.strictEqual(resRank2Prov.showGreenMessage, true, '8.1: Non-Rank-1 provisional winner keeps green message');
assert.ok(resRank2Prov.message.includes('Congratulations! Your Current Provisional Prize Is ₹60.'), '8.2: Includes accurate ₹60 provisional message');

// Settled Rank 3 cash winner (₹60)
const rank3Settled: Partial<QuizAttemptResult> = {
  attemptId: 'att-w-2',
  entryId: 'ENTRY-003',
  ownerUid: 'win-u3',
  contestId: C2,
  rank: 3,
  score: 7,
  rewardType: 'cashback',
  rewardAmount: 60,
  finalPrizeRupees: 60,
  settlementStatus: 'settled'
};
const resRank3Settled = resolvePayoutBannerState(rank3Settled);
assert.strictEqual(resRank3Settled.showGreenMessage, true, '8.3: Non-Rank-1 settled winner shows green message');
assert.strictEqual(resRank3Settled.badgeText, 'Completed', '8.4: Settled winner badge is Completed');
assert.strictEqual(resRank3Settled.message, 'Congratulations, You Won ₹60', '8.5: Displays won amount ₹60');
console.log('  ✓ [PASS] TEST 8: Winning payout states (including non-Rank-1 winners) show accurate green message');

// ---------------------------------------------------------------------------
// TEST 9: Non-Winning Result Payout UI Test
// ---------------------------------------------------------------------------
console.log('\n--- TEST 9: Non-Winning Result Payout UI Test ---');
// 9A: Rank 1 with ₹0 prize -> MUST hide green message completely and show neutral non-winner message!
const rank1ZeroPrize: Partial<QuizAttemptResult> = {
  attemptId: 'att-nw-rank1',
  entryId: 'ENTRY-001',
  ownerUid: 'nw-rank1-uid',
  contestId: 'cnt_zero_pool',
  rank: 1,
  score: 5,
  rewardType: 'none',
  rewardAmount: 0,
  finalPrizeRupees: 0,
  settlementStatus: 'pending',
  provisionalPrizeRupees: 0
};
const resRank1Zero = resolvePayoutBannerState(rank1ZeroPrize);
assert.strictEqual(resRank1Zero.showGreenMessage, false, '9.1: Rank 1 with ₹0 prize MUST hide green congratulatory message');
assert.strictEqual(resRank1Zero.mode, 'non_winner', '9.2: Rank 1 with ₹0 prize resolves to non_winner mode');
assert.strictEqual(resRank1Zero.message, NON_WINNER_PAYOUT_MESSAGE, '9.3: Displays exact required non-winner message');

// 9B: Non-winner dropped out of prize slots in live backend (stale provisionalPrizeRupees=60 on attempt, live projectedPrizeRupees=0)
const droppedOutAttempt: Partial<QuizAttemptResult> = {
  attemptId: 'att-nw-dropped',
  entryId: 'ENTRY-002',
  ownerUid: 'dropped-uid',
  contestId: C2,
  rank: 4,
  rewardType: 'cashback',
  settlementStatus: 'pending',
  provisionalPrizeRupees: 60
};
const liveEntriesForDrop = [
  { entryId: 'ENTRY-001', ownerUid: 'win-uid-1', isActive: true, isValid: true, status: 'active', projectedPrizeRupees: 180 },
  { entryId: 'ENTRY-002', ownerUid: 'dropped-uid', isActive: true, isValid: true, status: 'active', projectedPrizeRupees: 0 }
];
const resDropped = resolvePayoutBannerState(droppedOutAttempt, liveEntriesForDrop, [], false);
assert.strictEqual(resDropped.showGreenMessage, false, '9.4: Dropped-out user hides stale green congratulatory message');
assert.strictEqual(resDropped.mode, 'non_winner', '9.5: Dropped-out user resolves to non_winner');
assert.strictEqual(resDropped.message, NON_WINNER_PAYOUT_MESSAGE, '9.6: Dropped-out user shows exact required non-winner message');

// 9C: Cross-device ENTRY-001 owner collision MUST NOT leak winner User A's ₹180 green prize to non-winner User B!
const nonWinnerUserB: Partial<QuizAttemptResult> = {
  attemptId: 'att-nw-b',
  entryId: 'ENTRY-001',
  ownerUid: 'user-b-nonwinner',
  userEmail: 'b@quizkart.in',
  contestId: C2,
  rank: 3,
  rewardType: 'none',
  settlementStatus: 'pending',
  provisionalPrizeRupees: 0
};
const entriesWithCollision = [
  { entryId: 'ENTRY-001', ownerUid: 'user-a-winner', isActive: true, isValid: true, status: 'active', projectedPrizeRupees: 180 },
  { entryId: 'ENTRY-001', ownerUid: 'user-b-nonwinner', isActive: true, isValid: true, status: 'active', projectedPrizeRupees: 0 }
];
assert.strictEqual(doesRecordBelongToResultUser(entriesWithCollision[0], nonWinnerUserB), false, '9.7: Rejects foreign ENTRY-001 with mismatched ownerUid');
assert.strictEqual(doesRecordBelongToResultUser(entriesWithCollision[1], nonWinnerUserB), true, '9.8: Matches own ENTRY-001');
const resCrossUser = resolvePayoutBannerState(nonWinnerUserB, entriesWithCollision, [], false);
assert.strictEqual(resCrossUser.showGreenMessage, false, '9.9: User B does not see User A ₹180 green prize');
assert.strictEqual(resCrossUser.message, NON_WINNER_PAYOUT_MESSAGE, '9.10: User B sees non-winner message');

// 9D: Settled non-winner (₹0)
const settledNonWinner: Partial<QuizAttemptResult> = {
  attemptId: 'att-nw-settled',
  entryId: 'ENTRY-004',
  ownerUid: 'nw-uid-4',
  rank: 4,
  rewardType: 'none',
  rewardAmount: 0,
  finalPrizeRupees: 0,
  settlementStatus: 'settled',
  provisionalPrizeRupees: 0
};
const resSettledNonWinner = resolvePayoutBannerState(settledNonWinner);
assert.strictEqual(resSettledNonWinner.showGreenMessage, false, '9.11: Settled non-winner hides green message');
assert.strictEqual(resSettledNonWinner.message, NON_WINNER_PAYOUT_MESSAGE, '9.12: Settled non-winner displays required message');
assert.strictEqual(resSettledNonWinner.badgeText, 'Completed', '9.13: Settled non-winner badge is Completed');
console.log('  ✓ [PASS] TEST 9: Non-winning payout states completely hide green message and show neutral copy');

// ---------------------------------------------------------------------------
// TEST 10: Existing Pending / Disqualification Status Test + Source Contracts
// ---------------------------------------------------------------------------
console.log('\n--- TEST 10: Pending / Disqualification Status & Source Contract Test ---');
// 10A: Undetermined pending payout MUST NOT be labeled Completed or confirmed winnings
const pendingUndetermined: Partial<QuizAttemptResult> = {
  attemptId: 'att-pend-1',
  entryId: 'ENTRY-009',
  ownerUid: 'pend-u1',
  rank: 2,
  rewardType: 'none',
  settlementStatus: 'pending'
};
const resPendingUndet = resolvePayoutBannerState(pendingUndetermined);
assert.strictEqual(resPendingUndet.badgeText, 'Pending', '10.1: Undetermined pending payout badge is Pending (NOT Completed)');
assert.strictEqual(resPendingUndet.isConfirmedWinner, false, '10.2: Not marked confirmed winner');
assert.strictEqual(resPendingUndet.showGreenMessage, false, '10.3: Green message hidden when no provisional prize evaluated');

// 10B: Provisional pending winner is NOT marked Completed or confirmed winning
assert.strictEqual(resRank2Prov.badgeText, 'Pending', '10.4: Provisional pending prize badge is Pending (NOT Completed)');
assert.strictEqual(resRank2Prov.isConfirmedWinner, false, '10.5: Provisional pending prize not marked confirmed winner');

// 10C: Security violation / Disqualification state
const breachedAttempt: Partial<QuizAttemptResult> = {
  attemptId: 'att-breach-1',
  entryId: 'ENTRY-010',
  ownerUid: 'breach-u1',
  rank: 1,
  rewardType: 'cashback',
  rewardAmount: 180,
  finalPrizeRupees: 180,
  provisionalPrizeRupees: 180,
  settlementStatus: 'pending',
  securityBreached: true
};
const resBreached = resolvePayoutBannerState(breachedAttempt);
assert.strictEqual(resBreached.badgeText, 'FAILED', '10.6: Disqualified badge is FAILED');
assert.strictEqual(resBreached.mode, 'disqualified', '10.7: Mode is disqualified');
assert.strictEqual(resBreached.showGreenMessage, false, '10.8: Green message strictly hidden on violation');
assert.strictEqual(resBreached.actualCreditedPrize, 0, '10.9: Credited prize zeroed on violation');

// 10D: Source-level contract checks on firebase.ts & App.tsx
const fbSource = fs.readFileSync(path.join(process.cwd(), 'src/firebase.ts'), 'utf8');
assert(fbSource.includes('competitionId: resolvedCompetitionId'), '10.10: firebase.ts saves competitionId');
assert(fbSource.includes('quizId: resolvedQuizId'), '10.11: firebase.ts saves quizId');
assert(fbSource.includes('accuracy: attempt.accuracy'), '10.12: firebase.ts saves accuracy');
assert(fbSource.includes('buildQuizAttemptResultFromDoc'), '10.13: firebase.ts restores full attempt fields in fetch and subscribe');

const appSource = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
assert(appSource.includes('submittedEntryKeysRef'), '10.14: App.tsx includes duplicate submission guard ref');
assert(appSource.includes('.filter(lbEntry => lbEntry.ownerUid === ownerUid && lbEntry.entryId === activeEntry!.entryId)'), '10.15: App.tsx writes only submitting user leaderboard entry to Firestore');
assert(appSource.includes('if (a.contestId || a.competitionId) {\n        return a.contestId === activeContest.id || a.competitionId === activeContest.id;'), '10.16: App.tsx isolates completion check strictly by contestId/competitionId');

console.log('  ✓ [PASS] TEST 10: Pending, disqualification & Firestore/App persistence contracts verified');
console.log('\n====================================================================');
console.log('🎉 ALL 10 REQUIRED TESTS PASSED SUCCESSFULLY!');
console.log('====================================================================');
