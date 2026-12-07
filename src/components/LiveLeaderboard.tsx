import React, { useState, useMemo, useEffect } from 'react';
import {
  Search,
  FlaskConical,
  RefreshCw,
  Play,
  Pause,
  AlertTriangle,
  WifiOff,
  Loader2,
  X
} from 'lucide-react';
import { LeaderboardEntry, UserProfile, ActiveContest, DailyPrizeItem } from '../types';
import { soundFx } from '../utils/audio';
import {
  DEMO_PARTICIPANT_COUNTS,
  DemoContestantEntry,
  DemoParticipantCount,
  generateDemoContestSimulation,
  isDemoLeaderboardEntry,
  simulateDemoScoreUpdates
} from '../utils/demoContestSimulator';

const BRAND_GRADIENT = 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)';

interface LiveLeaderboardProps {
  leaderboard: LeaderboardEntry[];
  currentUserId?: string;
  currentUserUid?: string;
  userAvatar?: string;
  userProfile?: UserProfile;
  activeContest?: ActiveContest | null;
  isContestLive?: boolean;
  todayPrize?: DailyPrizeItem;
  hasUserCompletedAttempt?: boolean;
  isLoading?: boolean;
  syncError?: string | null;
  onEnterQuiz: () => void;
  isQuizActive: boolean;
}

