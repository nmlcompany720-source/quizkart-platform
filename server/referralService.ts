import crypto from 'crypto';
import {
  serverDb,
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  runTransaction
} from './db.ts';
import type {
  DepositShareProgramConfig,
  FixedReferralBonusProgramConfig,
  ReferralAdminAuditEntry,
  ReferralAttributionRecord,
  ReferralDetails,
  ReferralProgramConfig,
  ReferralProgramStackingRule,
  ReferralProgramType,
  ReferralRecord,
  ReferralRewardLedgerRecord
} from '../src/types.ts';

const LEGAL_REVIEW_STATUS = 'disabled_pending_legal_review' as const;
const ACTIVE_STATUS = 'active' as const;
const REWARD_TYPE_LOCKED = 'None (Disabled — Pending Legal Review)';
const FIXED_IDEMPOTENCY_PATTERN = 'QK-REF-FIX-{REFERRER_ID}-{REFERRED_ID}';

export const DEFAULT_SERVER_REFERRAL_CONFIG: ReferralProgramConfig = {
  depositShare: {
    id: 'deposit_share',
    name: 'Deposit Share Rewards',
    enabled: false,
    status: LEGAL_REVIEW_STATUS,
    percentage: 10,
    minQualifyingDeposit: 0,
    rewardType: REWARD_TYPE_LOCKED,
    deductFromReferredDeposit: false,
    allowAutoEnable: false,
    requireCompletedDeposit: true,
    eligibility: {
      excludeSelfReferral: true,
      excludeDuplicateAccounts: true,
      excludeFailedCancelledRefundedDeposits: true,
      excludeSuspiciousActivity: true
    }
  },
  fixedBonus: {
    id: 'fixed_bonus',
    name: 'Fixed Referral Bonus',
    enabled: false,
    status: LEGAL_REVIEW_STATUS,
    fixedAmount: 50,
    minQualifyingDeposit: 0,
    rewardType: REWARD_TYPE_LOCKED,
    idempotencyRequired: true,
    idempotencyKeyPattern: FIXED_IDEMPOTENCY_PATTERN,
    allowAutoEnable: false,
    minQualifyingAction: 'signup_and_verified_deposit',
    eligibility: {
      excludeSelfReferral: true,
      excludeDuplicateAccounts: true,
      excludeFailedCancelledRefundedDeposits: true,
      excludeSuspiciousActivity: true
    }
  },
  stackingRule: 'highest_only',
  auditLogs: [],
  updatedAt: ''
};

