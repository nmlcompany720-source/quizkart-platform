import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Gift,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Save,
  Percent,
  IndianRupee,
  History,
  CheckCircle2,
  Loader2,
  FileText,
  RefreshCw,
  Check,
  X,
  Wallet
} from 'lucide-react';
import {
  DepositShareProgramConfig,
  FixedReferralBonusProgramConfig,
  ReferralAttributionRecord,
  ReferralProgramConfig,
  ReferralProgramStackingRule,
  ReferralRecord,
  ReferralRewardLedgerRecord,
  UserProfile
} from '../types';
import {
  REFERRAL_ACTIVE_LABEL,
  REFERRAL_LEGAL_REVIEW_LABEL,
  REFERRAL_REWARD_TYPE_LOCKED,
  getCachedReferralProgramConfig,
  normalizeReferralProgramConfig
} from '../utils/referralProgram';
import {
  AUTHORIZED_ADMIN_EMAIL,
  approveReferralRewardViaBackend,
  fetchAdminReferralOverviewViaBackend,
  fetchReferralProgramConfigFromFirestore,
  getActiveAdminAuthContext,
  isFirebaseVerifiedAdmin,
  payReferralRewardViaBackend,
  rejectReferralRewardViaBackend,
  saveReferralProgramConfigToFirestore
} from '../firebase';
import { soundFx } from '../utils/audio';

const BRAND_GRADIENT = 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)';

interface ReferralManagementTabProps {
  registeredUsers: UserProfile[];
  onShowToast?: (msg: string, type?: 'success' | 'info') => void;
}

interface AdminReferralHistoryRow extends ReferralRecord {
  referrerName: string;
  referrerEmail: string;
}