function formatTimeDisplay(secs?: number): string {
  if (secs === undefined || secs === null || secs <= 0) return '—';
  const total = Math.round(secs);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${s}s`;
}

export const LiveLeaderboard: React.FC<LiveLeaderboardProps> = ({
  leaderboard,
  currentUserUid,
  userProfile,
  activeContest,
  hasUserCompletedAttempt = false,
  isLoading = false,
  syncError = null,
  onEnterQuiz,
  isQuizActive
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'winners' | 'my_rank'>('all');
  const [selectedCardRank, setSelectedCardRank] = useState<number | 'user'>(1);

  // Separate Demo Mode Sandbox State (OFF by default; never persisted to DB or real contests)
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [demoCount, setDemoCount] = useState<DemoParticipantCount>(10);
  const [demoAutoTick, setDemoAutoTick] = useState(false);
  const [demoSimState, setDemoSimState] = useState<{
    entries: DemoContestantEntry[];
    poolSummary: {
      participantCount: number;
      maxCapacity: number;
      fillPercent: number;
      simulatedPrizePoolRupees: number;
      simulatedWinnerSlots: number;
    };
  }>(() =>
    generateDemoContestSimulation(10, {
      entryFeeRupees: activeContest?.entryFee || 100,
      maxParticipants: activeContest?.maxParticipants || 50
    })
  );

  // Regenerate isolated demo simulation when count changes while Demo Mode is active
  const handleSelectDemoCount = (nextCount: DemoParticipantCount) => {
    soundFx.playClick();
    setDemoCount(nextCount);
    setDemoSimState(
      generateDemoContestSimulation(nextCount, {
        contestId: 'DEMO-SANDBOX',
        entryFeeRupees: activeContest?.entryFee || 100,
        maxParticipants: Math.max(nextCount, activeContest?.maxParticipants || 50)
      })
    );
  };

  const handleSimulateDemoScores = () => {
    soundFx.playClick();
    setDemoSimState((prev) => {
      const updated = simulateDemoScoreUpdates(prev.entries, {
        entryFeeRupees: activeContest?.entryFee || 100,
        maxParticipants: Math.max(prev.entries.length, activeContest?.maxParticipants || 50)
      });
      return {
        entries: updated.entries,
        poolSummary: updated.poolSummary
      };
    });
  };

  useEffect(() => {
    if (!isDemoMode || !demoAutoTick) return;
    const timer = setInterval(() => {
      setDemoSimState((prev) => {
        const updated = simulateDemoScoreUpdates(prev.entries, {
          entryFeeRupees: activeContest?.entryFee || 100,
          maxParticipants: Math.max(prev.entries.length, activeContest?.maxParticipants || 50)
        });
        return {
          entries: updated.entries,
          poolSummary: updated.poolSummary
        };
      });
    }, 2500);
    return () => clearInterval(timer);
  }, [isDemoMode, demoAutoTick, activeContest?.entryFee, activeContest?.maxParticipants]);

  // Turn off auto-tick whenever exiting demo mode
  useEffect(() => {
    if (!isDemoMode && demoAutoTick) {
      setDemoAutoTick(false);
    }
  }, [isDemoMode, demoAutoTick]);

  const candidateUserIds = useMemo(() => {
    const cleanEmail = (userProfile?.email || '').trim().toLowerCase();
    const emailSlug = cleanEmail ? `usr-${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : '';
    return new Set(
      [currentUserUid, userProfile?.uid, userProfile?.id, userProfile?.customUserId, emailSlug]
        .map((s) => (s || '').trim())
        .filter(Boolean)
    );
  }, [currentUserUid, userProfile?.uid, userProfile?.id, userProfile?.customUserId, userProfile?.email]);

  const isCurrentUserEntry = (entry?: LeaderboardEntry | null): boolean => {
    if (!entry || isDemoLeaderboardEntry(entry)) return false;
    return Boolean(entry.ownerUid && candidateUserIds.has(entry.ownerUid));
  };

  const isRealSubmission = (e?: LeaderboardEntry | null) => {
    if (!e || isDemoLeaderboardEntry(e)) return false;
    if (activeContest?.id && e.contestId && e.contestId !== activeContest.id) return false;

    if (e.id && (e.id.startsWith('ENTRY-') || e.id.startsWith('user-') || e.id.startsWith('sub-') || e.id.startsWith('att-') || e.id.startsWith('real-'))) return true;
    if (e.entryId && (e.entryId.startsWith('ENTRY-') || e.entryId.startsWith('user-') || e.entryId.startsWith('sub-') || e.entryId.startsWith('att-'))) return true;
    if (e.score !== undefined && e.score !== null && !isNaN(Number(e.score))) return true;
    return Boolean(e.submittedAt && !e.id?.startsWith('lb-'));
  };

  // Strict Real Leaderboard: deduplicated, sorted by score DESC + shortest time ASC, normalized ordinal rank
  const realLeaderboard = useMemo(() => {
    const seen = new Set<string>();
    const valid: LeaderboardEntry[] = [];
    (leaderboard || []).forEach((entry) => {
      if (!isRealSubmission(entry)) return;
      const dedupeKey = String(entry.entryId || entry.id);
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      valid.push(entry);
    });

    valid.sort((a, b) => {
      const scoreDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
      if (Math.abs(scoreDiff) > 0.0001) return scoreDiff;
      const timeDiff = (Number(a.timeTakenSeconds) || 0) - (Number(b.timeTakenSeconds) || 0);
      if (timeDiff !== 0) return timeDiff;
      return (a.rank || 999999) - (b.rank || 999999);
    });

    return valid.map((entry, idx) => ({
      ...entry,
      rank: idx + 1
    }));
  }, [leaderboard, activeContest?.id]);

  // Active display dataset: either pure Real Live Standings OR isolated Demo Mode sandbox
  const activeDataset: LeaderboardEntry[] = isDemoMode ? demoSimState.entries : realLeaderboard;
  const hasEntries = activeDataset.length > 0;

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeDataset.filter((entry) => {
      if (!entry) return false;
      const matchesSearch =
        !q ||
        (entry.userName || '').toLowerCase().includes(q) ||
        (entry.city || '').toLowerCase().includes(q) ||
        (entry.state || '').toLowerCase().includes(q);

      if (!matchesSearch) return false;

      if (filterType === 'winners') {
        const dynamicWinnerSlots = Math.min(10, Math.max(1, Math.ceil(activeDataset.length / 3)));
        return (
          !entry.securityBreached &&
          (entry.rank <= dynamicWinnerSlots ||
            (entry.rank <= 10 &&
              ((entry.rewardAmount !== undefined && entry.rewardAmount > 0) ||
                entry.rewardType === 'product')))
        );
      }
      if (filterType === 'my_rank') {
        if (isDemoMode) return false;
        return isCurrentUserEntry(entry);
      }
      return true;
    });
  }, [activeDataset, searchQuery, filterType, isDemoMode, candidateUserIds]);

  const userEntry = useMemo(() => {
    if (isDemoMode) return null;
    return realLeaderboard.find((e) => isCurrentUserEntry(e)) || null;
  }, [isDemoMode, realLeaderboard, candidateUserIds]);

  const getEntryForRank = (rank: number): LeaderboardEntry | null => {
    return activeDataset.find((e) => e && e.rank === rank) || null;
  };

  const formatSubmissionDate = (entry: LeaderboardEntry): string => {
    const raw = entry.submittedAt || entry.timestamp || '';
    const fallbackCalendarDate = new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });

    if (!raw) return fallbackCalendarDate;

    if (/^today/i.test(raw.trim())) {
      const timePart = raw.replace(/^today,?\s*/i, '').trim();
      return timePart ? `${fallbackCalendarDate}, ${timePart}` : fallbackCalendarDate;
    }

    return raw;
  };

  const getAuthoritativePrize = (entry: LeaderboardEntry): number => {
    if (entry.settlementStatus === 'settled' && entry.settledPrizeRupees !== undefined) {
      return entry.settledPrizeRupees;
    }
    return entry.rewardAmount !== undefined ? entry.rewardAmount : 0;
  };

  const renderPrize = (entry: LeaderboardEntry) => {
    if (entry.securityBreached || entry.rewardText === 'Disqualified (Violation)') {
      return (
        <span className="w-20 h-7 inline-flex items-center justify-center text-[10px] font-bold text-rose-700 bg-rose-50 rounded-lg border border-rose-200 shadow-2xs whitespace-nowrap shrink-0">
          Disqualified
        </span>
      );
    }

    const prize = getAuthoritativePrize(entry);
    return (
      <span className="min-w-[80px] px-2 h-7 inline-flex items-center justify-center font-extrabold text-xs text-emerald-700 bg-emerald-50 rounded-lg border border-emerald-200 shadow-2xs whitespace-nowrap tabular-nums shrink-0">
        {isDemoMode ? `₹${prize.toLocaleString('en-IN')} Sim` : `₹${prize.toLocaleString('en-IN')}`}
      </span>
    );
  };

  const hasValidUserEntry = Boolean(
    !isDemoMode &&
      userEntry &&
      (hasUserCompletedAttempt || userEntry.score !== undefined) &&
      userEntry.score !== undefined
  );

  const shouldShowUserRankCard = Boolean(
    hasValidUserEntry && userEntry && userEntry.rank >= 4
  );

  const renderDemoBadge = (entry: LeaderboardEntry) => {
    if (!isDemoMode && !isDemoLeaderboardEntry(entry)) return null;
    return (
      <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 shrink-0">
        DEMO / SIMULATED
      </span>
    );
  };

  const renderWinnerCard = (rank: number, orderClass: string) => {
    const entry = getEntryForRank(rank);
    const isSelected = selectedCardRank === rank;
    const validEntry = entry && (isDemoMode || isRealSubmission(entry)) ? entry : null;
    const isCurrent = Boolean(!isDemoMode && validEntry && isCurrentUserEntry(validEntry));

    const hasLiveEntry = Boolean(
      hasEntries &&
        validEntry &&
        validEntry.userName &&
        validEntry.userName.trim() &&
        validEntry.userName.trim().toUpperCase() !== 'USER'
    );
    const displayName = hasLiveEntry ? validEntry!.userName.trim() : 'Awaiting Player';
    const avatarSrc = hasLiveEntry ? validEntry!.avatar || null : null;
    const scoreDisplay = hasLiveEntry
      ? `${validEntry!.score}/${validEntry!.totalQuestions || 10}`
      : '—';
    const timeDisplay = hasLiveEntry
      ? validEntry!.formattedTime
        ? validEntry!.formattedTime.replace(/^in\s+/, '')
        : validEntry!.timeTakenSeconds
        ? `${Math.round(validEntry!.timeTakenSeconds)}s`
        : '0m 00s'
      : '—';

    let prizeText = '₹0';
    if (hasLiveEntry && validEntry) {
      if (validEntry.securityBreached) {
        prizeText = 'Disqualified';
      } else {
        const displayPrize = getAuthoritativePrize(validEntry);
        prizeText = isDemoMode
          ? `₹${displayPrize.toLocaleString('en-IN')} (Demo)`
          : `₹${displayPrize.toLocaleString('en-IN')}`;
      }
    }

    return (
      <div
        key={rank}
        onClick={() => {
          soundFx.playClick();
          setSelectedCardRank(rank);
        }}
        className={`${orderClass} rounded-2xl p-5 min-h-[175px] flex flex-col justify-between relative transition-all duration-200 cursor-pointer ${
          isSelected
            ? 'border-2 border-[#3A81F5] shadow-md ring-2 ring-[#3A81F5]/20'
            : 'border border-slate-200/90 shadow-xs hover:border-slate-300'
        }`}
        style={{ backgroundColor: '#FFFFFF' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {avatarSrc ? (
              <img
                src={avatarSrc}
                alt={displayName}
                className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0 shadow-xs"
              />
            ) : (
              <div
                className="w-11 h-11 rounded-full flex items-center justify-center text-white font-extrabold text-sm shrink-0 shadow-xs"
                style={{ background: BRAND_GRADIENT }}
              >
                {displayName.charAt(0).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <h4 className="font-extrabold text-slate-900 text-sm flex items-center gap-1.5 flex-wrap leading-tight">
                <span className="truncate">{displayName}</span>
                {isCurrent && hasLiveEntry && (
                  <span
                    className="text-[9px] text-white px-2 py-0.5 rounded-full font-bold shadow-2xs shrink-0"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    YOU
                  </span>
                )}
              </h4>
              {hasLiveEntry && validEntry && renderDemoBadge(validEntry)}
            </div>
          </div>
          <span
            className={`text-base font-black shrink-0 ${
              isSelected ? 'text-[#3A81F5]' : 'text-slate-400'
            }`}
          >
            {rank}
          </span>
        </div>

        <div className="mt-3.5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs gap-2">
          <span className="font-extrabold text-sm text-slate-900 whitespace-nowrap tabular-nums">
            {scoreDisplay}
          </span>
          <span className="font-mono text-xs font-semibold text-slate-500 whitespace-nowrap tabular-nums text-right">
            {timeDisplay}
          </span>
        </div>

        <div
          className={`mt-3 h-8 w-full rounded-xl text-center flex items-center justify-center shadow-2xs shrink-0 border ${
            hasLiveEntry && validEntry?.securityBreached
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-700'
          }`}
        >
          <span className="text-xs font-extrabold tracking-wide whitespace-nowrap tabular-nums">
            {prizeText}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full space-y-6 pb-6">
      {/* Header Bar */}
      <div
        className="flex flex-col items-center justify-center text-center gap-3.5 p-5 sm:p-6 rounded-2xl border border-slate-200/90 shadow-sm relative"
        style={{ backgroundColor: '#FFFFFF' }}
      >
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <h2 className="text-xl sm:text-2xl font-black text-black tracking-tight text-center">
              {isDemoMode ? 'Leaderboard — Demo Mode Preview' : 'Live Standings & Rankings'}
            </h2>
            {isDemoMode && (
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300">
                DEMO / SIMULATED
              </span>
            )}
          </div>
        </div>

        {/* Clean Loading & Connection Error States (Live Mode) */}
        {!isDemoMode && isLoading && (
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-[#3A81F5] text-xs font-semibold">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Syncing live contest standings...</span>
          </div>
        )}

        {!isDemoMode && syncError && (
          <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>{syncError}</span>
          </div>
        )}

        {!isQuizActive && !isDemoMode && (
          <div className="flex items-center justify-center gap-2.5 flex-wrap">
            <button
              id="leaderboard-enter-btn"
              onClick={() => {
                soundFx.playClick();
                onEnterQuiz();
              }}
              className="px-6 py-2.5 rounded-xl text-white font-bold text-xs shadow-sm flex items-center justify-center cursor-pointer transition-all hover:opacity-95 active:scale-98"
              style={{ background: BRAND_GRADIENT }}
            >
              Play Quiz Now
            </button>
          </div>
        )}
      </div>

      {/* Isolated Demo Mode Control Panel (Only shown when explicitly toggled ON) */}
      {isDemoMode && (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-4 sm:p-5 space-y-4 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <h3 className="text-xs sm:text-sm font-black text-amber-950 uppercase tracking-wide">
                  DEMO MODE — SIMULATED TEST SANDBOX
                </h3>
                <p className="text-[11px] sm:text-xs text-amber-900/90 leading-relaxed">
                  All participants, scores, pool filling, and preview rewards below are <strong>DEMO / SIMULATED</strong> for testing only. They are completely isolated from live contests, real rankings, prize pools, wallets, and payouts.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2 border-t border-amber-200/80">
            {/* Configurable 10, 20, 50, 70 Demo Entries */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold text-amber-950 uppercase tracking-wider mr-1">
                Demo Entries:
              </span>
              {DEMO_PARTICIPANT_COUNTS.map((countOption) => (
                <button
                  key={countOption}
                  type="button"
                  onClick={() => handleSelectDemoCount(countOption)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer border ${
                    demoCount === countOption
                      ? 'text-white border-transparent shadow-xs'
                      : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-100/60'
                  }`}
                  style={demoCount === countOption ? { background: BRAND_GRADIENT } : undefined}
                >
                  {countOption}
                </button>
              ))}
            </div>

            {/* Live Demo Score & Rank Update Controls */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleSimulateDemoScores}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer hover:opacity-95 active:scale-95 transition-all"
                style={{ background: BRAND_GRADIENT }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Update Demo Scores</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  soundFx.playClick();
                  setDemoAutoTick((v) => !v);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 cursor-pointer transition-all ${
                  demoAutoTick
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-100/50'
                }`}
              >
                {demoAutoTick ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>Auto-Updating</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>Auto-Simulate</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Simulated Pool Filling Preview (Clearly labeled DEMO / SIMULATED) */}
          <div className="bg-white rounded-xl border border-amber-200 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] flex-wrap gap-2">
              <span className="font-bold text-slate-700 flex items-center gap-1.5">
                <span>Simulated Pool Filling Preview</span>
                <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">
                  DEMO / SIMULATED
                </span>
              </span>
              <span className="font-extrabold text-[#3A81F5] tabular-nums">
                {demoSimState.poolSummary.participantCount} / {demoSimState.poolSummary.maxCapacity} ({demoSimState.poolSummary.fillPercent}%) • Simulated Prize Preview: ₹{demoSimState.poolSummary.simulatedPrizePoolRupees.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden border border-slate-200">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${demoSimState.poolSummary.fillPercent}%`,
                  background: BRAND_GRADIENT
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Top 3 High-Density Podium Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
        {renderWinnerCard(2, 'order-2 md:order-1')}
        {renderWinnerCard(1, 'order-1 md:order-2')}
        {renderWinnerCard(3, 'order-3 md:order-3')}
      </div>

      {/* User's Own Rank Card - Live Mode only when rank >= 4 */}
      {shouldShowUserRankCard && userEntry && (
        <div
          onClick={() => {
            soundFx.playClick();
            setSelectedCardRank('user');
          }}
          className={`rounded-2xl p-5 min-h-[175px] flex flex-col justify-between shadow-sm relative transition-all duration-200 cursor-pointer ${
            selectedCardRank === 'user'
              ? 'border-2 border-[#3A81F5] shadow-md ring-2 ring-[#3A81F5]/20'
              : 'border border-slate-200/90 shadow-xs hover:border-slate-300'
          }`}
          style={{ backgroundColor: '#FFFFFF' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {userEntry.avatar ? (
                <img
                  src={userEntry.avatar}
                  alt={userEntry.userName}
                  className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0 shadow-xs"
                />
              ) : (
                <div
                  className="w-11 h-11 rounded-full flex items-center justify-center text-white font-extrabold text-sm shrink-0 shadow-xs"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {(userEntry.userName || 'U').charAt(0).toUpperCase()}
                </div>
              )}
              <h4 className="font-extrabold text-slate-900 text-sm flex items-center gap-1.5 truncate leading-tight">
                <span className="truncate">{userEntry.userName}</span>
                <span
                  className="text-[9px] text-white px-2 py-0.5 rounded-full font-bold shadow-2xs shrink-0"
                  style={{ background: BRAND_GRADIENT }}
                >
                  YOU
                </span>
              </h4>
            </div>

            <span className="text-base font-black text-[#3A81F5] shrink-0">
              {userEntry.rank}
            </span>
          </div>

          <div className="mt-3.5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs gap-2">
            <span className="font-extrabold text-sm text-slate-900 whitespace-nowrap tabular-nums">
              {`${userEntry.score}/${userEntry.totalQuestions || 10}`}
            </span>
            <span className="font-mono text-xs font-semibold text-slate-500 whitespace-nowrap tabular-nums text-right">
              {userEntry.formattedTime
                ? userEntry.formattedTime.replace(/^in\s+/, '')
                : userEntry.timeTakenSeconds
                ? `${Math.round(userEntry.timeTakenSeconds)}s`
                : '0m 00s'}
            </span>
          </div>

          <div className="mt-3 h-8 w-full rounded-xl bg-emerald-50 border border-emerald-200 text-center flex items-center justify-center shadow-2xs shrink-0">
            <span className="text-xs font-extrabold text-emerald-700 tracking-wide whitespace-nowrap tabular-nums">
              {userEntry.securityBreached
                ? 'Disqualified'
                : `₹${getAuthoritativePrize(userEntry).toLocaleString('en-IN')}`}
            </span>
          </div>
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 flex items-center">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="leaderboard-search-input"
            type="text"
            placeholder="Search by name"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 text-xs border border-slate-200 rounded-xl leading-normal text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-[#3A81F5] focus:border-[#3A81F5] outline-none shadow-2xs"
            style={{ backgroundColor: '#FFFFFF' }}
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => {
              soundFx.playClick();
              setFilterType('all');
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs ${
              filterType === 'all'
                ? 'text-white shadow-sm'
                : 'text-slate-700 border border-slate-200 hover:bg-slate-50'
            }`}
            style={filterType === 'all' ? { background: BRAND_GRADIENT } : { backgroundColor: '#FFFFFF' }}
          >
            All ({activeDataset.length})
          </button>
          <button
            onClick={() => {
              soundFx.playClick();
              setFilterType('winners');
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs ${
              filterType === 'winners'
                ? 'text-white shadow-sm'
                : 'text-slate-700 border border-slate-200 hover:bg-slate-50'
            }`}
            style={filterType === 'winners' ? { background: BRAND_GRADIENT } : { backgroundColor: '#FFFFFF' }}
          >
            Top 10 Rewards
          </button>
          {!isDemoMode && (
            <button
              onClick={() => {
                soundFx.playClick();
                setFilterType('my_rank');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs ${
                filterType === 'my_rank'
                  ? 'text-white shadow-sm'
                  : 'text-slate-700 border border-slate-200 hover:bg-slate-50'
              }`}
              style={filterType === 'my_rank' ? { background: BRAND_GRADIENT } : { backgroundColor: '#FFFFFF' }}
            >
              My Rank
            </button>
          )}
        </div>
      </div>

      {/* Leaderboard List (Mobile Cards + Desktop Table) */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
        {/* Mobile Responsive Card View (< sm) */}
        <div className="sm:hidden divide-y divide-slate-100">
          {!hasEntries || filteredEntries.length === 0 ? (
            <div className="py-10 px-4 text-center text-slate-400 font-medium text-xs bg-white">
              {isLoading && !isDemoMode
                ? 'Loading authoritative contest standings...'
                : syncError && !isDemoMode
                ? 'Unable to sync leaderboard right now. Please try refreshing.'
                : filterType === 'my_rank' && !isDemoMode
                ? 'You have not joined this contest yet. Join now to view your rank!'
                : 'No active submissions yet. Play now to join the rankings!'}
            </div>
          ) : (
            filteredEntries.map((entry) => {
              const isUser = Boolean(!isDemoMode && isCurrentUserEntry(entry));
              return (
                <div
                  key={entry.id}
                  className={`p-3.5 space-y-2.5 ${isUser ? 'bg-blue-50/70' : 'bg-white'}`}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-7 h-7 rounded-full text-white font-black text-xs flex items-center justify-center shadow-2xs shrink-0"
                        style={{ background: BRAND_GRADIENT }}
                      >
                        {entry.rank}
                      </span>
                      {entry.avatar && (isDemoMode || entry.avatar.startsWith('http') || entry.avatar.startsWith('data:')) ? (
                        <img
                          src={entry.avatar}
                          alt={entry.userName}
                          className="w-7 h-7 rounded-full object-cover border border-slate-200 shrink-0"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span className="truncate max-w-[140px]">{entry.userName}</span>
                          {isUser && (
                            <span
                              className="text-[9px] text-white px-1.5 py-0.5 rounded-full font-bold shrink-0"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              YOU
                            </span>
                          )}
                          {renderDemoBadge(entry)}
                        </div>
                        <p className="text-[10px] text-slate-400 font-medium">
                          {formatSubmissionDate(entry)}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0">{renderPrize(entry)}</div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-xs">
                    <span className="px-2.5 py-1 rounded-lg font-black text-[11px] text-[#3A81F5] bg-blue-50 border border-blue-200/80 tabular-nums">
                      Score: {entry.score}/{entry.totalQuestions || 10}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg font-mono font-semibold text-[11px] text-slate-700 bg-slate-50 border border-slate-200 tabular-nums">
                      Time: {formatTimeDisplay(entry.timeTakenSeconds)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View (sm+) */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[10px] uppercase tracking-wider font-bold">
                <th className="py-3 px-4 w-16 whitespace-nowrap">Rank</th>
                <th className="py-3 px-4 min-w-[160px]">Contestant</th>
                <th className="py-3 px-4 text-center w-24 whitespace-nowrap">Score</th>
                <th className="py-3 px-4 text-center w-28 whitespace-nowrap">Time Taken</th>
                <th className="py-3 px-4 text-center w-28 whitespace-nowrap">Prize</th>
                <th className="py-3 px-4 text-center w-36 whitespace-nowrap">Submitted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!hasEntries || filteredEntries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-4 text-center text-slate-400 font-medium text-xs bg-white">
                    {isLoading && !isDemoMode
                      ? 'Loading authoritative contest standings...'
                      : syncError && !isDemoMode
                      ? 'Unable to sync leaderboard right now. Please try refreshing.'
                      : filterType === 'my_rank' && !isDemoMode
                      ? 'You have not joined this contest yet. Join now to view your rank!'
                      : 'No active submissions yet. Play now to join the rankings!'}
                  </td>
                </tr>
              ) : (
                filteredEntries.map((entry) => {
                  const isUser = Boolean(!isDemoMode && isCurrentUserEntry(entry));
                  const contestantName = entry.userName;

                  return (
                    <tr
                      key={entry.id}
                      className={`transition-colors ${
                        isUser ? 'bg-blue-50/70 font-semibold' : 'hover:bg-slate-50/80 bg-white'
                      }`}
                    >
                      <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                        <div className="flex items-center">
                          <span
                            className="w-7 h-7 rounded-full text-white font-black text-xs flex items-center justify-center shadow-2xs"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            {entry.rank}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 align-middle">
                        <div className="font-bold text-slate-900 flex items-center gap-2 min-w-0">
                          {isDemoMode && entry.avatar ? (
                            <img
                              src={entry.avatar}
                              alt={contestantName}
                              className="w-6 h-6 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                          ) : null}
                          <span className="truncate">{contestantName}</span>
                          {isUser && (
                            <span
                              className="text-[9px] text-white px-2 py-0.5 rounded-full font-bold shadow-2xs shrink-0"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              YOU
                            </span>
                          )}
                          {renderDemoBadge(entry)}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap align-middle">
                        <span className="w-16 h-7 inline-flex items-center justify-center rounded-lg font-black text-xs text-[#3A81F5] bg-blue-50 border border-blue-200/80 shadow-2xs tabular-nums">
                          {entry.score}/{entry.totalQuestions || 10}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-center align-middle">
                        <div className="flex items-center justify-center">
                          <span className="min-w-[76px] px-2.5 h-7 inline-flex items-center justify-center rounded-lg font-mono font-semibold text-xs text-slate-700 bg-slate-50 border border-slate-200 shadow-2xs tabular-nums whitespace-nowrap">
                            {formatTimeDisplay(entry.timeTakenSeconds)}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-center align-middle">
                        <div className="flex items-center justify-center">
                          {renderPrize(entry)}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-center text-[11px] font-medium text-slate-500 whitespace-nowrap tabular-nums align-middle">
                        {formatSubmissionDate(entry)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
