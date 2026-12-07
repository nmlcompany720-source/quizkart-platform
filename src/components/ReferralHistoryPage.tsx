import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  History,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { ReferralRecord, UserProfile } from '../types';
import { fetchUserReferralSummaryViaBackend } from '../firebase';
import { soundFx } from '../utils/audio';

const BRAND_GRADIENT = 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)';
const ITEMS_PER_PAGE = 10;

interface ReferralHistoryPageProps {
  userProfile: UserProfile;
  onBack: () => void;
}

function formatReferralStatusLabel(status: ReferralRecord['status']): string {
  switch (status) {
    case 'disabled_pending_legal_review':
      return 'Disabled — Pending Legal Review';
    case 'credited':
      return 'Paid';
    case 'pending':
      return 'Pending Qualification';
    case 'ineligible':
      return 'Rejected';
    default:
      return status || 'Registered';
  }
}

export const ReferralHistoryPage: React.FC<ReferralHistoryPageProps> = ({
  userProfile,
  onBack
}) => {
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [liveHistory, setLiveHistory] = useState<ReferralRecord[] | null>(null);

  useEffect(() => {
    let active = true;
    const uid = userProfile?.uid || undefined;
    const email = userProfile?.email || undefined;
    if (!uid && !email) return;

    fetchUserReferralSummaryViaBackend({ uid, email })
      .then((summary) => {
        if (active && summary) {
          setLiveHistory(summary.history);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [userProfile?.uid, userProfile?.email]);

  // Genuine persisted referral records belonging to the authenticated user (deduplicated, never fake)
  const realHistory: ReferralRecord[] = useMemo(() => {
    const mergedSource = [
      ...(Array.isArray(liveHistory) ? liveHistory : []),
      ...(Array.isArray(userProfile?.referrals?.history) ? userProfile.referrals.history : [])
    ];
    if (mergedSource.length === 0) return [];
    const seenIds = new Set<string>();
    const deduped: ReferralRecord[] = [];
    for (const item of mergedSource) {
      if (!item || !item.id) continue;
      const key = String(item.rewardId || item.referralEventId || item.id);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      deduped.push(item);
    }
    return deduped;
  }, [liveHistory, userProfile?.referrals?.history]);

  const totalPages = Math.max(1, Math.ceil(realHistory.length / ITEMS_PER_PAGE));
  const activePage = Math.min(Math.max(1, currentPage), totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const startIndex = (activePage - 1) * ITEMS_PER_PAGE;
  const paginatedHistory = useMemo(() => {
    return realHistory.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [realHistory, startIndex]);

  return (
    <div
      id="referral-history-full-page"
      className="w-full max-w-2xl mx-auto space-y-4 pb-12 animate-in fade-in duration-200"
    >
      {/* Top Navigation Bar with Back Button, Section Icon, and Page Title */}
      <div className="flex items-center justify-between py-1 gap-2">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            id="referral-history-back-btn"
            onClick={() => {
              soundFx.playClick();
              onBack();
            }}
            className="p-1.5 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            title="Back to Profile"
            aria-label="Back to Profile"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white shadow-xs shrink-0 -ml-0.5"
              style={{ background: BRAND_GRADIENT }}
            >
              <History className="w-3.5 h-3.5 text-white" />
            </div>
            <h1 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
              Referral History
            </h1>
          </div>
        </div>
      </div>

      {/* Single Clean Referral History Container (Max 10 records per page) */}
      <div
        id="referral-history-panel"
        className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-sm space-y-3"
        style={{ backgroundColor: '#FFFFFF' }}
      >
        <div className="flex items-center justify-end">
          <span
            id="referral-history-record-count"
            className="text-[11px] font-bold text-slate-600 tabular-nums"
          >
            {realHistory.length}
          </span>
        </div>

        {realHistory.length === 0 ? (
          <div className="py-6 text-center">
            <p className="text-xs font-bold text-slate-800">No referrals yet.</p>
          </div>
        ) : (
          <div id="referral-history-records-list" className="divide-y divide-slate-100">
            {paginatedHistory.map((item) => {
              const displayStatus = formatReferralStatusLabel(item.status);
              const paymentLabel =
                item.paymentStatus ||
                (item.status === 'Paid' || item.status === 'credited'
                  ? 'Paid'
                  : item.status === 'Approved'
                    ? 'Approved'
                    : item.status === 'Rejected' || item.status === 'ineligible'
                      ? 'Rejected'
                      : item.status === 'disabled_pending_legal_review'
                        ? 'Disabled — Pending Legal Review'
                        : 'Pending');

              return (
                <div
                  key={item.id}
                  className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-bold text-slate-900 truncate">
                        {item.friendName || 'Referred User'}
                      </span>
                      {item.friendMobileMasked && (
                        <span className="text-[11px] font-mono text-slate-500">
                          ({item.friendMobileMasked})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>Registered: {item.signupDate || '—'}</span>
                      <span>•</span>
                      <span>
                        {item.qualifyingEventStatus ||
                          (item.programType === 'deposit_share'
                            ? 'Deposit Share Rewards'
                            : item.programType === 'fixed_bonus'
                              ? 'Fixed Referral Bonus'
                              : 'Pending Qualification')}
                      </span>
                      {item.transactionRef && (
                        <>
                          <span>•</span>
                          <span className="font-mono">{item.transactionRef}</span>
                        </>
                      )}
                    </div>
                    {item.rejectionReason && (
                      <div className="text-[11px] text-rose-600 font-medium">
                        Reason: {item.rejectionReason}
                      </div>
                    )}
                  </div>

                  <div className="text-right shrink-0 space-y-0.5">
                    <div className="font-black text-slate-900 tabular-nums">
                      ₹{Number(item.bonusAmount || 0)}
                    </div>
                    <div className="text-[11px] font-bold text-slate-700">{displayStatus}</div>
                    <div className="text-[10px] font-medium text-slate-500">
                      Payment: {paymentLabel}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination Control directly below Referral History container (Matches Transactions page "< 1 / 1 >" design) */}
      <div className="flex items-center justify-end pt-1">
        <div
          id="referral-history-pagination"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl shadow-md text-white font-mono text-xs font-bold select-none"
          style={{ background: BRAND_GRADIENT }}
        >
          <button
            type="button"
            id="ref-page-prev-btn"
            disabled={activePage <= 1}
            onClick={() => {
              if (activePage > 1) {
                soundFx.playClick();
                setCurrentPage((prev) => Math.max(1, prev - 1));
              }
            }}
            className={`p-1 rounded-lg transition-all flex items-center justify-center ${
              activePage <= 1
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-white/20 active:scale-90 cursor-pointer text-white'
            }`}
            aria-label="Previous page"
            title="Previous page"
          >
            <ChevronLeft className="w-4 h-4 text-white stroke-[2.5]" />
          </button>

          <span
            id="ref-page-indicator"
            className="px-2 text-white tracking-widest text-xs font-black"
          >
            {activePage} / {totalPages}
          </span>

          <button
            type="button"
            id="ref-page-next-btn"
            disabled={activePage >= totalPages}
            onClick={() => {
              if (activePage < totalPages) {
                soundFx.playClick();
                setCurrentPage((prev) => Math.min(totalPages, prev + 1));
              }
            }}
            className={`p-1 rounded-lg transition-all flex items-center justify-center ${
              activePage >= totalPages
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-white/20 active:scale-90 cursor-pointer text-white'
            }`}
            aria-label="Next page"
            title="Next page"
          >
            <ChevronRight className="w-4 h-4 text-white stroke-[2.5]" />
          </button>
        </div>
      </div>
    </div>
  );
};