export const ReferralManagementTab: React.FC<ReferralManagementTabProps> = ({
  registeredUsers,
  onShowToast
}) => {
  const [savedConfig, setSavedConfig] = useState<ReferralProgramConfig>(() =>
    getCachedReferralProgramConfig()
  );

  // Strictly isolated section states so Program A and Program B never interfere with each other
  const [depositShareDraft, setDepositShareDraft] = useState<DepositShareProgramConfig>(
    () => getCachedReferralProgramConfig().depositShare
  );
  const [fixedBonusDraft, setFixedBonusDraft] = useState<FixedReferralBonusProgramConfig>(
    () => getCachedReferralProgramConfig().fixedBonus
  );
  const [stackingRuleDraft, setStackingRuleDraft] = useState<ReferralProgramStackingRule>(
    () => getCachedReferralProgramConfig().stackingRule || 'highest_only'
  );

  const [attributions, setAttributions] = useState<ReferralAttributionRecord[]>([]);
  const [rewards, setRewards] = useState<ReferralRewardLedgerRecord[]>([]);
  const [ledgerFilter, setLedgerFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED'>('ALL');
  const [activeLedgerView, setActiveLedgerView] = useState<'ledger' | 'attributions' | 'paid'>('ledger');
  const [rejectingRewardId, setRejectingRewardId] = useState<string | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState<string>('');
  const [actionRewardId, setActionRewardId] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [savingProgram, setSavingProgram] = useState<'deposit_share' | 'fixed_bonus' | 'stacking' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const adminCtx = getActiveAdminAuthContext();
  const isVerifiedAdmin = isFirebaseVerifiedAdmin(adminCtx.user);

  const loadOverview = useCallback(async () => {
    setIsLoading(true);
    setLocalError(null);
    try {
      if (isFirebaseVerifiedAdmin(getActiveAdminAuthContext().user)) {
        const overview = await fetchAdminReferralOverviewViaBackend();
        const normalized = normalizeReferralProgramConfig(overview.config);
        setSavedConfig(normalized);
        setDepositShareDraft(normalized.depositShare);
        setFixedBonusDraft(normalized.fixedBonus);
        setStackingRuleDraft(normalized.stackingRule || 'highest_only');
        setAttributions(overview.attributions);
        setRewards(overview.rewards);
      } else {
        const cfg = await fetchReferralProgramConfigFromFirestore();
        const normalized = normalizeReferralProgramConfig(cfg);
        setSavedConfig(normalized);
        setDepositShareDraft(normalized.depositShare);
        setFixedBonusDraft(normalized.fixedBonus);
        setStackingRuleDraft(normalized.stackingRule || 'highest_only');
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Unable to load referral management overview.');
      try {
        const cfg = await fetchReferralProgramConfigFromFirestore();
        const normalized = normalizeReferralProgramConfig(cfg);
        setSavedConfig(normalized);
        setDepositShareDraft(normalized.depositShare);
        setFixedBonusDraft(normalized.fixedBonus);
        setStackingRuleDraft(normalized.stackingRule || 'highest_only');
      } catch {}
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Genuine referral history derived strictly from real user records (no mock/seed data)
  const allGenuineHistory: AdminReferralHistoryRow[] = useMemo(() => {
    const rows: AdminReferralHistoryRow[] = [];
    (registeredUsers || []).forEach((user) => {
      const list = user?.referrals?.history;
      if (!Array.isArray(list)) return;
      list.forEach((rec) => {
        if (!rec || !rec.id) return;
        rows.push({
          ...rec,
          referrerName: user.name || 'User',
          referrerEmail: user.email || ''
        });
      });
    });
    return rows;
  }, [registeredUsers]);

  const depositShareHistory = useMemo(
    () => allGenuineHistory.filter((r) => r.programType === 'deposit_share'),
    [allGenuineHistory]
  );

  const fixedBonusHistory = useMemo(
    () => allGenuineHistory.filter((r) => r.programType === 'fixed_bonus'),
    [allGenuineHistory]
  );

  const filteredRewards = useMemo(() => {
    if (ledgerFilter === 'ALL') return rewards;
    if (ledgerFilter === 'REJECTED') {
      return rewards.filter((r) => r.status === 'REJECTED' || r.status === 'CANCELLED');
    }
    return rewards.filter((r) => r.status === ledgerFilter);
  }, [rewards, ledgerFilter]);

  const paidRewards = useMemo(
    () => rewards.filter((r) => r.status === 'PAID'),
    [rewards]
  );

  const handleSaveDepositShareConfig = async (overrideEnabled?: boolean) => {
    soundFx.playClick();
    setLocalError(null);

    if (!isFirebaseVerifiedAdmin(getActiveAdminAuthContext().user)) {
      setLocalError(`Authorized Admin Google sign-in (${AUTHORIZED_ADMIN_EMAIL}) required.`);
      onShowToast?.(`Admin verification required (${AUTHORIZED_ADMIN_EMAIL})`, 'info');
      return;
    }

    const nextEnabled =
      typeof overrideEnabled === 'boolean' ? overrideEnabled : Boolean(depositShareDraft.enabled);
    const safePct = Math.min(50, Math.max(0, Number(depositShareDraft.percentage) || 0));
    const safeMin = Math.min(100000, Math.max(0, Math.round(Number(depositShareDraft.minQualifyingDeposit) || 0)));

    setSavingProgram('deposit_share');
    try {
      const nextPayload: ReferralProgramConfig = {
        ...savedConfig,
        stackingRule: stackingRuleDraft,
        depositShare: {
          ...depositShareDraft,
          percentage: safePct,
          minQualifyingDeposit: safeMin,
          enabled: nextEnabled,
          status: nextEnabled ? 'active' : 'disabled_pending_legal_review',
          deductFromReferredDeposit: false,
          allowAutoEnable: false,
          rewardType: nextEnabled ? `Deposit Share (${safePct}%)` : REFERRAL_REWARD_TYPE_LOCKED
        }
      };

      const persisted = await saveReferralProgramConfigToFirestore(nextPayload, {
        program: 'deposit_share',
        action: nextEnabled
          ? 'Approved & Enabled Deposit Share Rewards'
          : 'Updated Deposit Share Rewards Config (Disabled)',
        details: `Rate ${safePct}% | Min Deposit ₹${safeMin} | Completed deposit required: ${depositShareDraft.requireCompletedDeposit ? 'Yes' : 'No'} | Status: ${nextEnabled ? REFERRAL_ACTIVE_LABEL : REFERRAL_LEGAL_REVIEW_LABEL}`
      });

      setSavedConfig(persisted);
      setDepositShareDraft(persisted.depositShare);
      soundFx.playSuccess();
      onShowToast?.(
        nextEnabled
          ? 'Deposit Share Rewards configuration approved and enabled.'
          : 'Deposit Share Rewards settings saved (Disabled — Pending Legal Review).',
        'success'
      );
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to save Deposit Share configuration.');
    } finally {
      setSavingProgram(null);
    }
  };

  const handleSaveFixedBonusConfig = async (overrideEnabled?: boolean) => {
    soundFx.playClick();
    setLocalError(null);

    if (!isFirebaseVerifiedAdmin(getActiveAdminAuthContext().user)) {
      setLocalError(`Authorized Admin Google sign-in (${AUTHORIZED_ADMIN_EMAIL}) required.`);
      onShowToast?.(`Admin verification required (${AUTHORIZED_ADMIN_EMAIL})`, 'info');
      return;
    }

    const nextEnabled =
      typeof overrideEnabled === 'boolean' ? overrideEnabled : Boolean(fixedBonusDraft.enabled);
    const safeAmount = Math.min(10000, Math.max(0, Math.round(Number(fixedBonusDraft.fixedAmount) || 0)));
    const safeMin = Math.min(100000, Math.max(0, Math.round(Number(fixedBonusDraft.minQualifyingDeposit) || 0)));

    setSavingProgram('fixed_bonus');
    try {
      const nextPayload: ReferralProgramConfig = {
        ...savedConfig,
        stackingRule: stackingRuleDraft,
        fixedBonus: {
          ...fixedBonusDraft,
          fixedAmount: safeAmount,
          minQualifyingDeposit: safeMin,
          enabled: nextEnabled,
          status: nextEnabled ? 'active' : 'disabled_pending_legal_review',
          idempotencyRequired: true,
          allowAutoEnable: false,
          rewardType: nextEnabled ? `Fixed Bonus (₹${safeAmount})` : REFERRAL_REWARD_TYPE_LOCKED
        }
      };

      const persisted = await saveReferralProgramConfigToFirestore(nextPayload, {
        program: 'fixed_bonus',
        action: nextEnabled
          ? 'Approved & Enabled Fixed Referral Bonus'
          : 'Updated Fixed Referral Bonus Config (Disabled)',
        details: `Fixed Amount ₹${safeAmount} | Min Deposit ₹${safeMin} | Qualifying: ${fixedBonusDraft.minQualifyingAction} | Status: ${nextEnabled ? REFERRAL_ACTIVE_LABEL : REFERRAL_LEGAL_REVIEW_LABEL}`
      });

      setSavedConfig(persisted);
      setFixedBonusDraft(persisted.fixedBonus);
      soundFx.playSuccess();
      onShowToast?.(
        nextEnabled
          ? 'Fixed Referral Bonus configuration approved and enabled.'
          : 'Fixed Referral Bonus settings saved (Disabled — Pending Legal Review).',
        'success'
      );
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to save Fixed Referral Bonus configuration.');
    } finally {
      setSavingProgram(null);
    }
  };

  const handleSaveStackingRule = async (nextRule: ReferralProgramStackingRule) => {
    soundFx.playClick();
    setStackingRuleDraft(nextRule);
    if (!isFirebaseVerifiedAdmin(getActiveAdminAuthContext().user)) return;

    setSavingProgram('stacking');
    setLocalError(null);
    try {
      const persisted = await saveReferralProgramConfigToFirestore(
        { ...savedConfig, stackingRule: nextRule },
        {
          program: 'system',
          action: 'Updated Program Stacking Rule',
          details: `Stacking rule set to: ${nextRule}`
        }
      );
      setSavedConfig(persisted);
      setStackingRuleDraft(persisted.stackingRule || nextRule);
      soundFx.playSuccess();
      onShowToast?.('Referral stacking rule updated.', 'success');
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to save stacking rule.');
    } finally {
      setSavingProgram(null);
    }
  };

  const handleApproveReward = async (rewardId: string) => {
    soundFx.playClick();
    setActionRewardId(rewardId);
    setLocalError(null);
    try {
      const updated = await approveReferralRewardViaBackend(rewardId);
      setRewards((prev) => prev.map((r) => (r.rewardId === rewardId ? updated : r)));
      soundFx.playSuccess();
      onShowToast?.(`Reward ${rewardId} approved.`, 'success');
    } catch (err: any) {
      setLocalError(err?.message || 'Unable to approve reward.');
    } finally {
      setActionRewardId(null);
    }
  };

  const handleConfirmRejectReward = async (rewardId: string) => {
    soundFx.playClick();
    const cleanReason = rejectReasonInput.trim();
    if (!cleanReason) {
      setLocalError('Please enter a clear rejection reason.');
      return;
    }
    setActionRewardId(rewardId);
    setLocalError(null);
    try {
      const updated = await rejectReferralRewardViaBackend(rewardId, cleanReason);
      setRewards((prev) => prev.map((r) => (r.rewardId === rewardId ? updated : r)));
      setRejectingRewardId(null);
      setRejectReasonInput('');
      soundFx.playSuccess();
      onShowToast?.(`Reward ${rewardId} rejected.`, 'info');
    } catch (err: any) {
      setLocalError(err?.message || 'Unable to reject reward.');
    } finally {
      setActionRewardId(null);
    }
  };

  const handlePayReward = async (rewardId: string) => {
    soundFx.playClick();
    setActionRewardId(rewardId);
    setLocalError(null);
    try {
      const result = await payReferralRewardViaBackend(rewardId);
      setRewards((prev) => prev.map((r) => (r.rewardId === rewardId ? result.reward : r)));
      soundFx.playSuccess();
      onShowToast?.(
        result.alreadyPaid
          ? `Reward ${rewardId} was already paid (${result.reward.paymentReference}).`
          : `Reward ${rewardId} paid (${result.reward.paymentReference}).`,
        'success'
      );
      await loadOverview();
    } catch (err: any) {
      setLocalError(err?.message || 'Unable to pay reward.');
    } finally {
      setActionRewardId(null);
    }
  };

  const renderEligibilityCheckboxes = (
    prefix: string,
    eligibility: DepositShareProgramConfig['eligibility'],
    onChange: (next: DepositShareProgramConfig['eligibility']) => void
  ) => (
    <div className="space-y-2">
      <div className="text-xs font-bold text-slate-700">Eligibility &amp; Exclusion Rules</div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {[
          { key: 'excludeSelfReferral', label: 'Exclude Self-Referral' },
          { key: 'excludeDuplicateAccounts', label: 'Exclude Duplicate Accounts' },
          { key: 'excludeFailedCancelledRefundedDeposits', label: 'Exclude Failed / Cancelled / Refunded Deposits' },
          { key: 'excludeSuspiciousActivity', label: 'Exclude Suspicious / Anti-Cheat Activity' }
        ].map((rule) => {
          const checked = Boolean(eligibility[rule.key as keyof typeof eligibility]);
          return (
            <label
              key={`${prefix}-${rule.key}`}
              className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) =>
                  onChange({
                    ...eligibility,
                    [rule.key]: e.target.checked
                  })
                }
                className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>{rule.label}</span>
            </label>
          );
        })}
      </div>
    </div>
  );

  const renderHistoryTable = (rows: AdminReferralHistoryRow[], emptyMessage: string) => (
    <div className="space-y-2 pt-2 border-t border-slate-100">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-black text-slate-800">
          <History className="w-3.5 h-3.5 text-slate-500" />
          <span>Referral History &amp; Transaction Reference</span>
        </div>
        <span className="text-[11px] font-bold text-slate-500">{rows.length} records</span>
      </div>

      {rows.length === 0 ? (
        <div className="py-6 text-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs font-semibold text-slate-500">
          {emptyMessage}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                <th className="py-2.5 px-3">Referrer</th>
                <th className="py-2.5 px-3">Referred User</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Reward Type</th>
                <th className="py-2.5 px-3">Transaction Ref</th>
                <th className="py-2.5 px-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="bg-white">
                  <td className="py-2.5 px-3 font-semibold text-slate-800">{row.referrerName}</td>
                  <td className="py-2.5 px-3 text-slate-700">{row.friendName || '—'}</td>
                  <td className="py-2.5 px-3 text-slate-500">{row.signupDate || '—'}</td>
                  <td className="py-2.5 px-3 text-slate-600">{row.rewardType || REFERRAL_REWARD_TYPE_LOCKED}</td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                    {row.transactionRef || row.referralEventId || row.id}
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold text-amber-700">
                    {row.status === 'disabled_pending_legal_review' ? 'Pending Legal Review' : row.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  const bothDisabled = !savedConfig.depositShare.enabled && !savedConfig.fixedBonus.enabled;

  return (
    <div id="admin-referral-management-section" className="space-y-6">
      {/* Header Card */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-xs shrink-0"
              style={{ background: BRAND_GRADIENT }}
            >
              <Gift className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-black text-slate-900 leading-tight">
                Referral Management
              </h2>
              <p className="text-xs text-slate-500 font-medium">
                Two independent referral program configurations, reward ledger &amp; payout controls
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${
                bothDisabled
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-700'
              }`}
            >
              {bothDisabled ? <Lock className="w-3.5 h-3.5 shrink-0" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
              <span>{bothDisabled ? REFERRAL_LEGAL_REVIEW_LABEL : REFERRAL_ACTIVE_LABEL}</span>
            </span>
            {isVerifiedAdmin ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Admin Verified</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>Sign in as {AUTHORIZED_ADMIN_EMAIL}</span>
              </span>
            )}
          </div>
        </div>

        {/* Stacking & Governance Banner */}
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-700 space-y-0.5">
            <div className="font-black text-slate-900">
              {bothDisabled
                ? 'Cash & Withdrawable Referral Payouts Disabled Pending Legal Review'
                : 'Admin-Approved Program Active — Payouts Require Ledger Approval'}
            </div>
            <p className="text-[11px] font-medium text-slate-600">
              Programs stay disabled by default and never auto-enable. Approved rewards are only credited after explicit Admin payout confirmation.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label htmlFor="referral-stacking-rule-select" className="text-[11px] font-bold text-slate-700 whitespace-nowrap">
              Stacking Rule:
            </label>
            <select
              id="referral-stacking-rule-select"
              value={stackingRuleDraft}
              disabled={!isVerifiedAdmin || savingProgram === 'stacking'}
              onChange={(e) => void handleSaveStackingRule(e.target.value as ReferralProgramStackingRule)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:border-[#4A7DF3]"
            >
              <option value="highest_only">Highest Reward Only</option>
              <option value="both">Allow Both Programs</option>
              <option value="deposit_share_only">Deposit Share Only</option>
              <option value="fixed_bonus_only">Fixed Bonus Only</option>
            </select>
          </div>
        </div>

        {localError && (
          <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-bold text-rose-700">
            {localError}
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          <span>Loading Referral Program Settings...</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* ===================================================== */}
            {/* SECTION A: DEPOSIT SHARE REWARDS (INDEPENDENT)       */}
            {/* ===================================================== */}
            <section
              id="admin-referral-deposit-share"
              className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-5"
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <Percent className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900">A. Deposit Share Rewards</h3>
                    <p className="text-[11px] font-medium text-slate-500">
                      Independent percentage-based deposit referral configuration
                    </p>
                  </div>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-lg border text-[10px] font-black shrink-0 ${
                    savedConfig.depositShare.enabled
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {savedConfig.depositShare.enabled ? 'Active' : REFERRAL_LEGAL_REVIEW_LABEL}
                </span>
              </div>

              {/* Explicit Admin Activation Control */}
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-slate-800">Program Activation Status</div>
                  <div className="text-[11px] text-slate-500 font-medium">
                    {savedConfig.depositShare.enabled
                      ? 'Enabled by Admin — qualifying deposits create PENDING ledger rewards.'
                      : 'Disabled Pending Legal Review (No automatic activation)'}
                  </div>
                </div>
                <button
                  type="button"
                  id="toggle-deposit-share-status-btn"
                  disabled={!isVerifiedAdmin || savingProgram === 'deposit_share'}
                  onClick={() => void handleSaveDepositShareConfig(!savedConfig.depositShare.enabled)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1.5 transition-all cursor-pointer shrink-0 disabled:opacity-50 ${
                    savedConfig.depositShare.enabled
                      ? 'bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100'
                      : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                  }`}
                >
                  {savedConfig.depositShare.enabled ? (
                    <>
                      <Lock className="w-3 h-3" />
                      <span>Disable Program</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Approve &amp; Enable</span>
                    </>
                  )}
                </button>
              </div>

              {/* Deposit Share Settings */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="deposit-share-percentage-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Share Percentage (%)
                  </label>
                  <input
                    id="deposit-share-percentage-input"
                    type="number"
                    min={0}
                    max={50}
                    step={1}
                    value={depositShareDraft.percentage}
                    onChange={(e) =>
                      setDepositShareDraft((prev) => ({
                        ...prev,
                        percentage: Number(e.target.value)
                      }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 bg-white focus:outline-none focus:border-[#4A7DF3]"
                  />
                  <p className="text-[10px] text-slate-500 font-medium">
                    Default: 10% (0% deducted from user deposit)
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="deposit-share-min-deposit-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Min Qualifying Deposit (₹)
                  </label>
                  <input
                    id="deposit-share-min-deposit-input"
                    type="number"
                    min={0}
                    max={100000}
                    step={10}
                    value={depositShareDraft.minQualifyingDeposit || 0}
                    onChange={(e) =>
                      setDepositShareDraft((prev) => ({
                        ...prev,
                        minQualifyingDeposit: Number(e.target.value)
                      }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 bg-white focus:outline-none focus:border-[#4A7DF3]"
                  />
                  <p className="text-[10px] text-emerald-700 font-bold">
                    Guarantee: 0% deducted from referred user&apos;s deposit.
                  </p>
                </div>
              </div>

              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={depositShareDraft.requireCompletedDeposit}
                  onChange={(e) =>
                    setDepositShareDraft((prev) => ({
                      ...prev,
                      requireCompletedDeposit: e.target.checked
                    }))
                  }
                  className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                />
                <span>Require verified completed deposit (exclude pending/failed/cancelled/refunded)</span>
              </label>

              {renderEligibilityCheckboxes(
                'deposit-share',
                depositShareDraft.eligibility,
                (nextElig) => setDepositShareDraft((prev) => ({ ...prev, eligibility: nextElig }))
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="text-[11px] text-slate-500 font-medium">
                  {savedConfig.depositShare.updatedAt
                    ? `Last saved: ${new Date(savedConfig.depositShare.updatedAt).toLocaleString()}`
                    : 'Default configuration'}
                </div>
                <button
                  type="button"
                  id="save-deposit-share-config-btn"
                  onClick={() => void handleSaveDepositShareConfig()}
                  disabled={!isVerifiedAdmin || savingProgram === 'deposit_share'}
                  className="px-4 py-2.5 rounded-xl text-white text-xs font-bold shadow-md hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {savingProgram === 'deposit_share' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>Save Deposit Share Config</span>
                </button>
              </div>

              {renderHistoryTable(depositShareHistory, 'No Deposit Share referral records found.')}
            </section>

            {/* ===================================================== */}
            {/* SECTION B: FIXED REFERRAL BONUS (INDEPENDENT)        */}
            {/* ===================================================== */}
            <section
              id="admin-referral-fixed-bonus"
              className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-5"
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <IndianRupee className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900">B. Fixed Referral Bonus</h3>
                    <p className="text-[11px] font-medium text-slate-500">
                      Independent fixed-amount referral configuration &amp; idempotency guard
                    </p>
                  </div>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-lg border text-[10px] font-black shrink-0 ${
                    savedConfig.fixedBonus.enabled
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {savedConfig.fixedBonus.enabled ? 'Active' : REFERRAL_LEGAL_REVIEW_LABEL}
                </span>
              </div>

              {/* Explicit Admin Activation Control */}
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-slate-800">Program Activation Status</div>
                  <div className="text-[11px] text-slate-500 font-medium">
                    {savedConfig.fixedBonus.enabled
                      ? 'Enabled by Admin — max 1 fixed bonus per eligible referral pair.'
                      : 'Disabled Pending Legal Review (No cash crediting active)'}
                  </div>
                </div>
                <button
                  type="button"
                  id="toggle-fixed-bonus-status-btn"
                  disabled={!isVerifiedAdmin || savingProgram === 'fixed_bonus'}
                  onClick={() => void handleSaveFixedBonusConfig(!savedConfig.fixedBonus.enabled)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1.5 transition-all cursor-pointer shrink-0 disabled:opacity-50 ${
                    savedConfig.fixedBonus.enabled
                      ? 'bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100'
                      : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                  }`}
                >
                  {savedConfig.fixedBonus.enabled ? (
                    <>
                      <Lock className="w-3 h-3" />
                      <span>Disable Program</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Approve &amp; Enable</span>
                    </>
                  )}
                </button>
              </div>

              {/* Fixed Bonus Settings */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="fixed-bonus-amount-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Fixed Bonus (₹)
                  </label>
                  <input
                    id="fixed-bonus-amount-input"
                    type="number"
                    min={0}
                    max={10000}
                    step={5}
                    value={fixedBonusDraft.fixedAmount}
                    onChange={(e) =>
                      setFixedBonusDraft((prev) => ({
                        ...prev,
                        fixedAmount: Number(e.target.value)
                      }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 bg-white focus:outline-none focus:border-[#4A7DF3]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="fixed-bonus-min-deposit-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Min Deposit (₹)
                  </label>
                  <input
                    id="fixed-bonus-min-deposit-input"
                    type="number"
                    min={0}
                    max={100000}
                    step={10}
                    value={fixedBonusDraft.minQualifyingDeposit || 0}
                    onChange={(e) =>
                      setFixedBonusDraft((prev) => ({
                        ...prev,
                        minQualifyingDeposit: Number(e.target.value)
                      }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 bg-white focus:outline-none focus:border-[#4A7DF3]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="fixed-bonus-qualifying-select"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Qualifying Milestone
                  </label>
                  <select
                    id="fixed-bonus-qualifying-select"
                    value={fixedBonusDraft.minQualifyingAction}
                    onChange={(e) =>
                      setFixedBonusDraft((prev) => ({
                        ...prev,
                        minQualifyingAction:
                          e.target.value === 'signup_only' ? 'signup_only' : 'signup_and_verified_deposit'
                      }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:border-[#4A7DF3]"
                  >
                    <option value="signup_and_verified_deposit">Signup + Verified Deposit</option>
                    <option value="signup_only">Verified Signup Only</option>
                  </select>
                </div>
              </div>

              {/* Idempotency / Unique Event Handling Box */}
              <div className="rounded-xl bg-indigo-50/60 border border-indigo-200 p-3 space-y-1">
                <div className="flex items-center justify-between text-xs font-black text-indigo-900">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Idempotency &amp; Unique Event Key Active</span>
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-white border border-indigo-200 font-bold">
                    Max 1 / Pair
                  </span>
                </div>
                <p className="text-[11px] text-indigo-800 font-medium">
                  Key Format: <code className="font-mono font-bold">{fixedBonusDraft.idempotencyKeyPattern}</code> — prevents
                  duplicate reward triggers for the same referral pair.
                </p>
              </div>

              {renderEligibilityCheckboxes(
                'fixed-bonus',
                fixedBonusDraft.eligibility,
                (nextElig) => setFixedBonusDraft((prev) => ({ ...prev, eligibility: nextElig }))
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="text-[11px] text-slate-500 font-medium">
                  {savedConfig.fixedBonus.updatedAt
                    ? `Last saved: ${new Date(savedConfig.fixedBonus.updatedAt).toLocaleString()}`
                    : 'Default configuration'}
                </div>
                <button
                  type="button"
                  id="save-fixed-bonus-config-btn"
                  onClick={() => void handleSaveFixedBonusConfig()}
                  disabled={!isVerifiedAdmin || savingProgram === 'fixed_bonus'}
                  className="px-4 py-2.5 rounded-xl text-white text-xs font-bold shadow-md hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {savingProgram === 'fixed_bonus' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>Save Fixed Bonus Config</span>
                </button>
              </div>

              {renderHistoryTable(fixedBonusHistory, 'No Fixed Referral Bonus records found.')}
            </section>
          </div>

          {/* ===================================================== */}
          {/* REFERRAL ATTRIBUTION & REWARD LEDGER CONTROL          */}
          {/* ===================================================== */}
          <section
            id="admin-referral-reward-ledger"
            className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-black text-slate-900">
                  Referral Reward Ledger &amp; Attributions
                </h3>
                <p className="text-[11px] text-slate-500 font-medium">
                  Approve, reject, or pay eligible rewards atomically (zero double payout)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'ledger', label: `Reward Ledger (${rewards.length})` },
                  { id: 'attributions', label: `Attributions (${attributions.length})` },
                  { id: 'paid', label: `Paid History (${paidRewards.length})` }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveLedgerView(tab.id as any)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
                      activeLedgerView === tab.id
                        ? 'text-white shadow-xs'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                    style={activeLedgerView === tab.id ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {activeLedgerView === 'ledger' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['ALL', 'PENDING', 'APPROVED', 'PAID', 'REJECTED'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setLedgerFilter(st)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border ${
                        ledgerFilter === st
                          ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>

                {filteredRewards.length === 0 ? (
                  <div className="py-8 text-center rounded-xl border border-dashed border-slate-200 text-xs font-semibold text-slate-500">
                    No referral reward ledger records match this filter.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                          <th className="py-2.5 px-3">Reward ID</th>
                          <th className="py-2.5 px-3">Referrer</th>
                          <th className="py-2.5 px-3">Referred</th>
                          <th className="py-2.5 px-3">Calculation</th>
                          <th className="py-2.5 px-3">Reward</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredRewards.map((rew) => (
                          <tr key={rew.rewardId} className="bg-white align-top">
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700">
                              <div>{rew.rewardId}</div>
                              {rew.paymentReference && (
                                <div className="text-[10px] text-emerald-700 font-semibold">
                                  Ref: {rew.paymentReference}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-800">{rew.referrerName}</div>
                              <div className="text-[10px] text-slate-500">{rew.referralCode}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="text-slate-800">{rew.referredName}</div>
                              <div className="text-[10px] text-slate-500 font-mono">{rew.referredMasked}</div>
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-slate-600 max-w-xs">
                              <div className="font-semibold text-slate-800">{rew.programName}</div>
                              <div>{rew.calculationDetails}</div>
                              <div className="text-[10px] text-slate-500">{rew.qualifyingEventStatus}</div>
                              {rew.reason && (
                                <div className="text-[10px] text-rose-600 font-semibold">
                                  Note: {rew.reason}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-black text-slate-900 tabular-nums">
                              ₹{rew.rewardAmount}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-black ${
                                  rew.status === 'PAID'
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : rew.status === 'APPROVED'
                                      ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                      : rew.status === 'REJECTED' || rew.status === 'CANCELLED'
                                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                                }`}
                              >
                                {rew.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right space-y-1.5">
                              {rew.status === 'PENDING' && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={!isVerifiedAdmin || actionRewardId === rew.rewardId}
                                    onClick={() => void handleApproveReward(rew.rewardId)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!isVerifiedAdmin || actionRewardId === rew.rewardId}
                                    onClick={() => {
                                      setRejectingRewardId(rew.rewardId);
                                      setRejectReasonInput('');
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <X className="w-3 h-3" />
                                    <span>Reject</span>
                                  </button>
                                </div>
                              )}
                              {rew.status === 'APPROVED' && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={!isVerifiedAdmin || actionRewardId === rew.rewardId}
                                    onClick={() => void handlePayReward(rew.rewardId)}
                                    className="px-2.5 py-1 rounded-lg text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                    style={{ background: BRAND_GRADIENT }}
                                  >
                                    <Wallet className="w-3 h-3" />
                                    <span>Pay Reward</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!isVerifiedAdmin || actionRewardId === rew.rewardId}
                                    onClick={() => {
                                      setRejectingRewardId(rew.rewardId);
                                      setRejectReasonInput('');
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <X className="w-3 h-3" />
                                    <span>Reject</span>
                                  </button>
                                </div>
                              )}
                              {rew.status === 'PAID' && (
                                <span className="text-[11px] font-bold text-emerald-700">
                                  Paid {rew.paidAt ? new Date(rew.paidAt).toLocaleDateString() : ''}
                                </span>
                              )}

                              {rejectingRewardId === rew.rewardId && (
                                <div className="mt-2 flex items-center gap-1.5 justify-end">
                                  <input
                                    type="text"
                                    value={rejectReasonInput}
                                    onChange={(e) => setRejectReasonInput(e.target.value)}
                                    placeholder="Rejection reason..."
                                    className="px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] text-slate-800 bg-white w-44"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleConfirmRejectReward(rew.rewardId)}
                                    className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRejectingRewardId(null)}
                                    className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-bold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeLedgerView === 'attributions' && (
              attributions.length === 0 ? (
                <div className="py-8 text-center rounded-xl border border-dashed border-slate-200 text-xs font-semibold text-slate-500">
                  No referral attributions recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Code</th>
                        <th className="py-2.5 px-3">Referrer</th>
                        <th className="py-2.5 px-3">Referred User</th>
                        <th className="py-2.5 px-3">Qualifying Event</th>
                        <th className="py-2.5 px-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {attributions.map((attr) => (
                        <tr key={attr.attributionId} className="bg-white">
                          <td className="py-2.5 px-3 text-slate-500">
                            {(attr.createdAt || '').split('T')[0] || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-700">
                            {attr.referralCode}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">
                            {attr.referrerName || attr.referrerEmail || attr.referrerUid}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">
                            {attr.referredName} ({attr.referredMasked})
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {attr.qualifyingEventStatus}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-slate-800">
                            {attr.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {activeLedgerView === 'paid' && (
              paidRewards.length === 0 ? (
                <div className="py-8 text-center rounded-xl border border-dashed border-slate-200 text-xs font-semibold text-slate-500">
                  No paid referral rewards yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                        <th className="py-2.5 px-3">Paid At</th>
                        <th className="py-2.5 px-3">Payment Ref</th>
                        <th className="py-2.5 px-3">Referrer</th>
                        <th className="py-2.5 px-3">Program</th>
                        <th className="py-2.5 px-3">Paid By</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paidRewards.map((rew) => (
                        <tr key={rew.rewardId} className="bg-white">
                          <td className="py-2.5 px-3 text-slate-500">
                            {rew.paidAt ? new Date(rew.paidAt).toLocaleString() : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-emerald-700 font-bold">
                            {rew.paymentReference}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">
                            {rew.referrerName}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">{rew.programName}</td>
                          <td className="py-2.5 px-3 text-slate-500">{rew.paidBy || AUTHORIZED_ADMIN_EMAIL}</td>
                          <td className="py-2.5 px-3 text-right font-black text-emerald-700 tabular-nums">
                            ₹{rew.rewardAmount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </section>
        </>
      )}

      {/* Admin Audit Log */}
      <section
        id="admin-referral-audit-logs"
        className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-3"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-slate-600" />
            <h3 className="text-sm font-black text-slate-900">Referral Config Audit Log</h3>
          </div>
          <span className="text-xs font-bold text-slate-500">
            {(savedConfig.auditLogs || []).length} entries
          </span>
        </div>

        {(savedConfig.auditLogs || []).length === 0 ? (
          <div className="py-5 text-center rounded-xl border border-dashed border-slate-200 text-xs font-semibold text-slate-500">
            No referral configuration audit entries recorded yet.
          </div>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {savedConfig.auditLogs.map((entry) => (
              <div
                key={entry.id}
                className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-bold text-slate-800">{entry.action}</div>
                  <div className="text-[11px] text-slate-600">{entry.details}</div>
                </div>
                <div className="text-[11px] text-slate-500 font-medium sm:text-right shrink-0">
                  <div>{entry.adminEmail}</div>
                  <div>{new Date(entry.timestamp).toLocaleString()}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
