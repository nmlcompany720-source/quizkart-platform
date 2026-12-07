import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Gift,
  Copy,
  Check,
  Share2,
  MoreVertical
} from 'lucide-react';
import { ReferralDetails, ReferralRecord, UserProfile } from '../types';
import {
  buildReferralInviteLink,
  deriveUserReferralCode
} from '../utils/referralProgram';
import {
  ensureUserReferralCodeViaBackend,
  fetchUserReferralSummaryViaBackend
} from '../firebase';
import { safeCopyToClipboard } from '../utils/clipboard';
import { soundFx } from '../utils/audio';

const BRAND_GRADIENT = 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)';

interface ReferEarnCardProps {
  userProfile: UserProfile;
  currentUserUid?: string | null;
  onShowNotice?: (msg: string) => void;
  onReferralSynced?: (referrals: ReferralDetails) => void;
  onOpenReferralHistory?: () => void;
  onOpenProgramDetails?: () => void;
}

export const ReferEarnCard: React.FC<ReferEarnCardProps> = ({
  userProfile,
  currentUserUid,
  onShowNotice,
  onReferralSynced,
  onOpenReferralHistory,
  onOpenProgramDetails
}) => {
  const [serverReferrals, setServerReferrals] = useState<ReferralDetails | null>(
    userProfile?.referrals?.referralCode ? userProfile.referrals : null
  );
  const [copiedCode, setCopiedCode] = useState(false);
  const [sharedFeedback, setSharedFeedback] = useState<string | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (userProfile?.referrals?.referralCode) {
      setServerReferrals(userProfile.referrals);
    }
  }, [userProfile?.referrals]);

  // Automatically close three-dot menu on outside click/tap, Escape key, or browser Back
  useEffect(() => {
    if (!isMenuOpen) return;

    const handleOutsidePointer = (event: MouseEvent | TouchEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMenuOpen(false);
      }
    };

    const handlePopState = () => {
      setIsMenuOpen(false);
    };

    document.addEventListener('mousedown', handleOutsidePointer);
    document.addEventListener('touchstart', handleOutsidePointer);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('popstate', handlePopState);
    return () => {
      document.removeEventListener('mousedown', handleOutsidePointer);
      document.removeEventListener('touchstart', handleOutsidePointer);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [isMenuOpen]);

  // Ensure permanent unique referral code is allocated & persisted on backend for registered users
  useEffect(() => {
    let active = true;
    const isRegistered = Boolean(userProfile?.isRegistered);
    const hasIdentity = Boolean(userProfile?.uid || currentUserUid || userProfile?.email);
    if (!isRegistered || !hasIdentity) return;

    ensureUserReferralCodeViaBackend({
      uid: userProfile?.uid || currentUserUid || undefined,
      email: userProfile?.email || undefined,
      customUserId: userProfile?.customUserId || userProfile?.id || undefined
    })
      .then((res) => {
        if (!active || !res?.referrals) return;
        setServerReferrals(res.referrals);
        if (
          res.referrals.referralCode &&
          res.referrals.referralCode !== userProfile?.referrals?.referralCode
        ) {
          onReferralSynced?.(res.referrals);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [
    userProfile?.isRegistered,
    userProfile?.uid,
    userProfile?.email,
    userProfile?.customUserId,
    userProfile?.id,
    userProfile?.referrals?.referralCode,
    currentUserUid,
    onReferralSynced
  ]);

  const [liveSummary, setLiveSummary] = useState<{
    successfulReferralsCount: number;
    rewardsEarnedAmount: number;
    history: ReferralRecord[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    const isRegistered = Boolean(userProfile?.isRegistered);
    const uid = userProfile?.uid || currentUserUid || undefined;
    const email = userProfile?.email || undefined;
    if (!isRegistered || (!uid && !email)) return;

    fetchUserReferralSummaryViaBackend({ uid, email })
      .then((summary) => {
        if (active && summary) {
          setLiveSummary(summary);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [userProfile?.isRegistered, userProfile?.uid, userProfile?.email, currentUserUid]);

  const activeReferrals = serverReferrals || userProfile?.referrals;

  const referralCode = useMemo(() => {
    const persisted = String(activeReferrals?.referralCode || '').trim().toUpperCase();
    if (persisted && !persisted.includes('DEMO')) return persisted;
    return deriveUserReferralCode(userProfile, currentUserUid);
  }, [activeReferrals?.referralCode, userProfile, currentUserUid]);

  // Always build official Netlify production URL dynamically with user's actual referral code
  const referralLink = useMemo(() => {
    return buildReferralInviteLink(referralCode);
  }, [referralCode]);

  // Genuine persisted referral records only — never mock or hardcoded entries
  const realHistory: ReferralRecord[] = useMemo(() => {
    if (liveSummary && liveSummary.history.length > 0) {
      return liveSummary.history;
    }
    const list = activeReferrals?.history;
    if (!Array.isArray(list)) return [];
    return list.filter((item) => Boolean(item && item.id));
  }, [liveSummary, activeReferrals?.history]);

  const successfulReferralsCount = useMemo(() => {
    if (liveSummary) {
      return liveSummary.successfulReferralsCount;
    }
    if (realHistory.length > 0) {
      return realHistory.filter(
        (item) =>
          item.status === 'Paid' ||
          item.status === 'Approved' ||
          item.status === 'Qualified' ||
          item.status === 'credited'
      ).length;
    }
    const storedCount = Number(activeReferrals?.totalReferralsCount || 0);
    return Number.isFinite(storedCount) && storedCount > 0 ? storedCount : 0;
  }, [liveSummary, realHistory, activeReferrals?.totalReferralsCount]);

  const rewardsEarnedAmount = useMemo(() => {
    if (liveSummary) {
      return liveSummary.rewardsEarnedAmount;
    }
    const storedBonus = Number(activeReferrals?.totalBonusEarned || 0);
    return Number.isFinite(storedBonus) && storedBonus > 0 ? storedBonus : 0;
  }, [liveSummary, activeReferrals?.totalBonusEarned]);

  const handleCopyCode = async () => {
    soundFx.playClick();
    const ok = await safeCopyToClipboard(referralCode);
    if (ok) {
      setCopiedCode(true);
      setSharedFeedback('Referral code copied!');
      onShowNotice?.('Referral code copied to clipboard.');
      setTimeout(() => {
        setCopiedCode(false);
        setSharedFeedback(null);
      }, 2200);
    }
  };

  const handleShareInvite = async () => {
    soundFx.playClick();
    const activeCode = String(referralCode || '').trim().toUpperCase();
    const shareUrl = buildReferralInviteLink(activeCode);
    const shareTitle = 'Join me on QuizKart';
    const shareText = `Play skill quizzes & contests on QuizKart! Use my referral code ${activeCode}: ${shareUrl}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: shareUrl
        });
        setSharedFeedback('Invite shared!');
        setTimeout(() => setSharedFeedback(null), 2200);
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }

    const copied = await safeCopyToClipboard(shareUrl);
    if (copied) {
      setSharedFeedback('Invite link copied!');
      onShowNotice?.('Referral invite link copied to clipboard.');
      setTimeout(() => setSharedFeedback(null), 2400);
    }
  };

  const handleSelectMenuOption = (option: 'history' | 'details') => {
    soundFx.playClick();
    setIsMenuOpen(false);
    if (option === 'history') {
      onOpenReferralHistory?.();
    } else {
      onOpenProgramDetails?.();
    }
  };

  return (
    <section
      id="refer-and-earn-card"
      aria-label="Refer and Earn"
      className="rounded-2xl bg-white text-slate-900 p-5 sm:p-6 border border-slate-200/90 shadow-sm space-y-4"
    >
      {/* Header Row: Gift Icon + Refer & Earn Title on Left, 3-Dot Menu at Extreme Right */}
      <div className="flex items-center justify-between gap-2.5 border-b border-slate-100 pb-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center text-white shadow-xs shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            <Gift className="w-4 h-4 text-white" />
          </div>
          <h3 className="text-sm sm:text-base font-black text-slate-900 tracking-tight leading-tight">
            Refer &amp; Earn
          </h3>
        </div>

        <div ref={menuContainerRef} className="relative flex items-center shrink-0">
          <button
            type="button"
            id="refer-earn-menu-btn"
            onClick={() => {
              soundFx.playClick();
              setIsMenuOpen((prev) => !prev);
            }}
            className="p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer flex items-center justify-center"
            aria-label="Refer and Earn menu"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {isMenuOpen && (
            <div
              id="refer-earn-three-dot-menu"
              role="menu"
              aria-label="Refer and Earn options"
              className="absolute right-0 top-full mt-1.5 w-44 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-40"
              style={{ backgroundColor: '#FFFFFF' }}
            >
              <button
                type="button"
                role="menuitem"
                id="refer-earn-menu-history"
                onClick={() => handleSelectMenuOption('history')}
                className="w-full px-3.5 py-2 text-left text-xs font-bold text-slate-900 hover:bg-slate-50 flex items-center transition-colors cursor-pointer"
              >
                <span>Referral History</span>
              </button>
              <button
                type="button"
                role="menuitem"
                id="refer-earn-menu-details"
                onClick={() => handleSelectMenuOption('details')}
                className="w-full px-3.5 py-2 text-left text-xs font-bold text-slate-900 hover:bg-slate-50 flex items-center transition-colors cursor-pointer"
              >
                <span>Program Details</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 1. My Referral Code + 2. Share Invite Button */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-stretch">
        <div className="sm:col-span-7 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200/90 min-w-0">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              My Referral Code
            </div>
            <div
              id="my-referral-code-value"
              className="text-sm sm:text-base font-black text-slate-900 tracking-wider font-mono truncate mt-0.5"
            >
              {referralCode}
            </div>
          </div>

          <button
            type="button"
            id="copy-referral-code-btn"
            onClick={handleCopyCode}
            className="px-3 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shrink-0 active:scale-95 shadow-2xs"
          >
            {copiedCode ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-600" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>

        <button
          type="button"
          id="share-referral-invite-btn"
          data-referral-link={referralLink}
          onClick={handleShareInvite}
          className="sm:col-span-5 py-3 px-4 rounded-xl text-white font-bold text-xs sm:text-sm tracking-wide shadow-md hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer flex items-center justify-center gap-2"
          style={{ background: BRAND_GRADIENT }}
        >
          <Share2 className="w-4 h-4 shrink-0" />
          <span>{sharedFeedback || 'Share Invite'}</span>
        </button>
      </div>

      {/* 3. Successful Referrals & Rewards Earned */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5">
        <div className="bg-indigo-50/60 rounded-xl p-3 sm:p-4 border border-indigo-200/80 flex flex-col items-center justify-center text-center min-h-[76px]">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-indigo-800">
            Successful Referrals
          </div>
          <div
            id="successful-referrals-count"
            className="text-lg sm:text-xl font-black text-[#4F46E5] mt-1 tabular-nums"
          >
            {successfulReferralsCount}
          </div>
        </div>

        <div className="bg-emerald-50/60 rounded-xl p-3 sm:p-4 border border-emerald-200/80 flex flex-col items-center justify-center text-center min-h-[76px]">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-emerald-800">
            Rewards Earned
          </div>
          <div
            id="referral-rewards-earned"
            className="text-lg sm:text-xl font-black text-[#059669] mt-1 tabular-nums"
          >
            ₹{rewardsEarnedAmount}
          </div>
        </div>
      </div>
    </section>
  );
};
