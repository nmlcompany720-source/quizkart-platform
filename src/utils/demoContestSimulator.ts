import { ContestEntry, LeaderboardEntry } from '../types';

/**
 * ISOLATED DEMO MODE SIMULATOR FOR DEVELOPMENT, PREVIEW & TESTING
 *
 * Strict Isolation Guarantees:
 * - Never persisted to Firebase Firestore (contests, contest_entries, leaderboard, users, withdrawals).
 * - Never modifies real user ranks, real scores, real pool filling, or real prize pools.
 * - Never included in real prize disbursements, withdrawals, or payouts.
 * - Every entry is explicitly tagged with isDemo=true, isSimulated=true, and demoLabel='DEMO / SIMULATED'.
 */

export const DEMO_PARTICIPANT_COUNTS = [10, 20, 50, 70] as const;
export type DemoParticipantCount = (typeof DEMO_PARTICIPANT_COUNTS)[number];

export interface DemoContestantEntry extends LeaderboardEntry {
  isDemo: true;
  isSimulated: true;
  demoLabel: 'DEMO / SIMULATED';
}

export interface DemoPoolSummary {
  participantCount: number;
  maxCapacity: number;
  fillPercent: number;
  simulatedPrizePoolRupees: number;
  simulatedWinnerSlots: number;
}

const FIRST_NAMES = [
  'Aarav', 'Diya', 'Rohan', 'Ananya', 'Kabir', 'Meera', 'Vikram', 'Sneha', 'Aditya', 'Priya',
  'Siddharth', 'Kavya', 'Arjun', 'Nisha', 'Karan', 'Pooja', 'Dev', 'Ishita', 'Rahul', 'Tanya',
  'Nikhil', 'Riya', 'Pranav', 'Shruti', 'Manish', 'Neha', 'Harsh', 'Sonal', 'Vivek', 'Aditi',
  'Gaurav', 'Swati', 'Yash', 'Kriti', 'Abhishek'
];

const LAST_NAMES = [
  'Sharma', 'Nair', 'Verma', 'Iyer', 'Patel', 'Kulkarni', 'Reddy', 'Joshi', 'Rao', 'Menon',
  'Mehta', 'Gupta', 'Deshmukh', 'Kapoor', 'Malhotra', 'Bansal', 'Chauhan', 'Jain', 'Tiwari', 'Mishra'
];

const CITIES: Array<{ city: string; state: string }> = [
  { city: 'Bengaluru', state: 'Karnataka' },
  { city: 'Pune', state: 'Maharashtra' },
  { city: 'Jaipur', state: 'Rajasthan' },
  { city: 'Hyderabad', state: 'Telangana' },
  { city: 'Chennai', state: 'Tamil Nadu' },
  { city: 'Ahmedabad', state: 'Gujarat' },
  { city: 'Lucknow', state: 'Uttar Pradesh' },
  { city: 'Kochi', state: 'Kerala' },
  { city: 'Chandigarh', state: 'Punjab' },
  { city: 'Indore', state: 'Madhya Pradesh' }
];

const AVATAR_PALETTES = [
  ['#5F69EF', '#20A5AC'],
  ['#417CF4', '#10B981'],
  ['#6366F1', '#0EA5E9'],
  ['#3A81F5', '#14B8A6'],
  ['#4F46E5', '#06B6D4']
];

