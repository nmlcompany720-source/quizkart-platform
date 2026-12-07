import {
  DepositShareProgramConfig,
  FixedReferralBonusProgramConfig,
  ReferralAdminAuditEntry,
  ReferralProgramConfig,
  ReferralProgramType,
  ReferralRecord,
  UserProfile
} from '../types';

export const REFERRAL_CONFIG_STORAGE_KEY = 'quizkart_referral_program_config_v1';
export const REFERRAL_CONFIG_UPDATED_EVENT = 'quizkart_referral_program_config_updated';

export const REFERRAL_LEGAL_REVIEW_LABEL = 'Disabled — Pending Legal Review';
export const REFERRAL_REWARD_TYPE_LOCKED = 'None (Disabled — Pending Legal Review)';

export const REFERRAL_ACTIVE_LABEL = 'Active (Admin Approved)';

export const DEFAULT_DEPOSIT_SHARE_CONFIG: DepositShareProgramConfig = {
  id: 'deposit_share',
  name: 'Deposit Share Rewards',
  enabled: false,
  status: 'disabled_pending_legal_review',
  percentage: 10,
  minQualifyingDeposit: 0,
  rewardType: REFERRAL_REWARD_TYPE_LOCKED,
  deductFromReferredDeposit: false,
  allowAutoEnable: false,
  requireCompletedDeposit: true,
  eligibility: {
    excludeSelfReferral: true,
    excludeDuplicateAccounts: true,
    excludeFailedCancelledRefundedDeposits: true,
    excludeSuspiciousActivity: true
  }
};

export const DEFAULT_FIXED_BONUS_CONFIG: FixedReferralBonusProgramConfig = {
  id: 'fixed_bonus',
  name: 'Fixed Referral Bonus',
  enabled: false,
  status: 'disabled_pending_legal_review',
  fixedAmount: 50,
  minQualifyingDeposit: 0,
  rewardType: REFERRAL_REWARD_TYPE_LOCKED,
  idempotencyRequired: true,
  idempotencyKeyPattern: 'QK-REF-FIX-{REFERRER_ID}-{REFERRED_ID}',
  allowAutoEnable: false,
  minQualifyingAction: 'signup_and_verified_deposit',
  eligibility: {
    excludeSelfReferral: true,
    excludeDuplicateAccounts: true,
    excludeFailedCancelledRefundedDeposits: true,
    excludeSuspiciousActivity: true
  }
};

export const DEFAULT_REFERRAL_PROGRAM_CONFIG: ReferralProgramConfig = {
  depositShare: { ...DEFAULT_DEPOSIT_SHARE_CONFIG },
  fixedBonus: { ...DEFAULT_FIXED_BONUS_CONFIG },
  stackingRule: 'highest_only',
  auditLogs: [],
  updatedAt: ''
};

