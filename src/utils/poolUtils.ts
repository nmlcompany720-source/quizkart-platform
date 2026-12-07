/**
 * REAL-TIME CONTEST POOL FILLING & WINNER SLOT UTILITIES
 *
 * Strictly derived from actual registered, payment-verified real user entries.
 * Zero simulated/demo/fake participants are ever included in live pool metrics.
 */

export interface DynamicPoolOptions {
  maxParticipants?: number;
  realJoinsCount?: number;
  isUpcoming?: boolean;
  contestId?: string;
  activatedAt?: string | number;
  randomBasePercent?: number;
  nowMs?: number;
}

export interface DynamicPoolMetrics {
  basePercent: number;          // Always 0 in live mode (no simulated inflation)
  currentBaseCount: number;     // Always 0 in live mode
  realJoins: number;            // Actual registered genuine participants
  displayCount: number;         // Equals realJoins (capped only if needed at display)
  adminTargetMax: number;       // Configured maxParticipants
  maxCapacity: number;          // Equals configured maxParticipants (no artificial expansion)
  progressPercent: number;      // 0 - 100% strictly from realJoins / maxCapacity
  isPoolFull: boolean;          // True when realJoins >= maxCapacity
  isExpanded: boolean;          // Always false in live mode
  phase: 'upcoming_zero' | 'delay_zero' | 'animating_base' | 'active_stable' | 'full' | 'expanded_real_fill';
}

export function getOrInitContestBasePercent(_contestId: string, _existingPercent?: number): number {
  return 0;
}

export function getContestActivatedAt(contestId: string, contestActivatedAt?: string | number): number {
  if (contestActivatedAt) {
    const t = typeof contestActivatedAt === 'number' ? contestActivatedAt : new Date(contestActivatedAt).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  const key = `quizkart_contest_activated_${contestId}`;
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (saved) {
      const parsed = parseInt(saved, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
  } catch {}
  return Date.now();
}

export function recordContestActivation(contestId: string, timestampMs: number = Date.now()): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`quizkart_contest_activated_${contestId}`, String(timestampMs));
    }
  } catch {}
}

/**
 * Real-Time Pool Filling Calculation
 * Computes participant counts and fill percentage strictly from genuine registered participants.
 */
export function calculateDynamicPool(
  maxOrOptions: number | DynamicPoolOptions = 50,
  legacyRealJoins: number = 0,
  legacyOptions: DynamicPoolOptions = {}
): DynamicPoolMetrics {
  let options: DynamicPoolOptions;
  if (typeof maxOrOptions === 'number') {
    options = {
      maxParticipants: maxOrOptions,
      realJoinsCount: legacyRealJoins,
      ...legacyOptions
    };
  } else if (maxOrOptions && typeof maxOrOptions === 'object') {
    options = maxOrOptions;
  } else {
    options = {};
  }

  const maxCapacity = Math.max(1, Math.round(options.maxParticipants || 50));
  const realJoins = Math.max(0, Math.round(options.realJoinsCount || 0));
  const isUpcoming = Boolean(options.isUpcoming);

  const displayCount = Math.min(maxCapacity, realJoins);
  const isPoolFull = realJoins >= maxCapacity;
  const progressPercent = isPoolFull
    ? 100
    : Math.min(100, Math.max(0, Math.round((displayCount / maxCapacity) * 100)));

  return {
    basePercent: 0,
    currentBaseCount: 0,
    realJoins,
    displayCount,
    adminTargetMax: maxCapacity,
    maxCapacity,
    progressPercent,
    isPoolFull,
    isExpanded: false,
    phase: isPoolFull ? 'full' : isUpcoming ? 'upcoming_zero' : 'active_stable'
  };
}

/**
 * Proportional Dynamic Winner Slot Scaling (1-to-3 ratio):
 * Winner Slots = Math.ceil(realJoins / 3) when realJoins > 0, else 0.
 */
export function calculateDynamicWinnerSlots(activeRealJoins: number): number {
  const joins = Math.max(0, Math.floor(Number(activeRealJoins) || 0));
  if (joins <= 0) return 0;
  return Math.max(1, Math.ceil(joins / 3));
}

/**
 * Computes real-time 60% User Prize Pool in Rupees from confirmed genuine entries.
 */
export function calculateRealPrizePoolRupees(realJoins: number, entryFeeRupees: number): number {
  const joins = Math.max(0, Math.floor(Number(realJoins) || 0));
  const feePaise = Math.max(0, Math.round((Number(entryFeeRupees) || 0) * 100));
  const totalRevenuePaise = joins * feePaise;
  const prizePoolPaise = Math.floor((totalRevenuePaise * 60) / 100);
  return Math.round((prizePoolPaise / 100) * 100) / 100;
}