function createDemoAvatarSvg(initials: string, index: number): string {
  const [c1, c2] = AVATAR_PALETTES[index % AVATAR_PALETTES.length];
  const safeInitials = initials.replace(/[^A-Z0-9]/gi, '').slice(0, 2).toUpperCase() || 'DM';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="80" height="80" rx="40" fill="url(#g)"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="28" fill="#ffffff">${safeInitials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function seededRandom(seed: number): () => number {
  let state = (seed % 2147483647) || 1;
  if (state <= 0) state += 2147483646;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

function formatDemoTime(seconds: number): string {
  const total = Math.max(1, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${s}s`;
}

function computeDemoNegativeMarkedScore(correct: number, wrong: number): number {
  const raw = correct - wrong * 0.33;
  return Math.max(0, Math.round(raw * 100) / 100);
}

/**
 * Checks whether an entry belongs to demo/simulated/seed data.
 * Production code MUST exclude any entry returning true here.
 */
export function isDemoContestEntry(entry?: Partial<ContestEntry> | null): boolean {
  if (!entry) return true;
  if (entry.isDemo === true || entry.isSimulated === true) return true;
  const uid = String(entry.ownerUid || '').toLowerCase();
  const entryId = String(entry.entryId || '').toUpperCase();
  const email = String(entry.userEmail || '').toLowerCase();
  const name = String(entry.userName || '').trim();
  if (uid.startsWith('demo-') || uid.startsWith('seed-') || uid.startsWith('sim-')) return true;
  if (entryId.startsWith('DEMO-') || entryId.startsWith('SIM-') || entryId.startsWith('LB-')) return true;
  if (email.endsWith('@demo.quizkart.test') || email.endsWith('.demo@quizkart.in')) return true;
  if (name === 'User 1' || name === 'User 2' || name === 'Awaiting Player') return true;
  return false;
}

export function isDemoLeaderboardEntry(entry?: Partial<LeaderboardEntry> | null): boolean {
  if (!entry) return true;
  if (entry.isDemo === true || entry.isSimulated === true) return true;
  if (String(entry.demoLabel || '').toUpperCase().includes('DEMO')) return true;
  const id = String(entry.id || '').toUpperCase();
  const entryId = String(entry.entryId || '').toUpperCase();
  const uid = String(entry.ownerUid || '').toLowerCase();
  const name = String(entry.userName || '').trim();
  if (id.startsWith('LB-') || id.startsWith('DEMO-') || id.startsWith('SIM-')) return true;
  if (entryId.startsWith('DEMO-') || entryId.startsWith('SIM-')) return true;
  if (uid.startsWith('demo-') || uid.startsWith('seed-') || uid.startsWith('sim-')) return true;
  if (name === 'User 1' || name === 'User 2' || name === 'Awaiting Player' || name.toUpperCase() === 'USER') return true;
  return false;
}

/**
 * Computes isolated simulated pool & waterfall rankings strictly for Demo Mode preview.
 */
export function rankDemoEntries(
  rawEntries: DemoContestantEntry[],
  options?: { entryFeeRupees?: number; maxParticipants?: number }
): { entries: DemoContestantEntry[]; poolSummary: DemoPoolSummary } {
  const entryFeeRupees = Math.max(0, Number(options?.entryFeeRupees) || 100);
  const count = rawEntries.length;
  const maxCapacity = Math.max(count, Number(options?.maxParticipants) || Math.max(50, count));
  const feePaise = Math.round(entryFeeRupees * 100);
  const prizePoolPaise = Math.floor((count * feePaise * 60) / 100);
  const winnerSlots = count > 0 ? Math.ceil(count / 3) : 0;

  let remainingPaise = prizePoolPaise;
  const rankPrizesRupees: Record<number, number> = {};
  for (let r = 1; r <= winnerSlots; r++) {
    const p = Math.min(18000, Math.max(0, remainingPaise));
    rankPrizesRupees[r] = Math.floor(p / 100);
    remainingPaise -= p;
  }

  const sorted = [...rawEntries].sort((a, b) => {
    const scoreDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
    if (Math.abs(scoreDiff) > 0.0001) return scoreDiff;
    const timeDiff = (Number(a.timeTakenSeconds) || 0) - (Number(b.timeTakenSeconds) || 0);
    if (timeDiff !== 0) return timeDiff;
    return String(a.id).localeCompare(String(b.id));
  });

  const ranked: DemoContestantEntry[] = sorted.map((entry, idx) => {
    const rank = idx + 1;
    const simPrize = rank <= winnerSlots ? (rankPrizesRupees[rank] || 0) : 0;
    return {
      ...entry,
      rank,
      formattedTime: formatDemoTime(entry.timeTakenSeconds),
      rewardAmount: simPrize,
      provisionalPrizeRupees: simPrize,
      rewardText: simPrize > 0 ? `₹${simPrize} (Demo)` : '₹0',
      rewardType: simPrize > 0 ? 'cashback' : 'none',
      isDemo: true,
      isSimulated: true,
      demoLabel: 'DEMO / SIMULATED'
    };
  });

  return {
    entries: ranked,
    poolSummary: {
      participantCount: count,
      maxCapacity,
      fillPercent: Math.min(100, Math.round((count / maxCapacity) * 100)),
      simulatedPrizePoolRupees: Math.round((prizePoolPaise / 100) * 100) / 100,
      simulatedWinnerSlots: winnerSlots
    }
  };
}

/**
 * Generates 10, 20, 50, or 70 realistic sample demo participants for testing & preview.
 */
export function generateDemoContestSimulation(
  count: DemoParticipantCount,
  options?: {
    contestId?: string;
    totalQuestions?: number;
    entryFeeRupees?: number;
    maxParticipants?: number;
    seed?: number;
  }
): { entries: DemoContestantEntry[]; poolSummary: DemoPoolSummary } {
  const safeCount: DemoParticipantCount = DEMO_PARTICIPANT_COUNTS.includes(count) ? count : 10;
  const totalQuestions = Math.max(5, Number(options?.totalQuestions) || 10);
  const rand = seededRandom(options?.seed ?? Date.now());
  const now = Date.now();
  const usedNames = new Set<string>();

  const draft: DemoContestantEntry[] = [];
  for (let i = 0; i < safeCount; i++) {
    let fullName = '';
    for (let attempt = 0; attempt < 25; attempt++) {
      const f = FIRST_NAMES[(i * 7 + attempt + Math.floor(rand() * FIRST_NAMES.length)) % FIRST_NAMES.length];
      const l = LAST_NAMES[(i * 3 + attempt + Math.floor(rand() * LAST_NAMES.length)) % LAST_NAMES.length];
      const candidate = `${f} ${l}`;
      if (!usedNames.has(candidate)) {
        fullName = candidate;
        usedNames.add(candidate);
        break;
      }
    }
    if (!fullName) {
      fullName = `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[i % LAST_NAMES.length]} ${i + 1}`;
    }

    const nameParts = fullName.split(' ');
    const initials = `${nameParts[0]?.[0] || 'D'}${nameParts[1]?.[0] || 'M'}`;
    const location = CITIES[i % CITIES.length];

    // Generate realistic varied score distribution using QuizKart negative marking
    const tierRoll = rand();
    let correct = 0;
    let wrong = 0;
    if (tierRoll > 0.8) {
      correct = totalQuestions - (rand() > 0.55 ? 0 : 1);
      wrong = correct === totalQuestions ? 0 : (rand() > 0.5 ? 1 : 0);
    } else if (tierRoll > 0.35) {
      correct = Math.max(3, Math.floor(totalQuestions * (0.55 + rand() * 0.3)));
      wrong = Math.min(totalQuestions - correct, Math.floor(rand() * 3));
    } else {
      correct = Math.max(1, Math.floor(totalQuestions * (0.2 + rand() * 0.35)));
      wrong = Math.min(totalQuestions - correct, Math.floor(1 + rand() * 3));
    }

    const score = computeDemoNegativeMarkedScore(correct, wrong);
    const timeTakenSeconds = Math.round(42 + rand() * 360);
    const submittedMs = now - Math.floor(rand() * 45 * 60 * 1000);
    const submittedDate = new Date(submittedMs);
    const dateStr = submittedDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const timeStr = submittedDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const demoId = `DEMO-SIM-${String(i + 1).padStart(3, '0')}`;

    draft.push({
      id: demoId,
      entryId: demoId,
      contestId: options?.contestId || 'DEMO-SANDBOX',
      ownerUid: `demo-sim-${String(i + 1).padStart(3, '0')}`,
      rank: i + 1,
      userName: fullName,
      avatar: createDemoAvatarSvg(initials, i),
      score,
      totalQuestions,
      timeTakenSeconds,
      formattedTime: formatDemoTime(timeTakenSeconds),
      city: location.city,
      state: location.state,
      rewardText: '₹0',
      rewardType: 'none',
      rewardAmount: 0,
      settlementStatus: 'pending',
      isCurrentUser: false,
      timestamp: timeStr,
      submittedAt: `${dateStr}, ${timeStr}`,
      isDemo: true,
      isSimulated: true,
      demoLabel: 'DEMO / SIMULATED'
    });
  }

  return rankDemoEntries(draft, {
    entryFeeRupees: options?.entryFeeRupees,
    maxParticipants: options?.maxParticipants
  });
}

/**
 * Simulates dynamic live score & completion-time changes on existing demo participants
 * and recalculates demo ranks immediately for testing.
 */
export function simulateDemoScoreUpdates(
  currentEntries: DemoContestantEntry[],
  options?: { entryFeeRupees?: number; maxParticipants?: number }
): { entries: DemoContestantEntry[]; poolSummary: DemoPoolSummary; updatedCount: number } {
  if (!Array.isArray(currentEntries) || currentEntries.length === 0) {
    return {
      entries: [],
      poolSummary: {
        participantCount: 0,
        maxCapacity: Math.max(50, Number(options?.maxParticipants) || 50),
        fillPercent: 0,
        simulatedPrizePoolRupees: 0,
        simulatedWinnerSlots: 0
      },
      updatedCount: 0
    };
  }

  const updateFraction = Math.max(2, Math.ceil(currentEntries.length * 0.25));
  const pickedIndices = new Set<number>();
  while (pickedIndices.size < Math.min(updateFraction, currentEntries.length)) {
    pickedIndices.add(Math.floor(Math.random() * currentEntries.length));
  }

  const mutated = currentEntries.map((entry, idx) => {
    if (!pickedIndices.has(idx)) return entry;
    const totalQ = Math.max(5, entry.totalQuestions || 10);
    const deltaChoices = [-0.33, 0.33, 0.67, 1, 1.33];
    const delta = deltaChoices[Math.floor(Math.random() * deltaChoices.length)];
    const nextScore = Math.max(0, Math.min(totalQ, Math.round(((Number(entry.score) || 0) + delta) * 100) / 100));
    const timeShift = Math.floor(Math.random() * 25) - 12;
    const nextTime = Math.max(28, Math.min(590, (Number(entry.timeTakenSeconds) || 90) + timeShift));
    const now = new Date();
    const dateStr = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    return {
      ...entry,
      score: nextScore,
      timeTakenSeconds: nextTime,
      formattedTime: formatDemoTime(nextTime),
      timestamp: timeStr,
      submittedAt: `${dateStr}, ${timeStr}`
    };
  });

  const ranked = rankDemoEntries(mutated, options);
  return {
    ...ranked,
    updatedCount: pickedIndices.size
  };
}