export function normalizeReferralProgramConfig(raw?: Partial<ReferralProgramConfig> | null): ReferralProgramConfig {
  const rawDeposit = (raw?.depositShare || {}) as Partial<DepositShareProgramConfig>;
  const rawFixed = (raw?.fixedBonus || {}) as Partial<FixedReferralBonusProgramConfig>;

  const rawPercentage = Number(rawDeposit.percentage);
  const safePercentage = Number.isFinite(rawPercentage)
    ? Math.min(50, Math.max(0, Math.round(rawPercentage * 100) / 100))
    : DEFAULT_DEPOSIT_SHARE_CONFIG.percentage;

  const rawDepMin = Number(rawDeposit.minQualifyingDeposit);
  const safeDepMin = Number.isFinite(rawDepMin)
    ? Math.min(100000, Math.max(0, Math.round(rawDepMin)))
    : 0;

  const rawFixedAmount = Number(rawFixed.fixedAmount);
  const safeFixedAmount = Number.isFinite(rawFixedAmount)
    ? Math.min(10000, Math.max(0, Math.round(rawFixedAmount)))
    : DEFAULT_FIXED_BONUS_CONFIG.fixedAmount;

  const rawFixMin = Number(rawFixed.minQualifyingDeposit);
  const safeFixMin = Number.isFinite(rawFixMin)
    ? Math.min(100000, Math.max(0, Math.round(rawFixMin)))
    : 0;

  const depositEnabled = rawDeposit.enabled === true && rawDeposit.status === 'active';
  const fixedEnabled = rawFixed.enabled === true && rawFixed.status === 'active';

  const rawStacking = raw?.stackingRule;
  const safeStacking =
    rawStacking === 'both' ||
    rawStacking === 'deposit_share_only' ||
    rawStacking === 'fixed_bonus_only' ||
    rawStacking === 'highest_only'
      ? rawStacking
      : 'highest_only';

  const auditLogs: ReferralAdminAuditEntry[] = Array.isArray(raw?.auditLogs)
    ? raw!.auditLogs
        .filter((item): item is ReferralAdminAuditEntry => Boolean(item && item.id && item.timestamp && item.adminEmail))
        .slice(0, 50)
    : [];

  return {
    depositShare: {
      id: 'deposit_share',
      name: 'Deposit Share Rewards',
      enabled: depositEnabled,
      status: depositEnabled ? 'active' : 'disabled_pending_legal_review',
      percentage: safePercentage,
      minQualifyingDeposit: safeDepMin,
      rewardType: depositEnabled
        ? `Deposit Share (${safePercentage}%)`
        : REFERRAL_REWARD_TYPE_LOCKED,
      deductFromReferredDeposit: false,
      allowAutoEnable: false,
      requireCompletedDeposit: rawDeposit.requireCompletedDeposit ?? true,
      eligibility: {
        excludeSelfReferral: rawDeposit.eligibility?.excludeSelfReferral ?? true,
        excludeDuplicateAccounts: rawDeposit.eligibility?.excludeDuplicateAccounts ?? true,
        excludeFailedCancelledRefundedDeposits: rawDeposit.eligibility?.excludeFailedCancelledRefundedDeposits ?? true,
        excludeSuspiciousActivity: rawDeposit.eligibility?.excludeSuspiciousActivity ?? true
      },
      updatedAt: rawDeposit.updatedAt,
      updatedBy: rawDeposit.updatedBy
    },
    fixedBonus: {
      id: 'fixed_bonus',
      name: 'Fixed Referral Bonus',
      enabled: fixedEnabled,
      status: fixedEnabled ? 'active' : 'disabled_pending_legal_review',
      fixedAmount: safeFixedAmount,
      minQualifyingDeposit: safeFixMin,
      rewardType: fixedEnabled
        ? `Fixed Bonus (₹${safeFixedAmount})`
        : REFERRAL_REWARD_TYPE_LOCKED,
      idempotencyRequired: true,
      idempotencyKeyPattern: DEFAULT_FIXED_BONUS_CONFIG.idempotencyKeyPattern,
      allowAutoEnable: false,
      minQualifyingAction:
        rawFixed.minQualifyingAction === 'signup_only' ? 'signup_only' : 'signup_and_verified_deposit',
      eligibility: {
        excludeSelfReferral: rawFixed.eligibility?.excludeSelfReferral ?? true,
        excludeDuplicateAccounts: rawFixed.eligibility?.excludeDuplicateAccounts ?? true,
        excludeFailedCancelledRefundedDeposits: rawFixed.eligibility?.excludeFailedCancelledRefundedDeposits ?? true,
        excludeSuspiciousActivity: rawFixed.eligibility?.excludeSuspiciousActivity ?? true
      },
      updatedAt: rawFixed.updatedAt,
      updatedBy: rawFixed.updatedBy
    },
    stackingRule: safeStacking,
    auditLogs,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : '',
    updatedBy: typeof raw?.updatedBy === 'string' ? raw.updatedBy : undefined
  };
}

export function getCachedReferralProgramConfig(): ReferralProgramConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(REFERRAL_CONFIG_STORAGE_KEY);
      if (raw) {
        return normalizeReferralProgramConfig(JSON.parse(raw));
      }
    }
  } catch {
    // Fallback to safe defaults
  }
  return normalizeReferralProgramConfig(DEFAULT_REFERRAL_PROGRAM_CONFIG);
}

export function cacheReferralProgramConfig(config: ReferralProgramConfig): ReferralProgramConfig {
  const normalized = normalizeReferralProgramConfig(config);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(REFERRAL_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(REFERRAL_CONFIG_UPDATED_EVENT, { detail: normalized }));
    }
  } catch {
    // Ignore storage quota errors
  }
  return normalized;
}

export function deriveUserReferralCode(userProfile?: UserProfile | null, fallbackUid?: string | null): string {
  const existingCode = String(userProfile?.referrals?.referralCode || '').trim().toUpperCase();
  if (existingCode && !existingCode.includes('DEMO')) {
    return existingCode;
  }

  const customId = String(userProfile?.customUserId || userProfile?.id || '').trim().toUpperCase();
  if (customId && /^QK-USR-(\d+)$/.test(customId)) {
    const num = customId.replace(/^QK-USR-/, '');
    return `QKREF${num}`;
  }

  const rawSeed = String(
    userProfile?.uid ||
    fallbackUid ||
    userProfile?.email ||
    userProfile?.mobile ||
    userProfile?.name ||
    ''
  )
    .trim()
    .toLowerCase();

  if (!rawSeed) {
    return 'QKREFUSER';
  }

  let hash = 0;
  for (let i = 0; i < rawSeed.length; i++) {
    hash = (hash * 31 + rawSeed.charCodeAt(i)) >>> 0;
  }
  const suffix = hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
  return `QKREF${suffix}`;
}

export const PRODUCTION_REFERRAL_BASE_URL = 'https://quizkart-platform.netlify.app';

export function buildReferralInviteLink(referralCode: string): string {
  const cleanCode = String(referralCode || '').trim().toUpperCase();
  return `${PRODUCTION_REFERRAL_BASE_URL}/?ref=${encodeURIComponent(cleanCode)}`;
}