export function normalizeServerReferralProgramConfig(
  raw?: Partial<ReferralProgramConfig> | null
): ReferralProgramConfig {
  const rawDeposit = (raw?.depositShare || {}) as Partial<DepositShareProgramConfig>;
  const rawFixed = (raw?.fixedBonus || {}) as Partial<FixedReferralBonusProgramConfig>;

  const rawPct = Number(rawDeposit.percentage);
  const safePct = Number.isFinite(rawPct)
    ? Math.min(50, Math.max(0, Math.round(rawPct * 100) / 100))
    : DEFAULT_SERVER_REFERRAL_CONFIG.depositShare.percentage;

  const rawDepMin = Number(rawDeposit.minQualifyingDeposit);
  const safeDepMin = Number.isFinite(rawDepMin)
    ? Math.min(100000, Math.max(0, Math.round(rawDepMin)))
    : 0;

  const rawFixedAmt = Number(rawFixed.fixedAmount);
  const safeFixedAmt = Number.isFinite(rawFixedAmt)
    ? Math.min(10000, Math.max(0, Math.round(rawFixedAmt)))
    : DEFAULT_SERVER_REFERRAL_CONFIG.fixedBonus.fixedAmount;

  const rawFixMin = Number(rawFixed.minQualifyingDeposit);
  const safeFixMin = Number.isFinite(rawFixMin)
    ? Math.min(100000, Math.max(0, Math.round(rawFixMin)))
    : 0;

  const depositEnabled = rawDeposit.enabled === true && rawDeposit.status === ACTIVE_STATUS;
  const fixedEnabled = rawFixed.enabled === true && rawFixed.status === ACTIVE_STATUS;

  const rawStacking = raw?.stackingRule;
  const safeStacking: ReferralProgramStackingRule =
    rawStacking === 'both' ||
    rawStacking === 'deposit_share_only' ||
    rawStacking === 'fixed_bonus_only' ||
    rawStacking === 'highest_only'
      ? rawStacking
      : 'highest_only';

  const auditLogs: ReferralAdminAuditEntry[] = Array.isArray(raw?.auditLogs)
    ? raw!.auditLogs
        .filter((e): e is ReferralAdminAuditEntry => Boolean(e && e.id && e.timestamp && e.adminEmail))
        .slice(0, 50)
    : [];

  return {
    depositShare: {
      id: 'deposit_share',
      name: 'Deposit Share Rewards',
      enabled: depositEnabled,
      status: depositEnabled ? ACTIVE_STATUS : LEGAL_REVIEW_STATUS,
      percentage: safePct,
      minQualifyingDeposit: safeDepMin,
      rewardType: depositEnabled
        ? `Deposit Share (${safePct}%)`
        : REWARD_TYPE_LOCKED,
      deductFromReferredDeposit: false,
      allowAutoEnable: false,
      requireCompletedDeposit: rawDeposit.requireCompletedDeposit ?? true,
      eligibility: {
        excludeSelfReferral: rawDeposit.eligibility?.excludeSelfReferral ?? true,
        excludeDuplicateAccounts: rawDeposit.eligibility?.excludeDuplicateAccounts ?? true,
        excludeFailedCancelledRefundedDeposits:
          rawDeposit.eligibility?.excludeFailedCancelledRefundedDeposits ?? true,
        excludeSuspiciousActivity: rawDeposit.eligibility?.excludeSuspiciousActivity ?? true
      },
      updatedAt: rawDeposit.updatedAt,
      updatedBy: rawDeposit.updatedBy
    },
    fixedBonus: {
      id: 'fixed_bonus',
      name: 'Fixed Referral Bonus',
      enabled: fixedEnabled,
      status: fixedEnabled ? ACTIVE_STATUS : LEGAL_REVIEW_STATUS,
      fixedAmount: safeFixedAmt,
      minQualifyingDeposit: safeFixMin,
      rewardType: fixedEnabled
        ? `Fixed Bonus (₹${safeFixedAmt})`
        : REWARD_TYPE_LOCKED,
      idempotencyRequired: true,
      idempotencyKeyPattern: FIXED_IDEMPOTENCY_PATTERN,
      allowAutoEnable: false,
      minQualifyingAction:
        rawFixed.minQualifyingAction === 'signup_only' ? 'signup_only' : 'signup_and_verified_deposit',
      eligibility: {
        excludeSelfReferral: rawFixed.eligibility?.excludeSelfReferral ?? true,
        excludeDuplicateAccounts: rawFixed.eligibility?.excludeDuplicateAccounts ?? true,
        excludeFailedCancelledRefundedDeposits:
          rawFixed.eligibility?.excludeFailedCancelledRefundedDeposits ?? true,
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

function toSafeEmailDocId(email?: string): string {
  const clean = String(email || '').trim().toLowerCase();
  return clean ? clean.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
}

function normalizePhoneLast10(mobile?: string): string {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function sanitizeCode(raw?: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

function maskMobileOrEmail(mobile?: string, email?: string): string {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length >= 4) {
    return `••••••${digits.slice(-4)}`;
  }
  const cleanEmail = String(email || '').trim();
  if (cleanEmail.includes('@')) {
    const [local, domain] = cleanEmail.split('@');
    const prefix = local.slice(0, 2) || 'u';
    return `${prefix}***@${domain}`;
  }
  return '••••••';
}

function buildDeterministicBaseCode(seedInput: string, customUserId?: string): string {
  const cleanCustom = String(customUserId || '').trim().toUpperCase();
  if (/^QK-USR-\d+$/.test(cleanCustom)) {
    return `QKREF${cleanCustom.replace(/^QK-USR-/, '')}`;
  }
  const digest = crypto.createHash('sha256').update(seedInput).digest('hex').slice(0, 6).toUpperCase();
  return `QKREF${digest}`;
}

function buildDefaultReferralLink(code: string, _origin?: string): string {
  return `https://quizkart-platform.netlify.app/?ref=${encodeURIComponent(code)}`;
}

function resolveUserDocRefs(uid?: string, email?: string) {
  const cleanUid = String(uid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const safeEmailDocId = toSafeEmailDocId(cleanEmail);
  const uidRef =
    cleanUid && !cleanUid.startsWith('QK-USR-') && cleanUid !== safeEmailDocId
      ? doc(serverDb, 'users', cleanUid)
      : null;
  const emailRef = safeEmailDocId ? doc(serverDb, 'users', safeEmailDocId) : null;
  return { cleanUid, cleanEmail, safeEmailDocId, uidRef, emailRef };
}

function upsertHistoryRecord(
  existingHistory: ReferralRecord[],
  record: ReferralRecord
): ReferralRecord[] {
  const matchKey = record.rewardId || record.referralEventId || record.id;
  const idx = existingHistory.findIndex(
    (h) =>
      (h.rewardId && record.rewardId && h.rewardId === record.rewardId) ||
      (h.referralEventId && record.referralEventId && h.referralEventId === record.referralEventId) ||
      h.id === matchKey
  );
  if (idx >= 0) {
    const copy = [...existingHistory];
    copy[idx] = { ...copy[idx], ...record };
    return copy.slice(0, 150);
  }
  return [record, ...existingHistory].slice(0, 150);
}

/**
 * Ensures every registered user has a permanent, globally unique referralCode
 * stored on /users/{docId} and indexed atomically under /settings/referral_code_{CODE}.
 */
export async function ensureUserReferralCodeServer(params: {
  uid?: string;
  email?: string;
  customUserId?: string;
  origin?: string;
}): Promise<{
  referralCode: string;
  referralLink: string;
  referrals: ReferralDetails;
  alreadyAssigned: boolean;
}> {
  const { cleanUid, cleanEmail, safeEmailDocId, uidRef, emailRef } = resolveUserDocRefs(
    params.uid,
    params.email
  );

  if (!uidRef && !emailRef) {
    throw new Error('INVALID_ARGUMENT: uid or email is required.');
  }

  return await runTransaction(serverDb, async (tx) => {
    const uidSnap = uidRef ? await tx.get(uidRef) : null;
    const emailSnap = emailRef ? await tx.get(emailRef) : null;

    const uidData = uidSnap?.exists() ? (uidSnap.data() as Record<string, any>) : null;
    const emailData = emailSnap?.exists() ? (emailSnap.data() as Record<string, any>) : null;
    const mergedUser = { ...(emailData || {}), ...(uidData || {}) };

    if (mergedUser.isDeleted === true || mergedUser.status === 'deleted') {
      throw new Error('ACCOUNT_DELETED: Cannot allocate referral code for a deleted user.');
    }

    const existingDetails = (mergedUser.referrals || {}) as Partial<ReferralDetails>;
    const existingCode = sanitizeCode(existingDetails.referralCode);
    const resolvedOwnerKey = cleanUid || safeEmailDocId || mergedUser.uid || mergedUser.customUserId || '';
    const resolvedCustomId = String(
      mergedUser.customUserId || mergedUser.id || params.customUserId || ''
    ).trim();

    if (existingCode && !existingCode.includes('DEMO')) {
      const codeIndexRef = doc(serverDb, 'settings', `referral_code_${existingCode}`);
      const codeIndexSnap = await tx.get(codeIndexRef);
      const indexOwner = codeIndexSnap.exists() ? String(codeIndexSnap.data()?.ownerUid || '') : '';
      const indexEmail = codeIndexSnap.exists()
        ? String(codeIndexSnap.data()?.ownerEmail || '').toLowerCase()
        : '';

      const belongsToSameUser =
        !codeIndexSnap.exists() ||
        (resolvedOwnerKey && indexOwner === resolvedOwnerKey) ||
        (cleanEmail && indexEmail === cleanEmail);

      if (belongsToSameUser) {
        if (!codeIndexSnap.exists()) {
          tx.set(
            codeIndexRef,
            {
              referralCode: existingCode,
              ownerUid: resolvedOwnerKey,
              ownerEmail: cleanEmail,
              customUserId: resolvedCustomId,
              createdAt: new Date().toISOString()
            },
            { merge: true }
          );
        }

        const safeReferrals: ReferralDetails = {
          referralCode: existingCode,
          referralLink: buildDefaultReferralLink(existingCode),
          totalReferralsCount: Number(existingDetails.totalReferralsCount || 0),
          totalBonusEarned: Number(existingDetails.totalBonusEarned || 0),
          rewardPerReferral: 0,
          friendBonus: 0,
          history: Array.isArray(existingDetails.history) ? existingDetails.history : []
        };

        return {
          referralCode: existingCode,
          referralLink: safeReferrals.referralLink,
          referrals: safeReferrals,
          alreadyAssigned: true
        };
      }
    }

    const seed = cleanUid || cleanEmail || resolvedCustomId || crypto.randomUUID();
    const baseCode = buildDeterministicBaseCode(seed, resolvedCustomId);
    let chosenCode = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate =
        attempt === 0
          ? baseCode
          : `${baseCode}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const idxRef = doc(serverDb, 'settings', `referral_code_${candidate}`);
      const idxSnap = await tx.get(idxRef);
      if (!idxSnap.exists()) {
        chosenCode = candidate;
        break;
      }
      const idxData = idxSnap.data();
      if (
        (resolvedOwnerKey && idxData?.ownerUid === resolvedOwnerKey) ||
        (cleanEmail && String(idxData?.ownerEmail || '').toLowerCase() === cleanEmail)
      ) {
        chosenCode = candidate;
        break;
      }
    }

    if (!chosenCode) {
      chosenCode = `QKREF${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    }

    const nowIso = new Date().toISOString();
    const referralLink = buildDefaultReferralLink(chosenCode, params.origin);
    const nextReferrals: ReferralDetails = {
      referralCode: chosenCode,
      referralLink,
      totalReferralsCount: Number(existingDetails.totalReferralsCount || 0),
      totalBonusEarned: Number(existingDetails.totalBonusEarned || 0),
      rewardPerReferral: 0,
      friendBonus: 0,
      history: Array.isArray(existingDetails.history) ? existingDetails.history : []
    };

    const codeIndexRef = doc(serverDb, 'settings', `referral_code_${chosenCode}`);
    tx.set(
      codeIndexRef,
      {
        referralCode: chosenCode,
        ownerUid: resolvedOwnerKey,
        ownerEmail: cleanEmail,
        customUserId: resolvedCustomId,
        createdAt: nowIso
      },
      { merge: true }
    );

    if (uidRef && uidSnap?.exists()) {
      tx.set(uidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }
    if (emailRef && emailSnap?.exists()) {
      tx.set(emailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }

    return {
      referralCode: chosenCode,
      referralLink,
      referrals: nextReferrals,
      alreadyAssigned: false
    };
  });
}

/**
 * Validates a referral code before/during registration without mutating balances.
 */
export async function validateReferralCodeServer(params: {
  referralCode: string;
  candidateUid?: string;
  candidateEmail?: string;
  candidateMobile?: string;
}): Promise<{
  valid: boolean;
  referralCode?: string;
  code?: string;
  message: string;
  referrerNameMasked?: string;
}> {
  const cleanCode = sanitizeCode(params.referralCode);
  if (!cleanCode || cleanCode.length < 4) {
    return {
      valid: false,
      code: 'INVALID_CODE_FORMAT',
      message: 'Please enter a valid referral code.'
    };
  }

  const codeSnap = await getDoc(doc(serverDb, 'settings', `referral_code_${cleanCode}`));
  if (!codeSnap.exists()) {
    return {
      valid: false,
      code: 'REFERRAL_CODE_NOT_FOUND',
      message: 'Referral code not found. Please check and try again.'
    };
  }

  const indexData = codeSnap.data() as Record<string, any>;
  const referrerUid = String(indexData.ownerUid || '').trim();
  const referrerEmail = String(indexData.ownerEmail || '').trim().toLowerCase();

  const refRefs = resolveUserDocRefs(referrerUid, referrerEmail);
  const referrerSnap = refRefs.uidRef
    ? await getDoc(refRefs.uidRef)
    : refRefs.emailRef
      ? await getDoc(refRefs.emailRef)
      : null;
  const referrerData = referrerSnap?.exists() ? (referrerSnap.data() as Record<string, any>) : null;

  if (referrerData && (referrerData.isDeleted || referrerData.status === 'deleted' || referrerData.isBlocked)) {
    return {
      valid: false,
      code: 'REFERRER_INELIGIBLE',
      message: 'This referral code is no longer active.'
    };
  }

  const cleanCandidateUid = String(params.candidateUid || '').trim();
  const cleanCandidateEmail = String(params.candidateEmail || '').trim().toLowerCase();
  const candidatePhone = normalizePhoneLast10(params.candidateMobile);
  const referrerPhone = normalizePhoneLast10(referrerData?.mobile);

  if (
    (referrerUid && cleanCandidateUid && referrerUid === cleanCandidateUid) ||
    (referrerEmail && cleanCandidateEmail && referrerEmail === cleanCandidateEmail) ||
    (referrerPhone && candidatePhone && referrerPhone === candidatePhone)
  ) {
    return {
      valid: false,
      code: 'SELF_REFERRAL_FORBIDDEN',
      message: 'Self-referral is not allowed.'
    };
  }

  const rawName = String(referrerData?.name || 'QuizKart Member').trim();
  const referrerNameMasked = rawName.length > 2 ? `${rawName.slice(0, 2)}***` : rawName;

  return {
    valid: true,
    referralCode: cleanCode,
    message: 'Referral Code Applied',
    referrerNameMasked
  };
}

/**
 * Closes the referral claim window for users who complete registration without a referral code,
 * ensuring existing accounts can never claim a referral code retroactively.
 */
export async function markReferralClaimWindowClosedServer(params: {
  uid?: string;
  email?: string;
}): Promise<{ closed: boolean }> {
  const { uidRef, emailRef } = resolveUserDocRefs(params.uid, params.email);
  if (!uidRef && !emailRef) return { closed: false };

  await runTransaction(serverDb, async (tx) => {
    const uidSnap = uidRef ? await tx.get(uidRef) : null;
    const emailSnap = emailRef ? await tx.get(emailRef) : null;
    const nowIso = new Date().toISOString();

    if (uidRef && uidSnap?.exists()) {
      const d = uidSnap.data() || {};
      if (!d.referredBy?.referrerCode && d.referralClaimWindowClosed !== true) {
        tx.set(uidRef, { referralClaimWindowClosed: true, updatedAt: nowIso }, { merge: true });
      }
    }
    if (emailRef && emailSnap?.exists()) {
      const d = emailSnap.data() || {};
      if (!d.referredBy?.referrerCode && d.referralClaimWindowClosed !== true) {
        tx.set(emailRef, { referralClaimWindowClosed: true, updatedAt: nowIso }, { merge: true });
      }
    }
  });

  return { closed: true };
}

/**
 * Validates and binds a referral relation on the server during registration.
 * Strictly blocks self-referral, duplicate accounts, existing users, deleted/blocked users, and re-binding.
 * Records initial attribution ("Registered") immediately in /referral_attributions and referrer's history.
 */
export async function bindReferralRelationServer(params: {
  referralCode: string;
  referredUid?: string;
  referredEmail?: string;
  referredMobile?: string;
  referredName?: string;
  isNewRegistration?: boolean;
}): Promise<{
  bound: boolean;
  code?: string;
  reason: string;
  referrerUid?: string;
  attributionId?: string;
}> {
  const cleanCode = sanitizeCode(params.referralCode);
  if (!cleanCode) {
    return { bound: false, code: 'INVALID_CODE', reason: 'Referral code is empty or invalid.' };
  }

  const { cleanUid, cleanEmail, safeEmailDocId, uidRef, emailRef } = resolveUserDocRefs(
    params.referredUid,
    params.referredEmail
  );
  if (!uidRef && !emailRef) {
    return { bound: false, code: 'INVALID_USER', reason: 'Referred user identity is required.' };
  }

  const referredCanonicalId = String(cleanUid || safeEmailDocId).trim();
  const attributionId = `ATTR_${referredCanonicalId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}`;
  const referredPhoneCheck = normalizePhoneLast10(params.referredMobile);

  // Pre-transaction duplicate phone check across existing attributions
  if (referredPhoneCheck && referredPhoneCheck.length >= 7) {
    try {
      const dupSnap = await getDocs(
        query(collection(serverDb, 'referral_attributions'), where('referredMobileLast10', '==', referredPhoneCheck))
      );
      const hasOtherAttribution = dupSnap.docs.some((d) => {
        const data = d.data();
        return (
          d.id !== attributionId &&
          String(data.referredUid || '') !== referredCanonicalId &&
          String(data.referredEmail || '').toLowerCase() !== cleanEmail
        );
      });
      if (hasOtherAttribution) {
        return {
          bound: false,
          code: 'DUPLICATE_ACCOUNT_REFERRAL_FORBIDDEN',
          reason: 'Duplicate account mobile number cannot claim a referral reward.'
        };
      }
    } catch {
      // Non-fatal fallback to transactional checks
    }
  }

  const config = await getReferralProgramConfigServer();

  return await runTransaction(serverDb, async (tx) => {
    const codeIndexRef = doc(serverDb, 'settings', `referral_code_${cleanCode}`);
    const codeSnap = await tx.get(codeIndexRef);
    if (!codeSnap.exists()) {
      return { bound: false, code: 'REFERRAL_CODE_NOT_FOUND', reason: 'Referral code does not exist.' };
    }

    const indexData = codeSnap.data() as Record<string, any>;
    const referrerUid = String(indexData.ownerUid || '').trim();
    const referrerEmail = String(indexData.ownerEmail || '').trim().toLowerCase();
    const referrerCustomId = String(indexData.customUserId || '').trim();

    const refRefs = resolveUserDocRefs(referrerUid, referrerEmail);
    const rfrUidSnap = refRefs.uidRef ? await tx.get(refRefs.uidRef) : null;
    const rfrEmailSnap = refRefs.emailRef ? await tx.get(refRefs.emailRef) : null;
    const referrerData = {
      ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
      ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
    } as Record<string, any>;

    const referredUidSnap = uidRef ? await tx.get(uidRef) : null;
    const referredEmailSnap = emailRef ? await tx.get(emailRef) : null;
    const referredData = {
      ...(referredEmailSnap?.exists() ? referredEmailSnap.data() : {}),
      ...(referredUidSnap?.exists() ? referredUidSnap.data() : {})
    } as Record<string, any>;

    const attrRef = doc(serverDb, 'referral_attributions', attributionId);
    const attrSnap = await tx.get(attrRef);

    // 1. Self-referral validation (UID, Email, Mobile, Custom ID, Own Code)
    const referredPhone = normalizePhoneLast10(params.referredMobile || referredData.mobile);
    const referrerPhone = normalizePhoneLast10(referrerData?.mobile);
    const referredOwnCode = sanitizeCode(referredData?.referrals?.referralCode);

    if (
      (referrerUid && cleanUid && referrerUid === cleanUid) ||
      (referrerEmail && cleanEmail && referrerEmail === cleanEmail) ||
      (referrerPhone && referredPhone && referrerPhone === referredPhone) ||
      (referrerCustomId && referredData.customUserId && referrerCustomId === referredData.customUserId) ||
      (referredOwnCode && referredOwnCode === cleanCode)
    ) {
      return {
        bound: false,
        code: 'SELF_REFERRAL_FORBIDDEN',
        reason: 'Self-referral is not allowed.'
      };
    }

    // 2. Blocked / deleted check
    if (
      referredData.isBlocked ||
      referredData.isDeleted ||
      referredData.status === 'deleted' ||
      referrerData?.isBlocked ||
      referrerData?.isDeleted ||
      referrerData?.status === 'deleted'
    ) {
      return {
        bound: false,
        code: 'ACCOUNT_INELIGIBLE',
        reason: 'Blocked or deleted accounts are ineligible for referrals.'
      };
    }

    // 3. Re-binding & existing-user retroactive claim protection
    if (attrSnap.exists() || (referredData.referredBy && referredData.referredBy.referrerCode)) {
      return {
        bound: false,
        code: 'ALREADY_REFERRED',
        reason: 'Referral relation is already permanently recorded for this user.'
      };
    }

    if (referredData.referralClaimWindowClosed === true) {
      return {
        bound: false,
        code: 'EXISTING_USER_CANNOT_CLAIM_REFERRAL',
        reason: 'Existing registered users cannot apply a referral code after signup.'
      };
    }

    if (params.isNewRegistration !== true && referredData.isRegistered === true) {
      const createdMs = new Date(referredData.createdAt || 0).getTime();
      if (Number.isFinite(createdMs) && createdMs > 0 && Date.now() - createdMs > 120_000) {
        return {
          bound: false,
          code: 'EXISTING_USER_CANNOT_CLAIM_REFERRAL',
          reason: 'Existing registered users cannot apply a referral code after signup.'
        };
      }
    }

    const nowIso = new Date().toISOString();
    const resolvedReferrerUid = referrerUid || toSafeEmailDocId(referrerEmail);
    const referredDisplayName = String(
      params.referredName || referredData.name || 'Referred User'
    ).trim();
    const referredMasked = maskMobileOrEmail(
      params.referredMobile || referredData.mobile,
      cleanEmail || referredData.email
    );

    const relationPayload = {
      referrerUid: resolvedReferrerUid,
      referrerEmail,
      referrerCustomUserId: referrerCustomId,
      referrerCode: cleanCode,
      boundAt: nowIso,
      attributionId
    };

    const isSignupOnlyFixedActive =
      config.fixedBonus.enabled &&
      config.fixedBonus.status === ACTIVE_STATUS &&
      config.fixedBonus.minQualifyingAction === 'signup_only' &&
      config.stackingRule !== 'deposit_share_only' &&
      config.fixedBonus.fixedAmount > 0;

    const cleanReferrerKey = resolvedReferrerUid.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
    const cleanReferredKey = referredCanonicalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
    const signupRewardId = `QK-REF-FIX-${cleanReferrerKey}-${cleanReferredKey}`;
    const rewardRef = isSignupOnlyFixedActive
      ? doc(serverDb, 'referral_rewards', signupRewardId)
      : null;
    const rewardSnap = rewardRef ? await tx.get(rewardRef) : null;

    const initialStatus = isSignupOnlyFixedActive ? 'Reward Pending' : 'Registered';
    const qualifyingStatus = isSignupOnlyFixedActive
      ? 'Verified Signup Completed'
      : 'Pending Qualification';

    const attrPayload: ReferralAttributionRecord = {
      attributionId,
      referralCode: cleanCode,
      referrerUid: resolvedReferrerUid,
      referrerEmail,
      referrerName: String(referrerData?.name || 'Referrer'),
      referredUid: referredCanonicalId,
      referredEmail: cleanEmail,
      referredName: referredDisplayName,
      referredMasked,
      referredMobileLast10: referredPhone || '',
      status: initialStatus,
      qualifyingEventStatus: qualifyingStatus,
      ...(isSignupOnlyFixedActive ? { latestRewardId: signupRewardId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso
    };

    tx.set(attrRef, attrPayload, { merge: true });

    if (isSignupOnlyFixedActive && rewardRef && !rewardSnap?.exists()) {
      const ledgerRecord: ReferralRewardLedgerRecord = {
        rewardId: signupRewardId,
        attributionId,
        referrerUid: resolvedReferrerUid,
        referrerEmail,
        referrerName: String(referrerData?.name || 'Referrer'),
        referredUid: referredCanonicalId,
        referredName: referredDisplayName,
        referredMasked,
        referralCode: cleanCode,
        programId: 'fixed_bonus',
        programName: 'Fixed Referral Bonus',
        basisAmount: 0,
        fixedAmount: config.fixedBonus.fixedAmount,
        calculationDetails: `Fixed ₹${config.fixedBonus.fixedAmount} bonus on verified signup`,
        rewardAmount: config.fixedBonus.fixedAmount,
        status: 'PENDING',
        qualifyingEventStatus: 'Verified Signup Completed',
        createdAt: nowIso,
        updatedAt: nowIso
      };
      tx.set(rewardRef, ledgerRecord);
    }

    // Add immediate visible history record on referrer's user doc
    const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
    const existingHistory = Array.isArray(existingReferrals.history)
      ? existingReferrals.history
      : [];
    const historyEntry: ReferralRecord = {
      id: isSignupOnlyFixedActive ? signupRewardId : attributionId,
      friendName: referredDisplayName,
      friendMobileMasked: referredMasked,
      signupDate: nowIso.split('T')[0],
      bonusAmount: isSignupOnlyFixedActive ? config.fixedBonus.fixedAmount : 0,
      status: initialStatus,
      programType: isSignupOnlyFixedActive ? 'fixed_bonus' : undefined,
      rewardType: isSignupOnlyFixedActive ? config.fixedBonus.rewardType : REWARD_TYPE_LOCKED,
      referralEventId: isSignupOnlyFixedActive ? signupRewardId : attributionId,
      rewardId: isSignupOnlyFixedActive ? signupRewardId : undefined,
      referredUserUid: referredCanonicalId,
      eligible: true,
      qualifyingEventStatus: qualifyingStatus,
      paymentStatus: isSignupOnlyFixedActive ? 'Pending' : 'Pending',
      calculationDetails: isSignupOnlyFixedActive
        ? `Fixed ₹${config.fixedBonus.fixedAmount} bonus on verified signup`
        : undefined
    };

    const nextReferrals: ReferralDetails = {
      referralCode: String(existingReferrals.referralCode || cleanCode),
      referralLink: String(existingReferrals.referralLink || buildDefaultReferralLink(cleanCode)),
      totalReferralsCount: Number(existingReferrals.totalReferralsCount || 0),
      totalBonusEarned: Number(existingReferrals.totalBonusEarned || 0),
      rewardPerReferral: 0,
      friendBonus: 0,
      history: upsertHistoryRecord(existingHistory, historyEntry)
    };

    if (refRefs.uidRef && rfrUidSnap?.exists()) {
      tx.set(refRefs.uidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }
    if (refRefs.emailRef && rfrEmailSnap?.exists()) {
      tx.set(refRefs.emailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }

    if (uidRef && referredUidSnap?.exists()) {
      tx.set(
        uidRef,
        { referredBy: relationPayload, referralClaimWindowClosed: true, updatedAt: nowIso },
        { merge: true }
      );
    }
    if (emailRef && referredEmailSnap?.exists()) {
      tx.set(
        emailRef,
        { referredBy: relationPayload, referralClaimWindowClosed: true, updatedAt: nowIso },
        { merge: true }
      );
    }
    if (!referredUidSnap?.exists() && !referredEmailSnap?.exists()) {
      const targetFallbackRef = uidRef || emailRef!;
      tx.set(
        targetFallbackRef,
        { referredBy: relationPayload, referralClaimWindowClosed: true, updatedAt: nowIso },
        { merge: true }
      );
    }

    return {
      bound: true,
      reason: 'Referral relation validated and permanently bound.',
      referrerUid: relationPayload.referrerUid,
      attributionId
    };
  });
}

export async function getReferralProgramConfigServer(): Promise<ReferralProgramConfig> {
  const docSnap = await getDoc(doc(serverDb, 'settings', 'referral_program'));
  if (docSnap.exists()) {
    const raw = docSnap.data() as any;
    return normalizeServerReferralProgramConfig(raw?.config || raw);
  }
  return normalizeServerReferralProgramConfig(DEFAULT_SERVER_REFERRAL_CONFIG);
}

export async function saveReferralProgramConfigServer(params: {
  nextConfig: Partial<ReferralProgramConfig>;
  auditContext: { program: ReferralProgramType | 'system'; action: string; details: string };
  adminEmail: string;
}): Promise<ReferralProgramConfig> {
  const nowIso = new Date().toISOString();
  const cleanAdminEmail = params.adminEmail.trim().toLowerCase();

  return await runTransaction(serverDb, async (tx) => {
    const cfgRef = doc(serverDb, 'settings', 'referral_program');
    const existingSnap = await tx.get(cfgRef);
    const existingRaw = existingSnap.exists() ? (existingSnap.data() as any) : null;
    const existingConfig = normalizeServerReferralProgramConfig(existingRaw?.config || existingRaw);

    const incomingNormalized = normalizeServerReferralProgramConfig({
      ...existingConfig,
      ...params.nextConfig,
      depositShare: params.nextConfig.depositShare
        ? { ...existingConfig.depositShare, ...params.nextConfig.depositShare }
        : existingConfig.depositShare,
      fixedBonus: params.nextConfig.fixedBonus
        ? { ...existingConfig.fixedBonus, ...params.nextConfig.fixedBonus }
        : existingConfig.fixedBonus,
      stackingRule: params.nextConfig.stackingRule ?? existingConfig.stackingRule
    });

    const auditEntry: ReferralAdminAuditEntry = {
      id: `REF-AUD-${Date.now()}`,
      timestamp: nowIso,
      adminEmail: cleanAdminEmail,
      program: params.auditContext.program,
      action: params.auditContext.action,
      details: params.auditContext.details
    };

    const finalConfig = normalizeServerReferralProgramConfig({
      ...incomingNormalized,
      depositShare: {
        ...incomingNormalized.depositShare,
        updatedAt:
          params.auditContext.program === 'deposit_share'
            ? nowIso
            : existingConfig.depositShare.updatedAt,
        updatedBy:
          params.auditContext.program === 'deposit_share'
            ? cleanAdminEmail
            : existingConfig.depositShare.updatedBy
      },
      fixedBonus: {
        ...incomingNormalized.fixedBonus,
        updatedAt:
          params.auditContext.program === 'fixed_bonus'
            ? nowIso
            : existingConfig.fixedBonus.updatedAt,
        updatedBy:
          params.auditContext.program === 'fixed_bonus'
            ? cleanAdminEmail
            : existingConfig.fixedBonus.updatedBy
      },
      auditLogs: [auditEntry, ...(existingConfig.auditLogs || [])].slice(0, 50),
      updatedAt: nowIso,
      updatedBy: cleanAdminEmail
    });

    tx.set(
      cfgRef,
      {
        key: 'referral_program',
        config: finalConfig,
        updatedAt: nowIso,
        updatedBy: cleanAdminEmail
      },
      { merge: true }
    );

    return finalConfig;
  });
}

/**
 * Trusted server-side deposit referral event evaluator.
 * - Rejects pending, failed, cancelled, rejected, or refunded deposits.
 * - Cancels any unpaid PENDING rewards if a deposit transitions to failed/cancelled/rejected/refunded.
 * - Respects Admin-approved program activation status, minimum qualifying deposit, and stacking rule.
 * - Creates idempotent PENDING entries in /referral_rewards (never auto-credits cash without Admin approval & payout).
 */
export async function evaluateReferralDepositEventServer(depositId: string): Promise<{
  evaluated: boolean;
  qualifying: boolean;
  depositShareEventId?: string;
  fixedBonusEventId?: string;
  createdRewardIds?: string[];
  reason: string;
}> {
  const cleanDepId = String(depositId || '').trim();
  if (!cleanDepId) {
    return { evaluated: false, qualifying: false, reason: 'INVALID_DEPOSIT_ID' };
  }

  const depSnap = await getDoc(doc(serverDb, 'deposits', cleanDepId));
  if (!depSnap.exists()) {
    return { evaluated: false, qualifying: false, reason: 'DEPOSIT_NOT_FOUND' };
  }

  const depData = depSnap.data() as Record<string, any>;
  const depStatus = String(depData.status || 'pending').trim().toLowerCase();
  const depAmount = Number(depData.amount || 0);

  // If deposit failed / cancelled / rejected / refunded, cancel any unpaid PENDING ledger entries
  if (
    depStatus === 'failed' ||
    depStatus === 'cancelled' ||
    depStatus === 'rejected' ||
    depStatus === 'refunded'
  ) {
    try {
      const pendingSnap = await getDocs(
        query(collection(serverDb, 'referral_rewards'), where('depositId', '==', cleanDepId))
      );
      const nowIso = new Date().toISOString();
      for (const rDoc of pendingSnap.docs) {
        const rData = rDoc.data() as ReferralRewardLedgerRecord;
        if (rData.status === 'PENDING') {
          await runTransaction(serverDb, async (tx) => {
            const snap = await tx.get(rDoc.ref);
            if (!snap.exists()) return;
            const current = snap.data() as ReferralRewardLedgerRecord;
            if (current.status !== 'PENDING') return;
            tx.set(
              rDoc.ref,
              {
                status: 'CANCELLED',
                reason: `Deposit ${cleanDepId} status changed to "${depStatus}"`,
                updatedAt: nowIso
              },
              { merge: true }
            );
          });
        }
      }
    } catch {}

    return {
      evaluated: true,
      qualifying: false,
      reason: `Deposit ${cleanDepId} status "${depStatus}" is not eligible for referral rewards.`
    };
  }

  if (depStatus !== 'approved') {
    return {
      evaluated: true,
      qualifying: false,
      reason: `Deposit ${cleanDepId} status "${depStatus}" is not approved yet.`
    };
  }

  const referredUid = String(depData.ownerUid || depData.userId || '').trim();
  const referredEmail = String(depData.userEmail || depData.email || '').trim().toLowerCase();
  const { uidRef: refdUidRef, emailRef: refdEmailRef } = resolveUserDocRefs(referredUid, referredEmail);

  const [refdUidSnap, refdEmailSnap] = await Promise.all([
    refdUidRef ? getDoc(refdUidRef) : Promise.resolve(null),
    refdEmailRef ? getDoc(refdEmailRef) : Promise.resolve(null)
  ]);

  const referredUser = {
    ...(refdEmailSnap?.exists() ? refdEmailSnap.data() : {}),
    ...(refdUidSnap?.exists() ? refdUidSnap.data() : {})
  } as Record<string, any>;

  const referredBy = referredUser.referredBy as
    | {
        referrerUid?: string;
        referrerEmail?: string;
        referrerCustomUserId?: string;
        referrerCode?: string;
        attributionId?: string;
      }
    | undefined;

  if (!referredBy || (!referredBy.referrerUid && !referredBy.referrerEmail)) {
    return { evaluated: false, qualifying: false, reason: 'NO_REFERRER_BOUND' };
  }

  const config = await getReferralProgramConfigServer();
  const nowIso = new Date().toISOString();
  const referrerUid = String(referredBy.referrerUid || '').trim();
  const referrerEmail = String(referredBy.referrerEmail || '').trim().toLowerCase();
  const { uidRef: rfrUidRef, emailRef: rfrEmailRef } = resolveUserDocRefs(referrerUid, referrerEmail);

  const referredCanonicalId = String(
    referredUser.uid || referredUser.customUserId || referredUid || toSafeEmailDocId(referredEmail)
  ).trim();
  const referrerCanonicalId = String(
    referrerUid || toSafeEmailDocId(referrerEmail)
  ).trim();

  if (
    !referrerCanonicalId ||
    !referredCanonicalId ||
    referrerCanonicalId === referredCanonicalId ||
    (referrerEmail && referredEmail && referrerEmail === referredEmail) ||
    referredUser.isBlocked ||
    referredUser.isDeleted
  ) {
    return {
      evaluated: true,
      qualifying: false,
      reason: 'Ineligible self-referral or blocked/deleted user.'
    };
  }

  const attributionId =
    referredBy.attributionId ||
    `ATTR_${referredCanonicalId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}`;
  const depositShareEventId = `QK-REF-DEP-${cleanDepId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const cleanReferrerKey = referrerCanonicalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  const cleanReferredKey = referredCanonicalId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  const fixedBonusEventId = `QK-REF-FIX-${cleanReferrerKey}-${cleanReferredKey}`;

  const depShareActive =
    config.depositShare.enabled === true &&
    config.depositShare.status === ACTIVE_STATUS &&
    depAmount >= Number(config.depositShare.minQualifyingDeposit || 0) &&
    config.depositShare.percentage > 0;

  const fixedActive =
    config.fixedBonus.enabled === true &&
    config.fixedBonus.status === ACTIVE_STATUS &&
    depAmount >= Number(config.fixedBonus.minQualifyingDeposit || 0) &&
    config.fixedBonus.fixedAmount > 0;

  // Check if fixed bonus was already created (max 1 per referral pair)
  const existingFixedLedgerSnap = await getDoc(doc(serverDb, 'referral_rewards', fixedBonusEventId));
  const existingFixedStatus = existingFixedLedgerSnap.exists()
    ? String(existingFixedLedgerSnap.data()?.status || '')
    : '';
  const fixedEligibleForPair =
    fixedActive &&
    (!existingFixedLedgerSnap.exists() ||
      existingFixedStatus === 'REJECTED' ||
      existingFixedStatus === 'CANCELLED');

  const depShareAmount = depShareActive
    ? Math.round(depAmount * Number(config.depositShare.percentage)) / 100
    : 0;
  const fixedBonusAmount = fixedEligibleForPair
    ? Math.round(Number(config.fixedBonus.fixedAmount))
    : 0;

  const stackingRule = config.stackingRule || 'highest_only';
  const programsToCreate: Array<{
    programId: ReferralProgramType;
    rewardId: string;
    rewardAmount: number;
    calculationDetails: string;
  }> = [];

  if (depShareActive || fixedEligibleForPair) {
    if (stackingRule === 'deposit_share_only') {
      if (depShareActive && depShareAmount > 0) {
        programsToCreate.push({
          programId: 'deposit_share',
          rewardId: depositShareEventId,
          rewardAmount: depShareAmount,
          calculationDetails: `${config.depositShare.percentage}% of ₹${depAmount} verified deposit (${cleanDepId})`
        });
      }
    } else if (stackingRule === 'fixed_bonus_only') {
      if (fixedEligibleForPair && fixedBonusAmount > 0) {
        programsToCreate.push({
          programId: 'fixed_bonus',
          rewardId: fixedBonusEventId,
          rewardAmount: fixedBonusAmount,
          calculationDetails: `Fixed ₹${fixedBonusAmount} referral bonus on verified deposit (${cleanDepId})`
        });
      }
    } else if (stackingRule === 'both') {
      if (depShareActive && depShareAmount > 0) {
        programsToCreate.push({
          programId: 'deposit_share',
          rewardId: depositShareEventId,
          rewardAmount: depShareAmount,
          calculationDetails: `${config.depositShare.percentage}% of ₹${depAmount} verified deposit (${cleanDepId})`
        });
      }
      if (fixedEligibleForPair && fixedBonusAmount > 0) {
        programsToCreate.push({
          programId: 'fixed_bonus',
          rewardId: fixedBonusEventId,
          rewardAmount: fixedBonusAmount,
          calculationDetails: `Fixed ₹${fixedBonusAmount} referral bonus on verified deposit (${cleanDepId})`
        });
      }
    } else {
      // 'highest_only'
      if (depShareActive && fixedEligibleForPair) {
        if (depShareAmount >= fixedBonusAmount && depShareAmount > 0) {
          programsToCreate.push({
            programId: 'deposit_share',
            rewardId: depositShareEventId,
            rewardAmount: depShareAmount,
            calculationDetails: `${config.depositShare.percentage}% of ₹${depAmount} verified deposit (${cleanDepId})`
          });
        } else if (fixedBonusAmount > 0) {
          programsToCreate.push({
            programId: 'fixed_bonus',
            rewardId: fixedBonusEventId,
            rewardAmount: fixedBonusAmount,
            calculationDetails: `Fixed ₹${fixedBonusAmount} referral bonus on verified deposit (${cleanDepId})`
          });
        }
      } else if (depShareActive && depShareAmount > 0) {
        programsToCreate.push({
          programId: 'deposit_share',
          rewardId: depositShareEventId,
          rewardAmount: depShareAmount,
          calculationDetails: `${config.depositShare.percentage}% of ₹${depAmount} verified deposit (${cleanDepId})`
        });
      } else if (fixedEligibleForPair && fixedBonusAmount > 0) {
        programsToCreate.push({
          programId: 'fixed_bonus',
          rewardId: fixedBonusEventId,
          rewardAmount: fixedBonusAmount,
          calculationDetails: `Fixed ₹${fixedBonusAmount} referral bonus on verified deposit (${cleanDepId})`
        });
      }
    }
  }

  const referredName = String(referredUser.name || depData.userName || 'Referred User');
  const referredMasked = maskMobileOrEmail(
    referredUser.mobile || depData.phone,
    referredEmail || referredUser.email
  );

  // If NO programs are active (Disabled — Pending Legal Review), record safe legal-review event without any cash ledger reward
  if (!config.depositShare.enabled && !config.fixedBonus.enabled) {
    const recordLockedEvent = async (programType: ReferralProgramType, eventId: string) => {
      await runTransaction(serverDb, async (tx) => {
        const eventRef = doc(serverDb, 'settings', `referral_event_${eventId}`);
        const eventSnap = await tx.get(eventRef);
        if (eventSnap.exists()) return;

        const rfrUidSnap = rfrUidRef ? await tx.get(rfrUidRef) : null;
        const rfrEmailSnap = rfrEmailRef ? await tx.get(rfrEmailRef) : null;
        const referrerData = {
          ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
          ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
        } as Record<string, any>;

        if (referrerData.isBlocked || referrerData.isDeleted) return;

        const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
        const existingHistory = Array.isArray(existingReferrals.history)
          ? existingReferrals.history
          : [];
        if (existingHistory.some((h) => h.referralEventId === eventId)) return;

        const newRecord: ReferralRecord = {
          id: eventId,
          friendName: referredName,
          friendMobileMasked: referredMasked,
          signupDate: nowIso.split('T')[0],
          bonusAmount: 0,
          status: LEGAL_REVIEW_STATUS,
          programType,
          rewardType: REWARD_TYPE_LOCKED,
          transactionRef: cleanDepId,
          referralEventId: eventId,
          referredUserUid: referredCanonicalId,
          eligible: true,
          qualifyingEventStatus: `Verified Deposit ₹${depAmount}`,
          paymentStatus: 'Disabled — Pending Legal Review'
        };

        const nextReferrals: ReferralDetails = {
          referralCode: String(existingReferrals.referralCode || referredBy.referrerCode || ''),
          referralLink: String(existingReferrals.referralLink || ''),
          totalReferralsCount: Number(existingReferrals.totalReferralsCount || 0),
          totalBonusEarned: Number(existingReferrals.totalBonusEarned || 0),
          rewardPerReferral: 0,
          friendBonus: 0,
          history: upsertHistoryRecord(existingHistory, newRecord)
        };

        tx.set(
          eventRef,
          {
            eventId,
            programType,
            depositId: cleanDepId,
            referrerUid: referrerCanonicalId,
            referredUid: referredCanonicalId,
            status: LEGAL_REVIEW_STATUS,
            creditedAmount: 0,
            deductedFromDeposit: 0,
            createdAt: nowIso
          },
          { merge: true }
        );

        if (rfrUidRef && rfrUidSnap?.exists()) {
          tx.set(rfrUidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
        }
        if (rfrEmailRef && rfrEmailSnap?.exists()) {
          tx.set(rfrEmailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
        }
      });
    };

    await recordLockedEvent('deposit_share', depositShareEventId);
    await recordLockedEvent('fixed_bonus', fixedBonusEventId);

    return {
      evaluated: true,
      qualifying: true,
      depositShareEventId,
      fixedBonusEventId,
      createdRewardIds: [],
      reason: `Evaluated idempotently under ${LEGAL_REVIEW_STATUS}; ₹0 credited.`
    };
  }

  const createdRewardIds: string[] = [];

  for (const prog of programsToCreate) {
    await runTransaction(serverDb, async (tx) => {
      const rewardRef = doc(serverDb, 'referral_rewards', prog.rewardId);
      const rewardSnap = await tx.get(rewardRef);
      const eventRef = doc(serverDb, 'settings', `referral_event_${prog.rewardId}`);
      const eventSnap = await tx.get(eventRef);

      if (rewardSnap.exists() || eventSnap.exists()) {
        // Strictly idempotent: prevent duplicate reward creation for same deposit or pair
        return;
      }

      const rfrUidSnap = rfrUidRef ? await tx.get(rfrUidRef) : null;
      const rfrEmailSnap = rfrEmailRef ? await tx.get(rfrEmailRef) : null;
      const referrerData = {
        ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
        ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
      } as Record<string, any>;

      if (referrerData.isBlocked || referrerData.isDeleted) return;

      const ledgerRecord: ReferralRewardLedgerRecord = {
        rewardId: prog.rewardId,
        attributionId,
        referrerUid: referrerCanonicalId,
        referrerEmail: referrerEmail || String(referrerData.email || ''),
        referrerName: String(referrerData.name || 'Referrer'),
        referredUid: referredCanonicalId,
        referredName,
        referredMasked,
        referralCode: String(referredBy.referrerCode || referrerData?.referrals?.referralCode || ''),
        programId: prog.programId,
        programName:
          prog.programId === 'deposit_share' ? 'Deposit Share Rewards' : 'Fixed Referral Bonus',
        depositId: cleanDepId,
        basisAmount: depAmount,
        ...(prog.programId === 'deposit_share'
          ? { ratePercent: config.depositShare.percentage }
          : { fixedAmount: config.fixedBonus.fixedAmount }),
        calculationDetails: prog.calculationDetails,
        rewardAmount: prog.rewardAmount,
        status: 'PENDING',
        qualifyingEventStatus: `Verified Deposit ₹${depAmount}`,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      tx.set(rewardRef, ledgerRecord);
      tx.set(
        eventRef,
        {
          eventId: prog.rewardId,
          programType: prog.programId,
          depositId: cleanDepId,
          referrerUid: referrerCanonicalId,
          referredUid: referredCanonicalId,
          status: 'PENDING',
          rewardAmount: prog.rewardAmount,
          deductedFromDeposit: 0,
          createdAt: nowIso
        },
        { merge: true }
      );

      const attrRef = doc(serverDb, 'referral_attributions', attributionId);
      tx.set(
        attrRef,
        {
          attributionId,
          referralCode: ledgerRecord.referralCode,
          referrerUid: referrerCanonicalId,
          referrerEmail: ledgerRecord.referrerEmail,
          referrerName: ledgerRecord.referrerName,
          referredUid: referredCanonicalId,
          referredEmail: referredEmail || '',
          referredName,
          referredMasked,
          status: 'Reward Pending',
          qualifyingEventStatus: `Verified Deposit ₹${depAmount}`,
          latestRewardId: prog.rewardId,
          depositId: cleanDepId,
          updatedAt: nowIso
        },
        { merge: true }
      );

      const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
      const existingHistory = Array.isArray(existingReferrals.history)
        ? existingReferrals.history
        : [];

      const nextRecord: ReferralRecord = {
        id: prog.rewardId,
        friendName: referredName,
        friendMobileMasked: referredMasked,
        signupDate: nowIso.split('T')[0],
        bonusAmount: prog.rewardAmount,
        status: 'Reward Pending',
        programType: prog.programId,
        rewardType:
          prog.programId === 'deposit_share'
            ? config.depositShare.rewardType
            : config.fixedBonus.rewardType,
        transactionRef: cleanDepId,
        referralEventId: prog.rewardId,
        rewardId: prog.rewardId,
        referredUserUid: referredCanonicalId,
        eligible: true,
        qualifyingEventStatus: `Verified Deposit ₹${depAmount}`,
        paymentStatus: 'Pending',
        calculationDetails: prog.calculationDetails
      };

      const nextReferrals: ReferralDetails = {
        referralCode: String(existingReferrals.referralCode || ledgerRecord.referralCode),
        referralLink: String(
          existingReferrals.referralLink ||
            buildDefaultReferralLink(String(existingReferrals.referralCode || ledgerRecord.referralCode))
        ),
        // Never treat pending rewards as paid/credited
        totalReferralsCount: Number(existingReferrals.totalReferralsCount || 0),
        totalBonusEarned: Number(existingReferrals.totalBonusEarned || 0),
        rewardPerReferral: 0,
        friendBonus: 0,
        history: upsertHistoryRecord(existingHistory, nextRecord)
      };

      if (rfrUidRef && rfrUidSnap?.exists()) {
        tx.set(rfrUidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
      }
      if (rfrEmailRef && rfrEmailSnap?.exists()) {
        tx.set(rfrEmailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
      }

      createdRewardIds.push(prog.rewardId);
    });
  }

  return {
    evaluated: true,
    qualifying: programsToCreate.length > 0,
    depositShareEventId,
    fixedBonusEventId,
    createdRewardIds,
    reason:
      createdRewardIds.length > 0
        ? `Created ${createdRewardIds.length} PENDING reward ledger record(s) awaiting Admin approval.`
        : 'No new reward created (minimum deposit not met, stacking rule excluded, or duplicate prevented).'
  };
}

/**
 * Admin Action: Approve a PENDING referral reward ledger entry.
 */
export async function approveReferralRewardServer(params: {
  rewardId: string;
  adminEmail: string;
}): Promise<ReferralRewardLedgerRecord> {
  const cleanId = String(params.rewardId || '').trim();
  const cleanAdmin = params.adminEmail.trim().toLowerCase();
  if (!cleanId) throw new Error('INVALID_ARGUMENT: rewardId is required.');

  const nowIso = new Date().toISOString();

  return await runTransaction(serverDb, async (tx) => {
    const rewardRef = doc(serverDb, 'referral_rewards', cleanId);
    const rewardSnap = await tx.get(rewardRef);
    if (!rewardSnap.exists()) {
      throw new Error('NOT_FOUND: Referral reward record does not exist.');
    }
    const reward = rewardSnap.data() as ReferralRewardLedgerRecord;
    if (reward.status !== 'PENDING') {
      throw new Error(`INVALID_STATE: Only PENDING rewards can be approved (current: ${reward.status}).`);
    }

    const rfrRefs = resolveUserDocRefs(reward.referrerUid, reward.referrerEmail);
    const rfrUidSnap = rfrRefs.uidRef ? await tx.get(rfrRefs.uidRef) : null;
    const rfrEmailSnap = rfrRefs.emailRef ? await tx.get(rfrRefs.emailRef) : null;
    const referrerData = {
      ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
      ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
    } as Record<string, any>;

    const updated: ReferralRewardLedgerRecord = {
      ...reward,
      status: 'APPROVED',
      approvedAt: nowIso,
      approvedBy: cleanAdmin,
      updatedAt: nowIso
    };

    tx.set(rewardRef, updated, { merge: true });

    if (reward.attributionId) {
      tx.set(
        doc(serverDb, 'referral_attributions', reward.attributionId),
        { status: 'Approved', updatedAt: nowIso },
        { merge: true }
      );
    }

    const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
    const existingHistory = Array.isArray(existingReferrals.history) ? existingReferrals.history : [];
    const nextHistory = upsertHistoryRecord(existingHistory, {
      id: reward.rewardId,
      friendName: reward.referredName,
      friendMobileMasked: reward.referredMasked,
      signupDate: reward.createdAt.split('T')[0],
      bonusAmount: reward.rewardAmount,
      status: 'Approved',
      programType: reward.programId,
      transactionRef: reward.depositId || reward.rewardId,
      referralEventId: reward.rewardId,
      rewardId: reward.rewardId,
      referredUserUid: reward.referredUid,
      eligible: true,
      qualifyingEventStatus: reward.qualifyingEventStatus,
      paymentStatus: 'Approved',
      calculationDetails: reward.calculationDetails
    });

    const nextReferrals: ReferralDetails = {
      referralCode: String(existingReferrals.referralCode || reward.referralCode),
      referralLink: String(existingReferrals.referralLink || buildDefaultReferralLink(reward.referralCode)),
      totalReferralsCount: Number(existingReferrals.totalReferralsCount || 0),
      totalBonusEarned: Number(existingReferrals.totalBonusEarned || 0),
      rewardPerReferral: 0,
      friendBonus: 0,
      history: nextHistory
    };

    if (rfrRefs.uidRef && rfrUidSnap?.exists()) {
      tx.set(rfrRefs.uidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }
    if (rfrRefs.emailRef && rfrEmailSnap?.exists()) {
      tx.set(rfrRefs.emailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }

    return updated;
  });
}

/**
 * Admin Action: Reject a PENDING or APPROVED (unpaid) referral reward with explicit reason.
 */
export async function rejectReferralRewardServer(params: {
  rewardId: string;
  adminEmail: string;
  reason: string;
}): Promise<ReferralRewardLedgerRecord> {
  const cleanId = String(params.rewardId || '').trim();
  const cleanReason = String(params.reason || '').trim().slice(0, 300);
  const cleanAdmin = params.adminEmail.trim().toLowerCase();
  if (!cleanId) throw new Error('INVALID_ARGUMENT: rewardId is required.');
  if (!cleanReason) throw new Error('INVALID_ARGUMENT: Rejection reason is required.');

  const nowIso = new Date().toISOString();

  return await runTransaction(serverDb, async (tx) => {
    const rewardRef = doc(serverDb, 'referral_rewards', cleanId);
    const rewardSnap = await tx.get(rewardRef);
    if (!rewardSnap.exists()) {
      throw new Error('NOT_FOUND: Referral reward record does not exist.');
    }
    const reward = rewardSnap.data() as ReferralRewardLedgerRecord;
    if (reward.status === 'PAID') {
      throw new Error('INVALID_STATE: Paid rewards cannot be rejected.');
    }
    if (reward.status !== 'PENDING' && reward.status !== 'APPROVED') {
      throw new Error(`INVALID_STATE: Cannot reject reward with status ${reward.status}.`);
    }

    const rfrRefs = resolveUserDocRefs(reward.referrerUid, reward.referrerEmail);
    const rfrUidSnap = rfrRefs.uidRef ? await tx.get(rfrRefs.uidRef) : null;
    const rfrEmailSnap = rfrRefs.emailRef ? await tx.get(rfrRefs.emailRef) : null;
    const referrerData = {
      ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
      ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
    } as Record<string, any>;

    const updated: ReferralRewardLedgerRecord = {
      ...reward,
      status: 'REJECTED',
      rejectedAt: nowIso,
      rejectedBy: cleanAdmin,
      reason: cleanReason,
      updatedAt: nowIso
    };

    tx.set(rewardRef, updated, { merge: true });

    if (reward.attributionId) {
      tx.set(
        doc(serverDb, 'referral_attributions', reward.attributionId),
        { status: 'Rejected', updatedAt: nowIso },
        { merge: true }
      );
    }

    const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
    const existingHistory = Array.isArray(existingReferrals.history) ? existingReferrals.history : [];
    const nextHistory = upsertHistoryRecord(existingHistory, {
      id: reward.rewardId,
      friendName: reward.referredName,
      friendMobileMasked: reward.referredMasked,
      signupDate: reward.createdAt.split('T')[0],
      bonusAmount: 0,
      status: 'Rejected',
      programType: reward.programId,
      transactionRef: reward.depositId || reward.rewardId,
      referralEventId: reward.rewardId,
      rewardId: reward.rewardId,
      referredUserUid: reward.referredUid,
      eligible: false,
      ineligibleReason: cleanReason,
      rejectionReason: cleanReason,
      qualifyingEventStatus: reward.qualifyingEventStatus,
      paymentStatus: 'Rejected',
      calculationDetails: reward.calculationDetails
    });

    const nextReferrals: ReferralDetails = {
      referralCode: String(existingReferrals.referralCode || reward.referralCode),
      referralLink: String(existingReferrals.referralLink || buildDefaultReferralLink(reward.referralCode)),
      totalReferralsCount: Number(existingReferrals.totalReferralsCount || 0),
      totalBonusEarned: Number(existingReferrals.totalBonusEarned || 0),
      rewardPerReferral: 0,
      friendBonus: 0,
      history: nextHistory
    };

    if (rfrRefs.uidRef && rfrUidSnap?.exists()) {
      tx.set(rfrRefs.uidRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }
    if (rfrRefs.emailRef && rfrEmailSnap?.exists()) {
      tx.set(rfrRefs.emailRef, { referrals: nextReferrals, updatedAt: nowIso }, { merge: true });
    }

    return updated;
  });
}

/**
 * Admin Action: Idempotently pay an APPROVED referral reward ledger entry.
 * Atomic Firestore transaction prevents double payment and credits referrer wallet & totalBonusEarned.
 */
export async function payReferralRewardServer(params: {
  rewardId: string;
  adminEmail: string;
  paymentReference?: string;
}): Promise<{ paid: boolean; alreadyPaid: boolean; reward: ReferralRewardLedgerRecord }> {
  const cleanId = String(params.rewardId || '').trim();
  const cleanAdmin = params.adminEmail.trim().toLowerCase();
  if (!cleanId) throw new Error('INVALID_ARGUMENT: rewardId is required.');

  const nowIso = new Date().toISOString();

  return await runTransaction(serverDb, async (tx) => {
    const cfgRef = doc(serverDb, 'settings', 'referral_program');
    const cfgSnap = await tx.get(cfgRef);
    const cfg = normalizeServerReferralProgramConfig(
      cfgSnap.exists() ? (cfgSnap.data()?.config || cfgSnap.data()) : DEFAULT_SERVER_REFERRAL_CONFIG
    );

    const rewardRef = doc(serverDb, 'referral_rewards', cleanId);
    const rewardSnap = await tx.get(rewardRef);
    if (!rewardSnap.exists()) {
      throw new Error('NOT_FOUND: Referral reward record does not exist.');
    }
    const reward = rewardSnap.data() as ReferralRewardLedgerRecord;

    if (reward.status === 'PAID' || Boolean(reward.paidAt) || Boolean(reward.paymentReference)) {
      return { paid: false, alreadyPaid: true, reward };
    }
    if (reward.status !== 'APPROVED') {
      throw new Error(`INVALID_STATE: Only APPROVED rewards can be paid (current: ${reward.status}).`);
    }

    const progCfg = reward.programId === 'deposit_share' ? cfg.depositShare : cfg.fixedBonus;
    if (!progCfg.enabled || progCfg.status !== ACTIVE_STATUS) {
      throw new Error('PROGRAM_DISABLED: Cannot pay reward while program is Disabled — Pending Legal Review.');
    }

    const payoutAmount = Math.round(Number(reward.rewardAmount || 0) * 100) / 100;
    if (payoutAmount <= 0) {
      throw new Error('INVALID_AMOUNT: Reward amount must be greater than zero.');
    }

    const rfrRefs = resolveUserDocRefs(reward.referrerUid, reward.referrerEmail);
    const rfrUidSnap = rfrRefs.uidRef ? await tx.get(rfrRefs.uidRef) : null;
    const rfrEmailSnap = rfrRefs.emailRef ? await tx.get(rfrRefs.emailRef) : null;
    const referrerData = {
      ...(rfrEmailSnap?.exists() ? rfrEmailSnap.data() : {}),
      ...(rfrUidSnap?.exists() ? rfrUidSnap.data() : {})
    } as Record<string, any>;

    if (referrerData.isDeleted || referrerData.isBlocked) {
      throw new Error('ACCOUNT_INELIGIBLE: Referrer account is blocked or deleted.');
    }

    const finalPayRef =
      String(params.paymentReference || '').trim() ||
      `QK-REFPAY-${cleanId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32)}-${Date.now()}`;

    const updatedReward: ReferralRewardLedgerRecord = {
      ...reward,
      status: 'PAID',
      paidAt: nowIso,
      paidBy: cleanAdmin,
      paymentReference: finalPayRef,
      updatedAt: nowIso
    };

    tx.set(rewardRef, updatedReward, { merge: true });

    if (reward.attributionId) {
      tx.set(
        doc(serverDb, 'referral_attributions', reward.attributionId),
        { status: 'Paid', updatedAt: nowIso },
        { merge: true }
      );
    }

    const existingReferrals = (referrerData.referrals || {}) as Partial<ReferralDetails>;
    const existingHistory = Array.isArray(existingReferrals.history) ? existingReferrals.history : [];
    const nextHistory = upsertHistoryRecord(existingHistory, {
      id: reward.rewardId,
      friendName: reward.referredName,
      friendMobileMasked: reward.referredMasked,
      signupDate: reward.createdAt.split('T')[0],
      bonusAmount: payoutAmount,
      status: 'Paid',
      programType: reward.programId,
      transactionRef: finalPayRef,
      referralEventId: reward.rewardId,
      rewardId: reward.rewardId,
      referredUserUid: reward.referredUid,
      eligible: true,
      qualifyingEventStatus: reward.qualifyingEventStatus,
      paymentStatus: 'Paid',
      calculationDetails: reward.calculationDetails,
      paidAt: nowIso
    });

    // Count unique referred users who reached Paid or credited status
    const uniquePaidReferred = new Set<string>();
    nextHistory.forEach((item) => {
      if (item.status === 'Paid' || item.status === 'credited') {
        uniquePaidReferred.add(String(item.referredUserUid || item.id));
      }
    });

    const nextWalletBalance = Math.round((Number(referrerData.walletBalance || 0) + payoutAmount) * 100) / 100;
    const nextTotalBonusEarned = Math.round((Number(existingReferrals.totalBonusEarned || 0) + payoutAmount) * 100) / 100;
    const nextReferralsCount = Math.max(
      Number(existingReferrals.totalReferralsCount || 0),
      uniquePaidReferred.size
    );

    const nextReferrals: ReferralDetails = {
      referralCode: String(existingReferrals.referralCode || reward.referralCode),
      referralLink: String(existingReferrals.referralLink || buildDefaultReferralLink(reward.referralCode)),
      totalReferralsCount: nextReferralsCount,
      totalBonusEarned: nextTotalBonusEarned,
      rewardPerReferral: 0,
      friendBonus: 0,
      history: nextHistory
    };

    if (rfrRefs.uidRef && rfrUidSnap?.exists()) {
      tx.set(
        rfrRefs.uidRef,
        {
          walletBalance: nextWalletBalance,
          referrals: nextReferrals,
          updatedAt: nowIso
        },
        { merge: true }
      );
    }
    if (rfrRefs.emailRef && rfrEmailSnap?.exists()) {
      tx.set(
        rfrRefs.emailRef,
        {
          walletBalance: nextWalletBalance,
          referrals: nextReferrals,
          updatedAt: nowIso
        },
        { merge: true }
      );
    }

    // Write immutable financial ledger audit record backing the wallet credit
    tx.set(doc(serverDb, 'financial_ledgers', finalPayRef), {
      transactionId: finalPayRef,
      contestId: 'REFERRAL_REWARD',
      entryId: reward.rewardId,
      ownerUid: reward.referrerUid,
      userEmail: reward.referrerEmail,
      type: 'REFERRAL_REWARD_PAYOUT',
      amountPaise: Math.round(payoutAmount * 100),
      rewardId: reward.rewardId,
      programId: reward.programId,
      paymentReference: finalPayRef,
      paidBy: cleanAdmin,
      createdAt: nowIso
    });

    return { paid: true, alreadyPaid: false, reward: updatedReward };
  });
}

export async function listReferralAdminDataServer(): Promise<{
  config: ReferralProgramConfig;
  attributions: ReferralAttributionRecord[];
  rewards: ReferralRewardLedgerRecord[];
}> {
  const [config, attrSnap, rewardSnap] = await Promise.all([
    getReferralProgramConfigServer(),
    getDocs(collection(serverDb, 'referral_attributions')),
    getDocs(collection(serverDb, 'referral_rewards'))
  ]);

  const attributions = attrSnap.docs
    .map((d) => d.data() as ReferralAttributionRecord)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  const rewards = rewardSnap.docs
    .map((d) => d.data() as ReferralRewardLedgerRecord)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  return { config, attributions, rewards };
}

export async function getUserReferralSummaryServer(params: {
  uid?: string;
  email?: string;
}): Promise<{
  successfulReferralsCount: number;
  rewardsEarnedAmount: number;
  history: ReferralRecord[];
}> {
  const cleanUid = String(params.uid || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (!cleanUid && !cleanEmail) {
    return { successfulReferralsCount: 0, rewardsEarnedAmount: 0, history: [] };
  }

  const [attrByUid, attrByEmail, rewByUid, rewByEmail] = await Promise.all([
    cleanUid
      ? getDocs(query(collection(serverDb, 'referral_attributions'), where('referrerUid', '==', cleanUid))).catch(() => null)
      : Promise.resolve(null),
    cleanEmail
      ? getDocs(query(collection(serverDb, 'referral_attributions'), where('referrerEmail', '==', cleanEmail))).catch(() => null)
      : Promise.resolve(null),
    cleanUid
      ? getDocs(query(collection(serverDb, 'referral_rewards'), where('referrerUid', '==', cleanUid))).catch(() => null)
      : Promise.resolve(null),
    cleanEmail
      ? getDocs(query(collection(serverDb, 'referral_rewards'), where('referrerEmail', '==', cleanEmail))).catch(() => null)
      : Promise.resolve(null)
  ]);

  const attrMap = new Map<string, ReferralAttributionRecord>();
  [attrByUid, attrByEmail].forEach((snap) => {
    snap?.docs.forEach((d) => {
      const data = d.data() as ReferralAttributionRecord;
      if (data?.attributionId) attrMap.set(data.attributionId, data);
    });
  });

  const rewMap = new Map<string, ReferralRewardLedgerRecord>();
  [rewByUid, rewByEmail].forEach((snap) => {
    snap?.docs.forEach((d) => {
      const data = d.data() as ReferralRewardLedgerRecord;
      if (data?.rewardId) rewMap.set(data.rewardId, data);
    });
  });

  const historyMap = new Map<string, ReferralRecord>();

  // First add attributions (so registered users with no reward yet appear immediately as Registered)
  for (const attr of attrMap.values()) {
    historyMap.set(attr.attributionId, {
      id: attr.attributionId,
      friendName: attr.referredName || 'Referred User',
      friendMobileMasked: attr.referredMasked || '••••••',
      signupDate: (attr.createdAt || '').split('T')[0] || '—',
      bonusAmount: 0,
      status: attr.status || 'Registered',
      referralEventId: attr.attributionId,
      referredUserUid: attr.referredUid,
      eligible: attr.status !== 'Rejected',
      qualifyingEventStatus: attr.qualifyingEventStatus || 'Pending Qualification',
      paymentStatus:
        attr.status === 'Paid'
          ? 'Paid'
          : attr.status === 'Approved'
            ? 'Approved'
            : attr.status === 'Rejected'
              ? 'Rejected'
              : 'Pending'
    });
  }

  // Merge/replace with authoritative reward ledger rows
  let paidSum = 0;
  const qualifiedReferredUids = new Set<string>();

  for (const rew of rewMap.values()) {
    const mappedStatus: ReferralRecord['status'] =
      rew.status === 'PAID'
        ? 'Paid'
        : rew.status === 'APPROVED'
          ? 'Approved'
          : rew.status === 'REJECTED' || rew.status === 'CANCELLED'
            ? 'Rejected'
            : 'Reward Pending';

    const mappedPayment: ReferralRecord['paymentStatus'] =
      rew.status === 'PAID'
        ? 'Paid'
        : rew.status === 'APPROVED'
          ? 'Approved'
          : rew.status === 'REJECTED'
            ? 'Rejected'
            : rew.status === 'CANCELLED'
              ? 'Cancelled'
              : 'Pending';

    if (rew.status === 'PAID') {
      paidSum += Number(rew.rewardAmount || 0);
      qualifiedReferredUids.add(rew.referredUid);
    } else if (rew.status === 'APPROVED') {
      qualifiedReferredUids.add(rew.referredUid);
    }

    // Remove plain attribution placeholder if replaced by reward entry for same attribution
    if (rew.attributionId && historyMap.has(rew.attributionId)) {
      historyMap.delete(rew.attributionId);
    }

    historyMap.set(rew.rewardId, {
      id: rew.rewardId,
      friendName: rew.referredName || 'Referred User',
      friendMobileMasked: rew.referredMasked || '••••••',
      signupDate: (rew.createdAt || '').split('T')[0] || '—',
      bonusAmount: rew.status === 'REJECTED' || rew.status === 'CANCELLED' ? 0 : Number(rew.rewardAmount || 0),
      status: mappedStatus,
      programType: rew.programId,
      rewardType: rew.programName,
      transactionRef: rew.paymentReference || rew.depositId || rew.rewardId,
      referralEventId: rew.rewardId,
      rewardId: rew.rewardId,
      referredUserUid: rew.referredUid,
      eligible: rew.status !== 'REJECTED' && rew.status !== 'CANCELLED',
      qualifyingEventStatus: rew.qualifyingEventStatus,
      paymentStatus: mappedPayment,
      calculationDetails: rew.calculationDetails,
      rejectionReason: rew.reason,
      paidAt: rew.paidAt
    });
  }

  const history = Array.from(historyMap.values()).sort(
    (a, b) => new Date(b.signupDate || 0).getTime() - new Date(a.signupDate || 0).getTime()
  );

  return {
    successfulReferralsCount: qualifiedReferredUids.size,
    rewardsEarnedAmount: Math.round(paidSum * 100) / 100,
    history
  };
}