export function buildReferralIdempotencyKey(
  program: ReferralProgramType,
  referrerIdentifier: string,
  referredIdentifier: string
): string {
  const prefix = program === 'deposit_share' ? 'QK-REF-DEP' : 'QK-REF-FIX';
  const cleanReferrer = String(referrerIdentifier || 'UNKNOWN')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  const cleanReferred = String(referredIdentifier || 'UNKNOWN')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  return `${prefix}-${cleanReferrer}-${cleanReferred}`;
}

export interface ReferralEligibilityCandidate {
  program: ReferralProgramType;
  referrer: Pick<UserProfile, 'uid' | 'id' | 'customUserId' | 'email' | 'mobile' | 'referrals' | 'isBlocked'>;
  referred: Pick<UserProfile, 'uid' | 'id' | 'customUserId' | 'email' | 'mobile' | 'referrals' | 'isBlocked' | 'isDeleted'>;
  submittedReferralCode?: string;
  depositStatus?: 'pending' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'refunded' | 'none';
  hasSuspiciousActivity?: boolean;
  isDuplicateAccount?: boolean;
  existingReferralHistory?: ReferralRecord[];
}

export interface ReferralEligibilityDecision {
  eligibleForProgram: boolean;
  payoutIssuanceAllowed: false;
  referralEventId: string;
  reason: string;
}

const normalizePhoneLast10 = (raw?: string): string => {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
};

export function validateReferralEligibility(
  candidate: ReferralEligibilityCandidate,
  config?: ReferralProgramConfig
): ReferralEligibilityDecision {
  const activeConfig = normalizeReferralProgramConfig(config || getCachedReferralProgramConfig());
  const referrerId = String(
    candidate.referrer.uid || candidate.referrer.customUserId || candidate.referrer.id || candidate.referrer.email || ''
  ).trim();
  const referredId = String(
    candidate.referred.uid || candidate.referred.customUserId || candidate.referred.id || candidate.referred.email || ''
  ).trim();

  const referralEventId = buildReferralIdempotencyKey(candidate.program, referrerId, referredId);

  const referrerEmail = String(candidate.referrer.email || '').trim().toLowerCase();
  const referredEmail = String(candidate.referred.email || '').trim().toLowerCase();
  const referrerPhone = normalizePhoneLast10(candidate.referrer.mobile);
  const referredPhone = normalizePhoneLast10(candidate.referred.mobile);
  const referrerCode = deriveUserReferralCode(candidate.referrer as UserProfile).toUpperCase();
  const submittedCode = String(candidate.submittedReferralCode || '').trim().toUpperCase();
  const referredOwnCode = deriveUserReferralCode(candidate.referred as UserProfile).toUpperCase();

  // 1. Self-referral exclusion
  if (
    (referrerId && referredId && referrerId === referredId) ||
    (referrerEmail && referredEmail && referrerEmail === referredEmail) ||
    (referrerPhone && referredPhone && referrerPhone === referredPhone) ||
    (submittedCode && referredOwnCode && submittedCode === referredOwnCode) ||
    (submittedCode && referrerCode && submittedCode !== referrerCode)
  ) {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Self-referral or mismatched referral code is strictly excluded.'
    };
  }

  // 2. Duplicate / deleted / blocked account exclusion
  if (candidate.isDuplicateAccount || candidate.referred.isDeleted || candidate.referred.isBlocked || candidate.referrer.isBlocked) {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Duplicate, suspended, or deleted accounts are excluded from referral eligibility.'
    };
  }

  // 3. Suspicious / anti-cheat exclusion
  if (candidate.hasSuspiciousActivity) {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Accounts flagged for suspicious activity are excluded.'
    };
  }

  // 4. Failed / cancelled / refunded / rejected deposit exclusion
  const depStatus = candidate.depositStatus || 'none';
  if (depStatus === 'failed' || depStatus === 'cancelled' || depStatus === 'refunded' || depStatus === 'rejected') {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: `Deposit status "${depStatus}" is excluded from referral rewards.`
    };
  }

  if (candidate.program === 'deposit_share' && activeConfig.depositShare.requireCompletedDeposit && depStatus !== 'approved') {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Deposit Share requires a verified approved deposit (0% deducted from user deposit).'
    };
  }

  if (
    candidate.program === 'fixed_bonus' &&
    activeConfig.fixedBonus.minQualifyingAction === 'signup_and_verified_deposit' &&
    depStatus !== 'approved'
  ) {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Fixed Referral Bonus requires signup plus a verified approved deposit.'
    };
  }

  // 5. Idempotency: prevent duplicate reward events per referral
  const existingHistory = candidate.existingReferralHistory || candidate.referrer.referrals?.history || [];
  if (existingHistory.some((item) => item.referralEventId === referralEventId)) {
    return {
      eligibleForProgram: false,
      payoutIssuanceAllowed: false,
      referralEventId,
      reason: 'Duplicate referral event prevented by idempotency key.'
    };
  }

  // 6. Legal Review Lock: Eligible structurally, but payout issuance strictly disabled
  return {
    eligibleForProgram: true,
    payoutIssuanceAllowed: false,
    referralEventId,
    reason: REFERRAL_LEGAL_REVIEW_LABEL
  };
}
