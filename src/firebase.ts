import { initializeApp, getApps } from 'firebase/app';
import { 
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  browserPopupRedirectResolver,
  GoogleAuthProvider, 
  signInWithPopup, 
  signInWithRedirect,
  signOut, 
  onAuthStateChanged,
  setPersistence,
  getRedirectResult,
  User 
} from 'firebase/auth';
import { 
  getFirestore,
  type Firestore,
  doc, 
  getDoc, 
  setDoc, 
  getDocFromServer,
  collection,
  getDocs,
  deleteDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  setLogLevel
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { Question, ActiveContest, LeaderboardEntry, UserProfile, QuizAttemptResult, DepositRequest, WithdrawalRequest, SupportTicket, BannerSlide, ContestEntry, FinancialLedgerRecord, SecurityViolationLog, ReferralProgramConfig, ReferralProgramType, ReferralAdminAuditEntry, ReferralDetails, ReferralRecord, ReferralAttributionRecord, ReferralRewardLedgerRecord } from './types';
import { isDemoSeedUser, isConfirmedFakeDisplayUser } from './data/quizData';
import { prepareContestForFirestore, sanitizeContestSynchronous, compressImage, MAX_DATA_URL_LENGTH } from './utils/imageCompressor';
import { ensureLocalStorageHeadroomForAuth, isStorageQuotaError } from './utils/storageHygiene';
import { contestBackend } from './backend/contestEngine';
import { parseTransactionTimeMs, formatDepositId, formatWithdrawalId, extractSequentialWithdrawalNumber, formatDepositTimestamp } from './utils/depositUtils';
import { normalizeQuestionBilingualFields } from './utils/questionLocalization';
import { DEFAULT_REFERRAL_PROGRAM_CONFIG, normalizeReferralProgramConfig, cacheReferralProgramConfig, getCachedReferralProgramConfig } from './utils/referralProgram';

// Initialize Primary Firebase App (Player Storefront & Public Subscriptions)
export const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);

// CRITICAL: Initialize Firestore with specific database ID from config
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// Isolated Secondary Admin Firebase App so player login/logout NEVER wipes Admin Google Auth
export const adminApp =
  getApps().find((a) => a.name === 'quizkart-admin') || initializeApp(firebaseConfig, 'quizkart-admin');

export const adminDb: Firestore = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

// Silence Firestore internal SDK logs (e.g., maximum backoff retry notices and quota warnings)
try {
  setLogLevel('silent');
} catch {}

// Reclaim only redundant bloated cache mirrors if localStorage is near quota (never clearing user data or IndexedDB)
ensureLocalStorageHeadroomForAuth();

// Designated Admin account authorized for central Firestore Registered Users access
export const AUTHORIZED_ADMIN_EMAIL = 'nmlcompany720@gmail.com';

export function isFirebaseVerifiedAdmin(user?: User | null): boolean {
  if (user !== undefined) {
    if (!user) return false;
    const email = (user.email || '').trim().toLowerCase();
    return email === AUTHORIZED_ADMIN_EMAIL && user.emailVerified === true;
  }
  const active =
    (adminAuth?.currentUser && isFirebaseVerifiedAdmin(adminAuth.currentUser) ? adminAuth.currentUser : null) ||
    (auth?.currentUser && isFirebaseVerifiedAdmin(auth.currentUser) ? auth.currentUser : null);
  return Boolean(active);
}

export type AuthPersistenceMode =
  | 'indexedDBLocalPersistence'
  | 'browserSessionPersistence'
  | 'inMemoryPersistence'
  | 'failed';

export interface AuthPersistenceStatus {
  mode: AuthPersistenceMode;
  isPersistentAcrossRefresh: boolean;
  warning?: string;
  error?: string;
}

// Initialize Firebase Authentication with IndexedDB persistence FIRST (avoids 5MB localStorage quota limit)
export const auth = (() => {
  if (typeof window !== 'undefined') {
    try {
      return initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserSessionPersistence, inMemoryPersistence],
        popupRedirectResolver: browserPopupRedirectResolver
      });
    } catch {
      return getAuth(app);
    }
  }
  return getAuth(app);
})();

export const adminAuth = (() => {
  if (typeof window !== 'undefined') {
    try {
      return initializeAuth(adminApp, {
        persistence: [indexedDBLocalPersistence, browserSessionPersistence, inMemoryPersistence],
        popupRedirectResolver: browserPopupRedirectResolver
      });
    } catch {
      return getAuth(adminApp);
    }
  }
  return getAuth(adminApp);
})();

export function getActiveAdminAuthContext(): {
  user: User | null;
  firestore: Firestore;
  authInstance: typeof auth;
} {
  if (isFirebaseVerifiedAdmin(adminAuth.currentUser)) {
    return { user: adminAuth.currentUser, firestore: adminDb, authInstance: adminAuth };
  }
  if (isFirebaseVerifiedAdmin(auth.currentUser)) {
    return { user: auth.currentUser, firestore: db, authInstance: auth };
  }
  if (adminAuth.currentUser) {
    return { user: adminAuth.currentUser, firestore: adminDb, authInstance: adminAuth };
  }
  return { user: auth.currentUser, firestore: db, authInstance: auth };
}

async function getFirestoreRestHeaders(preferAdmin = false, forceRefresh = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    let tokenUser: User | null = null;
    if (preferAdmin) {
      if (isFirebaseVerifiedAdmin(adminAuth.currentUser)) {
        tokenUser = adminAuth.currentUser;
      } else if (isFirebaseVerifiedAdmin(auth.currentUser)) {
        tokenUser = auth.currentUser;
      }
    } else {
      tokenUser = auth.currentUser || (isFirebaseVerifiedAdmin(adminAuth.currentUser) ? adminAuth.currentUser : null);
    }
    if (tokenUser && typeof tokenUser.getIdToken === 'function') {
      const token = await tokenUser.getIdToken(forceRefresh).catch(() => '');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
  } catch {}
  return headers;
}

function createCodedFirestoreError(
  code: string,
  message: string,
  httpStatus?: number
): Error & { code: string; httpStatus?: number } {
  const err = new Error(message) as Error & { code: string; httpStatus?: number };
  err.code = code;
  if (httpStatus !== undefined) err.httpStatus = httpStatus;
  return err;
}

function classifyRestHttpStatusError(status: number, bodyText = ''): Error & { code: string; httpStatus?: number } {
  const lowerBody = String(bodyText || '').toLowerCase();
  if (status === 429 || lowerBody.includes('resource_exhausted') || lowerBody.includes('quota exceeded')) {
    return createCodedFirestoreError('resource-exhausted', `Firestore quota exceeded (${status}).`, status);
  }
  if (status === 401 || lowerBody.includes('unauthenticated')) {
    return createCodedFirestoreError('unauthenticated', `Authentication session expired (${status}). Please refresh or re-authorize Admin login.`, status);
  }
  if (status === 403 || lowerBody.includes('permission_denied')) {
    return createCodedFirestoreError('permission-denied', `Firestore security rules denied access (${status}).`, status);
  }
  if (status === 404 || lowerBody.includes('not_found')) {
    return createCodedFirestoreError('not-found', `Requested Firestore document was not found (${status}).`, status);
  }
  if (status === 408 || status === 504 || lowerBody.includes('deadline_exceeded')) {
    return createCodedFirestoreError('deadline-exceeded', `Firestore request timed out (${status}).`, status);
  }
  if (status === 502 || status === 503 || lowerBody.includes('unavailable')) {
    return createCodedFirestoreError('server_unavailable', `Firestore service temporarily unavailable (${status}).`, status);
  }
  if (lowerBody.includes('failed_precondition')) {
    return createCodedFirestoreError('failed-precondition', `Firestore precondition failed (${status}): ${bodyText || 'precondition not met'}`, status);
  }
  if (status === 409 || lowerBody.includes('aborted')) {
    return createCodedFirestoreError('aborted', `Firestore transaction conflict (${status}). Please retry.`, status);
  }
  return createCodedFirestoreError('invalid-argument', `Firestore REST request failed (${status})${bodyText ? `: ${bodyText.slice(0, 180)}` : ''}`, status);
}

async function fetchFirestoreRestWithAuthRetry(
  url: string,
  init: RequestInit,
  preferAdmin = true
): Promise<Response> {
  const firstHeaders = await getFirestoreRestHeaders(preferAdmin, false);
  const firstRes = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      ...firstHeaders
    }
  });
  if (firstRes.status === 401) {
    const refreshedHeaders = await getFirestoreRestHeaders(preferAdmin, true);
    if (refreshedHeaders.Authorization && refreshedHeaders.Authorization !== firstHeaders.Authorization) {
      return await fetch(url, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          ...refreshedHeaders
        }
      });
    }
  }
  return firstRes;
}

// Clean Identity-only Google Auth Provider (NO restricted Workspace scopes so standard Admin & User login never triggers unverified Workspace App Verification warnings)
export const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('email');
googleProvider.addScope('profile');

// Google Chat OAuth Scopes for Workspace integration (isolated to explicit Google Chat requests only)
export const GOOGLE_CHAT_SCOPES = [
  'https://www.googleapis.com/auth/chat.spaces',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.spaces.create',
  'https://www.googleapis.com/auth/chat.messages',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
  'https://www.googleapis.com/auth/chat.memberships',
  'https://www.googleapis.com/auth/chat.memberships.readonly',
  'https://www.googleapis.com/auth/chat.messages.reactions',
  'https://www.googleapis.com/auth/chat.messages.reactions.readonly',
  'https://www.googleapis.com/auth/chat.messages.reactions.create',
];

export const googleChatProvider = new GoogleAuthProvider();
GOOGLE_CHAT_SCOPES.forEach((scope) => {
  googleChatProvider.addScope(scope);
});

// In-memory access token cache (NOT stored in localStorage or sessionStorage per security requirements)
let cachedAccessToken: string | null = null;

let authPersistenceStatus: AuthPersistenceStatus = {
  mode: typeof window !== 'undefined' && typeof indexedDB !== 'undefined' ? 'indexedDBLocalPersistence' : 'inMemoryPersistence',
  isPersistentAcrossRefresh: typeof window !== 'undefined' && typeof indexedDB !== 'undefined'
};

export function getAuthPersistenceStatus(): AuthPersistenceStatus {
  return { ...authPersistenceStatus };
}

async function applyBestPersistenceToInstance(authInstance: typeof auth): Promise<AuthPersistenceStatus> {
  if (typeof window === 'undefined') {
    return { mode: 'inMemoryPersistence', isPersistentAcrossRefresh: false };
  }

  let idbError: unknown = null;
  if (typeof window.indexedDB !== 'undefined') {
    try {
      await setPersistence(authInstance, indexedDBLocalPersistence);
      return {
        mode: 'indexedDBLocalPersistence',
        isPersistentAcrossRefresh: true
      };
    } catch (err) {
      idbError = err;
      console.warn('IndexedDB Auth persistence unavailable, falling back to browserSessionPersistence:', err);
    }
  }

  let sessionError: unknown = null;
  try {
    await setPersistence(authInstance, browserSessionPersistence);
    return {
      mode: 'browserSessionPersistence',
      isPersistentAcrossRefresh: true,
      warning: idbError
        ? 'IndexedDB storage was unavailable; Admin session is using tab sessionStorage fallback.'
        : 'IndexedDB not supported in this browser; Admin session is using tab sessionStorage fallback.'
    };
  } catch (err) {
    sessionError = err;
    console.warn('browserSessionPersistence unavailable, falling back to inMemoryPersistence:', err);
  }

  try {
    await setPersistence(authInstance, inMemoryPersistence);
    return {
      mode: 'inMemoryPersistence',
      isPersistentAcrossRefresh: false,
      warning: 'Browser persistent storage (IndexedDB & sessionStorage) is restricted or full; session will stay active in memory until tab reload.'
    };
  } catch (memErr: any) {
    const idbMsg = idbError instanceof Error ? idbError.message : String(idbError || 'unavailable');
    const sessMsg = sessionError instanceof Error ? sessionError.message : String(sessionError || 'unavailable');
    const memMsg = memErr instanceof Error ? memErr.message : String(memErr || 'unavailable');
    const errorMsg = `Firebase Auth persistence failed across IndexedDB (${idbMsg}), SessionStorage (${sessMsg}), and In-Memory (${memMsg}).`;
    console.error(errorMsg);
    return {
      mode: 'failed',
      isPersistentAcrossRefresh: false,
      error: errorMsg
    };
  }
}

async function ensureBestAuthPersistence(): Promise<AuthPersistenceStatus> {
  const [primaryStatus] = await Promise.all([
    applyBestPersistenceToInstance(auth),
    applyBestPersistenceToInstance(adminAuth).catch(() => null)
  ]);
  authPersistenceStatus = primaryStatus;
  return authPersistenceStatus;
}

// Initialize persistence priority chain immediately before redirect recovery or Firestore listeners
const authPersistencePromise: Promise<AuthPersistenceStatus> = ensureBestAuthPersistence();

let redirectRecoveryError: { code: string; message: string } | null = null;
const authRedirectRecoveryPromise: Promise<User | null> =
  typeof window !== 'undefined'
    ? authPersistencePromise
        .then(async (status) => {
          if (status.mode === 'failed') return null;
          const [primaryResult, adminResult] = await Promise.all([
            getRedirectResult(auth).catch((err: any) => {
              redirectRecoveryError = {
                code: String(err?.code || 'auth/redirect-error'),
                message: err?.message || 'Google sign-in redirect did not complete.'
              };
              return null;
            }),
            getRedirectResult(adminAuth).catch((err: any) => {
              if (!redirectRecoveryError) {
                redirectRecoveryError = {
                  code: String(err?.code || 'auth/redirect-error'),
                  message: err?.message || 'Google sign-in redirect did not complete.'
                };
              }
              return null;
            })
          ]);
          const result = adminResult || primaryResult;
          if (result) {
            const credential = GoogleAuthProvider.credentialFromResult(result);
            if (credential?.accessToken) {
              cachedAccessToken = credential.accessToken;
            }
            return result.user;
          }
          return null;
        })
        .catch(() => null)
    : Promise.resolve(null);

export async function waitForFirebaseAuthReady(): Promise<User | null> {
  await authPersistencePromise;
  try {
    await authRedirectRecoveryPromise;
  } catch {}
  try {
    if (typeof (auth as any).authStateReady === 'function') {
      await (auth as any).authStateReady();
    }
    if (typeof (adminAuth as any).authStateReady === 'function') {
      await (adminAuth as any).authStateReady();
    }
  } catch {}
  return auth.currentUser;
}

export function getCachedAccessToken(): string | null {
  return cachedAccessToken;
}

export function setCachedAccessToken(token: string | null): void {
  cachedAccessToken = token;
}

// Error handling conforming to skill specification
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

// Quota and write throttling circuit breaker + centralized Firestore telemetry
const QUOTA_STORAGE_KEY = 'quizkart_firestore_quota_exceeded';
const ADMIN_VERIFIED_SESSION_KEY = 'quizkart_admin_google_verified';
const QUOTA_COOLDOWN_MS = 90 * 1000; // 90-second transient cooldown so daily quota resets/reads never permanently brick auth

export type CanonicalFirestoreErrorType =
  | 'RESOURCE_EXHAUSTED'
  | 'PERMISSION_DENIED'
  | 'UNAUTHENTICATED'
  | 'UNAVAILABLE'
  | 'DEADLINE_EXCEEDED'
  | 'FAILED_PRECONDITION'
  | 'SERVER_UNAVAILABLE'
  | 'NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'UNKNOWN';

export type FirestoreErrorCategory =
  | 'quota_exceeded'
  | 'permission_denied'
  | 'unavailable_network'
  | 'unauthenticated'
  | 'not_found'
  | 'validation_or_conflict'
  | 'server_unavailable'
  | 'deposit_action_failed'
  | 'withdrawal_action_failed'
  | 'unknown';

export interface FirestoreHotSpotMetric {
  reads: number;
  writes: number;
  transactions: number;
  listeners: number;
  cacheHits: number;
}

export interface FirestoreOperationStats {
  reads: number;
  writes: number;
  transactions: number;
  listenerAttachments: number;
  activeListeners: number;
  cacheHits: number;
  hotSpots: Record<string, FirestoreHotSpotMetric>;
  errorsByCategory: Record<FirestoreErrorCategory, number>;
  errorsByCanonicalCode: Record<CanonicalFirestoreErrorType, number>;
  lastError: {
    category: FirestoreErrorCategory;
    canonicalCode: CanonicalFirestoreErrorType;
    code: string;
    message: string;
    context?: string;
    at: string;
  } | null;
}

const createInitialTelemetryStats = (): FirestoreOperationStats => ({
  reads: 0,
  writes: 0,
  transactions: 0,
  listenerAttachments: 0,
  activeListeners: 0,
  cacheHits: 0,
  hotSpots: {},
  errorsByCategory: {
    quota_exceeded: 0,
    permission_denied: 0,
    unavailable_network: 0,
    unauthenticated: 0,
    not_found: 0,
    validation_or_conflict: 0,
    server_unavailable: 0,
    deposit_action_failed: 0,
    withdrawal_action_failed: 0,
    unknown: 0
  },
  errorsByCanonicalCode: {
    RESOURCE_EXHAUSTED: 0,
    PERMISSION_DENIED: 0,
    UNAUTHENTICATED: 0,
    UNAVAILABLE: 0,
    DEADLINE_EXCEEDED: 0,
    FAILED_PRECONDITION: 0,
    SERVER_UNAVAILABLE: 0,
    NOT_FOUND: 0,
    INVALID_ARGUMENT: 0,
    UNKNOWN: 0
  },
  lastError: null
});

let firestoreStats: FirestoreOperationStats = createInitialTelemetryStats();

const isDevTelemetryEnabled = (): boolean => {
  try {
    return Boolean((import.meta as any)?.env?.DEV);
  } catch {
    return false;
  }
};

function sanitizeTelemetryLabel(raw: string): string {
  return String(raw || 'general')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted]')
    .replace(/[^a-zA-Z0-9_:./-]/g, '_')
    .slice(0, 64);
}

function logFirestoreDevDiagnostics(
  event: string,
  details?: Record<string, string | number | boolean>
): void {
  if (!isDevTelemetryEnabled()) return;
  try {
    const safeDetails: Record<string, string | number | boolean> = {};
    if (details) {
      Object.keys(details).forEach((k) => {
        const lowerKey = k.toLowerCase();
        if (lowerKey.includes('email') || lowerKey.includes('token') || lowerKey.includes('uid') || lowerKey.includes('phone') || lowerKey.includes('password')) {
          return;
        }
        const v = details[k];
        safeDetails[k] = typeof v === 'string' ? sanitizeTelemetryLabel(v) : v;
      });
    }
    console.debug(`[FirestoreDiag] ${sanitizeTelemetryLabel(event)}`, safeDetails);
  } catch {}
}

export function getFirestoreOperationStats(): FirestoreOperationStats {
  const hotSpotsCopy: Record<string, FirestoreHotSpotMetric> = {};
  Object.keys(firestoreStats.hotSpots).forEach((k) => {
    hotSpotsCopy[k] = { ...firestoreStats.hotSpots[k] };
  });
  return {
    ...firestoreStats,
    hotSpots: hotSpotsCopy,
    errorsByCategory: { ...firestoreStats.errorsByCategory },
    errorsByCanonicalCode: { ...firestoreStats.errorsByCanonicalCode },
    lastError: firestoreStats.lastError ? { ...firestoreStats.lastError } : null
  };
}

export function resetFirestoreOperationStats(): void {
  firestoreStats = createInitialTelemetryStats();
}

export function recordFirestoreTelemetry(
  event: 'read' | 'write' | 'transaction' | 'listener' | 'cache_hit',
  count = 1,
  hotSpotKey?: string
): void {
  const safeCount = Number.isFinite(count) && count > 0 ? count : 1;
  if (event === 'read') firestoreStats.reads += safeCount;
  else if (event === 'write') firestoreStats.writes += safeCount;
  else if (event === 'transaction') firestoreStats.transactions += safeCount;
  else if (event === 'listener') firestoreStats.listenerAttachments += safeCount;
  else if (event === 'cache_hit') firestoreStats.cacheHits += safeCount;

  if (hotSpotKey) {
    const safeKey = sanitizeTelemetryLabel(hotSpotKey);
    const existing = firestoreStats.hotSpots[safeKey] || {
      reads: 0,
      writes: 0,
      transactions: 0,
      listeners: 0,
      cacheHits: 0
    };
    if (event === 'read') existing.reads += safeCount;
    else if (event === 'write') existing.writes += safeCount;
    else if (event === 'transaction') existing.transactions += safeCount;
    else if (event === 'listener') existing.listeners += safeCount;
    else if (event === 'cache_hit') existing.cacheHits += safeCount;
    firestoreStats.hotSpots[safeKey] = existing;
  }
}

function adjustActiveFirestoreListeners(delta: number, streamName?: string): void {
  firestoreStats.activeListeners = Math.max(0, firestoreStats.activeListeners + delta);
  logFirestoreDevDiagnostics(delta > 0 ? 'listener_attach' : 'listener_detach', {
    stream: streamName || 'unknown',
    activeListeners: firestoreStats.activeListeners,
    totalAttachments: firestoreStats.listenerAttachments
  });
}

// Shared multiplexer registry to prevent duplicate concurrent onSnapshot attachments for the same logical stream
interface SharedListenerChannel<T> {
  subscribers: Map<number, { onData: (data: T) => void; onError?: (err: unknown) => void }>;
  nextSubId: number;
  hasLastData: boolean;
  lastData?: T;
  unsubscribeUpstream: (() => void) | null;
}

const sharedListenerChannels = new Map<string, SharedListenerChannel<any>>();

function subscribeMultiplexedStream<T>(
  streamKey: string,
  streamLabel: string,
  attachUpstream: (
    emitData: (data: T) => void,
    emitError: (err: unknown) => void
  ) => () => void,
  onData: (data: T) => void,
  onError?: (err: unknown) => void
): () => void {
  let channel = sharedListenerChannels.get(streamKey) as SharedListenerChannel<T> | undefined;
  if (!channel) {
    channel = {
      subscribers: new Map(),
      nextSubId: 1,
      hasLastData: false,
      unsubscribeUpstream: null
    };
    sharedListenerChannels.set(streamKey, channel);
  }

  const subId = channel.nextSubId++;
  channel.subscribers.set(subId, { onData, onError });

  if (channel.hasLastData) {
    recordFirestoreTelemetry('cache_hit', 1, `${streamLabel}:replay`);
    try {
      onData(channel.lastData as T);
    } catch {}
  }

  if (!channel.unsubscribeUpstream) {
    recordFirestoreTelemetry('listener', 1, streamLabel);
    adjustActiveFirestoreListeners(1, streamLabel);
    const currentChannel = channel;
    currentChannel.unsubscribeUpstream = attachUpstream(
      (data: T) => {
        currentChannel.lastData = data;
        currentChannel.hasLastData = true;
        currentChannel.subscribers.forEach((sub) => {
          try {
            sub.onData(data);
          } catch {}
        });
      },
      (err: unknown) => {
        currentChannel.subscribers.forEach((sub) => {
          try {
            sub.onError?.(err);
          } catch {}
        });
      }
    );
  } else {
    recordFirestoreTelemetry('cache_hit', 1, `${streamLabel}:multiplexed`);
  }

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    const ch = sharedListenerChannels.get(streamKey);
    if (!ch) return;
    ch.subscribers.delete(subId);
    if (ch.subscribers.size === 0) {
      if (ch.unsubscribeUpstream) {
        try {
          ch.unsubscribeUpstream();
        } catch {}
        ch.unsubscribeUpstream = null;
        adjustActiveFirestoreListeners(-1, streamLabel);
      }
      sharedListenerChannels.delete(streamKey);
    }
  };
}

function isFirestoreQuotaText(lowerMsg: string, lowerCode: string): boolean {
  if (
    lowerCode === 'auth/web-storage-unsupported' ||
    lowerMsg.includes('exceeded the quota') ||
    lowerMsg.includes('quotaexceedederror') ||
    lowerMsg.includes('domexception') ||
    lowerMsg.includes('localstorage') ||
    lowerMsg.includes('indexeddb')
  ) {
    return false;
  }
  return Boolean(
    lowerCode === 'resource-exhausted' ||
    lowerCode === 'auth/quota-exceeded' ||
    lowerMsg.includes('resource-exhausted') ||
    lowerMsg.includes('resource_exhausted') ||
    lowerMsg.includes('quota limit exceeded') ||
    lowerMsg.includes('firestore quota exceeded') ||
    lowerMsg.includes('quota_exceeded') ||
    lowerMsg.includes('free daily write units per project') ||
    lowerMsg.includes('free daily read units per project') ||
    lowerMsg.includes('free tier database') ||
    /\b429\b/.test(lowerMsg)
  );
}

export function classifyFirestoreError(
  error: unknown,
  overrideCategory?: FirestoreErrorCategory
): {
  category: FirestoreErrorCategory;
  canonicalCode: CanonicalFirestoreErrorType;
  code: string;
  message: string;
} {
  const code = String((error as any)?.code || '').trim();
  const httpStatus = Number((error as any)?.httpStatus || 0);
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error || '');
  const lowerCode = code.toLowerCase();
  const lowerMsg = message.toLowerCase();

  let category: FirestoreErrorCategory = 'unknown';
  let canonicalCode: CanonicalFirestoreErrorType = 'UNKNOWN';

  if (httpStatus === 429 || isFirestoreQuotaText(lowerMsg, lowerCode)) {
    category = 'quota_exceeded';
    canonicalCode = 'RESOURCE_EXHAUSTED';
  } else if (
    httpStatus === 401 ||
    lowerCode === 'unauthenticated' ||
    lowerCode === 'auth/user-token-expired' ||
    lowerCode === 'auth/requires-recent-login' ||
    lowerCode === 'auth/id-token-expired' ||
    lowerCode === 'auth/invalid-user-token' ||
    lowerMsg.includes('unauthenticated') ||
    lowerMsg.includes('id token') ||
    lowerMsg.includes('token expired') ||
    lowerMsg.includes('status 401') ||
    lowerMsg.includes('failed (401)') ||
    /\(401\)/.test(lowerMsg)
  ) {
    category = 'unauthenticated';
    canonicalCode = 'UNAUTHENTICATED';
  } else if (
    httpStatus === 403 ||
    lowerCode === 'permission-denied' ||
    lowerMsg.includes('permission-denied') ||
    lowerMsg.includes('permission_denied') ||
    lowerMsg.includes('insufficient permissions') ||
    /\(403\)/.test(lowerMsg)
  ) {
    category = 'permission_denied';
    canonicalCode = 'PERMISSION_DENIED';
  } else if (
    lowerCode === 'failed-precondition' ||
    lowerMsg.includes('failed-precondition') ||
    lowerMsg.includes('failed_precondition') ||
    lowerMsg.includes('requires an index')
  ) {
    category = 'validation_or_conflict';
    canonicalCode = 'FAILED_PRECONDITION';
  } else if (
    httpStatus === 408 ||
    httpStatus === 504 ||
    lowerCode === 'deadline-exceeded' ||
    lowerMsg.includes('deadline-exceeded') ||
    lowerMsg.includes('deadline_exceeded') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('timeout')
  ) {
    category = 'unavailable_network';
    canonicalCode = 'DEADLINE_EXCEEDED';
  } else if (
    httpStatus === 502 ||
    httpStatus === 503 ||
    lowerCode === 'server_unavailable' ||
    lowerCode === 'bad-gateway' ||
    lowerMsg.includes('server_unavailable') ||
    lowerMsg.includes('service unavailable') ||
    lowerMsg.includes('bad gateway') ||
    lowerMsg.includes('gemini_api_key') ||
    lowerMsg.includes('translation service') ||
    /\b(502|503)\b/.test(lowerMsg)
  ) {
    category = 'server_unavailable';
    canonicalCode = 'SERVER_UNAVAILABLE';
  } else if (httpStatus === 404 || lowerCode === 'not-found' || lowerMsg.includes('not found')) {
    category = 'not_found';
    canonicalCode = 'NOT_FOUND';
  } else if (
    lowerCode === 'aborted' ||
    lowerCode === 'already-exists' ||
    lowerCode === 'invalid-argument'
  ) {
    category = 'validation_or_conflict';
    canonicalCode = 'INVALID_ARGUMENT';
  } else if (
    lowerCode === 'unavailable' ||
    lowerCode === 'auth/network-request-failed' ||
    lowerMsg.includes('unavailable') ||
    lowerMsg.includes('failed to fetch') ||
    lowerMsg.includes('client is offline') ||
    lowerMsg.includes('network')
  ) {
    category = 'unavailable_network';
    canonicalCode = 'UNAVAILABLE';
  }

  if (overrideCategory && category === 'unknown') {
    category = overrideCategory;
  } else if (overrideCategory && (overrideCategory === 'deposit_action_failed' || overrideCategory === 'withdrawal_action_failed')) {
    firestoreStats.errorsByCategory[overrideCategory] += 1;
  }

  return { category, canonicalCode, code: code || canonicalCode, message };
}

export function getFriendlyFirestoreErrorMessage(
  error: unknown,
  actionLabel = 'complete request'
): string {
  const info = classifyFirestoreError(error);
  switch (info.canonicalCode) {
    case 'RESOURCE_EXHAUSTED':
      return 'Firestore quota exceeded. Please try again later.';
    case 'PERMISSION_DENIED':
      return `Permission denied while attempting to ${actionLabel}. Verify you are signed in with the authorized Admin Google account (${AUTHORIZED_ADMIN_EMAIL}).`;
    case 'UNAUTHENTICATED':
      return `Admin authentication session expired while attempting to ${actionLabel}. Please re-verify Admin Google Sign-In and retry.`;
    case 'FAILED_PRECONDITION':
      return `Database precondition conflict while attempting to ${actionLabel}. Refresh records and try again.`;
    case 'DEADLINE_EXCEEDED':
      return `Request timed out while attempting to ${actionLabel}. Please check your network and retry.`;
    case 'SERVER_UNAVAILABLE':
      return `Backend/Firestore service is temporarily unavailable while attempting to ${actionLabel}. Please retry shortly.`;
    case 'UNAVAILABLE':
      return `Network connection or Firestore service unavailable while attempting to ${actionLabel}. Please check connectivity and retry.`;
    case 'NOT_FOUND':
      return info.message || `Record not found while attempting to ${actionLabel}.`;
    default:
      return info.message || `Failed to ${actionLabel}. Please try again.`;
  }
}

export function isRetryableTransientFirestoreError(error: unknown): boolean {
  const { canonicalCode } = classifyFirestoreError(error);
  return canonicalCode === 'UNAVAILABLE' || canonicalCode === 'DEADLINE_EXCEEDED';
}

async function runWithTransientFirestoreBackoff<T>(
  operation: () => Promise<T>,
  options?: { maxRetries?: number; baseDelayMs?: number }
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 350;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      // CRITICAL: Never retry RESOURCE_EXHAUSTED, PERMISSION_DENIED, UNAUTHENTICATED, or FAILED_PRECONDITION
      if (attempt >= maxRetries || !isRetryableTransientFirestoreError(err)) {
        throw err;
      }
      const jitterMs = Math.floor(Math.random() * 140);
      const delayMs = Math.min(3000, baseDelayMs * Math.pow(2, attempt) + jitterMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function recordFirestoreErrorTelemetry(
  error: unknown,
  context?: string,
  overrideCategory?: FirestoreErrorCategory
): {
  category: FirestoreErrorCategory;
  canonicalCode: CanonicalFirestoreErrorType;
  code: string;
  message: string;
} {
  const info = classifyFirestoreError(error, overrideCategory);
  firestoreStats.errorsByCategory[info.category] = (firestoreStats.errorsByCategory[info.category] || 0) + 1;
  firestoreStats.errorsByCanonicalCode[info.canonicalCode] = (firestoreStats.errorsByCanonicalCode[info.canonicalCode] || 0) + 1;
  firestoreStats.lastError = {
    category: info.category,
    canonicalCode: info.canonicalCode,
    code: info.code,
    message: sanitizeTelemetryLabel(info.message),
    context: context ? sanitizeTelemetryLabel(context) : undefined,
    at: new Date().toISOString()
  };
  logFirestoreDevDiagnostics('firestore_error', {
    canonicalCode: info.canonicalCode,
    category: info.category,
    context: context || 'unknown'
  });
  return info;
}

export function isQuotaOrTransientError(error: unknown): boolean {
  const { category, canonicalCode } = classifyFirestoreError(error);
  return (
    canonicalCode === 'RESOURCE_EXHAUSTED' ||
    canonicalCode === 'UNAVAILABLE' ||
    canonicalCode === 'DEADLINE_EXCEEDED' ||
    canonicalCode === 'SERVER_UNAVAILABLE' ||
    category === 'quota_exceeded' ||
    category === 'unavailable_network'
  );
}

let firestoreQuotaExceeded = false;
let quotaExceededTimestamp = 0;

try {
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem(QUOTA_STORAGE_KEY);
    if (stored) {
      const ts = parseInt(stored, 10);
      if (!isNaN(ts) && Date.now() - ts < QUOTA_COOLDOWN_MS) {
        firestoreQuotaExceeded = true;
        quotaExceededTimestamp = ts;
      } else {
        localStorage.removeItem(QUOTA_STORAGE_KEY);
      }
    }
  }
} catch {}

export function clearFirestoreQuotaExceeded(): void {
  firestoreQuotaExceeded = false;
  quotaExceededTimestamp = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
    }
  } catch {}
}

// Client console safeguard strictly for verified Firestore SDK resource-exhausted logs (never localStorage/IndexedDB storage errors)
if (typeof window !== 'undefined') {
  const originalConsoleError = console.error;
  console.error = function (...args: any[]) {
    const fullText = args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
    const lowerText = fullText.toLowerCase();
    if (isFirestoreQuotaText(lowerText, '')) {
      handlePossibleQuotaError({ code: 'resource-exhausted', message: fullText });
      return;
    }
    originalConsoleError.apply(console, args);
  };

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason?.message || String(reason || '');
    const code = String(reason?.code || '').toLowerCase();
    if (isFirestoreQuotaText(msg.toLowerCase(), code)) {
      handlePossibleQuotaError(reason);
      event.preventDefault();
    }
  });
}

export function isFirestoreQuotaExceeded(): boolean {
  if (firestoreQuotaExceeded) {
    if (Date.now() - quotaExceededTimestamp > QUOTA_COOLDOWN_MS) {
      clearFirestoreQuotaExceeded();
    }
  }
  return firestoreQuotaExceeded;
}

export function handlePossibleQuotaError(error: unknown): boolean {
  if (isStorageQuotaError(error)) {
    return false;
  }
  const errMsg =
    error instanceof Error
      ? error.message
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error || '');
  const lowerMsg = errMsg.toLowerCase();
  const code = String((error as any)?.code || '').toLowerCase();
  if (Number((error as any)?.httpStatus || 0) === 429 || isFirestoreQuotaText(lowerMsg, code)) {
    firestoreQuotaExceeded = true;
    quotaExceededTimestamp = Date.now();
    firestoreStats.errorsByCategory.quota_exceeded += 1;
    firestoreStats.errorsByCanonicalCode.RESOURCE_EXHAUSTED += 1;
    firestoreStats.lastError = {
      category: 'quota_exceeded',
      canonicalCode: 'RESOURCE_EXHAUSTED',
      code: code || 'resource-exhausted',
      message: 'Firestore quota exceeded.',
      at: new Date().toISOString()
    };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(QUOTA_STORAGE_KEY, String(quotaExceededTimestamp));
      }
    } catch {}
    return true;
  }
  return false;
}

export function formatAuthOrRegistrationError(
  error: unknown,
  context: 'login' | 'register' | 'lookup' | 'admin_google' = 'register'
): string {
  const code = String((error as any)?.code || '');
  const rawMsg = error instanceof Error ? error.message : String(error || '');
  const lower = rawMsg.toLowerCase();

  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') {
    return 'Incorrect password. Please enter the correct password for this account.';
  }
  if (code === 'auth/user-not-found') {
    return 'No account found with this email address. Please register to create a new account.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Please sign in instead.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many authentication attempts. Please wait a moment and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'current domain';
    return `Domain "${host}" is not authorized in Firebase Authentication Authorized Domains.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Authentication provider is not enabled in Firebase Authentication.';
  }
  if (
    code === 'auth/network-request-failed' ||
    code === 'unavailable' ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('client is offline')
  ) {
    return 'Unable to connect to the authentication server. Please check your internet connection and try again.';
  }
  if (
    code === 'resource-exhausted' ||
    code === 'auth/quota-exceeded' ||
    lower.includes('quota limit reached') ||
    lower.includes('quota exceeded') ||
    lower.includes('resource-exhausted')
  ) {
    if (context === 'lookup') {
      return 'Account verification server quota limit reached. Please try again later.';
    }
    if (context === 'login') {
      return 'Server quota limit reached during background sync.';
    }
    return 'Registration server quota limit reached. Please try again later.';
  }
  if (code === 'permission-denied' || lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return 'Server security rules denied this request. Please try again or contact support.';
  }
  return rawMsg || (context === 'login' ? 'Login failed. Please try again.' : 'Failed to complete registration. Please try again.');
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): void {
  if (handlePossibleQuotaError(error)) {
    return;
  }

  recordFirestoreErrorTelemetry(error, `${operationType}:${path || ''}`);
  const errMsg =
    error instanceof Error
      ? error.message
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error || '');
  if (errMsg.includes('insufficient permissions') || errMsg.includes('permission-denied') || (error as any)?.code === 'permission-denied') {
    const errInfo: FirestoreErrorInfo = {
      error: errMsg,
      authInfo: {
        userId: auth.currentUser?.uid || null,
        email: auth.currentUser?.email || null,
        emailVerified: auth.currentUser?.emailVerified || null,
        isAnonymous: auth.currentUser?.isAnonymous || null,
        tenantId: auth.currentUser?.tenantId || null,
        providerInfo: auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email || null,
        })) || []
      },
      operationType,
      path
    };
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    throw new Error(JSON.stringify(errInfo));
  }

  console.warn(`Firestore operation '${operationType}' notice on '${path}':`, errMsg);
}

// Manual diagnostic connection probe (never auto-executed on module boot to conserve Firestore read quota)
export async function testConnection() {
  try {
    if (isFirestoreQuotaExceeded()) return;
    recordFirestoreTelemetry('read', 1);
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    recordFirestoreErrorTelemetry(error, 'testConnection');
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firebase connection notice: client is currently offline or warming up.');
    }
  }
}

// Authentication helpers
let activeSignInPromise: Promise<{ user: User | null; accessToken: string | null; errorCode?: string; errorMessage?: string }> | null = null;

export interface AdminAuthVerificationResult {
  status: 'authorized' | 'unauthenticated' | 'unauthorized_account' | 'unverified_email' | 'permission_denied' | 'cancelled' | 'redirecting' | 'error';
  user: User | null;
  users?: UserProfile[];
  errorCode?: string;
  errorMessage?: string;
}

function isTopLevelMobileBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    const isTopLevel = window.self === window.top;
    const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');
    return isTopLevel && isMobileUa;
  } catch {
    return false;
  }
}

function formatGoogleAuthErrorMessage(errorCode: string, rawMessage: string): string {
  if (errorCode === 'auth/popup-blocked') {
    return 'Browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
  }
  if (errorCode === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'current domain';
    return `Domain "${host}" is not authorized in Firebase Authentication Authorized Domains.`;
  }
  if (errorCode === 'auth/operation-not-allowed') {
    return 'Google Sign-In provider is not enabled in Firebase Authentication.';
  }
  if (errorCode === 'auth/network-request-failed') {
    return 'Unable to connect to Google Sign-In. Please check your connection and try again.';
  }
  if (errorCode === 'auth/web-storage-unsupported' || rawMessage.toLowerCase().includes('exceeded the quota') || rawMessage.toLowerCase().includes('quotaexceeded')) {
    return `Browser storage quota prevented saving the Auth session (${rawMessage}). IndexedDB or memory fallback is required.`;
  }
  return rawMessage || 'Google Authentication failed.';
}

export async function signInWithGoogle(options?: { selectAccount?: boolean }): Promise<{
  user: User | null;
  accessToken: string | null;
  errorCode?: string;
  errorMessage?: string;
}> {
  if (activeSignInPromise) {
    return await activeSignInPromise;
  }

  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  if (options?.selectAccount) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }

  activeSignInPromise = (async () => {
    try {
      const persistenceStatus = await authPersistencePromise;
      if (persistenceStatus.mode === 'failed') {
        return {
          user: null,
          accessToken: null,
          errorCode: 'auth/persistence-failed',
          errorMessage: persistenceStatus.error || 'Firebase Auth storage persistence initialization failed.'
        };
      }

      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const token = credential?.accessToken || null;
      if (token) {
        cachedAccessToken = token;
      }
      redirectRecoveryError = null;
      return { user: result.user, accessToken: token };
    } catch (error: any) {
      const rawMsg = error?.message || String(error || '');
      const errorCode = String(error?.code || (isStorageQuotaError(error) ? 'auth/storage-quota-exceeded' : 'auth/unknown'));

      // Fallback cleanly to signInWithRedirect on top-level mobile browsers if popup is blocked or unsupported
      if (
        (errorCode === 'auth/popup-blocked' || errorCode === 'auth/operation-not-supported-in-this-environment') &&
        isTopLevelMobileBrowser()
      ) {
        try {
          await signInWithRedirect(auth, provider);
          return {
            user: null,
            accessToken: null,
            errorCode: 'auth/redirect-initiated',
            errorMessage: 'Redirecting to Google Sign-In...'
          };
        } catch (redirectErr: any) {
          const redCode = String(redirectErr?.code || errorCode);
          const redMsg = formatGoogleAuthErrorMessage(redCode, redirectErr?.message || rawMsg);
          return {
            user: null,
            accessToken: null,
            errorCode: redCode,
            errorMessage: redMsg
          };
        }
      }

      if (
        errorCode === 'auth/cancelled-popup-request' ||
        errorCode === 'auth/popup-closed-by-user'
      ) {
        return {
          user: null,
          accessToken: null,
          errorCode,
          errorMessage: 'Google Sign-In window was closed before completing login.'
        };
      }

      if (isStorageQuotaError(error) || errorCode === 'auth/web-storage-unsupported') {
        ensureLocalStorageHeadroomForAuth();
        try {
          await setPersistence(auth, indexedDBLocalPersistence);
          authPersistenceStatus = { mode: 'indexedDBLocalPersistence', isPersistentAcrossRefresh: true };
        } catch {
          try {
            await setPersistence(auth, inMemoryPersistence);
            authPersistenceStatus = {
              mode: 'inMemoryPersistence',
              isPersistentAcrossRefresh: false,
              warning: 'Using in-memory Auth persistence after browser storage quota error.'
            };
          } catch (fallbackErr: any) {
            const failMsg = `Auth storage quota exceeded (${rawMsg}) and fallback persistence failed (${fallbackErr?.message || fallbackErr}).`;
            authPersistenceStatus = { mode: 'failed', isPersistentAcrossRefresh: false, error: failMsg };
            return {
              user: null,
              accessToken: null,
              errorCode: 'auth/persistence-failed',
              errorMessage: failMsg
            };
          }
        }
      }

      const errorMessage = formatGoogleAuthErrorMessage(errorCode, rawMsg);
      if (errorCode === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'unknown';
        console.warn(
          `Firebase Auth authorized domain error for "${host}". Project: ${firebaseConfig.projectId}, AuthDomain: ${firebaseConfig.authDomain}. Add "${host}" under Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else {
        console.warn('Google Sign In notice:', errorCode, errorMessage);
      }
      return {
        user: null,
        accessToken: null,
        errorCode,
        errorMessage
      };
    } finally {
      activeSignInPromise = null;
    }
  })();

  return await activeSignInPromise;
}

export async function signInForGoogleChat(): Promise<{ user: User | null; accessToken: string | null }> {
  try {
    await authPersistencePromise;
    const result = await signInWithPopup(auth, googleChatProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    const errorCode = error?.code || '';
    if (
      errorCode !== 'auth/cancelled-popup-request' &&
      errorCode !== 'auth/popup-closed-by-user'
    ) {
      console.warn('Google Chat Sign In notice:', error?.message || error);
    }
    return { user: null, accessToken: null };
  }
}

const verifiedAdminDocUids = new Set<string>();
let serverAdminSessionSyncedUid: string | null = null;

export async function syncServerAdminSession(user: User | null): Promise<boolean> {
  if (typeof fetch === 'undefined' || !user) return false;
  const cleanEmail = (user.email || '').trim().toLowerCase();
  if (cleanEmail !== AUTHORIZED_ADMIN_EMAIL || user.emailVerified !== true) return false;
  if (serverAdminSessionSyncedUid === user.uid) return true;
  try {
    const idToken = await user.getIdToken();
    const res = await fetch('/api/admin/verify-session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      credentials: 'include',
      body: JSON.stringify({})
    });
    if (res.ok) {
      serverAdminSessionSyncedUid = user.uid;
      return true;
    }
  } catch {}
  return false;
}

export async function signOutAdminGoogle(): Promise<void> {
  serverAdminSessionSyncedUid = null;
  verifiedAdminDocUids.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ADMIN_VERIFIED_SESSION_KEY);
    }
  } catch {}
  try {
    await signOut(adminAuth);
  } catch {}
  if (isFirebaseVerifiedAdmin(auth.currentUser)) {
    try {
      await signOut(auth);
    } catch {}
  }
  if (typeof fetch !== 'undefined') {
    fetch('/api/admin/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
  }
}

export async function verifyAdminSessionAndLoadUsers(options?: { skipUsersFetch?: boolean; forceRefresh?: boolean }): Promise<AdminAuthVerificationResult> {
  const persistenceStatus = await authPersistencePromise;
  if (persistenceStatus.mode === 'failed') {
    return {
      status: 'error',
      user: null,
      errorCode: 'auth/persistence-failed',
      errorMessage: persistenceStatus.error || 'Failed to initialize Firebase Auth storage persistence.'
    };
  }

  await waitForFirebaseAuthReady();
  const { user, firestore: targetDb } = getActiveAdminAuthContext();

  if (!user) {
    if (redirectRecoveryError) {
      const err = redirectRecoveryError;
      redirectRecoveryError = null;
      return {
        status: 'error',
        user: null,
        errorCode: err.code,
        errorMessage: err.message
      };
    }
    return {
      status: 'unauthenticated',
      user: null
    };
  }

  const cleanEmail = (user.email || '').trim().toLowerCase();
  if (cleanEmail !== AUTHORIZED_ADMIN_EMAIL) {
    return {
      status: 'unauthorized_account',
      user,
      errorCode: 'auth/unauthorized-admin-email',
      errorMessage: `Signed in as ${user.email || user.uid}. Only the designated Admin account (${AUTHORIZED_ADMIN_EMAIL}) is authorized to sync the central Registered Users list.`
    };
  }

  if (user.emailVerified !== true) {
    return {
      status: 'unverified_email',
      user,
      errorCode: 'auth/email-not-verified',
      errorMessage: `Email ${user.email} is not verified in Firebase Authentication. Verify the Google account email to proceed.`
    };
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ADMIN_VERIFIED_SESSION_KEY, cleanEmail);
    }
  } catch {}

  // Sync HttpOnly cookie session with server backend cleanly without touching localStorage
  syncServerAdminSession(user).catch(() => {});

  // Ensure UID is recorded in /admins/{uid} once per session for durable rule enforcement alongside verified email
  if (!isFirestoreQuotaExceeded() && user.uid && !verifiedAdminDocUids.has(user.uid)) {
    verifiedAdminDocUids.add(user.uid);
    const adminDocRef = targetDb === db ? doc(db, 'admins', user.uid) : doc(targetDb, 'admins', user.uid);
    setDoc(
      adminDocRef,
      {
        uid: user.uid,
        email: AUTHORIZED_ADMIN_EMAIL,
        emailVerified: true,
        role: 'admin',
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    ).catch(() => {});
  }

  if (options?.skipUsersFetch) {
    return {
      status: 'authorized',
      user,
      ...(usersReadCache ? { users: usersReadCache.data } : {})
    };
  }

  const res = await fetchAllUsersWithStatusFromFirestore({ forceRefresh: options?.forceRefresh });
  if (res.errorCode === 'permission-denied') {
    return {
      status: 'permission_denied',
      user,
      errorCode: res.errorCode,
      errorMessage:
        'Authenticated as nmlcompany720@gmail.com, but Firestore denied read access to the users collection. Verify that the deployed Firestore rules allow verified Admin access.'
    };
  }
  if (
    res.errorCode &&
    isQuotaOrTransientError({ code: res.errorCode, message: res.errorMessage })
  ) {
    // Admin IS authenticated & verified; NEVER drop Admin authorization on transient quota/network errors
    return {
      status: 'authorized',
      user,
      ...(usersReadCache ? { users: usersReadCache.data } : {}),
      errorCode: res.errorCode,
      errorMessage: 'Live cloud user sync is temporarily paused due to database capacity limits. Showing saved user records.'
    };
  }
  if (res.errorCode) {
    return {
      status: 'authorized',
      user,
      ...(usersReadCache ? { users: usersReadCache.data } : {}),
      errorCode: res.errorCode,
      errorMessage: res.errorMessage || 'Temporary cloud sync error. Authorized Admin session remains active.'
    };
  }

  return {
    status: 'authorized',
    user,
    users: res.users
  };
}

let activeAdminSignInPromise: Promise<{ user: User | null; errorCode?: string; errorMessage?: string }> | null = null;

export async function signInAdminWithGoogle(options?: { skipUsersFetch?: boolean; forceRefresh?: boolean }): Promise<AdminAuthVerificationResult> {
  await waitForFirebaseAuthReady();
  // 1. Reuse existing persistent verified Admin session if present on either isolated adminAuth or primary auth
  const existingAdminUser = isFirebaseVerifiedAdmin(adminAuth.currentUser)
    ? adminAuth.currentUser
    : (isFirebaseVerifiedAdmin(auth.currentUser) ? auth.currentUser : null);
  if (existingAdminUser) {
    // Refresh Firebase ID token in-place without destroying the persistent session or forcing re-login
    await existingAdminUser.getIdToken().catch(() => '');
    const existingCheck = await verifyAdminSessionAndLoadUsers({
      skipUsersFetch: options?.skipUsersFetch,
      forceRefresh: options?.forceRefresh
    });
    if (existingCheck.status === 'authorized') {
      return existingCheck;
    }
  }

  // 2. Launch Google Identity popup on isolated adminAuth so user login/logout never overwrites Admin session
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });

  if (!activeAdminSignInPromise) {
    activeAdminSignInPromise = (async () => {
      try {
        const persistenceStatus = await authPersistencePromise;
        if (persistenceStatus.mode === 'failed') {
          return {
            user: null,
            errorCode: 'auth/persistence-failed',
            errorMessage: persistenceStatus.error || 'Firebase Auth storage persistence initialization failed.'
          };
        }
        const result = await signInWithPopup(adminAuth, provider);
        redirectRecoveryError = null;
        return { user: result.user };
      } catch (error: any) {
        const rawMsg = error?.message || String(error || '');
        const errorCode = String(error?.code || (isStorageQuotaError(error) ? 'auth/storage-quota-exceeded' : 'auth/unknown'));

        if (
          (errorCode === 'auth/popup-blocked' || errorCode === 'auth/operation-not-supported-in-this-environment') &&
          isTopLevelMobileBrowser()
        ) {
          try {
            await signInWithRedirect(adminAuth, provider);
            return {
              user: null,
              errorCode: 'auth/redirect-initiated',
              errorMessage: 'Redirecting to Google Sign-In...'
            };
          } catch (redirectErr: any) {
            const redCode = String(redirectErr?.code || errorCode);
            return {
              user: null,
              errorCode: redCode,
              errorMessage: formatGoogleAuthErrorMessage(redCode, redirectErr?.message || rawMsg)
            };
          }
        }

        if (errorCode === 'auth/cancelled-popup-request' || errorCode === 'auth/popup-closed-by-user') {
          return {
            user: null,
            errorCode,
            errorMessage: 'Google sign-in was cancelled. Click Authorize when ready.'
          };
        }

        return {
          user: null,
          errorCode,
          errorMessage: formatGoogleAuthErrorMessage(errorCode, rawMsg)
        };
      } finally {
        activeAdminSignInPromise = null;
      }
    })();
  }

  const signInRes = await activeAdminSignInPromise;
  if (!signInRes.user) {
    const code = signInRes.errorCode || 'auth/unknown';
    if (code === 'auth/redirect-initiated') {
      return {
        status: 'redirecting',
        user: null,
        errorCode: code,
        errorMessage: signInRes.errorMessage || 'Redirecting to Google Sign-In...'
      };
    }
    if (code === 'auth/cancelled-popup-request' || code === 'auth/popup-closed-by-user') {
      return {
        status: 'cancelled',
        user: adminAuth.currentUser || auth.currentUser,
        errorCode: code,
        errorMessage: 'Google sign-in was cancelled. Click Authorize when ready.'
      };
    }
    return {
      status: 'error',
      user: adminAuth.currentUser || auth.currentUser,
      errorCode: code,
      errorMessage: signInRes.errorMessage || 'Google Admin authorization failed.'
    };
  }

  // 3. Verify UID, email, emailVerified, server cookie, and live Firestore permission
  return await verifyAdminSessionAndLoadUsers({
    skipUsersFetch: options?.skipUsersFetch,
    forceRefresh: options?.forceRefresh
  });
}

export async function logOutUser(): Promise<void> {
  // Sign out ONLY the player storefront auth instance; keep isolated adminAuth persistent
  await signOut(auth);
  cachedAccessToken = null;
}

export function subscribeToAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedAccessToken = null;
    }
    callback(user);
  });
}

// Helper to extract numeric userNumber (1001, 1002, ...)
export function extractNumericUserNumber(u?: Partial<UserProfile> | null): number {
  if (!u) return 999999;
  if (typeof u.userNumber === 'number' && u.userNumber >= 1000) {
    return u.userNumber;
  }
  const idStr = (u.customUserId || u.id || '').trim();
  const match = idStr.match(/(\d+)/);
  if (match) {
    const val = parseInt(match[1], 10);
    if (!isNaN(val) && val >= 1000) return val;
  }
  return 999999;
}

function parseValidSequentialUserId(rawId?: string | null, rawNumber?: number): { customUserId: string; userNumber: number } | null {
  if (rawId && /^(?:QK-)?USR-\d+$/i.test(String(rawId).trim())) {
    const clean = String(rawId).trim().toUpperCase();
    const idStr = clean.startsWith('QK-') ? clean : `QK-${clean}`;
    const numMatch = idStr.match(/(\d+)/);
    const num = typeof rawNumber === 'number' && rawNumber >= 1000 && rawNumber < 999999
      ? rawNumber
      : (numMatch ? parseInt(numMatch[1], 10) : 1001);
    return { customUserId: idStr, userNumber: num };
  }
  if (typeof rawNumber === 'number' && rawNumber >= 1000 && rawNumber < 999999) {
    return { customUserId: `QK-USR-${rawNumber}`, userNumber: rawNumber };
  }
  return null;
}

/**
 * Ensures settings/user_counter.lastUserNumber is at least minUserNumber so future
 * registrations never collide with any existing user ID.
 */
export async function syncUserCounterMinimum(minUserNumber: number): Promise<void> {
  if (!Number.isFinite(minUserNumber) || minUserNumber < 1000 || minUserNumber >= 999999 || isFirestoreQuotaExceeded()) {
    return;
  }
  try {
    const counterRef = doc(db, 'settings', 'user_counter');
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(counterRef);
      const existing = snap.exists() ? (Number(snap.data()?.lastUserNumber ?? snap.data()?.count) || 1000) : 1000;
      if (existing < minUserNumber) {
        tx.set(counterRef, {
          lastUserNumber: minUserNumber,
          updatedAt: new Date().toISOString()
        }, { merge: true });
      }
    });
  } catch (err) {
    handlePossibleQuotaError(err);
  }
}

/**
 * Assigns a permanent, unique sequential customUserId (QK-USR-1001, 1002, 1003...)
 * using Firestore runTransaction on 'settings/user_counter'.
 * Once assigned, the ID never changes, swaps, or regenerates.
 */
export async function assignSequentialUserIdViaTransaction(
  targetUid: string,
  targetEmail: string,
  existingAssignedId?: string
): Promise<{ customUserId: string; userNumber: number }> {
  // 1. Strict Immutability Guard: If existingAssignedId is already a valid sequential ID, lock and return it immediately
  const preExisting = parseValidSequentialUserId(existingAssignedId);
  if (preExisting) {
    return preExisting;
  }

  const cleanEmail = (targetEmail || '').trim().toLowerCase();
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : null;
  const cleanTargetUid = (targetUid || '').trim();

  // 2. Prevent ID Hijacking & Reassignment: Check if user already has an assigned ID in Firestore
  try {
    if (cleanTargetUid) {
      const snap = await getDoc(doc(db, 'users', cleanTargetUid));
      if (snap.exists()) {
        const d = snap.data();
        if (!d?.isDeleted && d?.status !== 'deleted') {
          const parsed = parseValidSequentialUserId(d?.customUserId || d?.id, d?.userNumber);
          if (parsed) return parsed;
        }
      }
    }
    if (safeEmailDocId && safeEmailDocId !== cleanTargetUid) {
      const snap = await getDoc(doc(db, 'users', safeEmailDocId));
      if (snap.exists()) {
        const d = snap.data();
        if (!d?.isDeleted && d?.status !== 'deleted') {
          const parsed = parseValidSequentialUserId(d?.customUserId || d?.id, d?.userNumber);
          if (parsed) return parsed;
        }
      }
    }
  } catch (e) {
    console.warn('Check existing user before transaction notice:', e);
  }

  // Find maximum existing user number across local known users as an additional safety floor
  let maxKnownNum = 1000;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('quizkart_registered_users');
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          list.forEach((u: any) => {
            const num = extractNumericUserNumber(u);
            if (num >= 1000 && num < 999999 && num > maxKnownNum) {
              maxKnownNum = num;
            }
          });
        }
      }
      const rawDel = localStorage.getItem('quizkart_deleted_users');
      if (rawDel) {
        const delList = JSON.parse(rawDel);
        if (Array.isArray(delList)) {
          delList.forEach((u: any) => {
            const num = extractNumericUserNumber(u);
            if (num >= 1000 && num < 999999 && num > maxKnownNum) {
              maxKnownNum = num;
            }
          });
        }
      }
    }
  } catch {}

  // Try server-authoritative backend allocator first so concurrent registrations serialize through a single atomic backend queue + Firestore transaction
  if (typeof fetch !== 'undefined' && (cleanTargetUid || cleanEmail)) {
    try {
      const response = await fetch('/api/users/allocate-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: cleanTargetUid,
          email: cleanEmail,
          ...(maxKnownNum > 1000 ? { minKnownNumber: maxKnownNum } : {})
        })
      });
      if (response.ok) {
        const data = (await response.json()) as {
          success?: boolean;
          customUserId?: string;
          userNumber?: number;
        };
        const parsedServer = parseValidSequentialUserId(data?.customUserId, data?.userNumber);
        if (data?.success && parsedServer) {
          return parsedServer;
        }
      }
    } catch {
      // Static host or /api unreachable -> fall back to client Firestore transaction below
    }
  }

  if (isFirestoreQuotaExceeded()) {
    throw new Error('Unable to allocate unique sequential User ID while database quota is exceeded.');
  }

  // 3. Atomic transaction on 'settings/user_counter' with retry loop for concurrent registrations
  const counterRef = doc(db, 'settings', 'user_counter');
  const userDocRef = safeEmailDocId ? doc(db, 'users', safeEmailDocId) : (cleanTargetUid ? doc(db, 'users', cleanTargetUid) : null);
  const uidDocRef = (cleanTargetUid && safeEmailDocId && cleanTargetUid !== safeEmailDocId) ? doc(db, 'users', cleanTargetUid) : null;

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const result = await runTransaction(db, async (transaction) => {
        // All transaction reads first
        const counterDoc = await transaction.get(counterRef);
        const existingUserDoc = userDocRef ? await transaction.get(userDocRef) : null;
        const existingUidDoc = uidDocRef ? await transaction.get(uidDocRef) : null;

        // Check UID doc first (highest confidence permanent binding)
        if (existingUidDoc && existingUidDoc.exists()) {
          const d = existingUidDoc.data();
          if (!d?.isDeleted && d?.status !== 'deleted') {
            const parsed = parseValidSequentialUserId(d?.customUserId || d?.id, d?.userNumber);
            if (parsed) return parsed;
          }
        }

        // Check email userDoc (verify non-deleted user doesn't already own a sequential ID)
        if (existingUserDoc && existingUserDoc.exists()) {
          const d = existingUserDoc.data();
          const isSameAuthUid = !cleanTargetUid || !d?.uid || d.uid === cleanTargetUid || (cleanEmail && String(d?.email || '').trim().toLowerCase() === cleanEmail);
          if (isSameAuthUid && !d?.isDeleted && d?.status !== 'deleted') {
            const parsed = parseValidSequentialUserId(d?.customUserId || d?.id, d?.userNumber);
            if (parsed) return parsed;
          }
        }

        let currentCounter = 1000;
        if (counterDoc.exists()) {
          const data = counterDoc.data();
          if (typeof data?.lastUserNumber === 'number' && data.lastUserNumber >= 1000) {
            currentCounter = data.lastUserNumber;
          } else if (typeof data?.count === 'number' && data.count >= 1000) {
            currentCounter = data.count;
          }
        }

        const baseline = Math.max(1000, currentCounter, maxKnownNum);
        const nextUserNumber = baseline + 1;
        const newCustomUserId = `QK-USR-${nextUserNumber}`;
        const nowIso = new Date().toISOString();

        // 1. Update atomic counter
        transaction.set(counterRef, {
          lastUserNumber: nextUserNumber,
          lastAssignedAt: nowIso,
          updatedAt: nowIso
        }, { merge: true });

        // 2. Permanently bind customUserId and userNumber to user's Firestore document
        const existingCreatedAt =
          (existingUidDoc?.exists() ? existingUidDoc.data()?.createdAt : undefined) ||
          (existingUserDoc?.exists() ? existingUserDoc.data()?.createdAt : undefined) ||
          nowIso;

        if (uidDocRef) {
          transaction.set(uidDocRef, stripUndefinedFields({
            customUserId: newCustomUserId,
            id: newCustomUserId,
            userNumber: nextUserNumber,
            email: cleanEmail,
            uid: cleanTargetUid,
            createdAt: existingCreatedAt,
            updatedAt: nowIso
          }), { merge: true });
        }

        if (userDocRef) {
          const canWriteEmailDoc = !existingUserDoc?.exists() || !existingUserDoc.data()?.uid || existingUserDoc.data()?.uid === cleanTargetUid || !cleanTargetUid;
          if (canWriteEmailDoc) {
            transaction.set(userDocRef, stripUndefinedFields({
              customUserId: newCustomUserId,
              id: newCustomUserId,
              userNumber: nextUserNumber,
              email: cleanEmail,
              uid: cleanTargetUid || existingUserDoc?.data()?.uid || safeEmailDocId || newCustomUserId,
              createdAt: existingCreatedAt,
              updatedAt: nowIso
            }), { merge: true });
          }
        }

        return { customUserId: newCustomUserId, userNumber: nextUserNumber };
      });

      return result;
    } catch (txErr: any) {
      lastError = txErr;
      if (handlePossibleQuotaError(txErr)) {
        break;
      }
      const code = String(txErr?.code || '');
      const msg = String(txErr?.message || '');
      const isRetryable =
        code === 'aborted' ||
        code === 'failed-precondition' ||
        code === 'unavailable' ||
        msg.includes('aborted') ||
        msg.includes('Too much contention');
      if (isRetryable && attempt < 3) {
        const delayMs = 80 + attempt * 90 + Math.floor(Math.random() * 80);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      break;
    }
  }

  throw new Error(
    `Unable to assign unique sequential Registration ID via Firestore: ${lastError instanceof Error ? lastError.message : String(lastError || 'Transaction failed')}`
  );
}

// Dedicated single-user block/unblock status update to ensure ONLY the selected user is affected
export async function updateUserBlockStatusInFirestore(
  targetUid: string,
  targetEmail: string,
  isBlocked: boolean,
  blockReason: string = ''
): Promise<void> {
  if (isFirestoreQuotaExceeded()) return;
  const { firestore: targetDb } = getActiveAdminAuthContext();
  const updates: Record<string, any> = {
    isBlocked: Boolean(isBlocked),
    blockReason: isBlocked ? (blockReason || 'Account Blocked by Admin') : '',
    updatedAt: new Date().toISOString()
  };

  const tasks: Promise<any>[] = [];
  if (targetUid) {
    tasks.push(setDoc(doc(targetDb, 'users', targetUid), updates, { merge: true }));
  }
  const cleanEmail = (targetEmail || '').trim().toLowerCase();
  if (cleanEmail) {
    const safeEmailDocId = cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (safeEmailDocId !== targetUid) {
      tasks.push(setDoc(doc(targetDb, 'users', safeEmailDocId), updates, { merge: true }));
    }
  }
  try {
    await Promise.all(tasks);
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    console.warn('updateUserBlockStatusInFirestore notice:', error);
  }
}

// Firestore persistence helpers for QuizKart
export async function syncUserProfile(
  profile: UserProfile,
  options?: { throwOnError?: boolean; isExistingLogin?: boolean; previousEmail?: string }
): Promise<void> {
  if (!profile || isDemoSeedUser(profile)) return;
  const isExistingLogin = Boolean(options?.isExistingLogin);
  // Existing user login must NEVER be blocked by background quota circuit-breaker
  if (isExistingLogin && isFirestoreQuotaExceeded()) {
    return;
  }
  const currentUser = auth.currentUser;
  const cleanEmail = (profile.email || currentUser?.email || '').trim().toLowerCase();
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : null;
  const currentUserMatchesEmail = Boolean(
    currentUser &&
    (!cleanEmail || (currentUser.email || '').trim().toLowerCase() === cleanEmail)
  );
  const resolvedUid = (profile.uid && !profile.uid.startsWith('QK-USR-'))
    ? profile.uid
    : (currentUserMatchesEmail && currentUser?.uid ? currentUser.uid : (safeEmailDocId || profile.id || ''));
  const docId = safeEmailDocId || resolvedUid || profile.id || null;
  if (!docId) return;

  const derivedUserNumber = extractNumericUserNumber(profile);
  const resolvedCustomId = profile.customUserId || profile.id || (derivedUserNumber < 999999 ? `QK-USR-${derivedUserNumber}` : docId);
  const nowIso = new Date().toISOString();
  const resolvedUpdatedAt = (() => {
    const raw = profile.updatedAt;
    if (raw) {
      const parsedMs = new Date(raw).getTime();
      if (Number.isFinite(parsedMs) && parsedMs > Date.now() - 5000) {
        return raw;
      }
    }
    return nowIso;
  })();
  const resolvedCreatedAt =
    profile.createdAt ||
    (profile.registrationDate && profile.registrationDate.includes('T') ? profile.registrationDate : undefined) ||
    nowIso;
  const resolvedRegDateOnly = (profile.registrationDate || resolvedCreatedAt.split('T')[0]).split('|')[0].trim().split('T')[0].trim();

  try {
    const isUserDeleted = Boolean(profile.isDeleted) || profile.status === 'deleted' || Boolean(profile.deletedAt);
    const rawPayload: Record<string, any> = {
      uid: resolvedUid || docId,
      id: resolvedCustomId,
      customUserId: resolvedCustomId,
      userNumber: derivedUserNumber < 999999 ? derivedUserNumber : undefined,
      name: profile.name || (currentUserMatchesEmail ? currentUser?.displayName : undefined) || 'Player',
      email: cleanEmail,
      mobile: profile.mobile || '',
      countryCode: profile.countryCode || '+91',
      avatarUrl: profile.avatarUrl !== undefined ? profile.avatarUrl : ((currentUserMatchesEmail ? currentUser?.photoURL : undefined) || ''),
      upiId: profile.upiId || '',
      walletBalance: Number(profile.walletBalance) || 0,
      quizzesPlayed: Number(profile.quizzesPlayed) || 0,
      totalWonAmount: Number(profile.totalWonAmount) || 0,
      winningsSpentOnEntries: Math.max(0, Number(profile.winningsSpentOnEntries) || 0),
      productsWonCount: Number(profile.productsWonCount) || 0,
      isRegistered: profile.isRegistered ?? true,
      isBlocked: Boolean(profile.isBlocked),
      blockReason: profile.blockReason || '',
      registrationDate: resolvedRegDateOnly,
      createdAt: resolvedCreatedAt,
      passwordStatus: (profile.passwordStatus && !profile.passwordStatus.includes('••••') && !profile.passwordStatus.includes('Secured')) ? profile.passwordStatus : 'player@123',
      hasPassword: profile.hasPassword ?? true,
      kycStatus: profile.kycStatus || 'Unverified',
      isDeleted: isUserDeleted,
      status: isUserDeleted ? 'deleted' : (profile.status || 'active'),
      updatedAt: resolvedUpdatedAt
    };
    if (isUserDeleted) {
      rawPayload.deletedAt = profile.deletedAt || nowIso.split('T')[0];
      rawPayload.deletedTimestampMs = profile.deletedTimestampMs || Date.now();
    }
    const userPayload = stripUndefinedFields(rawPayload);
    await setDoc(doc(db, 'users', docId), userPayload, { merge: true });
    clearFirestoreQuotaExceeded();

    // Mirror to the user's own UID document (both Firebase Auth UID and non-Auth synthetic UID) so neither doc ever serves stale data
    const mirroredDocIds = new Set<string>();
    if (
      resolvedUid &&
      resolvedUid !== docId &&
      !resolvedUid.startsWith('QK-USR-') &&
      (!currentUser || currentUser.uid === resolvedUid || (cleanEmail && cleanEmail === (currentUser.email || '').toLowerCase()))
    ) {
      mirroredDocIds.add(resolvedUid);
    }
    if (
      currentUser?.uid &&
      currentUser.uid !== docId &&
      (profile.uid === currentUser.uid || (cleanEmail && cleanEmail === (currentUser.email || '').toLowerCase()))
    ) {
      mirroredDocIds.add(currentUser.uid);
    }
    for (const mirrorId of mirroredDocIds) {
      await setDoc(doc(db, 'users', mirrorId), userPayload, { merge: true }).catch((err) => {
        if (options?.throwOnError && !isExistingLogin) {
          throw err;
        }
      });
    }

    // If user changed email, retire the old email-keyed document so no duplicate active user record lingers
    const cleanPrevEmail = (options?.previousEmail || '').trim().toLowerCase();
    if (cleanPrevEmail && cleanEmail && cleanPrevEmail !== cleanEmail) {
      const oldSafeEmailDocId = cleanPrevEmail.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (oldSafeEmailDocId && oldSafeEmailDocId !== docId && !mirroredDocIds.has(oldSafeEmailDocId)) {
        await setDoc(
          doc(db, 'users', oldSafeEmailDocId),
          {
            isDeleted: true,
            status: 'deleted',
            migratedToEmail: cleanEmail,
            updatedAt: resolvedUpdatedAt
          },
          { merge: true }
        ).catch(() => {});
      }
    }
  } catch (error) {
    if (handlePossibleQuotaError(error)) {
      if (options?.throwOnError && !isExistingLogin) {
        throw new Error('Registration server quota limit reached. Please try again later.');
      }
      return;
    }
    console.warn('Firestore user sync notice:', error);
    if (options?.throwOnError && !isExistingLogin) {
      throw new Error(formatAuthOrRegistrationError(error, 'register'));
    }
  }
}

export async function deleteUserProfileFromFirestore(emailOrId: string): Promise<void> {
  if (!emailOrId || isFirestoreQuotaExceeded()) return;
  const cleanEmail = emailOrId.trim().toLowerCase();
  const safeDocId = cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_');
  try {
    await setDoc(doc(db, 'users', safeDocId), {
      isDeleted: true,
      status: 'deleted',
      deletedAt: new Date().toISOString().split('T')[0],
      deletedTimestampMs: Date.now(),
      updatedAt: new Date().toISOString()
    }, { merge: true });
    await deleteDoc(doc(db, 'users', safeDocId));
    if (auth.currentUser?.uid) {
      await deleteDoc(doc(db, 'users', auth.currentUser.uid)).catch(() => {});
    }
  } catch (error) {
    handlePossibleQuotaError(error);
  }
}

// Helper to check if a user is recorded in deleted list
function isAccountDeleted(u: any): boolean {
  if (!u) return true;
  if (u.isDeleted === true || u.status === 'deleted' || Boolean(u.deletedAt) || Boolean(u.deletedTimestampMs)) {
    return true;
  }
  const email = (u.email || '').trim().toLowerCase();
  const id = (u.customUserId || u.id || '').trim();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('quizkart_deleted_users');
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          return list.some((d: any) =>
            (d && d.email && (d.email || '').trim().toLowerCase() === email) ||
            (d && d.id && (d.id || '').trim() === id)
          );
        }
      }
    }
  } catch {}
  return false;
}

function toTimestampMs(val?: string | number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (!val || typeof val !== 'string') return 0;
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Normalizes, deduplicates by Firebase UID (then email alias), and sorts
 * Firestore user records in exact registration order.
 */
export function normalizeAndDeduplicateFirestoreUsers(
  rawDocs: Array<{ docId: string; data: Partial<UserProfile> }>
): UserProfile[] {
  const byUid = new Map<string, UserProfile>();
  const emailToUidKey = new Map<string, string>();

  rawDocs.forEach(({ docId, data }) => {
    if (!data || isDemoSeedUser(data as UserProfile)) return;
    if (isAccountDeleted(data)) return;
    if (!data.name && !data.email && !data.customUserId) return;

    const uNum = extractNumericUserNumber(data);
    const parsedId = parseValidSequentialUserId(data.customUserId || data.id, uNum < 999999 ? uNum : undefined);
    const cId = parsedId?.customUserId || data.customUserId || data.id || '';
    const resolvedNum = parsedId?.userNumber ?? (uNum < 999999 ? uNum : undefined);

    const rawUid = (data.uid || '').trim();
    const resolvedUid = (rawUid && !rawUid.startsWith('QK-USR-'))
      ? rawUid
      : (docId && !docId.startsWith('QK-USR-') ? docId : (rawUid || docId));
    const cleanEmail = (data.email || '').trim().toLowerCase();

    const userObj: UserProfile = {
      ...(data as UserProfile),
      id: cId || resolvedUid,
      customUserId: cId || undefined,
      userNumber: resolvedNum,
      uid: resolvedUid,
      email: cleanEmail || data.email || '',
      createdAt: data.createdAt || (data.registrationDate && String(data.registrationDate).includes('T') ? data.registrationDate : undefined)
    };

    // Primary deduplication by Firebase UID; link email-alias docs with the same owner
    let targetKey = resolvedUid;
    if (!byUid.has(targetKey) && cleanEmail && emailToUidKey.has(cleanEmail)) {
      const linkedKey = emailToUidKey.get(cleanEmail)!;
      const linkedUser = byUid.get(linkedKey);
      const isDocIdAlias = !rawUid || rawUid.startsWith('QK-USR-') || docId === cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') || linkedKey === cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (linkedUser && isDocIdAlias) {
        targetKey = linkedKey;
      }
    }

    if (byUid.has(targetKey)) {
      const existing = byUid.get(targetKey)!;
      const existingUpdated = toTimestampMs(existing.updatedAt);
      const incomingUpdated = toTimestampMs(userObj.updatedAt);
      const preferIncoming = incomingUpdated >= existingUpdated;
      const earlierCreatedAt = (() => {
        const a = toTimestampMs(existing.createdAt || existing.registrationDate);
        const b = toTimestampMs(userObj.createdAt || userObj.registrationDate);
        if (a > 0 && b > 0) return a <= b ? existing.createdAt : userObj.createdAt;
        return existing.createdAt || userObj.createdAt;
      })();
      const canonicalUid =
        (existing.uid && !existing.uid.startsWith('QK-USR-') && !existing.uid.includes('_'))
          ? existing.uid
          : ((userObj.uid && !userObj.uid.startsWith('QK-USR-') && !userObj.uid.includes('_'))
              ? userObj.uid
              : (existing.uid || userObj.uid));

      const merged: UserProfile = {
        ...(preferIncoming ? existing : userObj),
        ...(preferIncoming ? userObj : existing),
        uid: canonicalUid,
        id: existing.customUserId || userObj.customUserId || existing.id || userObj.id,
        customUserId: existing.customUserId || userObj.customUserId,
        userNumber: existing.userNumber || userObj.userNumber,
        createdAt: earlierCreatedAt,
        registrationDate: existing.registrationDate || userObj.registrationDate,
        name: (preferIncoming ? userObj.name : existing.name) || existing.name || userObj.name,
        mobile: (preferIncoming ? userObj.mobile : existing.mobile) || existing.mobile || userObj.mobile,
        countryCode: (preferIncoming ? userObj.countryCode : existing.countryCode) || existing.countryCode || userObj.countryCode,
        email: (preferIncoming ? (cleanEmail || userObj.email) : existing.email) || cleanEmail || existing.email || userObj.email,
        avatarUrl: (preferIncoming ? userObj.avatarUrl : existing.avatarUrl) || existing.avatarUrl || userObj.avatarUrl,
        referrals:
          (existing.referrals?.history?.length || 0) > (userObj.referrals?.history?.length || 0)
            ? existing.referrals
            : (userObj.referrals?.referralCode ? userObj.referrals : existing.referrals),
        referredBy: existing.referredBy || userObj.referredBy
      };
      byUid.set(targetKey, merged);
      if (cleanEmail) emailToUidKey.set(cleanEmail, targetKey);
    } else {
      byUid.set(targetKey, userObj);
      if (cleanEmail && !emailToUidKey.has(cleanEmail)) {
        emailToUidKey.set(cleanEmail, targetKey);
      }
    }
  });

  const list = Array.from(byUid.values());
  list.sort((a, b) => {
    const numA = extractNumericUserNumber(a);
    const numB = extractNumericUserNumber(b);
    if (numA < 999999 && numB < 999999 && numA !== numB) {
      return numA - numB;
    }
    const timeA = toTimestampMs(a.createdAt || a.registrationDate);
    const timeB = toTimestampMs(b.createdAt || b.registrationDate);
    if (timeA > 0 && timeB > 0 && timeA !== timeB) {
      return timeA - timeB;
    }
    if (numA !== numB) return numA - numB;
    return (a.uid || a.id || '').localeCompare(b.uid || b.id || '');
  });
  return list;
}

const USERS_READ_CACHE_TTL_MS = 30_000;
let usersReadCache: { data: UserProfile[]; ts: number } | null = null;
let usersReadInFlight: Promise<{
  users: UserProfile[];
  errorCode?: string;
  errorMessage?: string;
}> | null = null;

export function clearUsersReadCache(): void {
  usersReadCache = null;
}

export async function fetchAllUsersWithStatusFromFirestore(options?: {
  forceRefresh?: boolean;
}): Promise<{
  users: UserProfile[];
  errorCode?: string;
  errorMessage?: string;
}> {
  const path = 'users';
  try {
    await waitForFirebaseAuthReady();
    const { user: adminUser, firestore: targetDb } = getActiveAdminAuthContext();
    if (!adminUser) {
      return { users: [], errorCode: 'permission-denied', errorMessage: 'Firebase Admin Google sign-in required.' };
    }
    if (!isFirebaseVerifiedAdmin(adminUser)) {
      return { users: [], errorCode: 'permission-denied', errorMessage: `Only verified Admin account (${AUTHORIZED_ADMIN_EMAIL}) is authorized to list registered users.` };
    }
    const now = Date.now();
    if (!options?.forceRefresh && usersReadCache && now - usersReadCache.ts < USERS_READ_CACHE_TTL_MS) {
      recordFirestoreTelemetry('cache_hit', 1, 'users:fetchAllCache');
      return { users: usersReadCache.data };
    }
    if (!options?.forceRefresh && isFirestoreQuotaExceeded()) {
      return {
        users: usersReadCache?.data || [],
        errorCode: 'resource-exhausted',
        errorMessage: 'Firestore quota exceeded. Please try again later.'
      };
    }
    if (!options?.forceRefresh && usersReadInFlight) {
      recordFirestoreTelemetry('cache_hit', 1, 'users:fetchAllInFlight');
      return await usersReadInFlight;
    }

    usersReadInFlight = (async () => {
      try {
        const snap = await runWithTransientFirestoreBackoff(async () => {
          recordFirestoreTelemetry('read', 1, 'users:fetchAll');
          try {
            // Query entire users collection without orderBy exclusion so docs missing userNumber are never hidden
            return await getDocs(collection(targetDb, path));
          } catch (firstErr: any) {
            const errInfo = classifyFirestoreError(firstErr);
            if (errInfo.canonicalCode === 'UNAUTHENTICATED' && typeof adminUser.getIdToken === 'function') {
              await adminUser.getIdToken(true).catch(() => '');
              recordFirestoreTelemetry('read', 1, 'users:fetchAllAuthRetry');
              return await getDocs(collection(targetDb, path));
            }
            throw firstErr;
          }
        }, { maxRetries: 1 });
        clearFirestoreQuotaExceeded();
        recordFirestoreTelemetry('read', Math.max(0, snap.size - 1), 'users:fetchAll');
        const rawDocs: Array<{ docId: string; data: Partial<UserProfile> }> = [];
        snap.forEach((docItem) => {
          rawDocs.push({ docId: docItem.id, data: docItem.data() as Partial<UserProfile> });
        });
        const normalized = normalizeAndDeduplicateFirestoreUsers(rawDocs);
        usersReadCache = { data: normalized, ts: Date.now() };
        return { users: normalized };
      } catch (error: any) {
        handlePossibleQuotaError(error);
        const info = recordFirestoreErrorTelemetry(error, 'fetchAllUsersWithStatusFromFirestore');
        if (info.category !== 'permission_denied') {
          console.warn('fetchAllUsersFromFirestore error:', error);
        }
        return {
          users: usersReadCache?.data || [],
          errorCode: info.category === 'permission_denied' ? 'permission-denied' : info.code,
          errorMessage: getFriendlyFirestoreErrorMessage(error, 'load registered users')
        };
      } finally {
        usersReadInFlight = null;
      }
    })();

    return await usersReadInFlight;
  } catch (error: any) {
    handlePossibleQuotaError(error);
    const info = recordFirestoreErrorTelemetry(error, 'fetchAllUsersWithStatusFromFirestore');
    return {
      users: usersReadCache?.data || [],
      errorCode: info.category === 'permission_denied' ? 'permission-denied' : info.code,
      errorMessage: getFriendlyFirestoreErrorMessage(error, 'load registered users')
    };
  }
}

export async function fetchAllUsersFromFirestore(options?: { forceRefresh?: boolean }): Promise<UserProfile[]> {
  const res = await fetchAllUsersWithStatusFromFirestore(options);
  return res.users;
}

export function subscribeToAllUsersFromFirestore(
  callback: (users: UserProfile[]) => void,
  onError?: (err: { code: string; message: string }) => void
): () => void {
  const path = 'users';

  return subscribeMultiplexedStream<UserProfile[]>(
    'users:all',
    'users:subscribeAll',
    (emitData, emitError) => {
      let isDisposed = false;
      let activeUnsub: (() => void) | null = null;
      let lastBoundAuthKey = '__unset__';
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;
      let retryAttempts = 0;

      const clearRetry = () => {
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (quotaRetryTimer !== null) {
          clearTimeout(quotaRetryTimer);
          quotaRetryTimer = null;
        }
      };

      const cleanupListener = () => {
        clearRetry();
        if (activeUnsub) {
          try {
            activeUnsub();
          } catch {}
          activeUnsub = null;
        }
      };

      const attachListener = () => {
        if (isDisposed) return;
        if (authPersistenceStatus.mode === 'failed') {
          cleanupListener();
          emitError({
            code: 'auth/persistence-failed',
            message: authPersistenceStatus.error || 'Firebase Auth storage persistence failed.'
          });
          return;
        }
        const { user: currentUser, firestore: targetDb } = getActiveAdminAuthContext();
        if (!currentUser) {
          lastBoundAuthKey = 'anon';
          cleanupListener();
          emitError({ code: 'permission-denied', message: 'Firebase Admin Google sign-in required.' });
          return;
        }
        if (!isFirebaseVerifiedAdmin(currentUser)) {
          lastBoundAuthKey = `unauth:${currentUser.uid}`;
          cleanupListener();
          emitError({ code: 'permission-denied', message: `Only verified Admin account (${AUTHORIZED_ADMIN_EMAIL}) is authorized to view registered users.` });
          return;
        }
        if (isFirestoreQuotaExceeded()) {
          cleanupListener();
          const remainingMs = Math.max(1500, QUOTA_COOLDOWN_MS - (Date.now() - quotaExceededTimestamp) + 300);
          quotaRetryTimer = setTimeout(() => {
            quotaRetryTimer = null;
            if (!isDisposed) {
              lastBoundAuthKey = '__unset__';
              attachListener();
            }
          }, remainingMs);
          emitError({ code: 'resource-exhausted', message: 'Firestore quota exceeded. Please try again later.' });
          return;
        }
        const nextAuthKey = `${currentUser.uid}:${(currentUser.email || '').toLowerCase()}:${targetDb === adminDb ? 'admin' : 'primary'}`;
        if (nextAuthKey === lastBoundAuthKey && activeUnsub) return;
        lastBoundAuthKey = nextAuthKey;
        cleanupListener();

        try {
          activeUnsub = onSnapshot(
            collection(targetDb, path),
            (snap) => {
              if (isDisposed) return;
              retryAttempts = 0;
              clearRetry();
              clearFirestoreQuotaExceeded();
              recordFirestoreTelemetry('read', Math.max(1, snap.size), 'users:subscribeAll');
              const rawDocs: Array<{ docId: string; data: Partial<UserProfile> }> = [];
              snap.forEach((docItem) => {
                rawDocs.push({ docId: docItem.id, data: docItem.data() as Partial<UserProfile> });
              });
              const normalized = normalizeAndDeduplicateFirestoreUsers(rawDocs);
              usersReadCache = { data: normalized, ts: Date.now() };
              emitData(normalized);
            },
            (error: any) => {
              handlePossibleQuotaError(error);
              const info = recordFirestoreErrorTelemetry(error, 'subscribeToAllUsersFromFirestore');
              if (isRetryableTransientFirestoreError(error) && retryAttempts < 3 && !isDisposed && !isFirestoreQuotaExceeded()) {
                const jitter = Math.floor(Math.random() * 250);
                const delayMs = Math.min(30000, 2000 * Math.pow(2, retryAttempts) + jitter);
                retryAttempts += 1;
                retryTimer = setTimeout(() => {
                  retryTimer = null;
                  if (!isDisposed) {
                    lastBoundAuthKey = '__unset__';
                    attachListener();
                  }
                }, delayMs);
              }
              emitError({ code: info.category === 'permission_denied' ? 'permission-denied' : info.code, message: getFriendlyFirestoreErrorMessage(error, 'sync registered users') });
            }
          );
        } catch (err: any) {
          const info = recordFirestoreErrorTelemetry(err, 'subscribeToAllUsersFromFirestore');
          emitError({ code: info.code, message: getFriendlyFirestoreErrorMessage(err, 'sync registered users') });
        }
      };

      let unsubAuth: (() => void) | null = null;
      let unsubAdminAuth: (() => void) | null = null;
      waitForFirebaseAuthReady().then(() => {
        if (isDisposed) return;
        attachListener();
        try {
          unsubAuth = onAuthStateChanged(auth, () => {
            attachListener();
          });
        } catch {}
        try {
          unsubAdminAuth = onAuthStateChanged(adminAuth, () => {
            attachListener();
          });
        } catch {}
      });

      return () => {
        isDisposed = true;
        cleanupListener();
        if (unsubAuth) {
          try {
            unsubAuth();
          } catch {}
        }
        if (unsubAdminAuth) {
          try {
            unsubAdminAuth();
          } catch {}
        }
      };
    },
    callback,
    onError ? (err: any) => onError({ code: String(err?.code || 'unknown'), message: String(err?.message || 'Unable to sync users.') }) : undefined
  );
}

// Global Real-Time User Presence Management (Firebase Firestore)
export async function updateUserPresenceInFirestore(
  user: { email?: string; id?: string; uid?: string; name?: string } | null,
  isOnline: boolean
): Promise<void> {
  if (!user || !user.email || isFirestoreQuotaExceeded()) return;
  const cleanEmail = user.email.trim().toLowerCase();
  if (!cleanEmail || cleanEmail === 'player@quizkart.in') return;
  const docId = cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_');

  try {
    const presenceRef = doc(db, 'user_presence', docId);
    if (!isOnline) {
      await setDoc(
        presenceRef,
        {
          email: cleanEmail,
          userId: user.id || user.uid || '',
          name: user.name || '',
          isOnline: false,
          lastSeen: Date.now(),
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    } else {
      await setDoc(
        presenceRef,
        {
          email: cleanEmail,
          userId: user.id || user.uid || '',
          name: user.name || '',
          isOnline: true,
          lastSeen: Date.now(),
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    }
  } catch (error) {
    handlePossibleQuotaError(error);
  }
}

export function subscribeToUserPresenceFromFirestore(
  callback: (presenceMap: Record<string, { isOnline: boolean; lastSeen: number }>) => void
): () => void {
  const path = 'user_presence';
  return subscribeMultiplexedStream<Record<string, { isOnline: boolean; lastSeen: number }>>(
    'user_presence:all',
    'user_presence:subscribe',
    (emitData, emitError) => {
      try {
        return onSnapshot(
          collection(db, path),
          (snap) => {
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'user_presence:subscribe');
            const map: Record<string, { isOnline: boolean; lastSeen: number }> = {};
            snap.forEach((docItem) => {
              const data = docItem.data();
              if (data && data.email) {
                const emailKey = String(data.email).trim().toLowerCase();
                map[emailKey] = {
                  isOnline: Boolean(data.isOnline),
                  lastSeen: Number(data.lastSeen) || 0
                };
              }
            });
            emitData(map);
          },
          (error) => {
            handlePossibleQuotaError(error);
            recordFirestoreErrorTelemetry(error, 'subscribeToUserPresenceFromFirestore');
            emitError(error);
          }
        );
      } catch {
        return () => {};
      }
    },
    callback
  );
}

let lastUserLookupError: { code: string; message: string } | null = null;

export function getLastUserLookupError(): { code: string; message: string } | null {
  return lastUserLookupError;
}

export async function fetchUserProfileWithStatus(
  uid: string,
  email?: string
): Promise<{
  profile: Partial<UserProfile> | null;
  found: boolean;
  errorCode?: string;
  errorMessage?: string;
}> {
  lastUserLookupError = null;
  try {
    if (!uid && !email) return { profile: null, found: false };
    let dataFromUid: Partial<UserProfile> | null = null;
    // 1. Direct doc lookup by UID as the primary single source of truth: "users/{auth.currentUser.uid}"
    if (uid) {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) {
        dataFromUid = snap.data() as Partial<UserProfile>;
      }
    }

    // 2. Also check safe email doc so Admin-side updates/refunds written to users/{safeEmailDocId} are never missed
    const targetEmail = email || (uid && uid.includes('@') ? uid : auth.currentUser?.email) || dataFromUid?.email;
    let dataFromEmail: Partial<UserProfile> | null = null;
    let safeEmailDocId = '';
    if (targetEmail) {
      const cleanEmail = targetEmail.trim().toLowerCase();
      safeEmailDocId = cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (safeEmailDocId !== uid) {
        const snapEmail = await getDoc(doc(db, 'users', safeEmailDocId));
        if (snapEmail.exists()) {
          dataFromEmail = snapEmail.data() as Partial<UserProfile>;
        }
      }
    }

    if (dataFromUid && dataFromEmail) {
      const uidDeleted = Boolean((dataFromUid as any).isDeleted || (dataFromUid as any).status === 'deleted');
      const emailDeleted = Boolean((dataFromEmail as any).isDeleted || (dataFromEmail as any).status === 'deleted');
      if (uidDeleted && !emailDeleted) {
        return {
          profile: {
            ...dataFromEmail,
            uid: uid || dataFromEmail.uid || safeEmailDocId
          },
          found: true
        };
      }
      if (emailDeleted && !uidDeleted) {
        return {
          profile: {
            ...dataFromUid,
            uid: uid || dataFromUid.uid || safeEmailDocId
          },
          found: true
        };
      }
      const rawUidMs = new Date((dataFromUid as any).updatedAt || 0).getTime();
      const rawEmailMs = new Date((dataFromEmail as any).updatedAt || 0).getTime();
      const uidUpdatedMs = Number.isFinite(rawUidMs) ? rawUidMs : 0;
      const emailUpdatedMs = Number.isFinite(rawEmailMs) ? rawEmailMs : 0;
      const baseMerged = emailUpdatedMs >= uidUpdatedMs
        ? { ...dataFromUid, ...dataFromEmail }
        : { ...dataFromEmail, ...dataFromUid };
      const uidRefHistoryLen = Array.isArray(dataFromUid.referrals?.history) ? dataFromUid.referrals!.history.length : 0;
      const emailRefHistoryLen = Array.isArray(dataFromEmail.referrals?.history) ? dataFromEmail.referrals!.history.length : 0;
      const mergedReferrals = uidRefHistoryLen > emailRefHistoryLen
        ? dataFromUid.referrals
        : (emailRefHistoryLen > uidRefHistoryLen
            ? dataFromEmail.referrals
            : (dataFromUid.referrals?.referralCode ? dataFromUid.referrals : dataFromEmail.referrals));
      const merged = {
        ...baseMerged,
        ...(mergedReferrals ? { referrals: mergedReferrals } : {}),
        ...((dataFromUid.referredBy || dataFromEmail.referredBy)
          ? { referredBy: dataFromUid.referredBy || dataFromEmail.referredBy }
          : {})
      };
      const validId = (merged?.customUserId || merged?.id || '').trim();
      if (validId && /^(?:QK-)?USR-\d+$/i.test(validId) && uid && uid !== safeEmailDocId && emailUpdatedMs > uidUpdatedMs) {
        setDoc(doc(db, 'users', uid), {
          ...merged,
          uid,
          updatedAt: (dataFromEmail as any).updatedAt || new Date().toISOString()
        }, { merge: true }).catch(() => {});
      }
      return {
        profile: {
          ...merged,
          uid: uid || merged.uid || safeEmailDocId
        },
        found: true
      };
    }

    if (dataFromEmail) {
      const validEmailId = (dataFromEmail?.customUserId || dataFromEmail?.id || '').trim();
      if (validEmailId && /^(?:QK-)?USR-\d+$/i.test(validEmailId) && uid && uid !== safeEmailDocId) {
        setDoc(doc(db, 'users', uid), {
          ...dataFromEmail,
          uid,
          updatedAt: (dataFromEmail as any).updatedAt || new Date().toISOString()
        }, { merge: true }).catch(() => {});
      }
      return {
        profile: {
          ...dataFromEmail,
          uid: uid || dataFromEmail.uid || safeEmailDocId
        },
        found: true
      };
    }

    return { profile: dataFromUid, found: Boolean(dataFromUid) };
  } catch (error: any) {
    const isQuota = handlePossibleQuotaError(error);
    const code = String(error?.code || (isQuota ? 'resource-exhausted' : 'unknown'));
    const message = formatAuthOrRegistrationError(error, 'lookup');
    lastUserLookupError = { code, message };
    return {
      profile: null,
      found: false,
      errorCode: code,
      errorMessage: message
    };
  }
}

export async function fetchUserProfile(uid: string, email?: string): Promise<Partial<UserProfile> | null> {
  const res = await fetchUserProfileWithStatus(uid, email);
  return res.profile;
}

export function subscribeToUserProfileFromFirestore(
  uid: string,
  email: string | undefined,
  callback: (profile: Partial<UserProfile>) => void
): () => void {
  if ((!uid && !email) || isFirestoreQuotaExceeded()) return () => {};
  const cleanEmail = (email || (uid && uid.includes('@') ? uid : auth.currentUser?.email) || '').trim().toLowerCase();
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  const targetDocId = safeEmailDocId || uid;
  const unsubs: Array<() => void> = [];

  try {
    let latestByEmail: Partial<UserProfile> | null = null;
    let latestByUid: Partial<UserProfile> | null = null;

    const emitLatest = () => {
      const activeEmailDoc = latestByEmail && !(latestByEmail as any).isDeleted ? latestByEmail : null;
      const activeUidDoc = latestByUid && !(latestByUid as any).isDeleted ? latestByUid : null;
      if (activeEmailDoc && activeUidDoc) {
        const rawEmailMs = new Date((activeEmailDoc as any).updatedAt || 0).getTime();
        const rawUidMs = new Date((activeUidDoc as any).updatedAt || 0).getTime();
        const emailMs = Number.isFinite(rawEmailMs) ? rawEmailMs : 0;
        const uidMs = Number.isFinite(rawUidMs) ? rawUidMs : 0;
        callback(emailMs >= uidMs ? { ...activeUidDoc, ...activeEmailDoc } : { ...activeEmailDoc, ...activeUidDoc });
      } else if (activeEmailDoc) {
        callback(activeEmailDoc);
      } else if (activeUidDoc) {
        callback(activeUidDoc);
      }
    };

    if (targetDocId) {
      unsubs.push(
        onSnapshot(
          doc(db, 'users', targetDocId),
          (snap) => {
            if (snap.exists()) {
              latestByEmail = snap.data() as Partial<UserProfile>;
              emitLatest();
            }
          },
          () => {}
        )
      );
    }

    if (uid && uid !== targetDocId) {
      unsubs.push(
        onSnapshot(
          doc(db, 'users', uid),
          (snap) => {
            if (snap.exists()) {
              latestByUid = snap.data() as Partial<UserProfile>;
              emitLatest();
            }
          },
          () => {}
        )
      );
    }
  } catch {}

  return () => {
    unsubs.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  };
}

// Questions Sync (with 60s TTL cache, in-flight deduplication, bilingual field normalization & quota guard)
const QUESTIONS_READ_CACHE_TTL_MS = 60_000;
let questionsReadCache: { data: Question[]; ts: number } | null = null;
let questionsReadInFlight: Promise<Question[]> | null = null;

export function clearQuestionsReadCache(): void {
  questionsReadCache = null;
}

export async function fetchQuestionsFromFirestore(options?: { forceRefresh?: boolean }): Promise<Question[]> {
  const path = 'questions';
  const now = Date.now();
  if (!options?.forceRefresh && questionsReadCache && now - questionsReadCache.ts < QUESTIONS_READ_CACHE_TTL_MS) {
    recordFirestoreTelemetry('cache_hit', 1);
    return questionsReadCache.data;
  }
  if (isFirestoreQuotaExceeded()) {
    return questionsReadCache?.data || [];
  }
  if (!options?.forceRefresh && questionsReadInFlight) {
    recordFirestoreTelemetry('cache_hit', 1);
    return await questionsReadInFlight;
  }

  questionsReadInFlight = (async () => {
    try {
      recordFirestoreTelemetry('read', 1);
      const snap = await getDocs(collection(db, path));
      recordFirestoreTelemetry('read', Math.max(0, snap.size - 1));
      const list: Question[] = [];
      snap.forEach((docItem) => {
        const data = docItem.data();
        if (data) {
          const id = data.id != null ? Number(data.id) : Number(docItem.id);
          const rawQ = { ...data, id: !isNaN(id) ? id : Math.floor(1000 + Math.random() * 9000) } as Question;
          list.push(normalizeQuestionBilingualFields(rawQ));
        }
      });
      const valid = list.filter(q => q && q.id != null);
      questionsReadCache = { data: valid, ts: Date.now() };
      return valid;
    } catch (error) {
      handlePossibleQuotaError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {}
      return questionsReadCache?.data || [];
    } finally {
      questionsReadInFlight = null;
    }
  })();

  return await questionsReadInFlight;
}

export async function saveQuestionToFirestore(q: Question): Promise<void> {
  if (!q || q.id == null || isFirestoreQuotaExceeded()) return;
  const path = `questions/${q.id}`;
  const cleanPayload = stripUndefinedFields({ ...normalizeQuestionBilingualFields(q) });
  try {
    recordFirestoreTelemetry('write', 1);
    await setDoc(doc(db, 'questions', String(q.id)), cleanPayload);
    if (questionsReadCache) {
      const idx = questionsReadCache.data.findIndex(item => Number(item.id) === Number(q.id));
      const next = [...questionsReadCache.data];
      if (idx >= 0) next[idx] = cleanPayload as Question;
      else next.push(cleanPayload as Question);
      questionsReadCache = { data: next, ts: Date.now() };
    }
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeQuestionFromFirestore(qId: number): Promise<void> {
  if (isFirestoreQuotaExceeded()) return;
  const path = `questions/${qId}`;
  try {
    recordFirestoreTelemetry('write', 1);
    await deleteDoc(doc(db, 'questions', String(qId)));
    if (questionsReadCache) {
      questionsReadCache = {
        data: questionsReadCache.data.filter(item => Number(item.id) !== Number(qId)),
        ts: Date.now()
      };
    }
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}


// Contests Sync
export async function fetchContestsFromFirestoreAuthoritative(): Promise<{ contests: ActiveContest[]; ok: boolean }> {
  const path = 'contests';
  try {
    recordFirestoreTelemetry('read', 1, 'contests:fetchAll');
    const snap = await getDocs(collection(db, path));
    recordFirestoreTelemetry('read', Math.max(0, snap.size - 1), 'contests:fetchAll');
    const list: ActiveContest[] = [];
    snap.forEach((docItem) => {
      const data = docItem.data();
      if (data && data.isDeleted !== true) {
        list.push({ ...data, id: data.id || docItem.id } as ActiveContest);
      }
    });
    return { contests: list.filter(c => c && c.id != null), ok: true };
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {}
    return { contests: [], ok: false };
  }
}

export async function fetchContestsFromFirestore(): Promise<ActiveContest[]> {
  const res = await fetchContestsFromFirestoreAuthoritative();
  return res.contests;
}

export function subscribeToContestsFromFirestore(
  onUpdate: (contests: ActiveContest[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const path = 'contests';
  return subscribeMultiplexedStream<ActiveContest[]>(
    'contests:all',
    'contests:subscribe',
    (emitData, emitError) => {
      try {
        return onSnapshot(
          collection(db, path),
          (snap) => {
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'contests:subscribe');
            const list: ActiveContest[] = [];
            snap.forEach((docItem) => {
              const data = docItem.data();
              if (data && data.isDeleted !== true) {
                list.push({ ...data, id: data.id || docItem.id } as ActiveContest);
              }
            });
            emitData(list.filter(c => c && c.id != null));
          },
          (error) => {
            handlePossibleQuotaError(error);
            recordFirestoreErrorTelemetry(error, 'subscribeToContestsFromFirestore');
            console.warn('Firestore contests snapshot notice:', error);
            emitError(error);
          }
        );
      } catch (error) {
        console.warn('Firestore contests subscribe notice:', error);
        emitError(error);
        return () => {};
      }
    },
    onUpdate,
    onError
  );
}

export async function saveContestToFirestore(contest: ActiveContest): Promise<void> {
  if (!contest || !contest.id || contest.isDeleted === true || isFirestoreQuotaExceeded()) return;
  const path = `contests/${contest.id}`;
  try {
    const safeContest = await prepareContestForFirestore(contest);
    const writePromise = setDoc(doc(db, 'contests', safeContest.id), safeContest);
    // Timeout safeguard: max 5 seconds so Firestore never hangs the UI
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Firestore save timed out')), 5000)
    );
    await Promise.race([writePromise, timeoutPromise]);
  } catch (error: any) {
    if (handlePossibleQuotaError(error)) {
      return;
    }
    const errMsg = error instanceof Error ? error.message : String(error);
    if ((errMsg.includes('exceeds the maximum allowed size') || errMsg.includes('1,048,576') || errMsg.includes('payload')) && !errMsg.includes('resource-exhausted') && !errMsg.includes('Quota')) {
      try {
        const fallback = sanitizeContestSynchronous(contest);
        await setDoc(doc(db, 'contests', fallback.id), fallback);
        return;
      } catch (retryErr) {
        if (!handlePossibleQuotaError(retryErr)) {
          console.warn('Firestore retry save notice:', retryErr);
        }
      }
    }
    console.warn('Firestore save notice for contest:', contest.id, errMsg);
  }
}

export async function removeContestFromFirestore(contestId: string): Promise<boolean> {
  if (!contestId || isFirestoreQuotaExceeded()) return false;
  const path = `contests/${contestId}`;
  try {
    const deletePromise = deleteDoc(doc(db, 'contests', contestId));
    // Timeout safeguard: max 8 seconds to allow authoritative delete confirmation
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Firestore delete timed out')), 8000)
    );
    await Promise.race([deletePromise, timeoutPromise]);
    return true;
  } catch (error) {
    if (handlePossibleQuotaError(error)) return false;
    console.warn('Firestore remove contest notice:', path, error);
    return false;
  }
}

// Banner Slides Cloud Persistence (Permanent storage under /settings/banners)
export async function saveBannerSlidesToFirestore(slides: BannerSlide[]): Promise<void> {
  if (!slides || !Array.isArray(slides) || isFirestoreQuotaExceeded()) return;
  const path = 'settings/banners';
  try {
    // Only upload compact slides to Firestore to fit well within 1MB document limit
    const safeSlides = slides.map(s => {
      if (s.imageUrl && s.imageUrl.startsWith('data:image/') && s.imageUrl.length > 500_000) {
        return { ...s, imageUrl: '' };
      }
      return s;
    });
    const writePromise = setDoc(doc(db, 'settings', 'banners'), {
      slides: safeSlides,
      updatedAt: new Date().toISOString()
    });
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Banner save timed out')), 3500)
    );
    await Promise.race([writePromise, timeoutPromise]);
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    console.warn('Firestore banner save notice:', error);
  }
}

export async function fetchBannerSlidesFromFirestore(): Promise<BannerSlide[] | null> {
  const path = 'settings/banners';
  try {
    const snapPromise = getDoc(doc(db, 'settings', 'banners'));
    const timeoutPromise = new Promise<null>((_, reject) => 
      setTimeout(() => reject(new Error('Banner fetch timed out')), 3500)
    );
    const snap = await Promise.race([snapPromise, timeoutPromise]);
    if (snap && snap.exists()) {
      const data = snap.data();
      if (data && Array.isArray(data.slides)) {
        return data.slides as BannerSlide[];
      }
    }
  } catch (error) {
    console.warn('Firestore banner fetch notice:', error);
  }
  return null;
}

// Leaderboard Sync
export async function fetchLeaderboardFromFirestore(): Promise<LeaderboardEntry[]> {
  const path = 'leaderboard';
  try {
    const snap = await getDocs(collection(db, path));
    const list: LeaderboardEntry[] = [];
    snap.forEach((docItem) => {
      const data = docItem.data();
      if (data) {
        list.push({ ...data, id: data.id || docItem.id } as LeaderboardEntry);
      }
    });
    return list.filter(e => e && e.id != null);
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {}
    return [];
  }
}

export function getScopedLeaderboardDocId(entry: LeaderboardEntry): string {
  const safeId = String(entry.id || entry.entryId || 'entry').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!entry.contestId) return safeId.slice(0, 120);
  const safeContest = String(entry.contestId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeOwner = entry.ownerUid ? `__${String(entry.ownerUid).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}` : '';
  return `${safeContest}__${safeId}${safeOwner}`.slice(0, 120);
}

export async function saveLeaderboardEntryToFirestore(entry: LeaderboardEntry): Promise<void> {
  if (!entry || !entry.id || isFirestoreQuotaExceeded()) return;
  const docId = getScopedLeaderboardDocId(entry);
  const path = `leaderboard/${docId}`;
  try {
    await setDoc(doc(db, 'leaderboard', docId), {
      ...entry,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    console.warn(`Firestore leaderboard save notice (${path}):`, error);
  }
}

export function subscribeToLeaderboardFromFirestore(
  callback: (entries: LeaderboardEntry[]) => void
): () => void {
  if (isFirestoreQuotaExceeded()) return () => {};
  const path = 'leaderboard';
  return subscribeMultiplexedStream<LeaderboardEntry[]>(
    'leaderboard:all',
    'leaderboard:subscribe',
    (emitData, emitError) => {
      try {
        return onSnapshot(
          collection(db, path),
          (snap) => {
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'leaderboard:subscribe');
            const list: LeaderboardEntry[] = [];
            snap.forEach((docItem) => {
              const data = docItem.data();
              if (data && data.userName) {
                list.push({ ...data, id: data.id || docItem.id } as LeaderboardEntry);
              }
            });
            emitData(list.filter(e => e && e.id != null));
          },
          (error) => {
            handlePossibleQuotaError(error);
            recordFirestoreErrorTelemetry(error, 'subscribeToLeaderboardFromFirestore');
            emitError(error);
          }
        );
      } catch {
        return () => {};
      }
    },
    callback
  );
}

// Permanent Lifetime Retention for Tournament History / Activity Logs (never auto-pruned)
export const RETENTION_DAYS = 36500;
export const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function isWithinRetentionWindow(_submittedAt?: string): boolean {
  return true;
}

// Permanent lifetime retention: never auto-delete historical quiz attempts
export async function pruneExpiredUserQuizAttempts(_userId: string): Promise<void> {
  return;
}

function buildQuizAttemptResultFromDoc(
  docId: string,
  data: Record<string, any>,
  fallbackUserId: string,
  fallbackEmail: string
): QuizAttemptResult {
  const attId = data.attemptId || docId;
  return {
    attemptId: attId,
    entryId: data.entryId || '',
    userId: data.userId || fallbackUserId,
    ownerUid: data.ownerUid || data.userId || fallbackUserId,
    userEmail: data.userEmail || fallbackEmail,
    userName: data.userName,
    quizDate: data.quizDate || '',
    score: Number(data.score ?? 0),
    totalQuestions: Number(data.totalQuestions ?? 10),
    correctAnswers: data.correctAnswers !== undefined ? Number(data.correctAnswers) : undefined,
    wrongAnswers: data.wrongAnswers !== undefined ? Number(data.wrongAnswers) : undefined,
    accuracy: data.accuracy !== undefined ? Number(data.accuracy) : undefined,
    timeTakenSeconds: Number(data.timeTakenSeconds ?? 0),
    answers: data.answers || {},
    markedForReview: Array.isArray(data.markedForReview) ? data.markedForReview : [],
    rank: Number(data.rank ?? 1),
    totalParticipants: Number(data.totalParticipants ?? 1),
    rewardWon: data.rewardWon || '',
    rewardType: data.rewardType || 'none',
    rewardAmount: Number(data.rewardAmount ?? 0),
    finalPrizeRupees: data.finalPrizeRupees !== undefined ? Number(data.finalPrizeRupees) : Number(data.rewardAmount ?? 0),
    settlementStatus: data.settlementStatus || 'pending',
    provisionalPrizeRupees: data.provisionalPrizeRupees !== undefined ? Number(data.provisionalPrizeRupees) : undefined,
    payoutMessage: data.payoutMessage || undefined,
    selectedMessageOption: data.selectedMessageOption !== undefined ? Number(data.selectedMessageOption) : undefined,
    securityBreached: Boolean(data.securityBreached),
    securityBreachReason: data.securityBreachReason || undefined,
    securityIncidentId: data.securityIncidentId || undefined,
    securityDeviceInfo: data.securityDeviceInfo || undefined,
    securityDeviceModel: data.securityDeviceModel || undefined,
    securityReviewStatus: data.securityReviewStatus || undefined,
    securityReviewedBy: data.securityReviewedBy || undefined,
    securityReviewedAt: data.securityReviewedAt || undefined,
    securityReviewAction: data.securityReviewAction || undefined,
    securityReviewNote: data.securityReviewNote || undefined,
    title: data.title || 'Cash Tournament',
    submittedAt: data.submittedAt || new Date().toISOString(),
    contestId: data.contestId || data.competitionId || '',
    competitionId: data.competitionId || data.contestId || '',
    quizId: data.quizId || data.contestId || data.competitionId || ''
  } as QuizAttemptResult;
}

export async function recordQuizAttemptInFirestore(attempt: QuizAttemptResult): Promise<void> {
  if (!attempt || !attempt.attemptId || isFirestoreQuotaExceeded()) return;

  const currentUser = auth.currentUser;
  const resolvedUserId = attempt.userId || attempt.ownerUid || currentUser?.uid || '';
  const resolvedOwnerUid = attempt.ownerUid || attempt.userId || currentUser?.uid || '';
  const resolvedEmail = (attempt.userEmail || currentUser?.email || '').trim().toLowerCase();

  if (!resolvedOwnerUid && !resolvedUserId && !resolvedEmail) {
    return;
  }

  const resolvedContestId = attempt.contestId || attempt.competitionId || '';
  const resolvedCompetitionId = attempt.competitionId || attempt.contestId || '';
  const resolvedQuizId = attempt.quizId || resolvedContestId || '';

  const path = `quiz_attempts/${attempt.attemptId}`;
  try {
    await setDoc(doc(db, 'quiz_attempts', attempt.attemptId), {
      attemptId: attempt.attemptId,
      entryId: attempt.entryId || '',
      userId: resolvedUserId || resolvedOwnerUid,
      ownerUid: resolvedOwnerUid || resolvedUserId,
      userEmail: resolvedEmail,
      userName: attempt.userName || currentUser?.displayName || 'Contestant',
      contestId: resolvedContestId,
      competitionId: resolvedCompetitionId,
      quizId: resolvedQuizId,
      title: attempt.title || 'Cash Tournament',
      quizDate: attempt.quizDate || new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      submittedAt: attempt.submittedAt || new Date().toISOString(),
      score: attempt.score || 0,
      totalQuestions: attempt.totalQuestions || 10,
      ...(attempt.correctAnswers !== undefined ? { correctAnswers: attempt.correctAnswers } : {}),
      ...(attempt.wrongAnswers !== undefined ? { wrongAnswers: attempt.wrongAnswers } : {}),
      ...(attempt.accuracy !== undefined ? { accuracy: attempt.accuracy } : {}),
      answers: attempt.answers || {},
      markedForReview: attempt.markedForReview || [],
      timeTakenSeconds: attempt.timeTakenSeconds || 0,
      rank: attempt.rank || 1,
      totalParticipants: attempt.totalParticipants || 1,
      rewardWon: attempt.rewardWon || '',
      rewardType: attempt.rewardType || 'none',
      rewardAmount: attempt.rewardAmount || 0,
      finalPrizeRupees: attempt.finalPrizeRupees !== undefined ? attempt.finalPrizeRupees : (attempt.rewardAmount || 0),
      settlementStatus: attempt.settlementStatus || 'pending',
      provisionalPrizeRupees: attempt.provisionalPrizeRupees !== undefined ? attempt.provisionalPrizeRupees : 0,
      payoutMessage: attempt.payoutMessage || '',
      selectedMessageOption: attempt.selectedMessageOption || 0,
      securityBreached: Boolean(attempt.securityBreached),
      ...(attempt.securityBreachReason ? { securityBreachReason: attempt.securityBreachReason } : {}),
      ...(attempt.securityIncidentId ? { securityIncidentId: attempt.securityIncidentId } : {}),
      ...(attempt.securityDeviceInfo ? { securityDeviceInfo: attempt.securityDeviceInfo } : {}),
      ...(attempt.securityDeviceModel ? { securityDeviceModel: attempt.securityDeviceModel } : {}),
      ...(attempt.securityReviewStatus ? { securityReviewStatus: attempt.securityReviewStatus } : {}),
      ...(attempt.securityReviewedBy ? { securityReviewedBy: attempt.securityReviewedBy } : {}),
      ...(attempt.securityReviewedAt ? { securityReviewedAt: attempt.securityReviewedAt } : {}),
      ...(attempt.securityReviewAction ? { securityReviewAction: attempt.securityReviewAction } : {}),
      ...(attempt.securityReviewNote ? { securityReviewNote: attempt.securityReviewNote } : {})
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchUserQuizAttemptsFromFirestore(
  identifier: string | { ownerUid?: string; userId?: string; candidateUids?: string[]; userEmail?: string }
): Promise<QuizAttemptResult[]> {
  if (!identifier) return [];
  const path = 'quiz_attempts';
  const targetId = typeof identifier === 'string' ? identifier : (identifier.ownerUid || identifier.userId || auth.currentUser?.uid || '');
  const targetEmail = typeof identifier === 'object' && identifier.userEmail ? identifier.userEmail.trim().toLowerCase() : '';
  const candidateUids = Array.from(
    new Set(
      [
        targetId,
        typeof identifier === 'object' ? identifier.userId : '',
        ...(typeof identifier === 'object' && Array.isArray(identifier.candidateUids) ? identifier.candidateUids : [])
      ]
        .map((s) => (s || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 6);

  if (candidateUids.length === 0 && !targetEmail) return [];

  try {
    const listMap = new Map<string, QuizAttemptResult>();
    const tasks: Promise<void>[] = [];

    // 1. Query by ownerUid & userId across all candidate UIDs
    candidateUids.forEach((uid) => {
      tasks.push(
        getDocs(query(collection(db, path), where('ownerUid', '==', uid)))
          .then((snap) => {
            snap.forEach((docItem) => {
              const data = docItem.data() as Record<string, any> | undefined;
              if (data && (data.attemptId || docItem.id)) {
                const parsed = buildQuizAttemptResultFromDoc(docItem.id, data, uid, targetEmail);
                const existing = listMap.get(parsed.attemptId);
                if (!existing || (parsed.settlementStatus === 'settled' && existing.settlementStatus !== 'settled')) {
                  listMap.set(parsed.attemptId, parsed);
                }
              }
            });
          })
          .catch(() => {})
      );
      tasks.push(
        getDocs(query(collection(db, path), where('userId', '==', uid)))
          .then((snap) => {
            snap.forEach((docItem) => {
              const data = docItem.data() as Record<string, any> | undefined;
              if (data && (data.attemptId || docItem.id)) {
                const parsed = buildQuizAttemptResultFromDoc(docItem.id, data, uid, targetEmail);
                const existing = listMap.get(parsed.attemptId);
                if (!existing || (parsed.settlementStatus === 'settled' && existing.settlementStatus !== 'settled')) {
                  listMap.set(parsed.attemptId, parsed);
                }
              }
            });
          })
          .catch(() => {})
      );
    });

    // 2. Query by userEmail if present
    if (targetEmail) {
      tasks.push(
        getDocs(query(collection(db, path), where('userEmail', '==', targetEmail)))
          .then((snap2) => {
            snap2.forEach((docItem) => {
              const data = docItem.data() as Record<string, any> | undefined;
              if (data && (data.attemptId || docItem.id)) {
                const parsed = buildQuizAttemptResultFromDoc(docItem.id, data, targetId, targetEmail);
                const existing = listMap.get(parsed.attemptId);
                if (!existing || (parsed.settlementStatus === 'settled' && existing.settlementStatus !== 'settled')) {
                  listMap.set(parsed.attemptId, parsed);
                }
              }
            });
          })
          .catch(() => {})
      );
    }

    await Promise.all(tasks);

    const list = Array.from(listMap.values());
    list.sort((a, b) => {
      const timeA = new Date(a.submittedAt || 0).getTime();
      const timeB = new Date(b.submittedAt || 0).getTime();
      return timeB - timeA;
    });
    return list;
  } catch (error) {
    console.warn('Could not fetch quiz attempts from Firestore:', error);
    return [];
  }
}

export function subscribeToUserQuizAttempts(
  identifier: string | { ownerUid?: string; userId?: string; userEmail?: string },
  onUpdate: (attempts: QuizAttemptResult[]) => void
): () => void {
  if (!identifier || isFirestoreQuotaExceeded()) return () => {};
  const path = 'quiz_attempts';
  const rawOwnerUid = typeof identifier === 'string' ? identifier : (identifier.ownerUid || '');
  const rawUserId = typeof identifier === 'string' ? identifier : (identifier.userId || '');
  const targetId = (rawOwnerUid || rawUserId || auth.currentUser?.uid || '').trim();
  const distinctUserId = (rawUserId && rawUserId !== targetId) ? rawUserId.trim() : '';
  const targetEmail = (typeof identifier === 'object' && identifier.userEmail ? identifier.userEmail : '').trim().toLowerCase();

  if (!targetId && !distinctUserId && !targetEmail) return () => {};

  const streamKey = `quiz_attempts:${targetId}:${distinctUserId}:${targetEmail}`;
  return subscribeMultiplexedStream<QuizAttemptResult[]>(
    streamKey,
    'quiz_attempts:subscribe',
    (emitData) => {
      let isDisposed = false;
      const unsubs: Array<() => void> = [];
      const bucketMaps: Array<Map<string, QuizAttemptResult>> = [];
      const seenSpecs = new Set<string>();

      const emitMerged = () => {
        if (isDisposed) return;
        const merged = new Map<string, QuizAttemptResult>();
        bucketMaps.forEach((bucket) => {
          bucket.forEach((val, key) => {
            const existing = merged.get(key);
            if (!existing) {
              merged.set(key, val);
            } else {
              const existingSettled = existing.settlementStatus === 'settled';
              const nextSettled = val.settlementStatus === 'settled';
              if (nextSettled && !existingSettled) {
                merged.set(key, val);
              } else if (nextSettled === existingSettled) {
                merged.set(key, { ...existing, ...val });
              }
            }
          });
        });
        const list = Array.from(merged.values()).sort((a, b) => {
          const timeA = new Date(a.submittedAt || 0).getTime();
          const timeB = new Date(b.submittedAt || 0).getTime();
          return timeB - timeA;
        });
        emitData(list);
      };

      const attachAttemptQuery = (field: 'ownerUid' | 'userId' | 'userEmail', value: string) => {
        const specKey = `${field}::${value}`;
        if (!value || seenSpecs.has(specKey)) return;
        seenSpecs.add(specKey);
        const bucket = new Map<string, QuizAttemptResult>();
        bucketMaps.push(bucket);
        const unsub = onSnapshot(
          query(collection(db, path), where(field, '==', value)),
          (snap: any) => {
            if (isDisposed) return;
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'quiz_attempts:subscribe');
            bucket.clear();
            snap.forEach((docItem: any) => {
              const data = docItem.data() as Record<string, any> | undefined;
              if (!data) return;
              const matchesUser =
                (targetId && (data.userId === targetId || data.ownerUid === targetId)) ||
                (distinctUserId && (data.userId === distinctUserId || data.ownerUid === distinctUserId)) ||
                (targetEmail && data.userEmail && String(data.userEmail).trim().toLowerCase() === targetEmail);
              if (!matchesUser) return;
              const parsed = buildQuizAttemptResultFromDoc(docItem.id, data, targetId || distinctUserId, targetEmail);
              if (parsed && parsed.attemptId) {
                bucket.set(parsed.attemptId, parsed);
              }
            });
            emitMerged();
          },
          (err: any) => {
            handlePossibleQuotaError(err);
            recordFirestoreErrorTelemetry(err, 'subscribeToUserQuizAttempts');
            console.warn('Quiz attempts subscription notice:', err);
          }
        );
        unsubs.push(unsub);
      };

      try {
        if (targetId) {
          attachAttemptQuery('ownerUid', targetId);
          attachAttemptQuery('userId', targetId);
        }
        if (distinctUserId) {
          attachAttemptQuery('userId', distinctUserId);
        }
        if (targetEmail) {
          attachAttemptQuery('userEmail', targetEmail);
        }
      } catch (err) {
        console.warn('Quiz attempts setup notice:', err);
      }

      return () => {
        isDisposed = true;
        unsubs.forEach((fn) => {
          try {
            fn();
          } catch {}
        });
      };
    },
    onUpdate
  );
}

function normalizeCandidateUids(ownerUid?: string | string[], extraUid?: string): string[] {
  const rawList = Array.isArray(ownerUid) ? ownerUid : (ownerUid ? [ownerUid] : []);
  if (extraUid) rawList.push(extraUid);
  const out = new Set<string>();
  rawList.forEach((v) => {
    const clean = String(v || '').trim();
    if (clean) out.add(clean);
  });
  return Array.from(out);
}

function doesFinancialRecordBelongToUser(
  item: { userEmail?: string; email?: string; ownerUid?: string; userId?: string },
  candidateUids: string[],
  cleanTargetEmail: string
): boolean {
  if (!item) return false;
  const itemEmail = String(item.userEmail || item.email || '').trim().toLowerCase();
  if (cleanTargetEmail && itemEmail && itemEmail !== cleanTargetEmail) {
    return false;
  }
  if (cleanTargetEmail && itemEmail === cleanTargetEmail) {
    return true;
  }
  const itemOwnerUid = String(item.ownerUid || '').trim();
  const itemUserId = String(item.userId || '').trim();
  const stripUsr = (v: string) => v.replace(/^usr-/, '');
  return candidateUids.some((uid) => {
    if (!uid) return false;
    const stripped = stripUsr(uid);
    return (
      (itemOwnerUid && (itemOwnerUid === uid || stripUsr(itemOwnerUid) === stripped)) ||
      (itemUserId && (itemUserId === uid || stripUsr(itemUserId) === stripped))
    );
  });
}

function normalizeDepositRecordFromFirestore(docId: string, data: Record<string, any>): DepositRequest {
  const id = String(data.id || docId).trim();
  const normalizedStatus = String(data.status || 'pending').trim().toLowerCase() as DepositRequest['status'];
  return {
    ...data,
    id,
    requestId: String(data.requestId || id).trim(),
    firestoreDocId: docId,
    status: normalizedStatus
  } as DepositRequest;
}

function getDepositSortTimeMs(d: DepositRequest): number {
  return parseTransactionTimeMs(d.timestamp, d.createdAt || d.updatedAt, d.date);
}

function sortDepositsNewestFirst(list: DepositRequest[]): DepositRequest[] {
  return [...list].sort((a, b) => getDepositSortTimeMs(b) - getDepositSortTimeMs(a));
}

const REST_FALLBACK_TTL_MS = 60_000;
let depositsRestCache: { data: DepositRequest[]; ts: number } | null = null;
let depositsRestInFlight: Promise<{ deposits: DepositRequest[]; ok: boolean }> | null = null;

export function clearDepositsRestCache(): void {
  depositsRestCache = null;
}

async function fetchAllDepositsViaRestFallback(options?: {
  bypassCache?: boolean;
  candidateUids?: string[];
  userEmail?: string;
}): Promise<{ deposits: DepositRequest[]; ok: boolean }> {
  if (!options?.bypassCache && isFirestoreQuotaExceeded()) {
    return { deposits: depositsRestCache?.data || [], ok: false };
  }
  if (options?.bypassCache) {
    depositsRestCache = null;
  }

  const cleanEmail = (options?.userEmail || '').trim().toLowerCase();
  const scopedUids = Array.isArray(options?.candidateUids) ? options!.candidateUids.filter(Boolean) : [];
  const isScoped = Boolean(cleanEmail || scopedUids.length > 0);
  const now = Date.now();

  if (!isScoped && depositsRestCache && now - depositsRestCache.ts < REST_FALLBACK_TTL_MS) {
    recordFirestoreTelemetry('cache_hit', 1, 'deposits:restCache');
    return { deposits: depositsRestCache.data, ok: true };
  }
  if (!isScoped && depositsRestInFlight) {
    recordFirestoreTelemetry('cache_hit', 1, 'deposits:restInFlight');
    return depositsRestInFlight;
  }

  const exec = async (): Promise<{ deposits: DepositRequest[]; ok: boolean }> => {
    try {
      if (typeof fetch === 'undefined') return { deposits: [], ok: false };

      const currentUser = auth.currentUser;
      const isSignedAdmin = isFirebaseVerifiedAdmin(currentUser) || isFirebaseVerifiedAdmin(adminAuth.currentUser);
      if (isScoped && !isSignedAdmin) {
        const executeScopedRestRunQuery = async (
          useAuthHeader: boolean,
          forceRefresh = false
        ): Promise<{ deposits: DepositRequest[]; ok: boolean; authRejected?: boolean }> => {
          let headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (useAuthHeader && currentUser) {
            try {
              const token = await currentUser.getIdToken(forceRefresh).catch(() => '');
              if (token) headers['Authorization'] = `Bearer ${token}`;
            } catch {}
          }
          const runFieldQuery = (fieldPath: string, value: string) =>
            fetch(`${getFirestoreRestBase()}:runQuery`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                structuredQuery: {
                  from: [{ collectionId: 'deposits' }],
                  where: {
                    fieldFilter: {
                      field: { fieldPath },
                      op: 'EQUAL',
                      value: { stringValue: value }
                    }
                  },
                  limit: 100
                }
              })
            }).catch(() => null);

          const queries: Promise<Response | null>[] = [];
          const authEmail = (currentUser?.email || '').trim().toLowerCase();
          const authMatches = Boolean(currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));

          if (useAuthHeader && currentUser && authMatches) {
            queries.push(runFieldQuery('ownerUid', currentUser.uid));
            queries.push(runFieldQuery('userId', currentUser.uid));
            if (authEmail) {
              queries.push(runFieldQuery('userEmail', authEmail));
              queries.push(runFieldQuery('email', authEmail));
            }
          } else {
            if (cleanEmail) {
              queries.push(runFieldQuery('userEmail', cleanEmail));
              queries.push(runFieldQuery('email', cleanEmail));
            }
            scopedUids.slice(0, 3).forEach((uid) => {
              queries.push(runFieldQuery('ownerUid', uid));
              queries.push(runFieldQuery('userId', uid));
            });
          }

          if (queries.length === 0) return { deposits: [], ok: false };
          const responses = await Promise.all(queries);
          const scopedMap = new Map<string, DepositRequest>();
          let anyOk = false;
          let authRejected = false;
          for (const res of responses) {
            if (!res) continue;
            if (res.status === 429) {
              handlePossibleQuotaError(classifyRestHttpStatusError(429));
              continue;
            }
            if (res.status === 401 || res.status === 403) {
              authRejected = true;
              continue;
            }
            if (!res.ok) continue;
            anyOk = true;
            const rows = await res.json().catch(() => []);
            if (Array.isArray(rows)) {
              rows.forEach((row: any) => {
                if (!row?.document) return;
                const decoded = decodeFirestoreRestDoc(row.document);
                if (decoded && decoded.data) {
                  const item = normalizeDepositRecordFromFirestore(decoded.docId, decoded.data);
                  if (doesFinancialRecordBelongToUser(item, scopedUids, cleanEmail)) {
                    scopedMap.set(item.firestoreDocId || item.id, item);
                  }
                }
              });
            }
          }
          recordFirestoreTelemetry('read', Math.max(1, scopedMap.size), 'deposits:scopedRest');
          return {
            deposits: sortDepositsNewestFirst(Array.from(scopedMap.values())),
            ok: anyOk,
            authRejected
          };
        };

        const authEmail = (currentUser?.email || '').trim().toLowerCase();
        const authMatches = Boolean(currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));

        if (currentUser && authMatches) {
          let firstTry = await executeScopedRestRunQuery(true, false);
          if (!firstTry.ok && firstTry.authRejected) {
            firstTry = await executeScopedRestRunQuery(true, true);
          }
          if (firstTry.ok) {
            return { deposits: firstTry.deposits, ok: true };
          }
        } else if (!currentUser) {
          const anonTry = await executeScopedRestRunQuery(false, false);
          if (anonTry.ok) {
            return { deposits: anonTry.deposits, ok: true };
          }
        }
        return { deposits: [], ok: false };
      }

      const baseUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/deposits`;
      const map = new Map<string, DepositRequest>();
      let pageToken = '';
      for (let page = 0; page < 10; page++) {
        const url = pageToken
          ? `${baseUrl}?pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
          : `${baseUrl}?pageSize=300`;
        const res = await fetchFirestoreRestWithAuthRetry(url, { method: 'GET' }, isSignedAdmin);
        if (!res.ok) {
          if (res.status === 429) {
            handlePossibleQuotaError(classifyRestHttpStatusError(429));
          } else {
            recordFirestoreErrorTelemetry(classifyRestHttpStatusError(res.status), 'fetchAllDepositsViaRestFallback');
          }
          return { deposits: [], ok: false };
        }
        const json = await res.json();
        const docs = Array.isArray(json?.documents) ? json.documents : [];
        recordFirestoreTelemetry('read', Math.max(1, docs.length), 'deposits:restFallback');
        docs.forEach((docObj: any) => {
          const decoded = decodeFirestoreRestDoc(docObj);
          if (decoded && decoded.data) {
            const item = normalizeDepositRecordFromFirestore(decoded.docId, decoded.data);
            if (item.id) {
              map.set(decoded.docId || item.id, item);
            }
          }
        });
        pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
        if (!pageToken) break;
      }
      const list = sortDepositsNewestFirst(Array.from(map.values()));
      depositsRestCache = { data: list, ts: Date.now() };
      if (isScoped) {
        return {
          deposits: list.filter((item) => doesFinancialRecordBelongToUser(item, scopedUids, cleanEmail)),
          ok: true
        };
      }
      return { deposits: list, ok: true };
    } catch (err) {
      handlePossibleQuotaError(err);
      recordFirestoreErrorTelemetry(err, 'fetchAllDepositsViaRestFallback');
      return { deposits: [], ok: false };
    } finally {
      if (!isScoped) {
        depositsRestInFlight = null;
      }
    }
  };

  if (isScoped) {
    return exec();
  }
  depositsRestInFlight = exec();
  return depositsRestInFlight;
}

async function saveDepositViaRestFallback(deposit: DepositRequest, preferAdmin = false): Promise<boolean> {
  if (typeof fetch === 'undefined' || !deposit || !deposit.id) return false;
  try {
    const fields = encodeFirestoreRestFields(stripUndefinedFields({ ...deposit }));
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/deposits/${encodeURIComponent(deposit.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ fields })
      },
      preferAdmin
    );
    if (res.status === 429) {
      handlePossibleQuotaError(classifyRestHttpStatusError(429));
    }
    return res.ok;
  } catch {
    return false;
  }
}

async function resolveNonCollidingDepositId(
  preferredId: string,
  cleanEmail: string,
  resolvedOwnerUid: string,
  utrNumber?: string,
  createdAt?: string
): Promise<string> {
  const normalizedPreferred = String(preferredId || '').trim() || `QK-DEP-${1001}`;
  const cleanUtr = String(utrNumber || '').trim();
  const cleanCreatedAt = String(createdAt || '').trim();

  const tryAvailable = async (candidateId: string): Promise<boolean> => {
    try {
      const snap = await getDoc(doc(db, 'deposits', candidateId));
      if (!snap.exists()) {
        // Double-check REST in case local rules or cache missed anything
        return true;
      }
      const existing = snap.data() as DepositRequest;
      const existingEmail = (existing.userEmail || existing.email || '').trim().toLowerCase();
      const existingUid = (existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      const sameRequest =
        (cleanUtr && String(existing.utrNumber || '').trim() === cleanUtr) ||
        (cleanCreatedAt && String(existing.createdAt || '').trim() === cleanCreatedAt);
      return Boolean(sameOwner && sameRequest);
    } catch {
      // Permission-denied or unreadable doc indicates existing document belonging to another user
      const restExisting = await fetchDepositDocViaRest(candidateId);
      if (!restExisting) {
        return false;
      }
      const existing = restExisting.data as DepositRequest;
      const existingEmail = (existing.userEmail || existing.email || '').trim().toLowerCase();
      const existingUid = (existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      const sameRequest =
        (cleanUtr && String(existing.utrNumber || '').trim() === cleanUtr) ||
        (cleanCreatedAt && String(existing.createdAt || '').trim() === cleanCreatedAt);
      return Boolean(sameOwner && sameRequest);
    }
  };

  if (await tryAvailable(normalizedPreferred)) {
    return normalizedPreferred;
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const randSuffix = 100000 + Math.floor((Date.now() % 800000) + Math.random() * 99999);
    const candidate = `QK-DEP-${String(randSuffix).slice(0, 6)}`;
    if (await tryAvailable(candidate)) {
      return candidate;
    }
  }
  return `QK-DEP-${Date.now().toString().slice(-6)}`;
}

// Deposit Requests Cloud Database Sync
export async function saveDepositToFirestore(deposit: DepositRequest): Promise<void> {
  if (!deposit || !deposit.id || isFirestoreQuotaExceeded()) return;
  await waitForFirebaseAuthReady();
  const path = `deposits/${deposit.id}`;
  const cleanEmail = (deposit.userEmail || deposit.email || auth.currentUser?.email || '').trim().toLowerCase();
  const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  const authMatchesOwner = Boolean(auth.currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));
  const resolvedOwnerUid = (
    (authMatchesOwner && auth.currentUser?.uid) ||
    deposit.ownerUid ||
    deposit.userId ||
    (cleanEmail ? `usr-${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${deposit.id}`)
  ).trim();
  const persistentRequestId = deposit.requestId || deposit.id;

  const payload = stripUndefinedFields({
    id: deposit.id,
    requestId: persistentRequestId,
    ownerUid: resolvedOwnerUid,
    userId: resolvedOwnerUid,
    userName: deposit.userName || '',
    userEmail: cleanEmail,
    email: cleanEmail,
    phone: deposit.phone || '',
    upiId: deposit.upiId || '',
    amount: Number(deposit.amount),
    utrNumber: deposit.utrNumber || '',
    screenshotUrl: deposit.screenshotUrl || '',
    app: deposit.app || 'PhonePe',
    timestamp: deposit.timestamp || new Date().toISOString(),
    date: deposit.date || new Date().toISOString().split('T')[0],
    createdAt: deposit.createdAt || new Date().toISOString(),
    status: String(deposit.status || 'pending').trim().toLowerCase(),
    ...(deposit.walletCredited !== undefined ? { walletCredited: deposit.walletCredited } : (deposit.status === 'pending' ? { walletCredited: false } : {})),
    updatedAt: new Date().toISOString()
  });

  try {
    recordFirestoreTelemetry('write', 1);
    await setDoc(doc(db, 'deposits', deposit.id), payload, { merge: true });
    clearDepositsRestCache();

    const matchesCurrentAuthOwner = Boolean(
      auth.currentUser &&
      !isFirestoreQuotaExceeded() &&
      ((cleanEmail && authEmail === cleanEmail) || resolvedOwnerUid === auth.currentUser.uid)
    );
    if (matchesCurrentAuthOwner && auth.currentUser) {
      await setDoc(doc(db, 'users', auth.currentUser.uid), {
        pendingDepositId: payload.status === 'pending' ? deposit.id : null,
        pendingDepositStatus: payload.status,
        updatedAt: new Date().toISOString()
      }, { merge: true }).catch(() => {});
    }
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    const savedViaRest = await saveDepositViaRestFallback(payload as DepositRequest);
    if (savedViaRest) {
      clearDepositsRestCache();
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function submitDepositTransaction(
  deposit: DepositRequest,
  fallbackProfile?: Partial<UserProfile>
): Promise<{
  success: boolean;
  alreadyProcessed?: boolean;
  deposit?: DepositRequest;
  error?: string;
}> {
  if (!deposit || !deposit.id) {
    return { success: false, error: 'Invalid deposit request.' };
  }

  const amt = Number(deposit.amount);
  if (!Number.isFinite(amt) || amt < 100) {
    return { success: false, error: 'Minimum deposit amount is ₹100.' };
  }

  await waitForFirebaseAuthReady();

  const cleanEmail = (deposit.userEmail || deposit.email || fallbackProfile?.email || auth.currentUser?.email || '').trim().toLowerCase();
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  const authMatchesUser = Boolean(auth.currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));
  const authUid = authMatchesUser && auth.currentUser?.uid ? auth.currentUser.uid : '';
  const resolvedOwnerUid = (
    authUid ||
    deposit.ownerUid ||
    deposit.userId ||
    fallbackProfile?.uid ||
    fallbackProfile?.id ||
    (safeEmailDocId ? `usr-${safeEmailDocId}` : `usr-${deposit.id}`)
  ).trim();

  let safeScreenshotUrl = deposit.screenshotUrl || '';
  if (typeof safeScreenshotUrl === 'string' && safeScreenshotUrl.startsWith('data:image/') && safeScreenshotUrl.length > MAX_DATA_URL_LENGTH) {
    try {
      safeScreenshotUrl = await compressImage(safeScreenshotUrl, 900, 900, 0.65);
    } catch {}
  }

  const buildSavedDeposit = (finalId: string, nowIso: string): DepositRequest =>
    stripUndefinedFields({
      id: finalId,
      requestId: finalId === deposit.id ? (deposit.requestId || finalId) : finalId,
      ownerUid: resolvedOwnerUid,
      userId: resolvedOwnerUid,
      userName: deposit.userName || fallbackProfile?.name || '',
      userEmail: cleanEmail,
      email: cleanEmail,
      phone: deposit.phone || fallbackProfile?.mobile || '',
      upiId: deposit.upiId || fallbackProfile?.upiId || 'Contestant UPI',
      amount: amt,
      utrNumber: (deposit.utrNumber || '').trim(),
      screenshotUrl: safeScreenshotUrl,
      app: deposit.app || 'PhonePe',
      timestamp: deposit.timestamp || nowIso,
      date: deposit.date || nowIso.split('T')[0],
      createdAt: deposit.createdAt || nowIso,
      status: 'pending',
      walletCredited: false,
      updatedAt: nowIso
    });

  const targetDepositId = await resolveNonCollidingDepositId(
    deposit.id,
    cleanEmail,
    resolvedOwnerUid,
    deposit.utrNumber,
    deposit.createdAt
  );
  const dRef = doc(db, 'deposits', targetDepositId);

  try {
    recordFirestoreTelemetry('transaction', 1);
    const txResult = await runTransaction(db, async (tx) => {
      const dSnap = await tx.get(dRef).catch(() => null);
      if (dSnap && dSnap.exists()) {
        const existingD = dSnap.data() as DepositRequest;
        const existingEmail = (existingD?.userEmail || existingD?.email || '').trim().toLowerCase();
        const sameOwner =
          (cleanEmail && existingEmail === cleanEmail) ||
          (resolvedOwnerUid && (existingD?.ownerUid === resolvedOwnerUid || existingD?.userId === resolvedOwnerUid));
        if (sameOwner) {
          return {
            success: true,
            alreadyProcessed: true,
            deposit: normalizeDepositRecordFromFirestore(targetDepositId, existingD)
          };
        }
      }

      const nowIso = new Date().toISOString();
      const savedDeposit = buildSavedDeposit(targetDepositId, nowIso);
      tx.set(dRef, savedDeposit, { merge: true });

      if (authMatchesUser && auth.currentUser?.uid) {
        tx.set(
          doc(db, 'users', auth.currentUser.uid),
          {
            pendingDepositId: targetDepositId,
            pendingDepositStatus: 'pending',
            updatedAt: nowIso
          },
          { merge: true }
        );
      }

      return {
        success: true,
        alreadyProcessed: false,
        deposit: { ...savedDeposit, firestoreDocId: targetDepositId }
      };
    });

    clearFirestoreQuotaExceeded();
    clearDepositsRestCache();
    return txResult;
  } catch (error) {
    if (handlePossibleQuotaError(error)) {
      return {
        success: false,
        error: getFriendlyFirestoreErrorMessage(error, 'submit deposit request')
      };
    }

    const fallbackNowIso = new Date().toISOString();
    const finalId = await resolveNonCollidingDepositId(
      targetDepositId,
      cleanEmail,
      resolvedOwnerUid,
      deposit.utrNumber,
      deposit.createdAt
    );
    const fallbackSaved = buildSavedDeposit(finalId, fallbackNowIso);
    let persisted = false;

    try {
      await setDoc(doc(db, 'deposits', finalId), fallbackSaved, { merge: true });
      const verifySnap = await getDoc(doc(db, 'deposits', finalId)).catch(() => null);
      if (verifySnap && verifySnap.exists()) {
        persisted = true;
      }
    } catch {}

    if (!persisted) {
      persisted = await saveDepositViaRestFallback(fallbackSaved);
    }

    if (!persisted) {
      recordFirestoreErrorTelemetry(error, 'submitDepositTransaction', 'deposit_action_failed');
      return {
        success: false,
        error: 'Unable to save deposit request to Firestore. Please check your internet connection and try again.'
      };
    }

    clearDepositsRestCache();
    return {
      success: true,
      deposit: { ...fallbackSaved, firestoreDocId: finalId }
    };
  }
}

export async function updateDepositStatusInFirestore(depositId: string, status: 'pending' | 'approved' | 'rejected' | 'cancelled'): Promise<void> {
  if (!depositId) return;
  if (status === 'approved' || status === 'rejected' || status === 'cancelled') {
    const res = await processDepositApprovalTransaction(depositId, status);
    if (res.success) return;
  }
  const path = `deposits/${depositId}`;
  try {
    recordFirestoreTelemetry('write', 1);
    await setDoc(doc(db, 'deposits', depositId), {
      status,
      updatedAt: new Date().toISOString()
    }, { merge: true });
    clearDepositsRestCache();
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchDepositsWithStatusFromFirestore(
  ownerUid?: string | string[],
  userEmail?: string,
  options?: { bypassCache?: boolean }
): Promise<{
  deposits: DepositRequest[];
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
}> {
  if (!options?.bypassCache && isFirestoreQuotaExceeded()) {
    return {
      deposits: depositsRestCache?.data || [],
      ok: false,
      errorCode: 'RESOURCE_EXHAUSTED',
      errorMessage: 'Firestore quota exceeded. Please try again later.'
    };
  }

  await waitForFirebaseAuthReady();
  const currentUser = auth.currentUser;
  const adminCtx = getActiveAdminAuthContext();
  const cleanTargetEmail = (userEmail || '').trim().toLowerCase();
  const authEmail = (currentUser?.email || '').trim().toLowerCase();
  const authMatchesTarget = Boolean(currentUser && (!cleanTargetEmail || !authEmail || authEmail === cleanTargetEmail));
  const candidateUids = normalizeCandidateUids(ownerUid, authMatchesTarget ? currentUser?.uid : undefined);
  const isUserScopedRequest = Boolean(candidateUids.length > 0 || cleanTargetEmail);
  const isAdmin = !isUserScopedRequest && isFirebaseVerifiedAdmin(adminCtx.user);
  const targetDb = isAdmin ? adminCtx.firestore : db;
  const path = 'deposits';

  try {
    const map = new Map<string, DepositRequest>();

    if (isUserScopedRequest && !isFirebaseVerifiedAdmin(currentUser)) {
      const queryEmail = cleanTargetEmail || (authMatchesTarget ? authEmail : '');
      const sdkTasks: Promise<any>[] = [];
      let emailQueryIndex = -1;

      if (currentUser && authMatchesTarget) {
        sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', currentUser.uid))).catch(() => null));
        sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', currentUser.uid))).catch(() => null));
        if (queryEmail) {
          emailQueryIndex = sdkTasks.length;
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', queryEmail))).catch(() => null));
        }
      } else if (!currentUser) {
        if (queryEmail) {
          emailQueryIndex = sdkTasks.length;
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', queryEmail))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('email', '==', queryEmail))).catch(() => null));
        }
        candidateUids.slice(0, 3).forEach((uid) => {
          sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', uid))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', uid))).catch(() => null));
        });
      }

      const snapshots = sdkTasks.length > 0 ? await Promise.all(sdkTasks) : [];
      const anySnapSucceeded = snapshots.some((s) => s !== null);
      const emailSnapFailed = emailQueryIndex >= 0 && snapshots[emailQueryIndex] === null;

      snapshots.forEach((snap) => {
        if (!snap) return;
        recordFirestoreTelemetry('read', Math.max(1, snap.size), 'deposits:scopedFetch');
        snap.forEach((docItem: any) => {
          const data = docItem.data();
          if (data) {
            const item = normalizeDepositRecordFromFirestore(docItem.id, data);
            if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
              map.set(item.firestoreDocId || item.id, item);
            }
          }
        });
      });

      const needsRestSupplemental =
        !anySnapSucceeded ||
        emailSnapFailed ||
        !authMatchesTarget;

      let restOk = false;
      if (needsRestSupplemental) {
        const restResult = await fetchAllDepositsViaRestFallback({
          bypassCache: options?.bypassCache,
          candidateUids,
          userEmail: queryEmail
        });
        if (restResult.ok) {
          restOk = true;
          restResult.deposits.forEach((item) => {
            if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
              map.set(item.firestoreDocId || item.id, item);
            }
          });
        }
      }

      if (!anySnapSucceeded && !restOk) {
        return { deposits: [], ok: false, errorCode: 'PERMISSION_DENIED', errorMessage: 'Unable to fetch user deposits.' };
      }

      return { deposits: sortDepositsNewestFirst(Array.from(map.values())), ok: true };
    }

    try {
      const snap = await runWithTransientFirestoreBackoff(async () => {
        recordFirestoreTelemetry('read', 1, 'deposits:fetchAll');
        return await getDocs(collection(targetDb, path));
      }, { maxRetries: 1 });
      clearFirestoreQuotaExceeded();
      recordFirestoreTelemetry('read', Math.max(0, snap.size - 1), 'deposits:fetchAll');
      snap.forEach((docItem) => {
        const data = docItem.data();
        if (data) {
          const item = normalizeDepositRecordFromFirestore(docItem.id, data);
          if (!isUserScopedRequest || isAdmin || doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail)) {
            map.set(item.firestoreDocId || item.id, item);
          }
        }
      });
      return { deposits: sortDepositsNewestFirst(Array.from(map.values())), ok: true };
    } catch (listErr: any) {
      const listInfo = classifyFirestoreError(listErr);
      if (listInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
        handlePossibleQuotaError(listErr);
        throw listErr;
      }
      const restResult = await fetchAllDepositsViaRestFallback({
        bypassCache: options?.bypassCache,
        candidateUids: isUserScopedRequest && !isAdmin ? candidateUids : undefined,
        userEmail: isUserScopedRequest && !isAdmin ? cleanTargetEmail : undefined
      });
      if (restResult.ok) {
        const filtered = (!isUserScopedRequest || isAdmin)
          ? restResult.deposits
          : restResult.deposits.filter((item) => doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail));
        return { deposits: filtered, ok: true };
      }
      throw listErr;
    }
  } catch (error: any) {
    handlePossibleQuotaError(error);
    const info = recordFirestoreErrorTelemetry(error, 'fetchDepositsWithStatusFromFirestore');
    return {
      deposits: depositsRestCache?.data && !isUserScopedRequest ? depositsRestCache.data : [],
      ok: false,
      errorCode: info.canonicalCode,
      errorMessage: getFriendlyFirestoreErrorMessage(error, 'fetch deposits')
    };
  }
}

export async function fetchDepositsFromFirestore(ownerUid?: string | string[], userEmail?: string): Promise<DepositRequest[]> {
  const res = await fetchDepositsWithStatusFromFirestore(ownerUid, userEmail);
  return res.deposits;
}

export function subscribeToDepositsFromFirestore(
  callback: (deposits: DepositRequest[]) => void,
  ownerUid?: string | string[],
  userEmail?: string,
  onError?: (error: unknown) => void
): () => void {
  const path = 'deposits';
  const cleanTargetEmail = (userEmail || '').trim().toLowerCase();
  const baseCandidateUids = normalizeCandidateUids(ownerUid);
  const isUserScopedRequest = Boolean(baseCandidateUids.length > 0 || cleanTargetEmail);
  const streamKey = `deposits:${isUserScopedRequest ? `scoped:${baseCandidateUids.join(',')}:${cleanTargetEmail}` : 'admin_or_all'}`;

  return subscribeMultiplexedStream<DepositRequest[]>(
    streamKey,
    'deposits:subscribe',
    (emitData, emitError) => {
      let isDisposed = false;
      let activeUnsubs: (() => void)[] = [];
      let lastBoundAuthKey = '__unset__';
      let hasRunSingleRestFallback = false;
      let quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;

      const clearQuotaRetry = () => {
        if (quotaRetryTimer !== null) {
          clearTimeout(quotaRetryTimer);
          quotaRetryTimer = null;
        }
      };

      const cleanupActiveListeners = () => {
        clearQuotaRetry();
        activeUnsubs.forEach((fn) => {
          try {
            fn();
          } catch {}
        });
        activeUnsubs = [];
      };

      const attachListeners = () => {
        if (isDisposed) return;
        if (isFirestoreQuotaExceeded()) {
          cleanupActiveListeners();
          const remainingMs = Math.max(1500, QUOTA_COOLDOWN_MS - (Date.now() - quotaExceededTimestamp) + 300);
          quotaRetryTimer = setTimeout(() => {
            quotaRetryTimer = null;
            if (!isDisposed) {
              lastBoundAuthKey = '__unset__';
              attachListeners();
            }
          }, remainingMs);
          return;
        }
        const currentUser = auth.currentUser;
        const adminCtx = getActiveAdminAuthContext();
        const isAdmin = !isUserScopedRequest && isFirebaseVerifiedAdmin(adminCtx.user);

        // Do NOT attach un-scoped full-collection /deposits listener before Admin Google Auth is verified
        if (!isUserScopedRequest && !isAdmin) {
          lastBoundAuthKey = 'awaiting_verified_admin';
          cleanupActiveListeners();
          return;
        }

        const targetDb = isAdmin ? adminCtx.firestore : db;
        const nextAuthKey = isAdmin && adminCtx.user
          ? `admin:${adminCtx.user.uid}:${targetDb === adminDb ? 'admin' : 'primary'}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
          : (currentUser
              ? `${currentUser.uid}:${(currentUser.email || '').toLowerCase()}:user:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
              : `anon:${String(isAdmin)}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`);
        if (nextAuthKey === lastBoundAuthKey && activeUnsubs.length > 0) return;
        lastBoundAuthKey = nextAuthKey;
        hasRunSingleRestFallback = false;
        cleanupActiveListeners();

        const authEmail = (currentUser?.email || '').trim().toLowerCase();
        const authMatchesTarget = Boolean(currentUser && (!cleanTargetEmail || !authEmail || authEmail === cleanTargetEmail));
        const candidateUids = normalizeCandidateUids(baseCandidateUids, authMatchesTarget ? currentUser?.uid : undefined);

        try {
          if (isUserScopedRequest && !isFirebaseVerifiedAdmin(currentUser)) {
            const queryEmail = cleanTargetEmail || (authMatchesTarget ? authEmail : '');
            const bucketMaps: Map<string, DepositRequest>[] = [];
            const restBucket = new Map<string, DepositRequest>();

            const emitMerged = () => {
              if (isDisposed) return;
              const merged = new Map<string, DepositRequest>();
              restBucket.forEach((v, k) => merged.set(k, v));
              bucketMaps.forEach((m) => m.forEach((v, k) => merged.set(k, v)));
              emitData(sortDepositsNewestFirst(Array.from(merged.values())));
            };

            const runBoundedSingleRestCheck = () => {
              if (isDisposed || hasRunSingleRestFallback || isFirestoreQuotaExceeded()) return;
              hasRunSingleRestFallback = true;
              fetchAllDepositsViaRestFallback({
                candidateUids,
                userEmail: queryEmail
              }).then((res) => {
                if (isDisposed || !res.ok) return;
                restBucket.clear();
                res.deposits.forEach((item) => {
                  if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
                    restBucket.set(item.firestoreDocId || item.id, item);
                  }
                });
                emitMerged();
              }).catch(() => {});
            };

            const seenQuerySpecs = new Set<string>();
            const addQueryListener = (field: string, value: string, fallbackOnErr = false) => {
              const specKey = `${field}::${value}`;
              if (!value || seenQuerySpecs.has(specKey)) return;
              seenQuerySpecs.add(specKey);
              const bucket = new Map<string, DepositRequest>();
              bucketMaps.push(bucket);
              activeUnsubs.push(onSnapshot(query(collection(db, path), where(field, '==', value)), (snap: any) => {
                recordFirestoreTelemetry('read', Math.max(1, snap.size), 'deposits:scopedSubscribe');
                bucket.clear();
                snap.forEach((docItem: any) => {
                  const data = docItem.data();
                  if (data) {
                    const item = normalizeDepositRecordFromFirestore(docItem.id, data);
                    if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
                      bucket.set(item.firestoreDocId || item.id, item);
                    }
                  }
                });
                emitMerged();
              }, (err) => {
                if (handlePossibleQuotaError(err)) {
                  emitError(err);
                  return;
                }
                recordFirestoreErrorTelemetry(err, 'subscribeToDepositsFromFirestore');
                if (fallbackOnErr) {
                  runBoundedSingleRestCheck();
                }
              }));
            };

            if (currentUser && authMatchesTarget) {
              addQueryListener('ownerUid', currentUser.uid, true);
              addQueryListener('userId', currentUser.uid, false);
              if (queryEmail) {
                addQueryListener('userEmail', queryEmail, true);
              }
            } else if (!currentUser) {
              if (queryEmail) {
                addQueryListener('userEmail', queryEmail, true);
                addQueryListener('email', queryEmail, true);
              }
              candidateUids.slice(0, 3).forEach((uid, i) => {
                addQueryListener('ownerUid', uid, i === 0);
                addQueryListener('userId', uid, false);
              });
            } else {
              runBoundedSingleRestCheck();
            }
            return;
          }

          const unsubCollection = onSnapshot(collection(targetDb, path), (snap) => {
            if (isDisposed) return;
            clearFirestoreQuotaExceeded();
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'deposits:subscribe');
            const map = new Map<string, DepositRequest>();
            snap.forEach((docItem) => {
              const data = docItem.data();
              if (data) {
                const item = normalizeDepositRecordFromFirestore(docItem.id, data);
                if (!isUserScopedRequest || isAdmin || doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail)) {
                  map.set(item.firestoreDocId || item.id, item);
                }
              }
            });
            const sorted = sortDepositsNewestFirst(Array.from(map.values()));
            if (!isUserScopedRequest) {
              depositsRestCache = { data: sorted, ts: Date.now() };
            }
            emitData(sorted);
          }, (err) => {
            if (handlePossibleQuotaError(err)) {
              emitError(err);
              return;
            }
            recordFirestoreErrorTelemetry(err, 'subscribeToDepositsFromFirestore');
            if (!isDisposed && !hasRunSingleRestFallback) {
              hasRunSingleRestFallback = true;
              fetchAllDepositsViaRestFallback({
                candidateUids: isUserScopedRequest && !isAdmin ? candidateUids : undefined,
                userEmail: isUserScopedRequest && !isAdmin ? cleanTargetEmail : undefined
              }).then((res) => {
                if (!isDisposed && res.ok) {
                  const filtered = (!isUserScopedRequest || isAdmin)
                    ? res.deposits
                    : res.deposits.filter((item) => doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail));
                  emitData(filtered);
                }
              }).catch(() => {});
            }
            emitError(err);
          });

          activeUnsubs.push(unsubCollection);
        } catch (err) {
          recordFirestoreErrorTelemetry(err, 'subscribeToDepositsFromFirestore');
          emitError(err);
        }
      };

      let unsubAuth: (() => void) | null = null;
      let unsubAdminAuth: (() => void) | null = null;
      waitForFirebaseAuthReady().then(() => {
        if (isDisposed) return;
        attachListeners();
        try {
          unsubAuth = onAuthStateChanged(auth, () => {
            attachListeners();
          });
        } catch {}
        try {
          unsubAdminAuth = onAuthStateChanged(adminAuth, () => {
            attachListeners();
          });
        } catch {}
      });

      return () => {
        isDisposed = true;
        cleanupActiveListeners();
        if (unsubAuth) {
          try {
            unsubAuth();
          } catch {}
        }
        if (unsubAdminAuth) {
          try {
            unsubAdminAuth();
          } catch {}
        }
      };
    },
    callback,
    onError
  );
}

export async function deleteDepositsFromFirestore(
  targets: Array<{ id: string; firestoreDocId?: string }>
): Promise<{
  ok: boolean;
  deletedIds: string[];
  failed: Array<{ id: string; error: string }>;
  error?: string;
}> {
  if (!Array.isArray(targets) || targets.length === 0) {
    return { ok: true, deletedIds: [], failed: [] };
  }

  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) {
    const authErr = `Authorized Admin Google sign-in required (${AUTHORIZED_ADMIN_EMAIL}) to permanently delete deposit records.`;
    return {
      ok: false,
      deletedIds: [],
      failed: targets.map((t) => ({ id: t.id, error: authErr })),
      error: authErr
    };
  }

  if (typeof adminCtx.user.getIdToken === 'function') {
    await adminCtx.user.getIdToken(false).catch(() => '');
  }

  const targetDb = adminCtx.firestore;
  const deletedIds: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];

  const deleteDepositDocRefViaSdkOrRest = async (docId: string): Promise<void> => {
    const docRef = doc(targetDb, 'deposits', docId);
    try {
      await runWithTransientFirestoreBackoff(async () => {
        await deleteDoc(docRef);
        recordFirestoreTelemetry('write', 1, 'deposits:delete');
      }, { maxRetries: 1 });
      return;
    } catch (sdkErr: any) {
      let activeErr = sdkErr;
      const initialInfo = classifyFirestoreError(activeErr);
      if (initialInfo.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
        try {
          await adminCtx.user.getIdToken(true);
          await deleteDoc(docRef);
          recordFirestoreTelemetry('write', 1, 'deposits:delete');
          return;
        } catch (retryErr) {
          activeErr = retryErr;
        }
      }

      const finalInfo = classifyFirestoreError(activeErr);
      if (finalInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
        handlePossibleQuotaError(activeErr);
        throw activeErr;
      }

      if (
        (finalInfo.canonicalCode === 'PERMISSION_DENIED' || finalInfo.canonicalCode === 'UNAUTHENTICATED') &&
        typeof fetch !== 'undefined'
      ) {
        const res = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}/deposits/${encodeURIComponent(docId)}`,
          { method: 'DELETE' },
          true
        );
        if (res.ok || res.status === 404) {
          recordFirestoreTelemetry('write', 1, 'deposits:restDelete');
          return;
        }
        const bodyText = await res.text().catch(() => '');
        const restErr = classifyRestHttpStatusError(res.status, bodyText);
        if (restErr.code === 'resource-exhausted') {
          handlePossibleQuotaError(restErr);
        }
        throw restErr;
      }

      throw activeErr;
    }
  };

  const resolveDepositDocIds = async (target: { id: string; firestoreDocId?: string }): Promise<string[]> => {
    const matchedDocIds = new Set<string>();
    const rawId = String(target.id || '').trim();
    const normId = rawId ? formatDepositId(rawId) : '';
    const directCandidates = Array.from(
      new Set([String(target.firestoreDocId || '').trim(), rawId, normId].filter(Boolean))
    );

    let readBlockedErr: any = null;

    for (const candidate of directCandidates) {
      try {
        const snap = await getDoc(doc(targetDb, 'deposits', candidate));
        recordFirestoreTelemetry('read', 1, 'deposits:resolveDelete');
        if (snap.exists()) {
          matchedDocIds.add(snap.id);
        }
      } catch (err: any) {
        const info = classifyFirestoreError(err);
        if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
          handlePossibleQuotaError(err);
          throw err;
        }
        if (info.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
          try {
            await adminCtx.user.getIdToken(true);
            const retrySnap = await getDoc(doc(targetDb, 'deposits', candidate));
            if (retrySnap.exists()) {
              matchedDocIds.add(retrySnap.id);
              continue;
            }
          } catch (retryErr) {
            readBlockedErr = retryErr;
          }
        } else {
          readBlockedErr = err;
        }
      }
    }

    if (matchedDocIds.size === 0) {
      for (const candidate of Array.from(new Set([rawId, normId].filter(Boolean)))) {
        for (const fieldPath of ['id', 'requestId'] as const) {
          try {
            const qSnap = await getDocs(
              query(collection(targetDb, 'deposits'), where(fieldPath, '==', candidate), limit(5))
            );
            recordFirestoreTelemetry('read', Math.max(1, qSnap.size), 'deposits:queryDelete');
            qSnap.forEach((d) => matchedDocIds.add(d.id));
          } catch (err: any) {
            const info = classifyFirestoreError(err);
            if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
              handlePossibleQuotaError(err);
              throw err;
            }
            if (!readBlockedErr) readBlockedErr = err;
          }
        }
      }
    }

    if (matchedDocIds.size === 0 && readBlockedErr) {
      for (const candidate of directCandidates) {
        const restFound = await findDepositByIdViaRest(candidate, true, { throwOnFatalError: true });
        if (restFound?.docId) {
          matchedDocIds.add(restFound.docId);
        }
      }
    }

    return Array.from(matchedDocIds);
  };

  for (const target of targets) {
    if (!target || !target.id) continue;
    try {
      const resolvedIds = await resolveDepositDocIds(target);
      for (const docId of resolvedIds) {
        await deleteDepositDocRefViaSdkOrRest(docId);
      }
      deletedIds.push(target.id);
    } catch (err: any) {
      handlePossibleQuotaError(err);
      recordFirestoreErrorTelemetry(err, 'deleteDepositsFromFirestore', 'deposit_action_failed');
      failed.push({
        id: target.id,
        error: getFriendlyFirestoreErrorMessage(err, `delete deposit ${formatDepositId(target.id)}`)
      });
    }
  }

  if (deletedIds.length > 0) {
    clearFirestoreQuotaExceeded();
    clearDepositsRestCache();
  }

  return {
    ok: failed.length === 0,
    deletedIds,
    failed,
    error: failed[0]?.error
  };
}

export async function deleteDepositFromFirestore(depositId: string): Promise<void> {
  const res = await deleteDepositsFromFirestore([{ id: depositId }]);
  if (!res.ok) {
    throw new Error(res.error || `Failed to delete deposit ${depositId} from Firestore.`);
  }
}

export async function saveDepositQrToFirestore(qrDataUrl: string): Promise<void> {
  if (!qrDataUrl || isFirestoreQuotaExceeded()) return;
  const path = 'settings/deposit_qr';
  try {
    await setDoc(doc(db, 'settings', 'deposit_qr'), {
      qrDataUrl,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchDepositQrFromFirestore(): Promise<string | null> {
  const path = 'settings/deposit_qr';
  try {
    const snap = await getDoc(doc(db, 'settings', 'deposit_qr'));
    if (snap.exists() && snap.data()?.qrDataUrl) {
      return snap.data().qrDataUrl as string;
    }
    return null;
  } catch (error) {
    return null;
  }
}

// Global Quiz Arena Timer Persistence & Realtime Cloud Lock
export async function saveQuizTimerToFirestore(seconds: number): Promise<void> {
  if (!seconds || seconds <= 0 || isFirestoreQuotaExceeded()) return;
  const path = 'settings/quiz_timer';
  try {
    await setDoc(doc(db, 'settings', 'quiz_timer'), {
      key: 'quiz_timer',
      seconds,
      data: seconds.toString(),
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchQuizTimerFromFirestore(): Promise<number | null> {
  const path = 'settings/quiz_timer';
  try {
    const snap = await getDoc(doc(db, 'settings', 'quiz_timer'));
    if (snap.exists()) {
      const data = snap.data();
      if (typeof data?.seconds === 'number' && data.seconds > 0) {
        return data.seconds;
      }
      if (data?.data) {
        const parsed = parseInt(data.data, 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
      }
    }
    return null;
  } catch (error) {
    return null;
  }
}

export function subscribeToQuizTimer(callback: (seconds: number) => void): () => void {
  return subscribeMultiplexedStream<number>(
    'settings:quiz_timer',
    'settings:quiz_timer',
    (emitData, emitError) => {
      try {
        return onSnapshot(
          doc(db, 'settings', 'quiz_timer'),
          (snap) => {
            recordFirestoreTelemetry('read', 1, 'settings:quiz_timer');
            if (snap.exists()) {
              const data = snap.data();
              if (typeof data?.seconds === 'number' && data.seconds > 0) {
                emitData(data.seconds);
              } else if (data?.data) {
                const parsed = parseInt(data.data, 10);
                if (!isNaN(parsed) && parsed > 0) emitData(parsed);
              }
            }
          },
          (err) => {
            handlePossibleQuotaError(err);
            recordFirestoreErrorTelemetry(err, 'subscribeToQuizTimer');
            emitError(err);
          }
        );
      } catch {
        return () => {};
      }
    },
    callback
  );
}

// Referral Program Configuration Persistence & Trusted Backend Referral Bridges
export async function fetchReferralProgramConfigFromFirestore(): Promise<ReferralProgramConfig> {
  if (typeof fetch !== 'undefined') {
    try {
      const res = await fetch('/api/referrals/config');
      if (res.ok) {
        const json = await res.json();
        if (json?.ok && json?.config) {
          return cacheReferralProgramConfig(normalizeReferralProgramConfig(json.config));
        }
      }
    } catch {
      // Fallback to Firestore client SDK
    }
  }
  if (isFirestoreQuotaExceeded()) {
    return getCachedReferralProgramConfig();
  }
  try {
    const snap = await getDoc(doc(db, 'settings', 'referral_program'));
    recordFirestoreTelemetry('read', 1, 'settings:referral_program');
    if (snap.exists()) {
      const data = snap.data() as any;
      const rawPayload = data?.config || data;
      const normalized = normalizeReferralProgramConfig(rawPayload);
      return cacheReferralProgramConfig(normalized);
    }
  } catch (error) {
    handlePossibleQuotaError(error);
  }
  return cacheReferralProgramConfig(DEFAULT_REFERRAL_PROGRAM_CONFIG);
}

export async function saveReferralProgramConfigToFirestore(
  nextConfig: ReferralProgramConfig,
  auditContext: { program: ReferralProgramType | 'system'; action: string; details: string }
): Promise<ReferralProgramConfig> {
  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) {
    throw new Error(`Authorized Admin Google sign-in (${AUTHORIZED_ADMIN_EMAIL}) required to update referral settings.`);
  }

  const normalizedBase = normalizeReferralProgramConfig(nextConfig);
  const idToken =
    typeof adminCtx.user.getIdToken === 'function'
      ? await adminCtx.user.getIdToken(false).catch(() => '')
      : '';

  if (typeof fetch !== 'undefined') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    const res = await fetch('/api/admin/referral-config', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ config: normalizedBase, auditContext })
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.ok && json?.config) {
      return cacheReferralProgramConfig(normalizeReferralProgramConfig(json.config));
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(json?.error || `Authorized Admin Google sign-in (${AUTHORIZED_ADMIN_EMAIL}) required.`);
    }
  }

  const nowIso = new Date().toISOString();
  const adminEmail = (adminCtx.user.email || AUTHORIZED_ADMIN_EMAIL).trim().toLowerCase();
  const auditEntry: ReferralAdminAuditEntry = {
    id: `REF-AUD-${Date.now()}`,
    timestamp: nowIso,
    adminEmail,
    program: auditContext.program,
    action: auditContext.action,
    details: auditContext.details
  };
  const finalConfig = normalizeReferralProgramConfig({
    ...normalizedBase,
    depositShare: {
      ...normalizedBase.depositShare,
      updatedAt: auditContext.program === 'deposit_share' ? nowIso : normalizedBase.depositShare.updatedAt,
      updatedBy: auditContext.program === 'deposit_share' ? adminEmail : normalizedBase.depositShare.updatedBy
    },
    fixedBonus: {
      ...normalizedBase.fixedBonus,
      updatedAt: auditContext.program === 'fixed_bonus' ? nowIso : normalizedBase.fixedBonus.updatedAt,
      updatedBy: auditContext.program === 'fixed_bonus' ? adminEmail : normalizedBase.fixedBonus.updatedBy
    },
    auditLogs: [auditEntry, ...(normalizedBase.auditLogs || [])].slice(0, 25),
    updatedAt: nowIso,
    updatedBy: adminEmail
  });

  if (isFirestoreQuotaExceeded()) {
    return cacheReferralProgramConfig(finalConfig);
  }

  const targetDb = adminCtx.firestore || db;
  await setDoc(
    doc(targetDb, 'settings', 'referral_program'),
    {
      key: 'referral_program',
      config: finalConfig,
      updatedAt: nowIso,
      updatedBy: adminEmail
    },
    { merge: true }
  );
  recordFirestoreTelemetry('write', 1, 'settings:referral_program');

  return cacheReferralProgramConfig(finalConfig);
}

export async function ensureUserReferralCodeViaBackend(params: {
  uid?: string;
  email?: string;
  customUserId?: string;
}): Promise<{ referralCode: string; referralLink: string; referrals: ReferralDetails } | null> {
  if (typeof fetch === 'undefined' || (!params.uid && !params.email)) return null;
  try {
    const res = await fetch('/api/referrals/ensure-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.ok && json?.referralCode && json?.referrals) {
      return {
        referralCode: json.referralCode,
        referralLink: json.referralLink,
        referrals: json.referrals as ReferralDetails
      };
    }
  } catch {
    // Non-blocking fallback handled cleanly by caller
  }
  return null;
}

export async function validateReferralCodeViaBackend(params: {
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
  if (typeof fetch === 'undefined' || !params.referralCode?.trim()) {
    return { valid: false, code: 'INVALID_CODE_FORMAT', message: 'Please enter a valid referral code.' };
  }
  try {
    const res = await fetch('/api/referrals/validate-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    const json = await res.json().catch(() => null);
    if (json && typeof json.valid === 'boolean') {
      return {
        valid: json.valid,
        referralCode: json.referralCode,
        code: json.code,
        message: json.message || (json.valid ? 'Referral Code Applied' : 'Invalid referral code.'),
        referrerNameMasked: json.referrerNameMasked
      };
    }
    return { valid: false, message: 'Unable to validate referral code.' };
  } catch {
    return { valid: false, message: 'Unable to validate referral code right now.' };
  }
}

export async function closeReferralClaimWindowViaBackend(params: {
  uid?: string;
  email?: string;
}): Promise<void> {
  if (typeof fetch === 'undefined' || (!params.uid && !params.email)) return;
  try {
    await fetch('/api/referrals/close-claim-window', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
  } catch {
    // Non-blocking finalization
  }
}

export async function bindReferralRelationViaBackend(params: {
  referralCode: string;
  referredUid?: string;
  referredEmail?: string;
  referredMobile?: string;
  referredName?: string;
  isNewRegistration?: boolean;
}): Promise<{ bound: boolean; code?: string; reason?: string; attributionId?: string }> {
  if (typeof fetch === 'undefined' || !params.referralCode?.trim()) {
    return { bound: false, reason: 'Unavailable' };
  }
  try {
    const res = await fetch('/api/referrals/bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    const json = await res.json().catch(() => null);
    return {
      bound: Boolean(json?.bound),
      code: json?.code,
      reason: json?.reason,
      attributionId: json?.attributionId
    };
  } catch {
    return { bound: false, reason: 'Network error' };
  }
}

export async function fetchUserReferralSummaryViaBackend(params: {
  uid?: string;
  email?: string;
}): Promise<{
  successfulReferralsCount: number;
  rewardsEarnedAmount: number;
  history: ReferralRecord[];
} | null> {
  if (typeof fetch === 'undefined' || (!params.uid && !params.email)) return null;
  try {
    const qs = new URLSearchParams();
    if (params.uid) qs.set('uid', params.uid);
    if (params.email) qs.set('email', params.email);
    const res = await fetch(`/api/referrals/user-summary?${qs.toString()}`);
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    if (json?.ok && Array.isArray(json.history)) {
      return {
        successfulReferralsCount: Number(json.successfulReferralsCount || 0),
        rewardsEarnedAmount: Number(json.rewardsEarnedAmount || 0),
        history: json.history as ReferralRecord[]
      };
    }
  } catch {
    // Fallback cleanly to profile data
  }
  return null;
}

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) {
    throw new Error(`Authorized Admin Google sign-in (${AUTHORIZED_ADMIN_EMAIL}) required.`);
  }
  const idToken =
    typeof adminCtx.user.getIdToken === 'function'
      ? await adminCtx.user.getIdToken(false).catch(() => '')
      : '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  return headers;
}

export async function fetchAdminReferralOverviewViaBackend(): Promise<{
  config: ReferralProgramConfig;
  attributions: ReferralAttributionRecord[];
  rewards: ReferralRewardLedgerRecord[];
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/referrals/admin/overview', {
    method: 'GET',
    headers,
    credentials: 'include'
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || 'Unable to load referral admin overview.');
  }
  return {
    config: cacheReferralProgramConfig(normalizeReferralProgramConfig(json.config)),
    attributions: Array.isArray(json.attributions) ? json.attributions : [],
    rewards: Array.isArray(json.rewards) ? json.rewards : []
  };
}

export async function approveReferralRewardViaBackend(rewardId: string): Promise<ReferralRewardLedgerRecord> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/referrals/admin/approve-reward', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ rewardId })
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok || !json?.reward) {
    throw new Error(json?.error || 'Failed to approve referral reward.');
  }
  return json.reward as ReferralRewardLedgerRecord;
}

export async function rejectReferralRewardViaBackend(
  rewardId: string,
  reason: string
): Promise<ReferralRewardLedgerRecord> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/referrals/admin/reject-reward', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ rewardId, reason })
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok || !json?.reward) {
    throw new Error(json?.error || 'Failed to reject referral reward.');
  }
  return json.reward as ReferralRewardLedgerRecord;
}

export async function payReferralRewardViaBackend(
  rewardId: string
): Promise<{ paid: boolean; alreadyPaid: boolean; reward: ReferralRewardLedgerRecord }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/referrals/admin/pay-reward', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ rewardId })
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok || !json?.reward) {
    throw new Error(json?.error || 'Failed to pay referral reward.');
  }
  return {
    paid: Boolean(json.paid),
    alreadyPaid: Boolean(json.alreadyPaid),
    reward: json.reward as ReferralRewardLedgerRecord
  };
}

export async function triggerReferralDepositEvaluationViaBackend(depositId: string): Promise<void> {
  if (typeof fetch === 'undefined' || !depositId) return;
  try {
    const adminCtx = getActiveAdminAuthContext();
    if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) return;
    const idToken =
      typeof adminCtx.user.getIdToken === 'function'
        ? await adminCtx.user.getIdToken(false).catch(() => '')
        : '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    await fetch('/api/referrals/evaluate-event', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ depositId })
    }).catch(() => {});
  } catch {
    // Non-blocking audit/evaluation hook
  }
}

function stripUndefinedFields<T extends Record<string, any>>(obj: T): T {
  const result: Record<string, any> = {};
  Object.keys(obj).forEach((key) => {
    const val = obj[key];
    if (val !== undefined) {
      result[key] = val;
    }
  });
  return result as T;
}

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(decodeFirestoreRestValue)
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    Object.keys(fields).forEach((k) => {
      out[k] = decodeFirestoreRestValue(fields[k]);
    });
    return out;
  }
  return undefined;
}

function encodeFirestoreRestValue(val: any): any {
  if (val === null) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((v) => v !== undefined).map((v) => encodeFirestoreRestValue(v))
      }
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    Object.keys(val).forEach((k) => {
      if (val[k] !== undefined) {
        fields[k] = encodeFirestoreRestValue(val[k]);
      }
    });
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function encodeFirestoreRestFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  Object.keys(obj).forEach((k) => {
    if (obj[k] !== undefined) {
      fields[k] = encodeFirestoreRestValue(obj[k]);
    }
  });
  return fields;
}

function decodeFirestoreRestDoc(docObj: any): { docId: string; updateTime?: string; data: Record<string, any> } | null {
  if (!docObj || !docObj.name) return null;
  const nameParts = String(docObj.name).split('/');
  const docId = nameParts[nameParts.length - 1] || '';
  const fields = docObj.fields || {};
  const data: Record<string, any> = {};
  Object.keys(fields).forEach((k) => {
    data[k] = decodeFirestoreRestValue(fields[k]);
  });
  return { docId, updateTime: docObj.updateTime, data };
}

function getFirestoreRestBase(): string {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
}

function getFirestoreRestDocPath(collectionName: string, docId: string): string {
  return `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${collectionName}/${docId}`;
}

async function fetchWithdrawalDocViaRest(
  docId: string,
  preferAdmin = false,
  options?: { throwOnFatalError?: boolean }
): Promise<{ docId: string; updateTime?: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !docId) return null;
  try {
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/withdrawals/${encodeURIComponent(docId)}`,
      { method: 'GET' },
      preferAdmin
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const typedErr = classifyRestHttpStatusError(res.status, bodyText);
      if (options?.throwOnFatalError && (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500)) {
        throw typedErr;
      }
      return null;
    }
    const json = await res.json();
    recordFirestoreTelemetry('read', 1, 'withdrawals:restDoc');
    return decodeFirestoreRestDoc(json);
  } catch (err) {
    if (options?.throwOnFatalError) throw err;
    return null;
  }
}

export async function findWithdrawalByIdViaRest(
  withdrawalId: string,
  preferAdmin = true,
  options?: { throwOnFatalError?: boolean }
): Promise<{ docId: string; updateTime?: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !withdrawalId) return null;
  const trimmed = withdrawalId.trim();
  const normUpper = formatWithdrawalId(trimmed);
  const directCandidates = Array.from(new Set([trimmed, normUpper].filter(Boolean)));

  for (const candidate of directCandidates) {
    const direct = await fetchWithdrawalDocViaRest(candidate, preferAdmin, options);
    if (direct) return direct;
  }

  // Fallback single-field REST queries across id and requestId (index-free & compositeFilter-free)
  try {
    for (const candidate of directCandidates) {
      for (const fieldPath of ['id', 'requestId'] as const) {
        const res = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}:runQuery`,
          {
            method: 'POST',
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'withdrawals' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath },
                    op: 'EQUAL',
                    value: { stringValue: candidate }
                  }
                },
                limit: 1
              }
            })
          },
          preferAdmin
        );
        if (!res.ok) {
          if (options?.throwOnFatalError && (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500)) {
            const bodyText = await res.text().catch(() => '');
            throw classifyRestHttpStatusError(res.status, bodyText);
          }
          continue;
        }
        const rows = await res.json();
        recordFirestoreTelemetry('read', 1, 'withdrawals:restFind');
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (row?.document) {
              return decodeFirestoreRestDoc(row.document);
            }
          }
        }
      }
    }
  } catch (err) {
    if (options?.throwOnFatalError) throw err;
  }
  return null;
}

async function saveWithdrawalViaRestFallback(w: WithdrawalRequest): Promise<boolean> {
  if (typeof fetch === 'undefined' || !w || !w.id) return false;
  try {
    const fields = encodeFirestoreRestFields(stripUndefinedFields({ ...w }));
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/withdrawals/${encodeURIComponent(w.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ fields })
      },
      false
    );
    if (res.status === 429) {
      handlePossibleQuotaError(classifyRestHttpStatusError(429));
    }
    if (res.ok) {
      recordFirestoreTelemetry('write', 1, 'withdrawals:restSave');
    }
    return res.ok;
  } catch {
    return false;
  }
}

async function fetchUserDocViaRest(
  docId: string,
  preferAdmin = true
): Promise<{ docId: string; updateTime?: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !docId) return null;
  try {
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/users/${encodeURIComponent(docId)}`,
      { method: 'GET' },
      preferAdmin
    );
    if (!res.ok) {
      if (res.status === 429) handlePossibleQuotaError(classifyRestHttpStatusError(429));
      return null;
    }
    const json = await res.json();
    recordFirestoreTelemetry('read', 1, 'users:restDoc');
    return decodeFirestoreRestDoc(json);
  } catch {
    return null;
  }
}

async function findUserDocsByEmailViaRest(
  email: string,
  preferAdmin = true
): Promise<Array<{ docId: string; updateTime?: string; data: Record<string, any> }>> {
  const clean = (email || '').trim().toLowerCase();
  if (typeof fetch === 'undefined' || !clean) return [];
  try {
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}:runQuery`,
      {
        method: 'POST',
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'users' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'email' },
                op: 'EQUAL',
                value: { stringValue: clean }
              }
            },
            limit: 5
          }
        })
      },
      preferAdmin
    );
    if (!res.ok) {
      if (res.status === 429) handlePossibleQuotaError(classifyRestHttpStatusError(429));
      return [];
    }
    const rows = await res.json();
    const out: Array<{ docId: string; updateTime?: string; data: Record<string, any> }> = [];
    if (Array.isArray(rows)) {
      rows.forEach((row) => {
        if (row?.document) {
          const decoded = decodeFirestoreRestDoc(row.document);
          if (decoded) out.push(decoded);
        }
      });
    }
    recordFirestoreTelemetry('read', Math.max(1, out.length), 'users:restEmailFind');
    return out;
  } catch {
    return [];
  }
}

export interface DepositTransactionResult {
  success: boolean;
  alreadyCredited?: boolean;
  alreadyResolved?: boolean;
  resolvedStatus?: DepositRequest['status'];
  credited?: boolean;
  creditedAmount?: number;
  newWalletBalance?: number;
  ownerEmail?: string;
  ownerUid?: string;
  reconciled?: boolean;
  errorCode?: CanonicalFirestoreErrorType;
  error?: string;
}

export interface DepositTransactionFallbackInfo {
  ownerUid?: string;
  userEmail?: string;
  amount?: number;
  firestoreDocId?: string;
  reconcileUncreditedApproved?: boolean;
  adminActorEmail?: string;
}

function resolveCandidateUserDocIdsForDeposit(
  targetEmail: string,
  targetUid: string,
  authMatchUid: string
): { safeEmailDocId: string; candidateIds: string[] } {
  const safeEmailDocId = targetEmail ? targetEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  const candidateIds = Array.from(
    new Set(
      [safeEmailDocId, targetUid, authMatchUid]
        .map((s) => (s || '').trim())
        .filter((s) => Boolean(s) && !s.startsWith('QK-USR-'))
    )
  );
  return { safeEmailDocId, candidateIds };
}

async function fetchDepositDocViaRest(
  docId: string,
  preferAdmin = true,
  options?: { throwOnFatalError?: boolean }
): Promise<{ docId: string; updateTime?: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !docId) return null;
  try {
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/deposits/${encodeURIComponent(docId)}`,
      { method: 'GET' },
      preferAdmin
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const typedErr = classifyRestHttpStatusError(res.status, bodyText);
      if (res.status === 429) handlePossibleQuotaError(typedErr);
      if (options?.throwOnFatalError && (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500)) {
        throw typedErr;
      }
      return null;
    }
    const json = await res.json();
    recordFirestoreTelemetry('read', 1, 'deposits:restDoc');
    return decodeFirestoreRestDoc(json);
  } catch (err) {
    if (options?.throwOnFatalError) throw err;
    return null;
  }
}

async function findDepositByIdViaRest(
  depositId: string,
  preferAdmin = true,
  options?: { throwOnFatalError?: boolean }
): Promise<{ docId: string; updateTime?: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !depositId) return null;
  const trimmed = depositId.trim();
  const normUpper = formatDepositId(trimmed);
  const directCandidates = Array.from(new Set([trimmed, normUpper].filter(Boolean)));

  for (const candidate of directCandidates) {
    const direct = await fetchDepositDocViaRest(candidate, preferAdmin, options);
    if (direct) return direct;
  }

  // Fallback single-field REST queries across id and requestId (index-free & compositeFilter-free)
  try {
    for (const candidate of directCandidates) {
      for (const fieldPath of ['id', 'requestId'] as const) {
        const res = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}:runQuery`,
          {
            method: 'POST',
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'deposits' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath },
                    op: 'EQUAL',
                    value: { stringValue: candidate }
                  }
                },
                limit: 1
              }
            })
          },
          preferAdmin
        );
        if (res.status === 429) {
          const typedErr = classifyRestHttpStatusError(429);
          handlePossibleQuotaError(typedErr);
          if (options?.throwOnFatalError) throw typedErr;
          return null;
        }
        if (!res.ok) {
          if (options?.throwOnFatalError && (res.status === 401 || res.status === 403 || res.status >= 500)) {
            const bodyText = await res.text().catch(() => '');
            throw classifyRestHttpStatusError(res.status, bodyText);
          }
          continue;
        }
        const rows = await res.json();
        recordFirestoreTelemetry('read', 1, 'deposits:restFind');
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (row?.document) {
              return decodeFirestoreRestDoc(row.document);
            }
          }
        }
      }
    }
  } catch (err) {
    if (options?.throwOnFatalError) throw err;
  }
  return null;
}

async function processDepositStatusViaRestFallback(
  depositId: string,
  nextStatus: 'approved' | 'rejected' | 'cancelled',
  fallbackInfo?: DepositTransactionFallbackInfo
): Promise<DepositTransactionResult> {
  if (typeof fetch === 'undefined') {
    return { success: false, errorCode: 'UNAVAILABLE', error: 'Network unavailable for Firestore REST sync.' };
  }

  try {
    const normDepId = formatDepositId(depositId);
    const lookupIds = Array.from(new Set([fallbackInfo?.firestoreDocId, depositId, normDepId].filter(Boolean) as string[]));
    let foundDoc: { docId: string; updateTime?: string; data: Record<string, any> } | null = null;
    for (const candidate of lookupIds) {
      foundDoc = await findDepositByIdViaRest(candidate, true, { throwOnFatalError: true });
      if (foundDoc) break;
    }

    if (!foundDoc) {
      const notFoundErr = createCodedFirestoreError('not-found', `Deposit ${normDepId || depositId} not found in Firestore.`, 404);
      recordFirestoreErrorTelemetry(notFoundErr, 'processDepositStatusViaRestFallback', 'deposit_action_failed');
      return { success: false, errorCode: 'NOT_FOUND', error: `Deposit ${normDepId || depositId} not found in Firestore.` };
    }

    const dData = foundDoc.data as DepositRequest;
    const currentStatus = String(dData?.status || 'pending').toLowerCase() as DepositRequest['status'];
    const alreadyCreditedFlag = Boolean(
      dData?.walletCredited === true ||
      dData?.creditedAt ||
      Number(dData?.walletCreditedAmount || 0) > 0
    );

    const targetEmail = String(dData?.userEmail || dData?.email || fallbackInfo?.userEmail || '').trim().toLowerCase();
    const targetUid = String(dData?.ownerUid || dData?.userId || fallbackInfo?.ownerUid || '').trim();
    const { safeEmailDocId, candidateIds } = resolveCandidateUserDocIdsForDeposit(targetEmail, targetUid, '');
    const adminCtx = getActiveAdminAuthContext();
    const actorEmail = (
      isFirebaseVerifiedAdmin(adminCtx.user)
        ? (adminCtx.user!.email || AUTHORIZED_ADMIN_EMAIL)
        : (fallbackInfo?.adminActorEmail || AUTHORIZED_ADMIN_EMAIL)
    ).trim().toLowerCase();

    if (nextStatus === 'approved') {
      if (currentStatus === 'approved' && alreadyCreditedFlag) {
        return {
          success: true,
          alreadyCredited: true,
          alreadyResolved: true,
          resolvedStatus: 'approved',
          credited: false,
          ownerEmail: targetEmail,
          ownerUid: targetUid
        };
      }
      if (currentStatus === 'rejected' || currentStatus === 'cancelled') {
        return {
          success: true,
          alreadyResolved: true,
          resolvedStatus: currentStatus,
          credited: false,
          ownerEmail: targetEmail,
          ownerUid: targetUid
        };
      }
      if (currentStatus === 'approved' && !fallbackInfo?.reconcileUncreditedApproved) {
        return {
          success: true,
          alreadyResolved: true,
          resolvedStatus: 'approved',
          credited: false,
          ownerEmail: targetEmail,
          ownerUid: targetUid
        };
      }

      const approvedAmount = Number(dData?.amount ?? fallbackInfo?.amount ?? 0);
      if (!Number.isFinite(approvedAmount) || approvedAmount <= 0) {
        return { success: false, errorCode: 'INVALID_ARGUMENT', error: `Invalid deposit amount for ${depositId}.` };
      }

      let userDocs = (await Promise.all(candidateIds.map((id) => fetchUserDocViaRest(id, true)))).filter(
        (d): d is { docId: string; updateTime?: string; data: Record<string, any> } => Boolean(d)
      );
      if (userDocs.length === 0 && targetEmail) {
        userDocs = await findUserDocsByEmailViaRest(targetEmail, true);
      }

      let freshestUserData: Record<string, any> | null = null;
      let freshestUpdatedMs = -1;
      userDocs.forEach((ud) => {
        const rawMs = new Date(ud.data?.updatedAt || 0).getTime();
        const ms = Number.isFinite(rawMs) ? rawMs : 0;
        if (!freshestUserData || ms >= freshestUpdatedMs) {
          freshestUserData = ud.data;
          freshestUpdatedMs = ms;
        }
      });

      const currentBal = Math.max(0, Number(freshestUserData?.walletBalance) || 0);
      const isReconcile = currentStatus === 'approved' && Boolean(fallbackInfo?.reconcileUncreditedApproved);
      if (isReconcile) {
        const played = Number(freshestUserData?.quizzesPlayed) || 0;
        const won = Number(freshestUserData?.totalWonAmount) || 0;
        if (currentBal > 0 || played > 0 || won > 0) {
          return {
            success: true,
            alreadyCredited: true,
            alreadyResolved: true,
            resolvedStatus: 'approved',
            credited: false,
            newWalletBalance: currentBal,
            ownerEmail: targetEmail,
            ownerUid: targetUid
          };
        }
      }

      const newWalletBalance = Math.max(0, currentBal + approvedAmount);
      const nowIso = new Date().toISOString();
      const canonicalDepId = dData?.id || foundDoc.docId || depositId;
      const writes: any[] = [
        {
          update: {
            name: getFirestoreRestDocPath('deposits', foundDoc.docId),
            fields: encodeFirestoreRestFields({
              status: 'approved',
              walletCredited: true,
              walletCreditedAmount: approvedAmount,
              creditedAt: nowIso,
              approvedAt: nowIso,
              adminActionBy: actorEmail,
              adminActionAt: nowIso,
              updatedAt: nowIso
            })
          },
          updateMask: {
            fieldPaths: ['status', 'walletCredited', 'walletCreditedAmount', 'creditedAt', 'approvedAt', 'adminActionBy', 'adminActionAt', 'updatedAt']
          },
          ...(foundDoc.updateTime ? { currentDocument: { updateTime: foundDoc.updateTime } } : {})
        }
      ];

      if (userDocs.length > 0) {
        userDocs.forEach((ud) => {
          writes.push({
            update: {
              name: getFirestoreRestDocPath('users', ud.docId),
              fields: encodeFirestoreRestFields({
                walletBalance: newWalletBalance,
                lastCreditedDepositId: canonicalDepId,
                pendingDepositId: null,
                pendingDepositStatus: 'approved',
                updatedAt: nowIso
              })
            },
            updateMask: { fieldPaths: ['walletBalance', 'lastCreditedDepositId', 'pendingDepositId', 'pendingDepositStatus', 'updatedAt'] },
            ...(ud.updateTime ? { currentDocument: { updateTime: ud.updateTime } } : {})
          });
        });
      } else if (safeEmailDocId) {
        writes.push({
          update: {
            name: getFirestoreRestDocPath('users', safeEmailDocId),
            fields: encodeFirestoreRestFields({
              email: targetEmail,
              name: dData?.userName || 'Player',
              mobile: dData?.phone || '',
              walletBalance: newWalletBalance,
              lastCreditedDepositId: canonicalDepId,
              pendingDepositId: null,
              pendingDepositStatus: 'approved',
              updatedAt: nowIso
            })
          },
          updateMask: { fieldPaths: ['email', 'name', 'mobile', 'walletBalance', 'lastCreditedDepositId', 'pendingDepositId', 'pendingDepositStatus', 'updatedAt'] }
        });
      }

      const commitRes = await runWithTransientFirestoreBackoff(
        async () => {
          const r = await fetchFirestoreRestWithAuthRetry(
            `${getFirestoreRestBase()}:commit`,
            {
              method: 'POST',
              body: JSON.stringify({ writes })
            },
            true
          );
          if (!r.ok && (r.status === 408 || r.status === 504)) {
            throw classifyRestHttpStatusError(r.status);
          }
          return r;
        },
        { maxRetries: 1 }
      );
      if (!commitRes.ok) {
        const errText = await commitRes.text().catch(() => '');
        const codedErr = classifyRestHttpStatusError(commitRes.status, errText);
        if (commitRes.status === 429) handlePossibleQuotaError(codedErr);
        const info = recordFirestoreErrorTelemetry(codedErr, 'processDepositStatusViaRestFallback', 'deposit_action_failed');
        return {
          success: false,
          errorCode: info.canonicalCode,
          error: getFriendlyFirestoreErrorMessage(codedErr, 'approve deposit')
        };
      }

      clearFirestoreQuotaExceeded();
      clearDepositsRestCache();
      recordFirestoreTelemetry('write', writes.length, 'deposits:restCommit');
      return {
        success: true,
        alreadyCredited: false,
        alreadyResolved: false,
        resolvedStatus: 'approved',
        credited: true,
        creditedAmount: approvedAmount,
        newWalletBalance,
        ownerEmail: targetEmail,
        ownerUid: targetUid,
        reconciled: isReconcile
      };
    }

    // Rejected or Cancelled
    if (currentStatus === 'approved' && alreadyCreditedFlag) {
      return {
        success: true,
        alreadyResolved: true,
        alreadyCredited: true,
        resolvedStatus: 'approved',
        credited: false,
        ownerEmail: targetEmail,
        ownerUid: targetUid
      };
    }
    if (currentStatus && currentStatus !== 'pending') {
      return {
        success: true,
        alreadyResolved: true,
        resolvedStatus: currentStatus,
        credited: false,
        ownerEmail: targetEmail,
        ownerUid: targetUid
      };
    }

    let userDocs = (await Promise.all(candidateIds.map((id) => fetchUserDocViaRest(id, true)))).filter(
      (d): d is { docId: string; updateTime?: string; data: Record<string, any> } => Boolean(d)
    );
    if (userDocs.length === 0 && targetEmail) {
      userDocs = await findUserDocsByEmailViaRest(targetEmail, true);
    }
    const nowIso = new Date().toISOString();
    const statusTimeKey = nextStatus === 'rejected' ? 'rejectedAt' : 'cancelledAt';
    const writes: any[] = [
      {
        update: {
          name: getFirestoreRestDocPath('deposits', foundDoc.docId),
          fields: encodeFirestoreRestFields({
            status: nextStatus,
            adminActionBy: actorEmail,
            adminActionAt: nowIso,
            [statusTimeKey]: nowIso,
            updatedAt: nowIso
          })
        },
        updateMask: { fieldPaths: ['status', 'adminActionBy', 'adminActionAt', statusTimeKey, 'updatedAt'] },
        ...(foundDoc.updateTime ? { currentDocument: { updateTime: foundDoc.updateTime } } : {})
      }
    ];
    userDocs.forEach((ud) => {
      writes.push({
        update: {
          name: getFirestoreRestDocPath('users', ud.docId),
          fields: encodeFirestoreRestFields({
            pendingDepositId: null,
            pendingDepositStatus: nextStatus,
            updatedAt: nowIso
          })
        },
        updateMask: { fieldPaths: ['pendingDepositId', 'pendingDepositStatus', 'updatedAt'] },
        ...(ud.updateTime ? { currentDocument: { updateTime: ud.updateTime } } : {})
      });
    });

    const commitRes = await runWithTransientFirestoreBackoff(
      async () => {
        const r = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}:commit`,
          {
            method: 'POST',
            body: JSON.stringify({ writes })
          },
          true
        );
        if (!r.ok && (r.status === 408 || r.status === 504)) {
          throw classifyRestHttpStatusError(r.status);
        }
        return r;
      },
      { maxRetries: 1 }
    );
    if (!commitRes.ok) {
      const errText = await commitRes.text().catch(() => '');
      const codedErr = classifyRestHttpStatusError(commitRes.status, errText);
      if (commitRes.status === 429) handlePossibleQuotaError(codedErr);
      const info = recordFirestoreErrorTelemetry(codedErr, 'processDepositStatusViaRestFallback', 'deposit_action_failed');
      return {
        success: false,
        errorCode: info.canonicalCode,
        error: getFriendlyFirestoreErrorMessage(codedErr, `${nextStatus} deposit`)
      };
    }

    clearFirestoreQuotaExceeded();
    clearDepositsRestCache();
    recordFirestoreTelemetry('write', writes.length, 'deposits:restCommit');
    return {
      success: true,
      alreadyResolved: false,
      resolvedStatus: nextStatus,
      credited: false,
      ownerEmail: targetEmail,
      ownerUid: targetUid
    };
  } catch (err: any) {
    const info = recordFirestoreErrorTelemetry(err, 'processDepositStatusViaRestFallback', 'deposit_action_failed');
    if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
      handlePossibleQuotaError(err);
    }
    return {
      success: false,
      errorCode: info.canonicalCode,
      error: getFriendlyFirestoreErrorMessage(err, `process deposit (${nextStatus})`)
    };
  }
}

export async function processDepositApprovalTransaction(
  depositId: string,
  nextStatus: 'approved' | 'rejected' | 'cancelled',
  fallbackInfo?: DepositTransactionFallbackInfo
): Promise<DepositTransactionResult> {
  if (!depositId) {
    return { success: false, errorCode: 'INVALID_ARGUMENT', error: 'Invalid deposit ID.' };
  }

  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if ((adminAuth.currentUser && !isFirebaseVerifiedAdmin(adminAuth.currentUser)) || (adminCtx.user && !isFirebaseVerifiedAdmin(adminCtx.user))) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: `Unauthorized Admin account. Only ${AUTHORIZED_ADMIN_EMAIL} can process deposits.`
    };
  }

  // Proactive non-blocking token readiness check (explicit Admin actions NEVER pre-abort on quota flag)
  if (adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
    await adminCtx.user.getIdToken(false).catch(() => '');
  }

  const targetDb = adminCtx.firestore;
  const normDepId = formatDepositId(depositId);
  const actorEmail = (
    isFirebaseVerifiedAdmin(adminCtx.user)
      ? (adminCtx.user!.email || AUTHORIZED_ADMIN_EMAIL)
      : (fallbackInfo?.adminActorEmail || AUTHORIZED_ADMIN_EMAIL)
  ).trim().toLowerCase();

  let activeDocId = (fallbackInfo?.firestoreDocId || depositId).trim();

  const executeSdkDepositTransaction = async (
    docIdToUse: string,
    extraUserDocIds: string[] = [],
    allowLazyEmailLookup = true
  ): Promise<DepositTransactionResult & { _missingDoc?: boolean; _needsEmailUserLookup?: string }> => {
    const dRef = doc(targetDb, 'deposits', docIdToUse);
    const fallbackEmail = (fallbackInfo?.userEmail || '').trim().toLowerCase();
    const fallbackUid = (fallbackInfo?.ownerUid || '').trim();
    const authMatchUidFallback =
      (auth.currentUser?.email || '').trim().toLowerCase() === fallbackEmail && auth.currentUser?.uid
        ? auth.currentUser.uid
        : '';

    return await runWithTransientFirestoreBackoff(async () => {
      recordFirestoreTelemetry('transaction', 1, `deposits:tx:${nextStatus}`);
      return await runTransaction(
        targetDb,
        async (tx): Promise<DepositTransactionResult & { _missingDoc?: boolean; _needsEmailUserLookup?: string }> => {
          const dSnap = await tx.get(dRef);
          if (!dSnap.exists()) {
            return {
              success: false,
              _missingDoc: true,
              errorCode: 'NOT_FOUND',
              error: `Deposit ${normDepId || depositId} not found in Firestore.`
            };
          }

          const dData = dSnap.data() as DepositRequest;
          const currentStatus = String(dData?.status || 'pending').toLowerCase() as DepositRequest['status'];
          const alreadyCreditedFlag = Boolean(
            dData?.walletCredited === true ||
            dData?.creditedAt ||
            Number(dData?.walletCreditedAmount || 0) > 0
          );

          const targetEmail = (dData?.userEmail || dData?.email || fallbackEmail || '').trim().toLowerCase();
          const targetUid = (dData?.ownerUid || dData?.userId || fallbackUid || '').trim();
          const authMatchUid =
            ((auth.currentUser?.email || '').trim().toLowerCase() === targetEmail && auth.currentUser?.uid)
              ? auth.currentUser.uid
              : authMatchUidFallback;

          const { safeEmailDocId, candidateIds } = resolveCandidateUserDocIdsForDeposit(
            targetEmail,
            targetUid,
            authMatchUid
          );
          const mergedCandidateIds = Array.from(new Set([...candidateIds, ...extraUserDocIds]));
          const candidateRefs = mergedCandidateIds.map((docId) => doc(targetDb, 'users', docId));
          const userSnaps = await Promise.all(candidateRefs.map((ref) => tx.get(ref).catch(() => null)));

          let freshestData: any = null;
          let freshestUpdatedMs = -1;
          const existingRefs: typeof candidateRefs = [];
          userSnaps.forEach((snap, idx) => {
            if (snap && snap.exists()) {
              existingRefs.push(candidateRefs[idx]);
              const u = snap.data();
              const rawMs = new Date(u?.updatedAt || 0).getTime();
              const ms = Number.isFinite(rawMs) ? rawMs : 0;
              if (!freshestData || ms >= freshestUpdatedMs) {
                freshestData = u;
                freshestUpdatedMs = ms;
              }
            }
          });

          // Lazy single email lookup ONLY if deterministic UID/safeEmail docs did not exist
          if (existingRefs.length === 0 && targetEmail && allowLazyEmailLookup) {
            return {
              success: false,
              _needsEmailUserLookup: targetEmail
            };
          }

          const currentBal = Math.max(0, Number(freshestData?.walletBalance) || 0);
          const nowIso = new Date().toISOString();

          if (nextStatus === 'approved') {
            if (currentStatus === 'approved' && alreadyCreditedFlag) {
              return {
                success: true,
                alreadyCredited: true,
                alreadyResolved: true,
                resolvedStatus: 'approved',
                credited: false,
                newWalletBalance: currentBal,
                ownerEmail: targetEmail,
                ownerUid: targetUid
              };
            }

            if (currentStatus === 'rejected' || currentStatus === 'cancelled') {
              return {
                success: true,
                alreadyResolved: true,
                resolvedStatus: currentStatus,
                credited: false,
                newWalletBalance: currentBal,
                ownerEmail: targetEmail,
                ownerUid: targetUid
              };
            }

            const isReconcile = currentStatus === 'approved' && !alreadyCreditedFlag;
            if (isReconcile && !fallbackInfo?.reconcileUncreditedApproved) {
              return {
                success: true,
                alreadyResolved: true,
                resolvedStatus: 'approved',
                credited: false,
                newWalletBalance: currentBal,
                ownerEmail: targetEmail,
                ownerUid: targetUid
              };
            }

            if (isReconcile) {
              const played = Number(freshestData?.quizzesPlayed) || 0;
              const won = Number(freshestData?.totalWonAmount) || 0;
              if (currentBal > 0 || played > 0 || won > 0) {
                return {
                  success: true,
                  alreadyCredited: true,
                  alreadyResolved: true,
                  resolvedStatus: 'approved',
                  credited: false,
                  newWalletBalance: currentBal,
                  ownerEmail: targetEmail,
                  ownerUid: targetUid
                };
              }
            }

            const approvedAmount = Number(dData?.amount ?? fallbackInfo?.amount ?? 0);
            if (!Number.isFinite(approvedAmount) || approvedAmount <= 0) {
              return {
                success: false,
                errorCode: 'INVALID_ARGUMENT',
                error: `Invalid deposit amount for ${depositId}.`
              };
            }

            const newWalletBalance = Math.max(0, currentBal + approvedAmount);
            const canonicalDepId = dData?.id || docIdToUse || depositId;

            tx.set(
              dRef,
              {
                status: 'approved',
                walletCredited: true,
                walletCreditedAmount: approvedAmount,
                creditedAt: nowIso,
                approvedAt: nowIso,
                adminActionBy: actorEmail,
                adminActionAt: nowIso,
                updatedAt: nowIso
              },
              { merge: true }
            );

            const targetUserRefs = existingRefs.length > 0
              ? existingRefs
              : (safeEmailDocId ? [doc(targetDb, 'users', safeEmailDocId)] : []);

            targetUserRefs.forEach((uRef) => {
              tx.set(
                uRef,
                {
                  ...(existingRefs.length === 0 && targetEmail
                    ? {
                        email: targetEmail,
                        name: dData?.userName || 'Player',
                        mobile: dData?.phone || '',
                        isRegistered: true
                      }
                    : {}),
                  walletBalance: newWalletBalance,
                  lastCreditedDepositId: canonicalDepId,
                  pendingDepositId: null,
                  pendingDepositStatus: 'approved',
                  updatedAt: nowIso
                },
                { merge: true }
              );
            });

            return {
              success: true,
              alreadyCredited: false,
              alreadyResolved: false,
              resolvedStatus: 'approved',
              credited: true,
              creditedAmount: approvedAmount,
              newWalletBalance,
              ownerEmail: targetEmail,
              ownerUid: targetUid,
              reconciled: isReconcile
            };
          }

          // Rejected or Cancelled
          if (currentStatus === 'approved' && alreadyCreditedFlag) {
            return {
              success: true,
              alreadyResolved: true,
              alreadyCredited: true,
              resolvedStatus: 'approved',
              credited: false,
              newWalletBalance: currentBal,
              ownerEmail: targetEmail,
              ownerUid: targetUid
            };
          }

          if (currentStatus && currentStatus !== 'pending') {
            return {
              success: true,
              alreadyResolved: true,
              resolvedStatus: currentStatus,
              credited: false,
              newWalletBalance: currentBal,
              ownerEmail: targetEmail,
              ownerUid: targetUid
            };
          }

          const statusTimeKey = nextStatus === 'rejected' ? 'rejectedAt' : 'cancelledAt';
          tx.set(
            dRef,
            {
              status: nextStatus,
              adminActionBy: actorEmail,
              adminActionAt: nowIso,
              [statusTimeKey]: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );

          existingRefs.forEach((uRef) => {
            tx.set(
              uRef,
              {
                pendingDepositId: null,
                pendingDepositStatus: nextStatus,
                updatedAt: nowIso
              },
              { merge: true }
            );
          });

          return {
            success: true,
            alreadyResolved: false,
            resolvedStatus: nextStatus,
            credited: false,
            ownerEmail: targetEmail,
            ownerUid: targetUid
          };
        }
      );
    }, { maxRetries: 2 });
  };

  const resolveAlternateDepositDocId = async (): Promise<string | null> => {
    if (normDepId && normDepId !== activeDocId) {
      const normSnap = await getDoc(doc(targetDb, 'deposits', normDepId)).catch(() => null);
      if (normSnap && normSnap.exists()) {
        return normDepId;
      }
    }
    const restMatch = await findDepositByIdViaRest(depositId, true, { throwOnFatalError: true });
    if (restMatch?.docId) return restMatch.docId;

    for (const candidate of Array.from(new Set([depositId.trim(), normDepId].filter(Boolean)))) {
      const byIdSnap = await getDocs(query(collection(targetDb, 'deposits'), where('id', '==', candidate), limit(1))).catch(() => null);
      if (byIdSnap && !byIdSnap.empty) return byIdSnap.docs[0].id;
      const byReqSnap = await getDocs(query(collection(targetDb, 'deposits'), where('requestId', '==', candidate), limit(1))).catch(() => null);
      if (byReqSnap && !byReqSnap.empty) return byReqSnap.docs[0].id;
    }
    return null;
  };

  try {
    let txRes = await executeSdkDepositTransaction(activeDocId, [], true);

    if (txRes._missingDoc) {
      const resolvedId = await resolveAlternateDepositDocId();
      if (resolvedId && resolvedId !== activeDocId) {
        activeDocId = resolvedId;
        txRes = await executeSdkDepositTransaction(activeDocId, [], true);
      }
    }

    if (txRes._needsEmailUserLookup) {
      const emailLookup = txRes._needsEmailUserLookup;
      let extraUserIds: string[] = [];
      const emailSnap = await getDocs(query(collection(targetDb, 'users'), where('email', '==', emailLookup), limit(5))).catch(() => null);
      if (emailSnap && !emailSnap.empty) {
        extraUserIds = emailSnap.docs.map((d) => d.id);
      } else {
        const restEmailDocs = await findUserDocsByEmailViaRest(emailLookup, true);
        extraUserIds = restEmailDocs.map((d) => d.docId).filter(Boolean);
      }
      txRes = await executeSdkDepositTransaction(activeDocId, extraUserIds, false);
    }

    const { _missingDoc: _, _needsEmailUserLookup: __, ...cleanResult } = txRes;
    if (cleanResult.success) {
      clearFirestoreQuotaExceeded();
      clearDepositsRestCache();
      recordFirestoreTelemetry('write', 2, `deposits:tx:${nextStatus}`);
      if (!cleanResult.alreadyResolved) {
        void triggerReferralDepositEvaluationViaBackend(activeDocId);
      }
    } else {
      recordFirestoreErrorTelemetry(
        new Error(cleanResult.error || 'Deposit transaction failed'),
        'processDepositApprovalTransaction',
        'deposit_action_failed'
      );
    }
    return cleanResult;
  } catch (error: any) {
    let activeError = error;
    const initialInfo = classifyFirestoreError(activeError);

    // Automatically refresh expired Firebase ID tokens once and retry SDK transaction before falling back
    if (initialInfo.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
      try {
        await adminCtx.user.getIdToken(true);
        const retryRes = await executeSdkDepositTransaction(activeDocId, [], false);
        const { _missingDoc: _, _needsEmailUserLookup: __, ...cleanRetryRes } = retryRes;
        if (cleanRetryRes.success) {
          clearFirestoreQuotaExceeded();
          clearDepositsRestCache();
          recordFirestoreTelemetry('write', 2, `deposits:tx:${nextStatus}`);
        }
        return cleanRetryRes;
      } catch (retryErr) {
        activeError = retryErr;
      }
    }

    const finalInfo = classifyFirestoreError(activeError);
    if (finalInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
      handlePossibleQuotaError(activeError);
      return {
        success: false,
        errorCode: 'RESOURCE_EXHAUSTED',
        error: getFriendlyFirestoreErrorMessage(activeError, 'process deposit')
      };
    }

    if (finalInfo.canonicalCode === 'PERMISSION_DENIED' || finalInfo.canonicalCode === 'UNAUTHENTICATED') {
      return await processDepositStatusViaRestFallback(depositId, nextStatus, {
        ...fallbackInfo,
        firestoreDocId: activeDocId,
        adminActorEmail: actorEmail
      });
    }

    recordFirestoreErrorTelemetry(activeError, 'processDepositApprovalTransaction', 'deposit_action_failed');
    console.warn('processDepositApprovalTransaction notice:', activeError);
    return {
      success: false,
      errorCode: finalInfo.canonicalCode,
      error: getFriendlyFirestoreErrorMessage(activeError, `process deposit (${nextStatus})`)
    };
  }
}

export async function reconcileUncreditedApprovedDeposit(
  depositId: string,
  fallbackInfo?: Omit<DepositTransactionFallbackInfo, 'reconcileUncreditedApproved'>
): Promise<DepositTransactionResult> {
  return processDepositApprovalTransaction(depositId, 'approved', {
    ...fallbackInfo,
    reconcileUncreditedApproved: true
  });
}

async function processWithdrawalStatusViaRestFallback(
  withdrawalId: string,
  nextStatus: 'approved' | 'rejected' | 'cancelled',
  fallbackInfo?: {
    ownerUid?: string;
    userEmail?: string;
    amount?: number;
    firestoreDocId?: string;
    adminActorEmail?: string;
  }
): Promise<{
  success: boolean;
  alreadyResolved?: boolean;
  resolvedStatus?: WithdrawalRequest['status'];
  payoutStatus?: WithdrawalRequest['payoutStatus'];
  adminActionBy?: string;
  adminActionAt?: string;
  refunded?: boolean;
  newWalletBalance?: number;
  errorCode?: CanonicalFirestoreErrorType;
  error?: string;
}> {
  if (typeof fetch === 'undefined') {
    return { success: false, errorCode: 'UNAVAILABLE', error: 'Network unavailable for Firestore REST sync.' };
  }

  try {
    const normWthId = formatWithdrawalId(withdrawalId);
    const lookupIds = Array.from(new Set([fallbackInfo?.firestoreDocId, withdrawalId, normWthId].filter(Boolean) as string[]));
    let foundDoc: { docId: string; updateTime?: string; data: Record<string, any> } | null = null;
    for (const candidate of lookupIds) {
      foundDoc = await findWithdrawalByIdViaRest(candidate, true, { throwOnFatalError: true });
      if (foundDoc) break;
    }

    if (!foundDoc) {
      const notFoundErr = createCodedFirestoreError('not-found', `Withdrawal ${normWthId || withdrawalId} not found in Firestore.`, 404);
      recordFirestoreErrorTelemetry(notFoundErr, 'processWithdrawalStatusViaRestFallback', 'withdrawal_action_failed');
      return { success: false, errorCode: 'NOT_FOUND', error: `Withdrawal ${normWthId || withdrawalId} not found in Firestore.` };
    }

    const wData = foundDoc.data as WithdrawalRequest;
    const currentStatus = String(wData?.status || 'pending').trim().toLowerCase() as WithdrawalRequest['status'];
    if (currentStatus && currentStatus !== 'pending') {
      return {
        success: true,
        alreadyResolved: true,
        resolvedStatus: currentStatus,
        payoutStatus: wData?.payoutStatus,
        refunded: false
      };
    }

    const targetEmail = String(wData?.userEmail || wData?.email || fallbackInfo?.userEmail || '').trim().toLowerCase();
    const safeEmailDocId = targetEmail ? targetEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    const targetUid = String(wData?.ownerUid || wData?.userId || fallbackInfo?.ownerUid || '').trim();
    const candidateUserIds = Array.from(
      new Set(
        [safeEmailDocId, targetUid]
          .map((s) => (s || '').trim())
          .filter((s) => Boolean(s) && !s.startsWith('QK-USR-'))
      )
    );

    let userDocs = (await Promise.all(candidateUserIds.map((id) => fetchUserDocViaRest(id, true)))).filter(
      (d): d is { docId: string; updateTime?: string; data: Record<string, any> } => Boolean(d)
    );
    if (userDocs.length === 0 && targetEmail) {
      userDocs = await findUserDocsByEmailViaRest(targetEmail, true);
    }

    let freshestUserData: Record<string, any> | null = null;
    let freshestUpdatedMs = -1;
    userDocs.forEach((ud) => {
      const rawMs = new Date(ud.data?.updatedAt || 0).getTime();
      const ms = Number.isFinite(rawMs) ? rawMs : 0;
      if (!freshestUserData || ms >= freshestUpdatedMs) {
        freshestUserData = ud.data;
        freshestUpdatedMs = ms;
      }
    });

    const nowIso = new Date().toISOString();
    const adminCtx = getActiveAdminAuthContext();
    const actorEmail = (
      isFirebaseVerifiedAdmin(adminCtx.user)
        ? (adminCtx.user!.email || AUTHORIZED_ADMIN_EMAIL)
        : (fallbackInfo?.adminActorEmail || AUTHORIZED_ADMIN_EMAIL)
    ).trim().toLowerCase();
    const writes: any[] = [];

    if (nextStatus === 'approved') {
      writes.push({
        update: {
          name: getFirestoreRestDocPath('withdrawals', foundDoc.docId),
          fields: encodeFirestoreRestFields({
            status: 'approved',
            payoutStatus: 'completed',
            walletDeducted: wData?.walletDeducted ?? true,
            adminActionBy: actorEmail,
            adminActionAt: nowIso,
            approvedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso
          })
        },
        updateMask: {
          fieldPaths: ['status', 'payoutStatus', 'walletDeducted', 'adminActionBy', 'adminActionAt', 'approvedAt', 'completedAt', 'updatedAt']
        },
        ...(foundDoc.updateTime ? { currentDocument: { updateTime: foundDoc.updateTime } } : {})
      });

      userDocs.forEach((ud) => {
        writes.push({
          update: {
            name: getFirestoreRestDocPath('users', ud.docId),
            fields: encodeFirestoreRestFields({
              activePendingWithdrawalId: '',
              updatedAt: nowIso
            })
          },
          updateMask: { fieldPaths: ['activePendingWithdrawalId', 'updatedAt'] },
          ...(ud.updateTime ? { currentDocument: { updateTime: ud.updateTime } } : {})
        });
      });

      const commitRes = await runWithTransientFirestoreBackoff(
        async () => {
          const r = await fetchFirestoreRestWithAuthRetry(
            `${getFirestoreRestBase()}:commit`,
            {
              method: 'POST',
              body: JSON.stringify({ writes })
            },
            true
          );
          if (!r.ok && (r.status === 408 || r.status === 504)) {
            throw classifyRestHttpStatusError(r.status);
          }
          return r;
        },
        { maxRetries: 1 }
      );
      if (!commitRes.ok) {
        const errText = await commitRes.text().catch(() => '');
        const codedErr = classifyRestHttpStatusError(commitRes.status, errText);
        if (commitRes.status === 429) handlePossibleQuotaError(codedErr);
        const info = recordFirestoreErrorTelemetry(codedErr, 'processWithdrawalStatusViaRestFallback', 'withdrawal_action_failed');
        return {
          success: false,
          errorCode: info.canonicalCode,
          error: getFriendlyFirestoreErrorMessage(codedErr, 'approve withdrawal')
        };
      }
      clearFirestoreQuotaExceeded();
      clearWithdrawalsRestCache();
      recordFirestoreTelemetry('write', writes.length, 'withdrawals:restCommit');
      return {
        success: true,
        alreadyResolved: false,
        resolvedStatus: 'approved',
        payoutStatus: 'completed',
        adminActionBy: actorEmail,
        adminActionAt: nowIso,
        refunded: false
      };
    }

    const alreadyRefunded = Boolean(wData?.walletRefunded);
    const wasDeducted = wData ? wData.walletDeducted !== false : true;
    const refundAmt = Math.max(
      0,
      Number(wData?.walletDeductedAmount ?? wData?.amount ?? fallbackInfo?.amount ?? 0) || 0
    );
    const shouldRefund = !alreadyRefunded && wasDeducted && refundAmt > 0;
    let newWalletBalance: number | undefined;
    const statusTimeKey = nextStatus === 'rejected' ? 'rejectedAt' : 'cancelledAt';

    writes.push({
      update: {
        name: getFirestoreRestDocPath('withdrawals', foundDoc.docId),
        fields: encodeFirestoreRestFields({
          status: nextStatus,
          payoutStatus: 'refunded',
          walletRefunded: shouldRefund ? true : Boolean(wData?.walletRefunded),
          adminActionBy: actorEmail,
          adminActionAt: nowIso,
          [statusTimeKey]: nowIso,
          updatedAt: nowIso
        })
      },
      updateMask: {
        fieldPaths: ['status', 'payoutStatus', 'walletRefunded', 'adminActionBy', 'adminActionAt', statusTimeKey, 'updatedAt']
      },
      ...(foundDoc.updateTime ? { currentDocument: { updateTime: foundDoc.updateTime } } : {})
    });

    if (shouldRefund && userDocs.length > 0) {
      const currentBal = Math.max(0, Number(freshestUserData?.walletBalance) || 0);
      newWalletBalance = Math.max(0, currentBal + refundAmt);
      userDocs.forEach((ud) => {
        writes.push({
          update: {
            name: getFirestoreRestDocPath('users', ud.docId),
            fields: encodeFirestoreRestFields({
              walletBalance: newWalletBalance,
              activePendingWithdrawalId: '',
              updatedAt: nowIso
            })
          },
          updateMask: { fieldPaths: ['walletBalance', 'activePendingWithdrawalId', 'updatedAt'] },
          ...(ud.updateTime ? { currentDocument: { updateTime: ud.updateTime } } : {})
        });
      });
    } else if (userDocs.length > 0) {
      userDocs.forEach((ud) => {
        writes.push({
          update: {
            name: getFirestoreRestDocPath('users', ud.docId),
            fields: encodeFirestoreRestFields({
              activePendingWithdrawalId: '',
              updatedAt: nowIso
            })
          },
          updateMask: { fieldPaths: ['activePendingWithdrawalId', 'updatedAt'] },
          ...(ud.updateTime ? { currentDocument: { updateTime: ud.updateTime } } : {})
        });
      });
    }

    const commitRes = await runWithTransientFirestoreBackoff(
      async () => {
        const r = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}:commit`,
          {
            method: 'POST',
            body: JSON.stringify({ writes })
          },
          true
        );
        if (!r.ok && (r.status === 408 || r.status === 504)) {
          throw classifyRestHttpStatusError(r.status);
        }
        return r;
      },
      { maxRetries: 1 }
    );
    if (!commitRes.ok) {
      const errText = await commitRes.text().catch(() => '');
      const codedErr = classifyRestHttpStatusError(commitRes.status, errText);
      if (commitRes.status === 429) handlePossibleQuotaError(codedErr);
      const info = recordFirestoreErrorTelemetry(codedErr, 'processWithdrawalStatusViaRestFallback', 'withdrawal_action_failed');
      return {
        success: false,
        errorCode: info.canonicalCode,
        error: getFriendlyFirestoreErrorMessage(codedErr, `${nextStatus} withdrawal`)
      };
    }

    clearFirestoreQuotaExceeded();
    clearWithdrawalsRestCache();
    recordFirestoreTelemetry('write', writes.length, 'withdrawals:restCommit');
    return {
      success: true,
      alreadyResolved: false,
      resolvedStatus: nextStatus,
      payoutStatus: 'refunded',
      adminActionBy: actorEmail,
      adminActionAt: nowIso,
      refunded: shouldRefund,
      newWalletBalance
    };
  } catch (err: any) {
    const info = recordFirestoreErrorTelemetry(err, 'processWithdrawalStatusViaRestFallback', 'withdrawal_action_failed');
    if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
      handlePossibleQuotaError(err);
    }
    return {
      success: false,
      errorCode: info.canonicalCode,
      error: getFriendlyFirestoreErrorMessage(err, `process withdrawal (${nextStatus})`)
    };
  }
}

let withdrawalsRestCache: { data: WithdrawalRequest[]; ts: number } | null = null;
let withdrawalsRestInFlight: Promise<{ withdrawals: WithdrawalRequest[]; ok: boolean }> | null = null;

export function clearWithdrawalsRestCache(): void {
  withdrawalsRestCache = null;
}

async function fetchAllWithdrawalsViaRestFallback(options?: {
  bypassCache?: boolean;
  candidateUids?: string[];
  userEmail?: string;
}): Promise<{ withdrawals: WithdrawalRequest[]; ok: boolean }> {
  if (!options?.bypassCache && isFirestoreQuotaExceeded()) {
    return { withdrawals: withdrawalsRestCache?.data || [], ok: false };
  }
  if (options?.bypassCache) {
    withdrawalsRestCache = null;
  }

  const cleanEmail = (options?.userEmail || '').trim().toLowerCase();
  const scopedUids = Array.isArray(options?.candidateUids) ? options!.candidateUids.filter(Boolean) : [];
  const isScoped = Boolean(cleanEmail || scopedUids.length > 0);
  const now = Date.now();

  if (!isScoped && withdrawalsRestCache && now - withdrawalsRestCache.ts < REST_FALLBACK_TTL_MS) {
    recordFirestoreTelemetry('cache_hit', 1, 'withdrawals:restCache');
    return { withdrawals: withdrawalsRestCache.data, ok: true };
  }
  if (!isScoped && withdrawalsRestInFlight) {
    recordFirestoreTelemetry('cache_hit', 1, 'withdrawals:restInFlight');
    return withdrawalsRestInFlight;
  }

  const exec = async (): Promise<{ withdrawals: WithdrawalRequest[]; ok: boolean }> => {
    try {
      if (typeof fetch === 'undefined') return { withdrawals: [], ok: false };

      const currentUser = auth.currentUser;
      const isSignedAdmin = isFirebaseVerifiedAdmin(currentUser) || isFirebaseVerifiedAdmin(adminAuth.currentUser);
      if (isScoped && !isSignedAdmin) {
        const executeScopedRestRunQuery = async (useAuthHeader: boolean, forceRefresh = false): Promise<{ withdrawals: WithdrawalRequest[]; ok: boolean; authRejected?: boolean }> => {
          let headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (useAuthHeader && currentUser) {
            try {
              const token = await currentUser.getIdToken(forceRefresh).catch(() => '');
              if (token) headers['Authorization'] = `Bearer ${token}`;
            } catch {}
          }
          const runFieldQuery = (fieldPath: string, value: string) =>
            fetch(`${getFirestoreRestBase()}:runQuery`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                structuredQuery: {
                  from: [{ collectionId: 'withdrawals' }],
                  where: {
                    fieldFilter: {
                      field: { fieldPath },
                      op: 'EQUAL',
                      value: { stringValue: value }
                    }
                  },
                  limit: 100
                }
              })
            }).catch(() => null);

          const queries: Promise<Response | null>[] = [];
          const authEmail = (currentUser?.email || '').trim().toLowerCase();
          const authMatches = Boolean(currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));

          if (useAuthHeader && currentUser && authMatches) {
            queries.push(runFieldQuery('ownerUid', currentUser.uid));
            queries.push(runFieldQuery('userId', currentUser.uid));
            if (authEmail) {
              queries.push(runFieldQuery('userEmail', authEmail));
              queries.push(runFieldQuery('email', authEmail));
            }
          } else {
            if (cleanEmail) {
              queries.push(runFieldQuery('userEmail', cleanEmail));
              queries.push(runFieldQuery('email', cleanEmail));
            }
            scopedUids.slice(0, 3).forEach((uid) => {
              queries.push(runFieldQuery('ownerUid', uid));
              queries.push(runFieldQuery('userId', uid));
            });
          }

          if (queries.length === 0) return { withdrawals: [], ok: false };

          const responses = await Promise.all(queries);
          const scopedMap = new Map<string, WithdrawalRequest>();
          let anyOk = false;
          let authRejected = false;
          for (const res of responses) {
            if (!res) continue;
            if (res.status === 429) {
              handlePossibleQuotaError(classifyRestHttpStatusError(429));
              continue;
            }
            if (res.status === 401 || res.status === 403) {
              authRejected = true;
              continue;
            }
            if (!res.ok) continue;
            anyOk = true;
            const rows = await res.json().catch(() => []);
            if (Array.isArray(rows)) {
              rows.forEach((row: any) => {
                if (!row?.document) return;
                const decoded = decodeFirestoreRestDoc(row.document);
                if (decoded && decoded.data) {
                  const item = normalizeWithdrawalRecordFromFirestore(decoded.docId, decoded.data);
                  if (doesFinancialRecordBelongToUser(item, scopedUids, cleanEmail)) {
                    scopedMap.set(item.firestoreDocId || item.id, item);
                  }
                }
              });
            }
          }
          recordFirestoreTelemetry('read', Math.max(1, scopedMap.size), 'withdrawals:scopedRest');
          return {
            withdrawals: sortWithdrawalsNewestFirst(Array.from(scopedMap.values())),
            ok: anyOk,
            authRejected
          };
        };

        const authEmail = (currentUser?.email || '').trim().toLowerCase();
        const authMatches = Boolean(currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));

        if (currentUser && authMatches) {
          let firstTry = await executeScopedRestRunQuery(true, false);
          if (!firstTry.ok && firstTry.authRejected) {
            firstTry = await executeScopedRestRunQuery(true, true);
          }
          if (firstTry.ok) {
            return { withdrawals: firstTry.withdrawals, ok: true };
          }
        } else if (!currentUser) {
          const anonTry = await executeScopedRestRunQuery(false, false);
          if (anonTry.ok) {
            return { withdrawals: anonTry.withdrawals, ok: true };
          }
        }
        return { withdrawals: [], ok: false };
      }

      const baseUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/withdrawals`;
      const map = new Map<string, WithdrawalRequest>();
      let pageToken = '';
      for (let page = 0; page < 10; page++) {
        const url = pageToken
          ? `${baseUrl}?pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
          : `${baseUrl}?pageSize=300`;
        const res = await fetchFirestoreRestWithAuthRetry(url, { method: 'GET' }, isSignedAdmin);
        if (!res.ok) {
          if (res.status === 429) {
            handlePossibleQuotaError(classifyRestHttpStatusError(429));
          } else {
            recordFirestoreErrorTelemetry(classifyRestHttpStatusError(res.status), 'fetchAllWithdrawalsViaRestFallback');
          }
          return { withdrawals: [], ok: false };
        }
        const json = await res.json();
        const docs = Array.isArray(json?.documents) ? json.documents : [];
        recordFirestoreTelemetry('read', Math.max(1, docs.length), 'withdrawals:restFallback');
        docs.forEach((docObj: any) => {
          const decoded = decodeFirestoreRestDoc(docObj);
          if (!decoded) return;
          const item = normalizeWithdrawalRecordFromFirestore(decoded.docId, decoded.data);
          if (item.id) {
            map.set(decoded.docId || item.id, item);
          }
        });
        pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
        if (!pageToken) break;
      }
      const list = sortWithdrawalsNewestFirst(Array.from(map.values()));
      withdrawalsRestCache = { data: list, ts: Date.now() };
      if (isScoped) {
        return {
          withdrawals: list.filter((item) => doesFinancialRecordBelongToUser(item, scopedUids, cleanEmail)),
          ok: true
        };
      }
      return { withdrawals: list, ok: true };
    } catch (err) {
      handlePossibleQuotaError(err);
      recordFirestoreErrorTelemetry(err, 'fetchAllWithdrawalsViaRestFallback');
      return { withdrawals: [], ok: false };
    } finally {
      if (!isScoped) {
        withdrawalsRestInFlight = null;
      }
    }
  };

  if (isScoped) {
    return exec();
  }
  withdrawalsRestInFlight = exec();
  return withdrawalsRestInFlight;
}

const withdrawalSeqClientQueueByKey = new Map<string, Promise<unknown>>();

function enqueueClientWithdrawalSequenceOp<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = withdrawalSeqClientQueueByKey.get(queueKey) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next.then(
    () => undefined,
    () => undefined
  );
  withdrawalSeqClientQueueByKey.set(queueKey, cleanup);
  cleanup.finally(() => {
    if (withdrawalSeqClientQueueByKey.get(queueKey) === cleanup) {
      withdrawalSeqClientQueueByKey.delete(queueKey);
    }
  });
  return next;
}

/**
 * Atomic Firestore transaction fallback for allocating the next global sequential withdrawal ID
 * (QK-WTH-1001, QK-WTH-1002, ...) on settings/withdrawal_counter.
 * Only inspects existing sequential docs (1001..99999) when settings/withdrawal_counter does not exist yet.
 */
export async function allocateGlobalSequentialWithdrawalIdViaFirestore(options?: {
  counterCollection?: string;
  counterDocId?: string;
  withdrawalsCollection?: string;
}): Promise<{ withdrawalId: string; sequenceNumber: number }> {
  const counterCollection = options?.counterCollection || 'settings';
  const counterDocId = options?.counterDocId || 'withdrawal_counter';
  const withdrawalsCollection = options?.withdrawalsCollection || 'withdrawals';
  const queueKey = `${counterCollection}/${counterDocId}::${withdrawalsCollection}`;

  return enqueueClientWithdrawalSequenceOp(queueKey, async () => {
    const counterRef = doc(db, counterCollection, counterDocId);
    let bootstrappedBaseline = 1000;

    try {
      const preCounterSnap = await getDoc(counterRef);
      if (!preCounterSnap.exists()) {
        let inspectedAny = false;
        try {
          const wSnap = await getDocs(collection(db, withdrawalsCollection));
          wSnap.forEach((d) => {
            inspectedAny = true;
            const data = d.data() as Record<string, unknown> | undefined;
            [d.id, data?.id, data?.requestId].forEach((cand) => {
              const seq = extractSequentialWithdrawalNumber(cand as string);
              if (seq > bootstrappedBaseline) bootstrappedBaseline = seq;
            });
          });
        } catch {
          // Signed-in non-admin users cannot list all withdrawals via SDK -> fall through to REST
        }
        if (!inspectedAny && withdrawalsCollection === 'withdrawals') {
          const restRes = await fetchAllWithdrawalsViaRestFallback({ bypassCache: true }).catch(() => ({ withdrawals: [], ok: false }));
          (restRes.withdrawals || []).forEach((w) => {
            [w.id, w.requestId, w.firestoreDocId].forEach((cand) => {
              const seq = extractSequentialWithdrawalNumber(cand as string);
              if (seq > bootstrappedBaseline) bootstrappedBaseline = seq;
            });
          });
        }
      }
    } catch {
      // Fall back to safe baseline 1000 if pre-inspection fails transiently
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await runTransaction(db, async (tx) => {
          const counterSnap = await tx.get(counterRef);
          let currentCounter = 1000;
          if (counterSnap.exists()) {
            const data = counterSnap.data() as Record<string, unknown> | undefined;
            const stored = Number(data?.lastWithdrawalNumber ?? data?.count);
            currentCounter = Number.isFinite(stored) && stored >= 1000 ? Math.floor(stored) : 1000;
          } else {
            currentCounter = Math.max(1000, bootstrappedBaseline);
          }

          let nextNum = currentCounter + 1;
          let candidateId = `QK-WTH-${nextNum}`;

          for (let probe = 0; probe < 25; probe++) {
            let collisionDetected = false;
            try {
              const existingSnap = await tx.get(doc(db, withdrawalsCollection, candidateId));
              collisionDetected = existingSnap.exists();
            } catch {
              collisionDetected = true;
            }
            if (!collisionDetected) {
              break;
            }
            nextNum += 1;
            candidateId = `QK-WTH-${nextNum}`;
          }

          const nowIso = new Date().toISOString();
          tx.set(
            counterRef,
            {
              lastWithdrawalNumber: nextNum,
              lastAssignedId: candidateId,
              lastAssignedAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );

          return { withdrawalId: candidateId, sequenceNumber: nextNum };
        });
      } catch (err: any) {
        lastErr = err;
        const codeStr = String(err?.code || '').toLowerCase();
        // NEVER retry on quota, permission, unauthenticated, or invalid arguments
        if (!isRetryableTransientFirestoreError(err) && codeStr !== 'aborted') {
          break;
        }
        const jitter = Math.floor(Math.random() * 80);
        await new Promise((r) => setTimeout(r, 80 * Math.pow(2, attempt) + jitter));
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('Failed to allocate global withdrawal sequence ID.');
  });
}

/**
 * Allocates the next global sequential withdrawal ID via the trusted Express backend (/api/withdrawals/allocate-id),
 * falling back to the atomic Firestore transaction allocator when running without an active /api origin.
 * Never accepts or reuses client-chosen withdrawal IDs.
 */
export async function allocateGlobalSequentialWithdrawalId(
  ownerUid: string,
  userEmail: string,
  amount?: number
): Promise<string> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const res = await fetch('/api/withdrawals/allocate-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerUid: ownerUid || '',
          userEmail: userEmail || '',
          amount
        })
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const serverId = String(json?.withdrawalId || '').trim().toUpperCase();
        if (/^QK-WTH-\d{4,6}$/.test(serverId)) {
          return serverId;
        }
      }
    } catch {
      // Static-only host or offline /api route -> fall through to atomic Firestore transaction
    }
  }

  const allocated = await allocateGlobalSequentialWithdrawalIdViaFirestore();
  return allocated.withdrawalId;
}

async function resolveNonCollidingWithdrawalId(
  preferredId: string,
  cleanEmail: string,
  resolvedOwnerUid: string,
  amount?: number
): Promise<string> {
  const tryAvailable = async (candidateId: string): Promise<boolean> => {
    if (!candidateId) return false;
    try {
      const snap = await getDoc(doc(db, 'withdrawals', candidateId));
      if (!snap.exists()) return true;
      const existing = snap.data() as WithdrawalRequest;
      const existingEmail = (existing.userEmail || existing.email || '').trim().toLowerCase();
      const existingUid = (existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      return Boolean(sameOwner);
    } catch {
      const restExisting = await findWithdrawalByIdViaRest(candidateId);
      if (!restExisting) {
        return false;
      }
      const existing = restExisting.data as WithdrawalRequest;
      const existingEmail = (existing.userEmail || existing.email || '').trim().toLowerCase();
      const existingUid = (existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      return Boolean(sameOwner);
    }
  };

  if (preferredId && (await tryAvailable(preferredId))) {
    return preferredId;
  }

  return allocateGlobalSequentialWithdrawalId(resolvedOwnerUid, cleanEmail, amount);
}

// Withdrawal Requests Cloud Database Sync
export async function saveWithdrawalToFirestore(w: WithdrawalRequest): Promise<void> {
  if (!w || !w.id || isFirestoreQuotaExceeded()) return;
  const path = `withdrawals/${w.id}`;
  const cleanEmail = (w.userEmail || w.email || auth.currentUser?.email || '').trim().toLowerCase();
  const resolvedOwnerUid = w.ownerUid || w.userId || auth.currentUser?.uid || (cleanEmail ? `usr-${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${w.id}`);
  const persistentRequestId = w.requestId || w.id;

  const payload = stripUndefinedFields({
    id: w.id,
    requestId: persistentRequestId,
    ownerUid: resolvedOwnerUid,
    userId: resolvedOwnerUid,
    userName: w.userName || '',
    userEmail: cleanEmail,
    email: cleanEmail,
    phone: w.phone || '',
    accountHolderName: w.accountHolderName || '',
    accountNumber: w.accountNumber || '',
    confirmAccountNumber: w.confirmAccountNumber || '',
    ifscCode: w.ifscCode || '',
    amount: Number(w.amount),
    timestamp: w.timestamp || new Date().toISOString(),
    date: w.date || new Date().toISOString().split('T')[0],
    createdAt: w.createdAt || new Date().toISOString(),
    status: w.status || 'pending',
    walletDeducted: w.walletDeducted ?? false,
    walletDeductedAmount: w.walletDeductedAmount !== undefined ? Number(w.walletDeductedAmount) : undefined,
    walletRefunded: w.walletRefunded ?? false,
    updatedAt: new Date().toISOString()
  });

  try {
    await setDoc(doc(db, 'withdrawals', w.id), payload, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, path);
    throw error;
  }
}

export async function updateWithdrawalStatusInFirestore(withdrawalId: string, status: 'pending' | 'approved' | 'rejected' | 'cancelled'): Promise<void> {
  if (!withdrawalId) return;
  if (status === 'approved' || status === 'rejected' || status === 'cancelled') {
    const adminCtx = getActiveAdminAuthContext();
    if (isFirebaseVerifiedAdmin(adminCtx.user)) {
      const res = await processWithdrawalStatusTransaction(withdrawalId, status, undefined, {
        isAdminSessionVerified: true,
        adminActorEmail: adminCtx.user?.email || AUTHORIZED_ADMIN_EMAIL
      });
      if (res.success) return;
    }
  }
  const path = `withdrawals/${withdrawalId}`;
  try {
    await setDoc(doc(db, 'withdrawals', withdrawalId), {
      status,
      updatedAt: new Date().toISOString()
    }, { merge: true });
    clearWithdrawalsRestCache();
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Atomic Firestore Transaction for Withdrawal Submission & Single Idempotent Wallet Deduction.
 * - Enforces ₹100 minimum and ₹5000 maximum
 * - Deducts walletBalance exactly once when reserving the withdrawal
 * - Prevents duplicate deductions, double submissions, and negative balances
 */
export async function submitWithdrawalTransaction(
  w: WithdrawalRequest,
  fallbackProfile?: Partial<UserProfile>
): Promise<{
  success: boolean;
  alreadyProcessed?: boolean;
  error?: string;
  newWalletBalance?: number;
  withdrawal?: WithdrawalRequest;
}> {
  if (!w) {
    return { success: false, error: 'Invalid withdrawal request.' };
  }

  const amt = Number(w.amount);
  if (isNaN(amt) || amt < 100) {
    return { success: false, error: 'Minimum withdrawal amount is ₹100.' };
  }
  if (amt > 5000) {
    return { success: false, error: 'Maximum withdrawal amount is ₹5000 per request.' };
  }

  await waitForFirebaseAuthReady();

  const cleanEmail = (w.userEmail || w.email || fallbackProfile?.email || auth.currentUser?.email || '').trim().toLowerCase();
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  const authMatchesUser = Boolean(auth.currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));
  const authUid = authMatchesUser && auth.currentUser?.uid ? auth.currentUser.uid : '';
  const resolvedOwnerUid = (authUid || w.ownerUid || w.userId || fallbackProfile?.uid || (safeEmailDocId ? `usr-${safeEmailDocId}` : `usr-${Date.now()}`)).trim();

  const buildSavedWithdrawal = (finalId: string, nowIso: string): WithdrawalRequest =>
    stripUndefinedFields({
      ...w,
      id: finalId,
      requestId: finalId,
      ownerUid: resolvedOwnerUid,
      userId: resolvedOwnerUid,
      userName: w.userName || '',
      userEmail: cleanEmail,
      email: cleanEmail,
      phone: w.phone || '',
      accountHolderName: w.accountHolderName || '',
      accountNumber: w.accountNumber || '',
      confirmAccountNumber: w.confirmAccountNumber || '',
      ifscCode: w.ifscCode || '',
      amount: amt,
      timestamp: w.timestamp || nowIso,
      date: w.date || nowIso.split('T')[0],
      createdAt: w.createdAt || nowIso,
      status: 'pending',
      walletDeducted: true,
      walletDeductedAmount: amt,
      walletRefunded: false,
      updatedAt: nowIso
    });

  const safeEmailUnderscoreOnly = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9]/g, '_') : '';
  const candidateOwnerUids = Array.from(
    new Set(
      [
        resolvedOwnerUid,
        authUid,
        w.ownerUid,
        w.userId,
        fallbackProfile?.uid,
        fallbackProfile?.id,
        fallbackProfile?.customUserId,
        safeEmailDocId ? `usr-${safeEmailDocId}` : '',
        safeEmailUnderscoreOnly ? `usr-${safeEmailUnderscoreOnly}` : ''
      ]
        .map((s) => (s || '').trim())
        .filter(Boolean)
    )
  );
  const initialWinningsSpent = Math.max(0, Number(fallbackProfile?.winningsSpentOnEntries) || 0);

  const candidateUserDocIds = Array.from(
    new Set(
      [safeEmailDocId, authUid, resolvedOwnerUid, fallbackProfile?.uid, w.ownerUid]
        .map((s) => (s || '').trim())
        .filter((s) => Boolean(s) && !s.startsWith('usr-') && !s.startsWith('QK-USR-'))
    )
  );
  const candidateRefs = candidateUserDocIds.map((docId) => doc(db, 'users', docId));

  // Fetch authoritative Firestore withdrawals (bypass cache), settled quiz attempts, settled contest entries, and user docs concurrently prior to transaction
  const cloudSettledEntriesPromise = fetchUserSettledContestEntriesFromFirestore(candidateOwnerUids, cleanEmail).catch(() => []);
  const preUserSnapsPromise = Promise.all(candidateRefs.map((ref) => getDoc(ref).catch(() => null))).catch(() => []);
  const [cloudWithdrawals, cloudAttempts, cloudSettledEntries, preUserSnaps] = await Promise.all([
    fetchWithdrawalsWithStatusFromFirestore(candidateOwnerUids, cleanEmail, { bypassCache: true })
      .then((res) => res.withdrawals || [])
      .catch(() => [] as WithdrawalRequest[]),
    fetchUserQuizAttemptsFromFirestore({
      ownerUid: resolvedOwnerUid,
      userId: fallbackProfile?.id || resolvedOwnerUid,
      candidateUids: candidateOwnerUids,
      userEmail: cleanEmail || undefined
    }).catch(() => []),
    cloudSettledEntriesPromise,
    preUserSnapsPromise
  ]);

  let preFreshestData: any = null;
  let preFreshestUpdatedMs = -1;
  let preMaxTotalWon = 0;
  let preMaxWinningsSpent = 0;
  preUserSnaps.forEach((snap) => {
    if (snap && snap.exists()) {
      const data = snap.data();
      if (data?.isDeleted || data?.status === 'deleted') return;
      preMaxTotalWon = Math.max(preMaxTotalWon, Number(data?.totalWonAmount) || 0);
      preMaxWinningsSpent = Math.max(preMaxWinningsSpent, Number(data?.winningsSpentOnEntries) || 0);
      const rawMs = new Date(data?.updatedAt || 0).getTime();
      const updatedMs = Number.isFinite(rawMs) ? rawMs : 0;
      if (!preFreshestData || updatedMs >= preFreshestUpdatedMs) {
        preFreshestData = data;
        preFreshestUpdatedMs = updatedMs;
      }
    }
  });

  // Pre-validate active pending requests & eligibility BEFORE allocating global sequential ID
  const preActiveId = String(preFreshestData?.activePendingWithdrawalId || '').trim();
  if (preActiveId) {
    const preActiveSnap = await getDoc(doc(db, 'withdrawals', preActiveId)).catch(() => null);
    if (preActiveSnap && preActiveSnap.exists() && String(preActiveSnap.data()?.status || '').trim().toLowerCase() === 'pending') {
      return {
        success: false,
        error: 'A withdrawal request is currently pending verification. You cannot submit another withdrawal until the active request is processed.'
      };
    }
  }

  const activeCloudPending = (cloudWithdrawals || []).find((cw) => {
    if (!cw) return false;
    const cwSt = String(cw.status || 'pending').trim().toLowerCase();
    if (cwSt !== 'pending' && cwSt !== 'processing') return false;
    const cwEmail = (cw.userEmail || cw.email || '').trim().toLowerCase();
    const cwUid = (cw.ownerUid || cw.userId || '').trim();
    return (cleanEmail && cwEmail === cleanEmail) || (resolvedOwnerUid && cwUid === resolvedOwnerUid);
  });
  if (activeCloudPending) {
    return {
      success: false,
      error: 'A withdrawal request is currently pending verification. You cannot submit another withdrawal until the active request is processed.'
    };
  }

  const preWallet = preFreshestData && preFreshestData.walletBalance !== undefined
    ? Math.max(0, Number(preFreshestData.walletBalance) || 0)
    : Math.max(0, Number(fallbackProfile?.walletBalance) || 0);
  const preTotalWon = preFreshestData
    ? Math.max(preMaxTotalWon, Number(preFreshestData.totalWonAmount) || 0)
    : Math.max(0, Number(fallbackProfile?.totalWonAmount) || 0);
  const preWinningsSpent = preFreshestData
    ? Math.max(preMaxWinningsSpent, Number(preFreshestData.winningsSpentOnEntries) || 0)
    : initialWinningsSpent;
  const preEligibility = contestBackend.getWithdrawableBalance(
    resolvedOwnerUid,
    cleanEmail,
    cloudWithdrawals,
    preTotalWon,
    preWallet,
    cloudAttempts,
    {
      ignoreLocalStorage: true,
      settledContestEntries: cloudSettledEntries,
      entryFeesSpentOnWinnings: preWinningsSpent
    }
  );
  if (preEligibility.withdrawableBalance < 100) {
    return {
      success: false,
      error: 'Minimum ₹100 eligible winnings are required to withdraw.'
    };
  }
  if (amt > preWallet) {
    return {
      success: false,
      error: `Insufficient wallet balance. You only have ₹${preWallet} available.`
    };
  }
  if (amt > preEligibility.withdrawableBalance) {
    return {
      success: false,
      error: `Withdrawal is permitted only from settled contest winnings. You have ₹${preEligibility.withdrawableBalance} in eligible winnings available. Deposited funds cannot be withdrawn directly.`
    };
  }

  // Always allocate sequential withdrawal ID via trusted backend / atomic global Firestore counter (ignore client IDs)
  const targetWithdrawalId = await allocateGlobalSequentialWithdrawalId(resolvedOwnerUid, cleanEmail, amt);
  const wRef = doc(db, 'withdrawals', targetWithdrawalId);

  try {
    const txResult = await runTransaction(db, async (tx) => {
      // 1. Perform all reads before any writes
      const wSnap = await tx.get(wRef).catch(() => null);
      const userSnaps = await Promise.all(
        candidateRefs.map((ref) =>
          tx.get(ref).catch(() => null)
        )
      );

      // Find freshest non-deleted existing user doc & aggregate max authoritative won/spent across split docs
      let freshestData: any = null;
      let freshestUpdatedMs = -1;
      let maxTotalWonAcrossDocs = 0;
      let maxWinningsSpentAcrossDocs = 0;
      const existingRefs: typeof candidateRefs = [];
      userSnaps.forEach((snap, idx) => {
        if (snap && snap.exists()) {
          const data = snap.data();
          if (data?.isDeleted || data?.status === 'deleted') return;
          existingRefs.push(candidateRefs[idx]);
          maxTotalWonAcrossDocs = Math.max(maxTotalWonAcrossDocs, Number(data?.totalWonAmount) || 0);
          maxWinningsSpentAcrossDocs = Math.max(maxWinningsSpentAcrossDocs, Number(data?.winningsSpentOnEntries) || 0);
          const rawMs = new Date(data?.updatedAt || 0).getTime();
          const updatedMs = Number.isFinite(rawMs) ? rawMs : 0;
          if (!freshestData || updatedMs >= freshestUpdatedMs) {
            freshestData = data;
            freshestUpdatedMs = updatedMs;
          }
        }
      });

      const activePendingId = String(freshestData?.activePendingWithdrawalId || '').trim();
      const activePendingSnap = (activePendingId && activePendingId !== targetWithdrawalId)
        ? await tx.get(doc(db, 'withdrawals', activePendingId)).catch(() => null)
        : null;

      const currentAuthoritativeWallet = freshestData && freshestData.walletBalance !== undefined
        ? Math.max(0, Number(freshestData.walletBalance) || 0)
        : Math.max(0, Number(fallbackProfile?.walletBalance) || 0);

      // Authoritative settled winnings: when Firestore user doc exists, use Firestore (never inflated by client totalWonAmount)
      const currentAuthoritativeTotalWon = freshestData
        ? Math.max(maxTotalWonAcrossDocs, Number(freshestData.totalWonAmount) || 0)
        : Math.max(0, Number(fallbackProfile?.totalWonAmount) || 0);

      const currentAuthoritativeWinningsSpent = freshestData
        ? Math.max(maxWinningsSpentAcrossDocs, Number(freshestData.winningsSpentOnEntries) || 0)
        : initialWinningsSpent;

      // 2. Idempotency check: if already created & deducted for this same user, do NOT deduct again
      if (wSnap && wSnap.exists()) {
        const existingW = wSnap.data() as WithdrawalRequest;
        const existingEmail = (existingW?.userEmail || existingW?.email || '').trim().toLowerCase();
        const sameOwner =
          (cleanEmail && existingEmail === cleanEmail) ||
          (resolvedOwnerUid && (existingW?.ownerUid === resolvedOwnerUid || existingW?.userId === resolvedOwnerUid));
        if (sameOwner && (existingW?.walletDeducted || existingW?.status !== 'pending')) {
          return {
            success: true,
            alreadyProcessed: true,
            newWalletBalance: currentAuthoritativeWallet,
            withdrawal: existingW
          };
        }
      } else if (activePendingSnap && activePendingSnap.exists() && String(activePendingSnap.data()?.status || '').trim().toLowerCase() === 'pending') {
        return {
          success: false,
          error: 'A withdrawal request is currently pending verification. You cannot submit another withdrawal until the active request is processed.'
        };
      }

      // Also check cloudWithdrawals in case another pending withdrawal exists for this user without activePendingWithdrawalId set
      const normIdUpper = (val?: string) => String(val || '').trim().toUpperCase().replace(/^WTH-(\d+)$/i, 'QK-WTH-$1');
      const targetNormId = normIdUpper(targetWithdrawalId);
      const otherPendingInCloud = (cloudWithdrawals || []).find((cw) => {
        if (!cw || normIdUpper(cw.id) === targetNormId || normIdUpper(cw.requestId) === targetNormId) return false;
        const cwSt = String(cw.status || 'pending').trim().toLowerCase();
        if (cwSt !== 'pending' && cwSt !== 'processing') return false;
        const cwEmail = (cw.userEmail || cw.email || '').trim().toLowerCase();
        const cwUid = (cw.ownerUid || cw.userId || '').trim();
        return (cleanEmail && cwEmail === cleanEmail) || (resolvedOwnerUid && cwUid === resolvedOwnerUid);
      });
      if (otherPendingInCloud) {
        return {
          success: false,
          error: 'A withdrawal request is currently pending verification. You cannot submit another withdrawal until the active request is processed.'
        };
      }

      // 3. Authoritative eligibility guard: ignore localStorage so optimistic/stale browser caches can NEVER self-subtract
      const otherCloudWithdrawals = (cloudWithdrawals || []).filter(
        (cw) => cw && normIdUpper(cw.id) !== targetNormId && normIdUpper(cw.requestId) !== targetNormId
      );
      const eligibility = contestBackend.getWithdrawableBalance(
        resolvedOwnerUid,
        cleanEmail,
        otherCloudWithdrawals,
        currentAuthoritativeTotalWon,
        currentAuthoritativeWallet,
        cloudAttempts,
        {
          excludeWithdrawalIds: [targetWithdrawalId, w.id, w.requestId || ''].filter(Boolean),
          ignoreLocalStorage: true,
          settledContestEntries: cloudSettledEntries,
          entryFeesSpentOnWinnings: currentAuthoritativeWinningsSpent
        }
      );
      if (eligibility.withdrawableBalance < 100) {
        return {
          success: false,
          error: 'Minimum ₹100 eligible winnings are required to withdraw.'
        };
      }
      if (amt > currentAuthoritativeWallet) {
        return {
          success: false,
          error: `Insufficient wallet balance. You only have ₹${currentAuthoritativeWallet} available.`
        };
      }
      if (amt > eligibility.withdrawableBalance) {
        return {
          success: false,
          error: `Withdrawal is permitted only from settled contest winnings. You have ₹${eligibility.withdrawableBalance} in eligible winnings available. Deposited funds cannot be withdrawn directly.`
        };
      }

      const nowIso = new Date().toISOString();
      const nextWalletBalance = Math.max(0, currentAuthoritativeWallet - amt);
      const syncedTotalWon = Math.max(currentAuthoritativeTotalWon, eligibility.settledWinnings);
      const savedWithdrawal = buildSavedWithdrawal(targetWithdrawalId, nowIso);

      // 4. Atomic writes: create/update withdrawal doc + deduct user wallet doc(s)
      tx.set(wRef, savedWithdrawal, { merge: true });

      if (existingRefs.length > 0) {
        existingRefs.forEach((uRef) => {
          tx.set(
            uRef,
            {
              walletBalance: nextWalletBalance,
              totalWonAmount: syncedTotalWon,
              winningsSpentOnEntries: currentAuthoritativeWinningsSpent,
              activePendingWithdrawalId: targetWithdrawalId,
              updatedAt: nowIso
            },
            { merge: true }
          );
        });
      } else if (safeEmailDocId || authUid) {
        const fallbackWriteRef = doc(db, 'users', safeEmailDocId || authUid);
        tx.set(
          fallbackWriteRef,
          {
            uid: authUid || resolvedOwnerUid,
            email: cleanEmail,
            name: w.userName || fallbackProfile?.name || 'Player',
            walletBalance: nextWalletBalance,
            totalWonAmount: syncedTotalWon,
            winningsSpentOnEntries: currentAuthoritativeWinningsSpent,
            activePendingWithdrawalId: targetWithdrawalId,
            updatedAt: nowIso
          },
          { merge: true }
        );
      }

      return {
        success: true,
        alreadyProcessed: false,
        newWalletBalance: nextWalletBalance,
        withdrawal: { ...savedWithdrawal, firestoreDocId: targetWithdrawalId }
      };
    });

    clearWithdrawalsRestCache();
    return txResult;
  } catch (error) {
    // Re-verify authoritative eligibility (with ignoreLocalStorage & excluded IDs) before any fallback write
    const safeFallbackWallet = Math.max(0, Number(fallbackProfile?.walletBalance) || 0);
    const safeFallbackTotalWon = Math.max(0, Number(fallbackProfile?.totalWonAmount) || 0);
    const normIdUpper = (val?: string) => String(val || '').trim().toUpperCase().replace(/^WTH-(\d+)$/i, 'QK-WTH-$1');
    const targetNormId = normIdUpper(targetWithdrawalId);
    const otherCloudWithdrawals = (cloudWithdrawals || []).filter(
      (cw) => cw && normIdUpper(cw.id) !== targetNormId && normIdUpper(cw.requestId) !== targetNormId
    );
    const fallbackValidation = contestBackend.validateAndSubmitWithdrawal(
      { ...w, id: targetWithdrawalId, amount: amt },
      resolvedOwnerUid,
      cleanEmail,
      otherCloudWithdrawals,
      safeFallbackTotalWon,
      safeFallbackWallet,
      cloudAttempts,
      {
        excludeWithdrawalIds: [targetWithdrawalId, w.id, w.requestId || ''].filter(Boolean),
        ignoreLocalStorage: true,
        settledContestEntries: cloudSettledEntries,
        entryFeesSpentOnWinnings: initialWinningsSpent
      }
    );
    if (!fallbackValidation.success) {
      return {
        success: false,
        error: fallbackValidation.error || `Withdrawal is permitted only from settled contest winnings. You have ₹${fallbackValidation.withdrawableBalance} in eligible winnings available. Deposited funds cannot be withdrawn directly.`
      };
    }

    if (handlePossibleQuotaError(error)) {
      return {
        success: false,
        error: getFriendlyFirestoreErrorMessage(error, 'submit withdrawal request')
      };
    }
    console.warn('submitWithdrawalTransaction fallback save notice:', error);
    // Fallback direct write so a transient transaction conflict never drops a valid withdrawal
    const fallbackNowIso = new Date().toISOString();
    const finalId = await resolveNonCollidingWithdrawalId(targetWithdrawalId, cleanEmail, resolvedOwnerUid, amt);
    const existingFallbackSnap = await getDoc(doc(db, 'withdrawals', finalId)).catch(() => null);
    if (existingFallbackSnap && existingFallbackSnap.exists()) {
      const existingData = existingFallbackSnap.data() as WithdrawalRequest;
      const existingEmail = (existingData?.userEmail || existingData?.email || '').trim().toLowerCase();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && (existingData?.ownerUid === resolvedOwnerUid || existingData?.userId === resolvedOwnerUid));
      if (sameOwner && (existingData?.walletDeducted || existingData?.status !== 'pending')) {
        const userDocSnap = (safeEmailDocId || authUid)
          ? await getDoc(doc(db, 'users', safeEmailDocId || authUid)).catch(() => null)
          : null;
        const authoritativeBal = userDocSnap && userDocSnap.exists() && userDocSnap.data()?.walletBalance !== undefined
          ? Math.max(0, Number(userDocSnap.data()?.walletBalance) || 0)
          : Math.max(0, (Number(fallbackProfile?.walletBalance) || 0) - amt);
        return {
          success: true,
          alreadyProcessed: true,
          newWalletBalance: authoritativeBal,
          withdrawal: { ...existingData, firestoreDocId: finalId }
        };
      }
    }
    const fallbackSaved = buildSavedWithdrawal(finalId, fallbackNowIso);
    const nextWalletBalance = Math.max(0, (Number(fallbackProfile?.walletBalance) || 0) - amt);
    let persistedToFirestore = false;
    try {
      await saveWithdrawalToFirestore(fallbackSaved);
      const verifySnap = await getDoc(doc(db, 'withdrawals', finalId)).catch(() => null);
      if (verifySnap && verifySnap.exists()) {
        persistedToFirestore = true;
      }
      if (persistedToFirestore && (safeEmailDocId || authUid)) {
        const syncedTotalWonFallback = Math.max(safeFallbackTotalWon, fallbackValidation.settledWinnings);
        const targetIds = Array.from(new Set([safeEmailDocId, authUid].filter(Boolean)));
        await Promise.all(
          targetIds.map((uId) =>
            setDoc(
              doc(db, 'users', uId),
              {
                uid: authUid || resolvedOwnerUid,
                email: cleanEmail,
                walletBalance: nextWalletBalance,
                totalWonAmount: syncedTotalWonFallback,
                winningsSpentOnEntries: initialWinningsSpent,
                activePendingWithdrawalId: finalId,
                updatedAt: fallbackNowIso
              },
              { merge: true }
            ).catch(() => {})
          )
        );
      }
    } catch (saveErr) {
      console.warn('submitWithdrawalTransaction direct save notice:', saveErr);
    }

    if (!persistedToFirestore) {
      persistedToFirestore = await saveWithdrawalViaRestFallback(fallbackSaved);
    }

    if (!persistedToFirestore) {
      return {
        success: false,
        error: 'Unable to save withdrawal request to Firestore. Please check your internet connection and try again.'
      };
    }

    clearWithdrawalsRestCache();
    return {
      success: true,
      newWalletBalance: nextWalletBalance,
      withdrawal: { ...fallbackSaved, firestoreDocId: finalId }
    };
  }
}

/**
 * Atomic Firestore Transaction for Admin Approval / Rejection / Cancellation.
 * - Verifies Admin authorization before executing.
 * - Approval: marks 'approved' + payoutStatus 'completed' (final manual settlement -> SUCCESS) and NEVER deducts twice.
 * - Rejection/Cancellation: marks terminal status and refunds reserved amount exactly once.
 * - Saves adminActionBy, adminActionAt, approvedAt/completedAt/rejectedAt/cancelledAt, updatedAt.
 * - Duplicate protection: already resolved withdrawals cannot transition again.
 */
export async function processWithdrawalStatusTransaction(
  withdrawalId: string,
  nextStatus: 'approved' | 'rejected' | 'cancelled',
  fallbackInfo?: {
    ownerUid?: string;
    userEmail?: string;
    amount?: number;
    firestoreDocId?: string;
  },
  options?: {
    isAdminSessionVerified?: boolean;
    adminActorEmail?: string;
  }
): Promise<{
  success: boolean;
  alreadyResolved?: boolean;
  resolvedStatus?: WithdrawalRequest['status'];
  payoutStatus?: WithdrawalRequest['payoutStatus'];
  adminActionBy?: string;
  adminActionAt?: string;
  refunded?: boolean;
  newWalletBalance?: number;
  errorCode?: CanonicalFirestoreErrorType;
  error?: string;
}> {
  if (!withdrawalId) {
    return { success: false, errorCode: 'INVALID_ARGUMENT', error: 'Invalid withdrawal ID.' };
  }

  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();

  if (adminAuth.currentUser && !isFirebaseVerifiedAdmin(adminAuth.currentUser)) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: `Unauthorized Admin account. Only ${AUTHORIZED_ADMIN_EMAIL} can process withdrawals.`
    };
  }
  const hasVerifiedAdminGoogle = isFirebaseVerifiedAdmin(adminCtx.user);
  if (!hasVerifiedAdminGoogle && options?.isAdminSessionVerified !== true) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: `Admin authorization required (${AUTHORIZED_ADMIN_EMAIL}) to ${nextStatus} withdrawals.`
    };
  }

  // Proactive non-blocking token readiness check (explicit Admin actions NEVER pre-abort on quota flag)
  if (adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
    await adminCtx.user.getIdToken(false).catch(() => '');
  }

  const actorEmail = (
    hasVerifiedAdminGoogle
      ? (adminCtx.user!.email || AUTHORIZED_ADMIN_EMAIL)
      : (options?.adminActorEmail || AUTHORIZED_ADMIN_EMAIL)
  ).trim().toLowerCase();

  const targetDb = adminCtx.firestore;
  const normWthId = formatWithdrawalId(withdrawalId);
  let activeDocId = (fallbackInfo?.firestoreDocId || withdrawalId).trim();

  const executeSdkWithdrawalTransaction = async (
    docIdToUse: string,
    extraUserDocIds: string[] = [],
    allowLazyEmailLookup = true
  ): Promise<{
    success: boolean;
    alreadyResolved?: boolean;
    resolvedStatus?: WithdrawalRequest['status'];
    payoutStatus?: WithdrawalRequest['payoutStatus'];
    adminActionBy?: string;
    adminActionAt?: string;
    refunded?: boolean;
    newWalletBalance?: number;
    errorCode?: CanonicalFirestoreErrorType;
    error?: string;
    _missingDoc?: boolean;
    _needsEmailUserLookup?: string;
  }> => {
    const wRef = doc(targetDb, 'withdrawals', docIdToUse);
    return await runWithTransientFirestoreBackoff(async () => {
      recordFirestoreTelemetry('transaction', 1, `withdrawals:tx:${nextStatus}`);
      return await runTransaction(targetDb, async (tx) => {
        const wSnap = await tx.get(wRef);
        if (!wSnap.exists()) {
          return {
            success: false,
            _missingDoc: true,
            errorCode: 'NOT_FOUND' as const,
            error: `Withdrawal ${normWthId || withdrawalId} not found in Firestore.`
          };
        }
        const wData = wSnap.data() as WithdrawalRequest;
        const currentStatus = String(wData?.status || 'pending').trim().toLowerCase() as WithdrawalRequest['status'];

        if (currentStatus && currentStatus !== 'pending') {
          return {
            success: true,
            alreadyResolved: true,
            resolvedStatus: currentStatus,
            payoutStatus: wData?.payoutStatus,
            refunded: false
          };
        }

        const targetEmail = (wData?.userEmail || wData?.email || fallbackInfo?.userEmail || '').trim().toLowerCase();
        const safeEmailDocId = targetEmail ? targetEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
        const targetUid = (wData?.ownerUid || wData?.userId || fallbackInfo?.ownerUid || '').trim();
        const authMatchUid = (auth.currentUser?.email || '').trim().toLowerCase() === targetEmail && auth.currentUser?.uid
          ? auth.currentUser.uid
          : '';

        const candidateIds = Array.from(
          new Set(
            [safeEmailDocId, targetUid, authMatchUid, ...extraUserDocIds]
              .map((s) => (s || '').trim())
              .filter((s) => Boolean(s) && !s.startsWith('QK-USR-'))
          )
        );
        const candidateRefs = candidateIds.map((docId) => doc(targetDb, 'users', docId));
        const userSnaps = await Promise.all(candidateRefs.map((ref) => tx.get(ref).catch(() => null)));

        let freshestData: any = null;
        let freshestUpdatedMs = -1;
        const existingRefs: typeof candidateRefs = [];
        userSnaps.forEach((snap, idx) => {
          if (snap && snap.exists()) {
            existingRefs.push(candidateRefs[idx]);
            const d = snap.data();
            const rawMs = new Date(d?.updatedAt || 0).getTime();
            const ms = Number.isFinite(rawMs) ? rawMs : 0;
            if (!freshestData || ms >= freshestUpdatedMs) {
              freshestData = d;
              freshestUpdatedMs = ms;
            }
          }
        });

        // Lazy single email lookup ONLY for refund path if deterministic UID/safeEmail docs did not exist
        if (nextStatus !== 'approved' && existingRefs.length === 0 && targetEmail && allowLazyEmailLookup) {
          return {
            success: false,
            _needsEmailUserLookup: targetEmail
          };
        }

        const nowIso = new Date().toISOString();

        if (nextStatus === 'approved') {
          tx.set(
            wRef,
            {
              status: 'approved',
              payoutStatus: 'completed',
              walletDeducted: wData?.walletDeducted ?? true,
              adminActionBy: actorEmail,
              adminActionAt: nowIso,
              approvedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );
          // Clear active pending marker on user docs without touching walletBalance (never double-deduct)
          existingRefs.forEach((uRef) => {
            tx.set(uRef, { activePendingWithdrawalId: '', updatedAt: nowIso }, { merge: true });
          });
          return {
            success: true,
            alreadyResolved: false,
            resolvedStatus: 'approved' as const,
            payoutStatus: 'completed' as const,
            adminActionBy: actorEmail,
            adminActionAt: nowIso,
            refunded: false
          };
        }

        // Rejected or Cancelled: refund once if deducted and not already refunded
        const alreadyRefunded = Boolean(wData?.walletRefunded);
        const wasDeducted = wData ? wData.walletDeducted !== false : true;
        const refundAmt = Math.max(
          0,
          Number(wData?.walletDeductedAmount ?? wData?.amount ?? fallbackInfo?.amount ?? 0) || 0
        );
        const shouldRefund = !alreadyRefunded && wasDeducted && refundAmt > 0;
        const statusTimeKey = nextStatus === 'rejected' ? 'rejectedAt' : 'cancelledAt';

        let newWalletBalance: number | undefined;

        tx.set(
          wRef,
          {
            status: nextStatus,
            payoutStatus: 'refunded',
            walletRefunded: shouldRefund ? true : Boolean(wData?.walletRefunded),
            adminActionBy: actorEmail,
            adminActionAt: nowIso,
            [statusTimeKey]: nowIso,
            updatedAt: nowIso
          },
          { merge: true }
        );

        if (shouldRefund && existingRefs.length > 0) {
          const currentBal = Math.max(0, Number(freshestData?.walletBalance) || 0);
          newWalletBalance = Math.max(0, currentBal + refundAmt);
          existingRefs.forEach((uRef) => {
            tx.set(
              uRef,
              {
                walletBalance: newWalletBalance,
                activePendingWithdrawalId: '',
                updatedAt: nowIso
              },
              { merge: true }
            );
          });
        } else if (existingRefs.length > 0) {
          existingRefs.forEach((uRef) => {
            tx.set(uRef, { activePendingWithdrawalId: '', updatedAt: nowIso }, { merge: true });
          });
        }

        return {
          success: true,
          alreadyResolved: false,
          resolvedStatus: nextStatus,
          payoutStatus: 'refunded' as const,
          adminActionBy: actorEmail,
          adminActionAt: nowIso,
          refunded: shouldRefund,
          newWalletBalance
        };
      });
    }, { maxRetries: 2 });
  };

  const resolveAlternateWithdrawalDocId = async (): Promise<string | null> => {
    if (normWthId && normWthId !== activeDocId) {
      const normSnap = await getDoc(doc(targetDb, 'withdrawals', normWthId)).catch(() => null);
      if (normSnap && normSnap.exists()) return normWthId;
    }
    const altMatch = await findWithdrawalByIdViaRest(withdrawalId, true, { throwOnFatalError: true });
    if (altMatch?.docId) return altMatch.docId;

    for (const candidate of Array.from(new Set([withdrawalId.trim(), normWthId].filter(Boolean)))) {
      const byIdSnap = await getDocs(query(collection(targetDb, 'withdrawals'), where('id', '==', candidate), limit(1))).catch(() => null);
      if (byIdSnap && !byIdSnap.empty) return byIdSnap.docs[0].id;
      const byReqSnap = await getDocs(query(collection(targetDb, 'withdrawals'), where('requestId', '==', candidate), limit(1))).catch(() => null);
      if (byReqSnap && !byReqSnap.empty) return byReqSnap.docs[0].id;
    }
    return null;
  };

  try {
    let txRes = await executeSdkWithdrawalTransaction(activeDocId, [], true);

    if (txRes._missingDoc) {
      const resolvedId = await resolveAlternateWithdrawalDocId();
      if (resolvedId && resolvedId !== activeDocId) {
        activeDocId = resolvedId;
        txRes = await executeSdkWithdrawalTransaction(activeDocId, [], true);
      }
    }

    if (txRes._needsEmailUserLookup) {
      const emailLookup = txRes._needsEmailUserLookup;
      let extraUserIds: string[] = [];
      const emailSnap = await getDocs(query(collection(targetDb, 'users'), where('email', '==', emailLookup), limit(5))).catch(() => null);
      if (emailSnap && !emailSnap.empty) {
        extraUserIds = emailSnap.docs.map((d) => d.id);
      } else {
        const restEmailDocs = await findUserDocsByEmailViaRest(emailLookup, true);
        extraUserIds = restEmailDocs.map((d) => d.docId).filter(Boolean);
      }
      txRes = await executeSdkWithdrawalTransaction(activeDocId, extraUserIds, false);
    }

    const { _missingDoc: _, _needsEmailUserLookup: __, ...cleanRes } = txRes;
    if (cleanRes.success) {
      clearFirestoreQuotaExceeded();
      clearWithdrawalsRestCache();
      recordFirestoreTelemetry('write', 2, `withdrawals:tx:${nextStatus}`);
    } else {
      recordFirestoreErrorTelemetry(
        new Error(cleanRes.error || 'Withdrawal transaction failed'),
        'processWithdrawalStatusTransaction',
        'withdrawal_action_failed'
      );
    }
    return cleanRes;
  } catch (error: any) {
    let activeError = error;
    const initialInfo = classifyFirestoreError(activeError);

    if (initialInfo.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
      try {
        await adminCtx.user.getIdToken(true);
        const retryRes = await executeSdkWithdrawalTransaction(activeDocId, [], false);
        const { _missingDoc: _, _needsEmailUserLookup: __, ...cleanRetry } = retryRes;
        if (cleanRetry.success) {
          clearFirestoreQuotaExceeded();
          clearWithdrawalsRestCache();
          recordFirestoreTelemetry('write', 2, `withdrawals:tx:${nextStatus}`);
        }
        return cleanRetry;
      } catch (retryErr) {
        activeError = retryErr;
      }
    }

    const finalInfo = classifyFirestoreError(activeError);
    if (finalInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
      handlePossibleQuotaError(activeError);
      return {
        success: false,
        errorCode: 'RESOURCE_EXHAUSTED',
        error: getFriendlyFirestoreErrorMessage(activeError, 'process withdrawal')
      };
    }

    if (finalInfo.canonicalCode === 'PERMISSION_DENIED' || finalInfo.canonicalCode === 'UNAUTHENTICATED') {
      return await processWithdrawalStatusViaRestFallback(withdrawalId, nextStatus, {
        ...fallbackInfo,
        firestoreDocId: activeDocId,
        adminActorEmail: actorEmail
      });
    }

    recordFirestoreErrorTelemetry(activeError, 'processWithdrawalStatusTransaction', 'withdrawal_action_failed');
    console.warn('processWithdrawalStatusTransaction notice:', activeError);
    return {
      success: false,
      errorCode: finalInfo.canonicalCode,
      error: getFriendlyFirestoreErrorMessage(activeError, `process withdrawal (${nextStatus})`)
    };
  }
}

function normalizeWithdrawalRecordFromFirestore(docId: string, data: Record<string, any>): WithdrawalRequest {
  const id = String(data.id || docId).trim();
  const normalizedStatus = String(data.status || 'pending').trim().toLowerCase() as WithdrawalRequest['status'];
  return {
    ...data,
    id,
    firestoreDocId: docId,
    requestId: String(data.requestId || id).trim(),
    status: normalizedStatus
  } as WithdrawalRequest;
}

function sortWithdrawalsNewestFirst(list: WithdrawalRequest[]): WithdrawalRequest[] {
  return [...list].sort((a, b) => {
    const timeA = parseTransactionTimeMs(a.timestamp, a.createdAt || a.updatedAt, a.date);
    const timeB = parseTransactionTimeMs(b.timestamp, b.createdAt || b.updatedAt, b.date);
    return timeB - timeA;
  });
}

export async function fetchWithdrawalsWithStatusFromFirestore(
  ownerUid?: string | string[],
  userEmail?: string,
  options?: { bypassCache?: boolean }
): Promise<{
  withdrawals: WithdrawalRequest[];
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
}> {
  if (!options?.bypassCache && isFirestoreQuotaExceeded()) {
    return {
      withdrawals: withdrawalsRestCache?.data || [],
      ok: false,
      errorCode: 'RESOURCE_EXHAUSTED',
      errorMessage: 'Firestore quota exceeded. Please try again later.'
    };
  }

  await waitForFirebaseAuthReady();
  const currentUser = auth.currentUser;
  const adminCtx = getActiveAdminAuthContext();
  const cleanTargetEmail = (userEmail || '').trim().toLowerCase();
  const authEmailRaw = (currentUser?.email || '').trim();
  const authEmail = authEmailRaw.toLowerCase();
  const authMatchesTarget = Boolean(currentUser && (!cleanTargetEmail || !authEmail || authEmail === cleanTargetEmail));
  const candidateUids = normalizeCandidateUids(ownerUid, authMatchesTarget ? currentUser?.uid : undefined);
  const isUserScopedRequest = Boolean(candidateUids.length > 0 || cleanTargetEmail);
  const isAdmin = !isUserScopedRequest && isFirebaseVerifiedAdmin(adminCtx.user);
  const targetDb = isAdmin ? adminCtx.firestore : db;
  const path = 'withdrawals';

  try {
    const map = new Map<string, WithdrawalRequest>();

    if (isUserScopedRequest) {
      const queryEmail = cleanTargetEmail || (authMatchesTarget ? authEmail : '');
      const isSignedInAdminUser = Boolean(currentUser && isFirebaseVerifiedAdmin(currentUser));
      const sdkTasks: Promise<any>[] = [];

      if (currentUser && authMatchesTarget) {
        sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', currentUser.uid))).catch(() => null));
        sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', currentUser.uid))).catch(() => null));
        if (queryEmail && authEmail && queryEmail === authEmail) {
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', queryEmail))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('email', '==', queryEmail))).catch(() => null));
          if (authEmailRaw && authEmailRaw !== queryEmail) {
            sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', authEmailRaw))).catch(() => null));
          }
        }
        if (isSignedInAdminUser) {
          candidateUids.slice(0, 3).forEach((uid) => {
            if (uid !== currentUser.uid) {
              sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', uid))).catch(() => null));
              sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', uid))).catch(() => null));
            }
          });
        }
      } else if (!currentUser) {
        if (queryEmail) {
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', queryEmail))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('email', '==', queryEmail))).catch(() => null));
        }
        candidateUids.slice(0, 3).forEach((uid) => {
          sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', uid))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', uid))).catch(() => null));
        });
      }

      const snapshots = sdkTasks.length > 0 ? await Promise.all(sdkTasks) : [];
      const anySnapSucceeded = snapshots.some((s) => s !== null);

      snapshots.forEach((snap) => {
        if (!snap) return;
        recordFirestoreTelemetry('read', Math.max(1, snap.size), 'withdrawals:scopedFetch');
        snap.forEach((docItem: any) => {
          const data = docItem.data();
          if (data) {
            const item = normalizeWithdrawalRecordFromFirestore(docItem.id, data);
            if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
              map.set(item.firestoreDocId || item.id, item);
            }
          }
        });
      });

      const needsRestSupplemental =
        !anySnapSucceeded ||
        !authMatchesTarget;

      let restOk = false;
      if (needsRestSupplemental) {
        const restRes = await fetchAllWithdrawalsViaRestFallback({
          bypassCache: options?.bypassCache,
          candidateUids,
          userEmail: queryEmail
        });
        if (restRes.ok) {
          restOk = true;
          restRes.withdrawals.forEach((item) => {
            if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
              map.set(item.firestoreDocId || item.id, item);
            }
          });
        }
      }

      if (!anySnapSucceeded && !restOk) {
        return { withdrawals: [], ok: false, errorCode: 'UNAVAILABLE', errorMessage: 'Unable to fetch user withdrawals.' };
      }

      return { withdrawals: sortWithdrawalsNewestFirst(Array.from(map.values())), ok: true };
    }

    try {
      const snap = await runWithTransientFirestoreBackoff(async () => {
        recordFirestoreTelemetry('read', 1, 'withdrawals:fetchAll');
        return await getDocs(collection(targetDb, path));
      }, { maxRetries: 1 });
      clearFirestoreQuotaExceeded();
      recordFirestoreTelemetry('read', Math.max(0, snap.size - 1), 'withdrawals:fetchAll');
      snap.forEach((docItem) => {
        const data = docItem.data();
        if (data) {
          const item = normalizeWithdrawalRecordFromFirestore(docItem.id, data);
          if (!isUserScopedRequest || isAdmin || doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail)) {
            map.set(item.firestoreDocId || item.id, item);
          }
        }
      });
      return { withdrawals: sortWithdrawalsNewestFirst(Array.from(map.values())), ok: true };
    } catch (listErr) {
      const listInfo = classifyFirestoreError(listErr);
      if (listInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
        handlePossibleQuotaError(listErr);
        throw listErr;
      }
      const restRes = await fetchAllWithdrawalsViaRestFallback({ bypassCache: options?.bypassCache });
      if (restRes.ok) {
        restRes.withdrawals.forEach((item) => {
          if (item && item.id) {
            if (!isUserScopedRequest || isAdmin || doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail)) {
              map.set(item.firestoreDocId || item.id, item);
            }
          }
        });
      } else if (!currentUser) {
        throw listErr;
      }
      if (currentUser && !isUserScopedRequest && !isAdmin) {
        const queryEmail = (currentUser.email || '').trim().toLowerCase();
        const userSnaps = await Promise.all([
          getDocs(query(collection(db, path), where('ownerUid', '==', currentUser.uid))).catch(() => null),
          queryEmail ? getDocs(query(collection(db, path), where('userEmail', '==', queryEmail))).catch(() => null) : Promise.resolve(null),
          queryEmail ? getDocs(query(collection(db, path), where('email', '==', queryEmail))).catch(() => null) : Promise.resolve(null)
        ]);
        userSnaps.forEach((snap) => {
          if (!snap) return;
          snap.forEach((docItem) => {
            const data = docItem.data();
            if (data) {
              const item = normalizeWithdrawalRecordFromFirestore(docItem.id, data);
              map.set(item.firestoreDocId || item.id, item);
            }
          });
        });
      }
      if (!restRes.ok && map.size === 0) {
        throw listErr;
      }
      return { withdrawals: sortWithdrawalsNewestFirst(Array.from(map.values())), ok: true };
    }
  } catch (error: any) {
    handlePossibleQuotaError(error);
    const info = recordFirestoreErrorTelemetry(error, 'fetchWithdrawalsWithStatusFromFirestore');
    return {
      withdrawals: withdrawalsRestCache?.data && !isUserScopedRequest ? withdrawalsRestCache.data : [],
      ok: false,
      errorCode: info.canonicalCode,
      errorMessage: getFriendlyFirestoreErrorMessage(error, 'fetch withdrawals')
    };
  }
}

export async function fetchWithdrawalsFromFirestore(ownerUid?: string | string[], userEmail?: string): Promise<WithdrawalRequest[]> {
  const res = await fetchWithdrawalsWithStatusFromFirestore(ownerUid, userEmail);
  return res.withdrawals;
}

export function subscribeToWithdrawalsFromFirestore(
  callback: (withdrawals: WithdrawalRequest[]) => void,
  ownerUid?: string | string[],
  userEmail?: string,
  onError?: (error: unknown) => void
): () => void {
  const path = 'withdrawals';
  const cleanTargetEmail = (userEmail || '').trim().toLowerCase();
  const baseCandidateUids = normalizeCandidateUids(ownerUid);
  const isUserScopedRequest = Boolean(baseCandidateUids.length > 0 || cleanTargetEmail);
  const streamKey = `withdrawals:${isUserScopedRequest ? `scoped:${baseCandidateUids.join(',')}:${cleanTargetEmail}` : 'admin_or_all'}`;

  return subscribeMultiplexedStream<WithdrawalRequest[]>(
    streamKey,
    'withdrawals:subscribe',
    (emitData, emitError) => {
      let isDisposed = false;
      let activeUnsubs: (() => void)[] = [];
      let lastBoundAuthKey = '__unset__';
      let hasRunSingleRestFallback = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;
      let retryAttempts = 0;

      const clearRetryTimer = () => {
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (quotaRetryTimer !== null) {
          clearTimeout(quotaRetryTimer);
          quotaRetryTimer = null;
        }
      };

      const cleanupActiveListeners = () => {
        clearRetryTimer();
        activeUnsubs.forEach((fn) => {
          try {
            fn();
          } catch {}
        });
        activeUnsubs = [];
      };

      const scheduleControlledRetry = (err: unknown) => {
        if (isDisposed || isFirestoreQuotaExceeded()) return;
        // STRICT: retry ONLY on transient UNAVAILABLE / DEADLINE_EXCEEDED
        if (!isRetryableTransientFirestoreError(err)) return;
        if (retryAttempts >= 3 || retryTimer !== null) return;
        const jitter = Math.floor(Math.random() * 250);
        const delayMs = Math.min(30000, 2000 * Math.pow(2, retryAttempts) + jitter);
        retryAttempts += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (isDisposed) return;
          lastBoundAuthKey = '__unset__';
          attachListeners();
        }, delayMs);
      };

      const attachListeners = () => {
        if (isDisposed) return;
        if (isFirestoreQuotaExceeded()) {
          cleanupActiveListeners();
          const remainingMs = Math.max(1500, QUOTA_COOLDOWN_MS - (Date.now() - quotaExceededTimestamp) + 300);
          quotaRetryTimer = setTimeout(() => {
            quotaRetryTimer = null;
            if (!isDisposed) {
              lastBoundAuthKey = '__unset__';
              attachListeners();
            }
          }, remainingMs);
          return;
        }
        const currentUser = auth.currentUser;
        const adminCtx = getActiveAdminAuthContext();
        const isAdmin = !isUserScopedRequest && isFirebaseVerifiedAdmin(adminCtx.user);

        // Do NOT attach un-scoped full-collection /withdrawals listener before Admin Google Auth is verified
        if (!isUserScopedRequest && !isAdmin) {
          lastBoundAuthKey = 'awaiting_verified_admin';
          cleanupActiveListeners();
          return;
        }

        const targetDb = isAdmin ? adminCtx.firestore : db;
        const nextAuthKey = isAdmin && adminCtx.user
          ? `admin:${adminCtx.user.uid}:${targetDb === adminDb ? 'admin' : 'primary'}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
          : (currentUser
              ? `${currentUser.uid}:${(currentUser.email || '').toLowerCase()}:user:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
              : `anon:${String(isAdmin)}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`);
        if (nextAuthKey === lastBoundAuthKey && activeUnsubs.length > 0) return;
        lastBoundAuthKey = nextAuthKey;
        hasRunSingleRestFallback = false;
        cleanupActiveListeners();

        const authEmailRaw = (currentUser?.email || '').trim();
        const authEmail = authEmailRaw.toLowerCase();
        const authMatchesTarget = Boolean(currentUser && (!cleanTargetEmail || !authEmail || authEmail === cleanTargetEmail));
        const candidateUids = normalizeCandidateUids(baseCandidateUids, authMatchesTarget ? currentUser?.uid : undefined);

        try {
          if (isUserScopedRequest) {
            const queryEmail = cleanTargetEmail || (authMatchesTarget ? authEmail : '');
            const bucketMaps: Map<string, WithdrawalRequest>[] = [];
            const restBucket = new Map<string, WithdrawalRequest>();
            let anyListenerSucceeded = false;
            let failedCount = 0;
            let expectedListenerCount = 0;

            const emitMerged = () => {
              if (isDisposed) return;
              const merged = new Map<string, WithdrawalRequest>();
              restBucket.forEach((v, k) => merged.set(k, v));
              bucketMaps.forEach((m) => m.forEach((v, k) => merged.set(k, v)));
              emitData(sortWithdrawalsNewestFirst(Array.from(merged.values())));
            };

            const runBoundedSingleRestCheck = (forwardError?: unknown) => {
              if (isDisposed || isFirestoreQuotaExceeded()) {
                if (forwardError) emitError(forwardError);
                return;
              }
              if (hasRunSingleRestFallback) return;
              hasRunSingleRestFallback = true;
              fetchAllWithdrawalsViaRestFallback({
                candidateUids,
                userEmail: queryEmail
              })
                .then((res) => {
                  if (isDisposed) return;
                  if (res.ok) {
                    retryAttempts = 0;
                    restBucket.clear();
                    res.withdrawals.forEach((item) => {
                      if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
                        restBucket.set(item.firestoreDocId || item.id, item);
                      }
                    });
                    emitMerged();
                  } else if (forwardError && !anyListenerSucceeded) {
                    scheduleControlledRetry(forwardError);
                    emitError(forwardError);
                  }
                })
                .catch((e) => {
                  if (!isDisposed && forwardError && !anyListenerSucceeded) {
                    scheduleControlledRetry(e || forwardError);
                    emitError(e || forwardError);
                  }
                });
            };

            const seenQuerySpecs = new Set<string>();
            const addQueryListener = (field: string, value: string, fallbackOnErr = false) => {
              const specKey = `${field}::${value}`;
              if (!value || seenQuerySpecs.has(specKey)) return;
              seenQuerySpecs.add(specKey);
              expectedListenerCount += 1;
              const bucket = new Map<string, WithdrawalRequest>();
              bucketMaps.push(bucket);
              activeUnsubs.push(
                onSnapshot(
                  query(collection(db, path), where(field, '==', value)),
                  (snap: any) => {
                    anyListenerSucceeded = true;
                    retryAttempts = 0;
                    clearRetryTimer();
                    recordFirestoreTelemetry('read', Math.max(1, snap.size), 'withdrawals:scopedSubscribe');
                    bucket.clear();
                    snap.forEach((docItem: any) => {
                      const data = docItem.data();
                      if (data) {
                        const item = normalizeWithdrawalRecordFromFirestore(docItem.id, data);
                        if (doesFinancialRecordBelongToUser(item, candidateUids, queryEmail)) {
                          bucket.set(item.firestoreDocId || item.id, item);
                        }
                      }
                    });
                    emitMerged();
                  },
                  (err) => {
                    failedCount += 1;
                    recordFirestoreErrorTelemetry(err, 'subscribeToWithdrawalsFromFirestore');
                    if (handlePossibleQuotaError(err)) {
                      if (!anyListenerSucceeded && failedCount >= expectedListenerCount) {
                        emitError(err);
                      }
                      return;
                    }
                    if (fallbackOnErr || (!anyListenerSucceeded && failedCount >= expectedListenerCount)) {
                      runBoundedSingleRestCheck(failedCount >= expectedListenerCount ? err : undefined);
                    }
                  }
                )
              );
            };

            if (currentUser && authMatchesTarget) {
              addQueryListener('ownerUid', currentUser.uid, true);
              addQueryListener('userId', currentUser.uid, false);
              if (queryEmail && authEmail && queryEmail === authEmail) {
                addQueryListener('userEmail', queryEmail, true);
              }
            } else if (!currentUser) {
              if (queryEmail) {
                addQueryListener('userEmail', queryEmail, true);
              }
              candidateUids.slice(0, 2).forEach((uid, i) => {
                addQueryListener('ownerUid', uid, i === 0);
              });
            } else {
              runBoundedSingleRestCheck();
            }
            return;
          }

          const unsubCollection = onSnapshot(
            collection(targetDb, path),
            (snap) => {
              if (isDisposed) return;
              retryAttempts = 0;
              clearRetryTimer();
              clearFirestoreQuotaExceeded();
              recordFirestoreTelemetry('read', Math.max(1, snap.size), 'withdrawals:subscribe');
              const map = new Map<string, WithdrawalRequest>();
              snap.forEach((docItem) => {
                const data = docItem.data();
                if (data) {
                  const item = normalizeWithdrawalRecordFromFirestore(docItem.id, data);
                  if (!isUserScopedRequest || isAdmin || doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail)) {
                    map.set(item.firestoreDocId || item.id, item);
                  }
                }
              });
              const sorted = sortWithdrawalsNewestFirst(Array.from(map.values()));
              if (!isUserScopedRequest) {
                withdrawalsRestCache = { data: sorted, ts: Date.now() };
              }
              emitData(sorted);
            },
            (err) => {
              recordFirestoreErrorTelemetry(err, 'subscribeToWithdrawalsFromFirestore');
              if (handlePossibleQuotaError(err)) {
                emitError(err);
                return;
              }
              if (!isDisposed && !hasRunSingleRestFallback) {
                hasRunSingleRestFallback = true;
                fetchAllWithdrawalsViaRestFallback()
                  .then((res) => {
                    if (isDisposed) return;
                    if (res.ok) {
                      const filtered = (!isUserScopedRequest || isAdmin)
                        ? res.withdrawals
                        : res.withdrawals.filter((item) => doesFinancialRecordBelongToUser(item, candidateUids, cleanTargetEmail));
                      emitData(filtered);
                    } else {
                      scheduleControlledRetry(err);
                      emitError(err);
                    }
                  })
                  .catch(() => {
                    if (!isDisposed) {
                      scheduleControlledRetry(err);
                      emitError(err);
                    }
                  });
              } else {
                scheduleControlledRetry(err);
                emitError(err);
              }
            }
          );

          activeUnsubs.push(unsubCollection);
        } catch (err) {
          scheduleControlledRetry(err);
          emitError(err);
        }
      };

      const handleNetworkOnline = () => {
        if (isDisposed) return;
        retryAttempts = 0;
        clearRetryTimer();
        lastBoundAuthKey = '__unset__';
        attachListeners();
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('online', handleNetworkOnline);
      }

      let unsubAuth: (() => void) | null = null;
      let unsubAdminAuth: (() => void) | null = null;
      waitForFirebaseAuthReady().then(() => {
        if (isDisposed) return;
        attachListeners();
        try {
          unsubAuth = onAuthStateChanged(auth, () => {
            attachListeners();
          });
        } catch {}
        try {
          unsubAdminAuth = onAuthStateChanged(adminAuth, () => {
            attachListeners();
          });
        } catch {}
      });

      return () => {
        isDisposed = true;
        cleanupActiveListeners();
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', handleNetworkOnline);
        }
        if (unsubAuth) {
          try {
            unsubAuth();
          } catch {}
        }
        if (unsubAdminAuth) {
          try {
            unsubAdminAuth();
          } catch {}
        }
      };
    },
    callback,
    onError
  );
}

export async function deleteWithdrawalFromFirestore(withdrawalId: string): Promise<void> {
  if (!withdrawalId) return;
  const { firestore: targetDb, user: adminUser } = getActiveAdminAuthContext();
  const isSignedAdmin = isFirebaseVerifiedAdmin(adminUser);
  try {
    const wRef = doc(targetDb, 'withdrawals', withdrawalId);
    const snap = await getDoc(wRef).catch(() => null);
    if (snap && snap.exists()) {
      const currentStatus = String(snap.data()?.status || 'pending').toLowerCase();
      if (currentStatus !== 'pending') {
        await setDoc(wRef, { adminHidden: true, updatedAt: new Date().toISOString() }, { merge: true }).catch(() => {});
        return;
      }
    } else {
      const restDoc = await findWithdrawalByIdViaRest(withdrawalId, isSignedAdmin);
      if (restDoc) {
        const currentStatus = String(restDoc.data?.status || 'pending').toLowerCase();
        if (currentStatus !== 'pending' && typeof fetch !== 'undefined') {
          await fetchFirestoreRestWithAuthRetry(
            `${getFirestoreRestBase()}/withdrawals/${encodeURIComponent(restDoc.docId)}?updateMask.fieldPaths=adminHidden&updateMask.fieldPaths=updatedAt`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                fields: encodeFirestoreRestFields({ adminHidden: true, updatedAt: new Date().toISOString() })
              })
            },
            isSignedAdmin
          ).catch(() => {});
          return;
        }
      }
    }
  } catch {}
  await updateWithdrawalStatusInFirestore(withdrawalId, 'cancelled');
}

// Support Tickets Cloud Database Sync (Cross-Device User + Admin Synchronization)
function normalizeSupportTicketFromFirestore(docId: string, data: Record<string, any>): SupportTicket {
  const id = String(data.id || docId).trim();
  const cleanEmail = String(data.userEmail || data.email || '').trim().toLowerCase();
  const rawImageUrls = Array.isArray(data.imageUrls)
    ? data.imageUrls.filter((u: any) => typeof u === 'string' && u.trim().length > 0)
    : [];
  const screenshotUrl = String(data.screenshotUrl || rawImageUrls[0] || '').trim() || undefined;
  const imageUrls = rawImageUrls.length > 0 ? rawImageUrls : (screenshotUrl ? [screenshotUrl] : undefined);
  const rawStatus = String(data.status || 'Open').trim();
  const status: SupportTicket['status'] =
    rawStatus === 'In Progress' || rawStatus === 'Resolved' ? rawStatus : 'Open';
  const createdAt = typeof data.createdAt === 'number' && Number.isFinite(data.createdAt)
    ? data.createdAt
    : (new Date(data.createdAt || 0).getTime() || Date.now());
  return {
    ...data,
    id,
    ownerUid: data.ownerUid ? String(data.ownerUid).trim() : undefined,
    userId: data.userId ? String(data.userId).trim() : (data.ownerUid ? String(data.ownerUid).trim() : undefined),
    userName: String(data.userName || 'Player'),
    userEmail: cleanEmail,
    userPhone: data.userPhone ? String(data.userPhone) : '',
    category: (data.category || 'Other Query') as SupportTicket['category'],
    problemDescription: String(data.problemDescription || ''),
    screenshotUrl,
    ...(imageUrls ? { imageUrls } : {}),
    status,
    createdAt,
    updatedAt: data.updatedAt ? String(data.updatedAt) : undefined
  } as SupportTicket;
}

function sortSupportTicketsNewestFirst(list: SupportTicket[]): SupportTicket[] {
  return [...list].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

function doesSupportTicketBelongToUser(
  ticket: SupportTicket,
  candidateUids: string[],
  cleanTargetEmail: string
): boolean {
  if (!ticket) return false;
  const itemEmail = String(ticket.userEmail || '').trim().toLowerCase();
  if (cleanTargetEmail && itemEmail && itemEmail !== cleanTargetEmail) {
    return false;
  }
  if (cleanTargetEmail && itemEmail === cleanTargetEmail) {
    return true;
  }
  const itemOwnerUid = String(ticket.ownerUid || '').trim();
  const itemUserId = String(ticket.userId || '').trim();
  const stripUsr = (v: string) => v.replace(/^usr-/, '');
  return candidateUids.some((uid) => {
    if (!uid) return false;
    const stripped = stripUsr(uid);
    return (
      (itemOwnerUid && (itemOwnerUid === uid || stripUsr(itemOwnerUid) === stripped)) ||
      (itemUserId && (itemUserId === uid || stripUsr(itemUserId) === stripped))
    );
  });
}

async function fetchSupportTicketDocViaRest(ticketId: string, preferAdmin = false): Promise<{ docId: string; data: Record<string, any> } | null> {
  if (typeof fetch === 'undefined' || !ticketId) return null;
  try {
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/support_tickets/${encodeURIComponent(ticketId)}`,
      { method: 'GET' },
      preferAdmin
    );
    if (!res.ok) return null;
    const docObj = await res.json();
    const decoded = decodeFirestoreRestDoc(docObj);
    return decoded && decoded.data ? decoded : null;
  } catch {
    return null;
  }
}

let supportTicketsRestCache: { data: SupportTicket[]; ts: number } | null = null;
let supportTicketsRestInFlight: Promise<{ tickets: SupportTicket[]; ok: boolean }> | null = null;

async function fetchAllSupportTicketsViaRestFallback(): Promise<{ tickets: SupportTicket[]; ok: boolean }> {
  if (isFirestoreQuotaExceeded()) return { tickets: supportTicketsRestCache?.data || [], ok: false };
  const now = Date.now();
  if (supportTicketsRestCache && now - supportTicketsRestCache.ts < REST_FALLBACK_TTL_MS) {
    return { tickets: supportTicketsRestCache.data, ok: true };
  }
  if (supportTicketsRestInFlight) {
    return supportTicketsRestInFlight;
  }
  supportTicketsRestInFlight = (async () => {
    try {
      if (typeof fetch === 'undefined') return { tickets: [], ok: false };
      const isSignedAdmin = isFirebaseVerifiedAdmin(adminAuth.currentUser) || isFirebaseVerifiedAdmin(auth.currentUser);
      const baseUrl = `${getFirestoreRestBase()}/support_tickets`;
      const map = new Map<string, SupportTicket>();
      let pageToken = '';
      for (let page = 0; page < 10; page++) {
        const url = pageToken
          ? `${baseUrl}?pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
          : `${baseUrl}?pageSize=300`;
        const res = await fetchFirestoreRestWithAuthRetry(url, { method: 'GET' }, isSignedAdmin);
        if (!res.ok) {
          if (res.status === 429) {
            handlePossibleQuotaError(classifyRestHttpStatusError(429));
          } else {
            recordFirestoreErrorTelemetry(classifyRestHttpStatusError(res.status), 'fetchAllSupportTicketsViaRestFallback');
          }
          return { tickets: [], ok: false };
        }
        const json = await res.json();
        const docs = Array.isArray(json?.documents) ? json.documents : [];
        docs.forEach((docObj: any) => {
          const decoded = decodeFirestoreRestDoc(docObj);
          if (decoded && decoded.data) {
            const item = normalizeSupportTicketFromFirestore(decoded.docId, decoded.data);
            if (item.id) {
              map.set(item.id, item);
            }
          }
        });
        pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
        if (!pageToken) break;
      }
      const list = sortSupportTicketsNewestFirst(Array.from(map.values()));
      supportTicketsRestCache = { data: list, ts: Date.now() };
      return { tickets: list, ok: true };
    } catch (err) {
      handlePossibleQuotaError(err);
      return { tickets: [], ok: false };
    } finally {
      supportTicketsRestInFlight = null;
    }
  })();
  return supportTicketsRestInFlight;
}

async function saveSupportTicketViaRestFallback(ticketPayload: Record<string, any>): Promise<boolean> {
  if (typeof fetch === 'undefined' || !ticketPayload || !ticketPayload.id) return false;
  try {
    const fields = encodeFirestoreRestFields(stripUndefinedFields({ ...ticketPayload }));
    const isSignedAdmin = isFirebaseVerifiedAdmin(adminAuth.currentUser) || isFirebaseVerifiedAdmin(auth.currentUser);
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/support_tickets/${encodeURIComponent(ticketPayload.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ fields })
      },
      isSignedAdmin
    );
    if (res.status === 429) {
      handlePossibleQuotaError(classifyRestHttpStatusError(429));
    }
    return res.ok;
  } catch {
    return false;
  }
}

async function deleteSupportTicketViaRestFallback(ticketId: string): Promise<boolean> {
  if (typeof fetch === 'undefined' || !ticketId) return false;
  try {
    const isSignedAdmin = isFirebaseVerifiedAdmin(adminAuth.currentUser) || isFirebaseVerifiedAdmin(auth.currentUser);
    const res = await fetchFirestoreRestWithAuthRetry(
      `${getFirestoreRestBase()}/support_tickets/${encodeURIComponent(ticketId)}`,
      { method: 'DELETE' },
      isSignedAdmin
    );
    if (res.status === 429) {
      handlePossibleQuotaError(classifyRestHttpStatusError(429));
    }
    return res.ok;
  } catch {
    return false;
  }
}

async function resolveNonCollidingTicketId(
  preferredId: string,
  cleanEmail: string,
  resolvedOwnerUid: string,
  createdAt?: number,
  problemDescription?: string
): Promise<string> {
  const normalizedPreferred = String(preferredId || '').trim() || 'QK-TK-1001';
  const cleanDesc = String(problemDescription || '').trim();

  const tryAvailable = async (candidateId: string): Promise<boolean> => {
    try {
      const snap = await getDoc(doc(db, 'support_tickets', candidateId));
      if (!snap.exists()) {
        const restCheck = await fetchSupportTicketDocViaRest(candidateId);
        return !restCheck;
      }
      const existing = snap.data() as SupportTicket;
      const existingEmail = String(existing.userEmail || '').trim().toLowerCase();
      const existingUid = String(existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      const sameTicket =
        Boolean(createdAt && Number(existing.createdAt) === Number(createdAt)) &&
        Boolean(cleanDesc && String(existing.problemDescription || '').trim() === cleanDesc);
      return Boolean(sameOwner && sameTicket);
    } catch {
      const restExisting = await fetchSupportTicketDocViaRest(candidateId);
      if (!restExisting) {
        return false;
      }
      const existing = restExisting.data as SupportTicket;
      const existingEmail = String(existing.userEmail || '').trim().toLowerCase();
      const existingUid = String(existing.ownerUid || existing.userId || '').trim();
      const sameOwner =
        (cleanEmail && existingEmail === cleanEmail) ||
        (resolvedOwnerUid && existingUid === resolvedOwnerUid);
      const sameTicket =
        Boolean(createdAt && Number(existing.createdAt) === Number(createdAt)) &&
        Boolean(cleanDesc && String(existing.problemDescription || '').trim() === cleanDesc);
      return Boolean(sameOwner && sameTicket);
    }
  };

  if (await tryAvailable(normalizedPreferred)) {
    return normalizedPreferred;
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const randSuffix = 100000 + Math.floor((Date.now() % 800000) + Math.random() * 99999);
    const candidate = `QK-TK-${String(randSuffix).slice(0, 6)}`;
    if (await tryAvailable(candidate)) {
      return candidate;
    }
  }
  return `QK-TK-${Date.now().toString().slice(-6)}`;
}

async function prepareSupportTicketPayload(ticket: SupportTicket): Promise<Record<string, any>> {
  const cleanEmail = (ticket.userEmail || auth.currentUser?.email || '').trim().toLowerCase();
  const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  const authMatchesOwner = Boolean(auth.currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));
  const resolvedOwnerUid = (
    ticket.ownerUid ||
    ticket.userId ||
    (authMatchesOwner ? auth.currentUser?.uid : '') ||
    (cleanEmail ? `usr-${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${ticket.id}`)
  ).trim();

  let safeScreenshotUrl = ticket.screenshotUrl || (Array.isArray(ticket.imageUrls) && ticket.imageUrls[0]) || '';
  if (typeof safeScreenshotUrl === 'string' && safeScreenshotUrl.startsWith('data:image/') && safeScreenshotUrl.length > MAX_DATA_URL_LENGTH) {
    try {
      safeScreenshotUrl = await compressImage(safeScreenshotUrl, 900, 900, 0.65);
    } catch {}
  }

  const imageUrls = Array.isArray(ticket.imageUrls) && ticket.imageUrls.length > 0
    ? ticket.imageUrls.map((u, idx) => (idx === 0 && safeScreenshotUrl ? safeScreenshotUrl : u)).filter(Boolean)
    : (safeScreenshotUrl ? [safeScreenshotUrl] : undefined);

  const createdAt = typeof ticket.createdAt === 'number' && Number.isFinite(ticket.createdAt)
    ? ticket.createdAt
    : Date.now();
  const messages = Array.isArray(ticket.messages) && ticket.messages.length > 0
    ? ticket.messages
    : (ticket.problemDescription
        ? [{
            id: `init-${ticket.id}`,
            sender: 'user' as const,
            senderName: ticket.userName || 'Player',
            message: ticket.problemDescription,
            timestamp: createdAt
          }]
        : []);

  return stripUndefinedFields({
    ...ticket,
    id: ticket.id,
    ownerUid: resolvedOwnerUid,
    userId: resolvedOwnerUid,
    userEmail: cleanEmail,
    userName: ticket.userName || 'Player',
    userPhone: ticket.userPhone || '',
    category: ticket.category || 'Other Query',
    problemDescription: String(ticket.problemDescription || ''),
    ...(safeScreenshotUrl ? { screenshotUrl: safeScreenshotUrl } : {}),
    ...(imageUrls && imageUrls.length > 0 ? { imageUrls } : {}),
    status: ticket.status || 'Open',
    createdAt,
    updatedAt: new Date().toISOString(),
    messages
  });
}

export async function submitSupportTicketToFirestore(
  ticket: SupportTicket
): Promise<{ success: boolean; ticket?: SupportTicket; error?: string }> {
  if (!ticket || !ticket.id) {
    return { success: false, error: 'Invalid support ticket.' };
  }
  await waitForFirebaseAuthReady();
  const cleanEmail = (ticket.userEmail || auth.currentUser?.email || '').trim().toLowerCase();
  const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  const authMatchesOwner = Boolean(auth.currentUser && (!cleanEmail || !authEmail || authEmail === cleanEmail));
  const resolvedOwnerUid = (
    ticket.ownerUid ||
    ticket.userId ||
    (authMatchesOwner ? auth.currentUser?.uid : '') ||
    (cleanEmail ? `usr-${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${ticket.id}`)
  ).trim();

  const finalId = isFirestoreQuotaExceeded()
    ? ticket.id
    : await resolveNonCollidingTicketId(
        ticket.id,
        cleanEmail,
        resolvedOwnerUid,
        ticket.createdAt,
        ticket.problemDescription
      );

  const payload = await prepareSupportTicketPayload({
    ...ticket,
    id: finalId,
    ownerUid: resolvedOwnerUid,
    userId: resolvedOwnerUid,
    userEmail: cleanEmail
  });

  if (isFirestoreQuotaExceeded()) {
    return { success: true, ticket: normalizeSupportTicketFromFirestore(finalId, payload) };
  }

  let persisted = false;
  try {
    await setDoc(doc(db, 'support_tickets', finalId), payload, { merge: true });
    persisted = true;
  } catch (error) {
    if (handlePossibleQuotaError(error)) {
      return { success: true, ticket: normalizeSupportTicketFromFirestore(finalId, payload) };
    }
  }

  if (!persisted) {
    persisted = await saveSupportTicketViaRestFallback(payload);
  }

  if (!persisted) {
    return {
      success: false,
      ticket: normalizeSupportTicketFromFirestore(finalId, payload),
      error: 'Unable to sync support ticket to Firestore. Saved locally for retry.'
    };
  }

  return {
    success: true,
    ticket: normalizeSupportTicketFromFirestore(finalId, payload)
  };
}

export async function saveSupportTicketToFirestore(ticket: SupportTicket): Promise<void> {
  if (!ticket || !ticket.id || isFirestoreQuotaExceeded()) return;
  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  const targetDb = isFirebaseVerifiedAdmin(adminCtx.user) ? adminCtx.firestore : db;
  const payload = await prepareSupportTicketPayload(ticket);
  try {
    await setDoc(doc(targetDb, 'support_tickets', ticket.id), payload, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    const savedViaRest = await saveSupportTicketViaRestFallback(payload);
    if (!savedViaRest) {
      console.warn(`Firestore ticket save notice (${ticket.id}):`, error);
    }
  }
}

export async function fetchSupportTicketsWithStatusFromFirestore(
  ownerUid?: string | string[],
  userEmail?: string,
  isAdminView = false
): Promise<{ tickets: SupportTicket[]; ok: boolean; errorMessage?: string }> {
  if (isFirestoreQuotaExceeded()) {
    return { tickets: [], ok: false, errorMessage: 'Firestore quota exceeded.' };
  }
  await waitForFirebaseAuthReady();
  const currentUser = auth.currentUser;
  const adminCtx = getActiveAdminAuthContext();
  const isAdmin = isAdminView || isFirebaseVerifiedAdmin(adminCtx.user);
  const targetDb = isAdmin ? adminCtx.firestore : db;
  const path = 'support_tickets';
  const cleanTargetEmail = (userEmail || (!isAdmin ? currentUser?.email : '') || '').trim().toLowerCase();
  const authEmail = (currentUser?.email || '').trim().toLowerCase();
  const authMatchesTarget = Boolean(currentUser && (!cleanTargetEmail || !authEmail || authEmail === cleanTargetEmail));
  const candidateUids = normalizeCandidateUids(ownerUid, !isAdmin && authMatchesTarget ? currentUser?.uid : undefined);

  try {
    const map = new Map<string, SupportTicket>();

    if (!isAdmin && (candidateUids.length > 0 || cleanTargetEmail)) {
      const sdkTasks: Promise<any>[] = [];
      let emailQueryIndex = -1;

      if (currentUser && authMatchesTarget) {
        sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', currentUser.uid))).catch(() => null));
        sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', currentUser.uid))).catch(() => null));
        if (cleanTargetEmail) {
          emailQueryIndex = sdkTasks.length;
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', cleanTargetEmail))).catch(() => null));
        }
      } else if (!currentUser) {
        if (cleanTargetEmail) {
          emailQueryIndex = sdkTasks.length;
          sdkTasks.push(getDocs(query(collection(db, path), where('userEmail', '==', cleanTargetEmail))).catch(() => null));
        }
        candidateUids.slice(0, 3).forEach((uid) => {
          sdkTasks.push(getDocs(query(collection(db, path), where('ownerUid', '==', uid))).catch(() => null));
          sdkTasks.push(getDocs(query(collection(db, path), where('userId', '==', uid))).catch(() => null));
        });
      }

      const snapshots = sdkTasks.length > 0 ? await Promise.all(sdkTasks) : [];
      const anySnapSucceeded = snapshots.some((s) => s !== null);
      const emailSnapFailed = emailQueryIndex >= 0 && snapshots[emailQueryIndex] === null;

      snapshots.forEach((snap) => {
        if (!snap) return;
        snap.forEach((docItem: any) => {
          const data = docItem.data();
          if (data) {
            const item = normalizeSupportTicketFromFirestore(docItem.id, data);
            if (doesSupportTicketBelongToUser(item, candidateUids, cleanTargetEmail)) {
              map.set(item.id, item);
            }
          }
        });
      });

      const needsRestSupplemental =
        !anySnapSucceeded ||
        emailSnapFailed ||
        !authMatchesTarget;

      let restOk = false;
      if (needsRestSupplemental) {
        const restRes = await fetchAllSupportTicketsViaRestFallback();
        if (restRes.ok) {
          restOk = true;
          restRes.tickets.forEach((item) => {
            if (doesSupportTicketBelongToUser(item, candidateUids, cleanTargetEmail)) {
              map.set(item.id, item);
            }
          });
        }
      }

      if (!anySnapSucceeded && !restOk) {
        return { tickets: [], ok: false, errorMessage: 'Unable to load support tickets from Firestore.' };
      }

      return { tickets: sortSupportTicketsNewestFirst(Array.from(map.values())), ok: true };
    }

    if (isAdmin) {
      try {
        const snap = await getDocs(collection(targetDb, path));
        snap.forEach((docItem) => {
          const data = docItem.data();
          if (data) {
            const item = normalizeSupportTicketFromFirestore(docItem.id, data);
            map.set(item.id, item);
          }
        });
        return { tickets: sortSupportTicketsNewestFirst(Array.from(map.values())), ok: true };
      } catch (err) {
        const restRes = await fetchAllSupportTicketsViaRestFallback();
        if (restRes.ok) {
          return { tickets: restRes.tickets, ok: true };
        }
        throw err;
      }
    }

    return { tickets: [], ok: true };
  } catch (error: any) {
    handlePossibleQuotaError(error);
    return {
      tickets: [],
      ok: false,
      errorMessage: error instanceof Error ? error.message : String(error || '')
    };
  }
}

export async function fetchSupportTicketsFromFirestore(
  ownerUid?: string | string[],
  userEmail?: string,
  isAdminView = false
): Promise<SupportTicket[]> {
  const res = await fetchSupportTicketsWithStatusFromFirestore(ownerUid, userEmail, isAdminView);
  return res.tickets;
}

export function subscribeToSupportTicketsFromFirestore(
  callback: (tickets: SupportTicket[]) => void,
  options?: {
    ownerUid?: string | string[];
    userEmail?: string;
    isAdmin?: boolean;
    onError?: (error: unknown) => void;
  }
): () => void {
  const path = 'support_tickets';
  const isAdminRequested = Boolean(options?.isAdmin);
  const cleanTargetEmail = (options?.userEmail || '').trim().toLowerCase();
  const baseCandidateUids = normalizeCandidateUids(options?.ownerUid);
  const streamKey = `support_tickets:${isAdminRequested ? 'admin' : `scoped:${baseCandidateUids.join(',')}:${cleanTargetEmail}`}`;

  return subscribeMultiplexedStream<SupportTicket[]>(
    streamKey,
    'support_tickets:subscribe',
    (emitData, emitError) => {
      let isDisposed = false;
      let activeUnsubs: (() => void)[] = [];
      let lastBoundAuthKey = '__unset__';
      let hasRunSingleRestFallback = false;
      let quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;

      const clearQuotaRetry = () => {
        if (quotaRetryTimer !== null) {
          clearTimeout(quotaRetryTimer);
          quotaRetryTimer = null;
        }
      };

      const cleanupActiveListeners = () => {
        clearQuotaRetry();
        activeUnsubs.forEach((fn) => {
          try {
            fn();
          } catch {}
        });
        activeUnsubs = [];
      };

      const attachListeners = () => {
        if (isDisposed) return;
        if (isFirestoreQuotaExceeded()) {
          cleanupActiveListeners();
          const remainingMs = Math.max(1500, QUOTA_COOLDOWN_MS - (Date.now() - quotaExceededTimestamp) + 300);
          quotaRetryTimer = setTimeout(() => {
            quotaRetryTimer = null;
            if (!isDisposed) {
              lastBoundAuthKey = '__unset__';
              attachListeners();
            }
          }, remainingMs);
          return;
        }
        const currentUser = auth.currentUser;
        const adminCtx = getActiveAdminAuthContext();
        const isAdmin = isFirebaseVerifiedAdmin(adminCtx.user) && (isAdminRequested || (!cleanTargetEmail && baseCandidateUids.length === 0));

        if (isAdminRequested && !isFirebaseVerifiedAdmin(adminCtx.user)) {
          lastBoundAuthKey = 'awaiting_verified_admin';
          cleanupActiveListeners();
          return;
        }

        const targetDb = isAdmin ? adminCtx.firestore : db;
        const nextAuthKey = isAdmin && adminCtx.user
          ? `admin:${adminCtx.user.uid}:${targetDb === adminDb ? 'admin' : 'primary'}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
          : (currentUser
              ? `${currentUser.uid}:${(currentUser.email || '').toLowerCase()}:${String(isAdmin)}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`
              : `anon:${String(isAdmin)}:${baseCandidateUids.join(',')}:${cleanTargetEmail}`);
        if (nextAuthKey === lastBoundAuthKey && activeUnsubs.length > 0) return;
        lastBoundAuthKey = nextAuthKey;
        hasRunSingleRestFallback = false;
        cleanupActiveListeners();

        const resolvedEmail = cleanTargetEmail || (!isAdmin ? (currentUser?.email || '').trim().toLowerCase() : '');
        const authEmail = (currentUser?.email || '').trim().toLowerCase();
        const authMatchesTarget = Boolean(currentUser && (!resolvedEmail || !authEmail || authEmail === resolvedEmail));
        const candidateUids = normalizeCandidateUids(baseCandidateUids, !isAdmin && authMatchesTarget ? currentUser?.uid : undefined);

        if (isAdmin) {
          const runSingleAdminRestFallback = () => {
            if (isDisposed || hasRunSingleRestFallback || isFirestoreQuotaExceeded()) return;
            hasRunSingleRestFallback = true;
            fetchAllSupportTicketsViaRestFallback().then((res) => {
              if (!isDisposed && res.ok) {
                emitData(res.tickets);
              }
            }).catch(() => {});
          };

          try {
            const unsubAll = onSnapshot(collection(targetDb, path), (snap) => {
              if (isDisposed) return;
              recordFirestoreTelemetry('read', Math.max(1, snap.size), 'support_tickets:adminSubscribe');
              const map = new Map<string, SupportTicket>();
              snap.forEach((docItem) => {
                const data = docItem.data();
                if (data) {
                  const item = normalizeSupportTicketFromFirestore(docItem.id, data);
                  map.set(item.id, item);
                }
              });
              emitData(sortSupportTicketsNewestFirst(Array.from(map.values())));
            }, (err) => {
              recordFirestoreErrorTelemetry(err, 'subscribeToSupportTicketsFromFirestore');
              if (handlePossibleQuotaError(err)) {
                emitError(err);
                return;
              }
              runSingleAdminRestFallback();
              emitError(err);
            });
            activeUnsubs.push(unsubAll);
          } catch (err) {
            runSingleAdminRestFallback();
            emitError(err);
          }
          return;
        }

        if (!resolvedEmail && candidateUids.length === 0) return;

        const bucketMaps: Map<string, SupportTicket>[] = [];
        const restBucket = new Map<string, SupportTicket>();

        const emitMerged = () => {
          if (isDisposed) return;
          const merged = new Map<string, SupportTicket>();
          restBucket.forEach((v, k) => merged.set(k, v));
          bucketMaps.forEach((m) => m.forEach((v, k) => merged.set(k, v)));
          emitData(sortSupportTicketsNewestFirst(Array.from(merged.values())));
        };

        const runBoundedSingleRestCheck = () => {
          if (isDisposed || hasRunSingleRestFallback || isFirestoreQuotaExceeded()) return;
          hasRunSingleRestFallback = true;
          fetchAllSupportTicketsViaRestFallback().then((res) => {
            if (isDisposed || !res.ok) return;
            restBucket.clear();
            res.tickets.forEach((item) => {
              if (doesSupportTicketBelongToUser(item, candidateUids, resolvedEmail)) {
                restBucket.set(item.id, item);
              }
            });
            emitMerged();
          }).catch(() => {});
        };

        const seenSpecs = new Set<string>();
        const addQueryListener = (field: string, value: string, fallbackOnErr = false) => {
          const specKey = `${field}::${value}`;
          if (!value || seenSpecs.has(specKey)) return;
          seenSpecs.add(specKey);
          const bucket = new Map<string, SupportTicket>();
          bucketMaps.push(bucket);
          activeUnsubs.push(onSnapshot(query(collection(db, path), where(field, '==', value)), (snap: any) => {
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'support_tickets:scopedSubscribe');
            bucket.clear();
            snap.forEach((docItem: any) => {
              const data = docItem.data();
              if (data) {
                const item = normalizeSupportTicketFromFirestore(docItem.id, data);
                if (doesSupportTicketBelongToUser(item, candidateUids, resolvedEmail)) {
                  bucket.set(item.id, item);
                }
              }
            });
            emitMerged();
          }, (err) => {
            recordFirestoreErrorTelemetry(err, 'subscribeToSupportTicketsFromFirestore');
            if (handlePossibleQuotaError(err)) return;
            if (fallbackOnErr) {
              runBoundedSingleRestCheck();
            }
          }));
        };

        try {
          if (currentUser && authMatchesTarget) {
            addQueryListener('ownerUid', currentUser.uid, true);
            addQueryListener('userId', currentUser.uid, false);
            if (resolvedEmail) {
              addQueryListener('userEmail', resolvedEmail, true);
            }
          } else if (!currentUser) {
            if (resolvedEmail) {
              addQueryListener('userEmail', resolvedEmail, true);
            }
            candidateUids.slice(0, 3).forEach((uid, i) => {
              addQueryListener('ownerUid', uid, i === 0);
              addQueryListener('userId', uid, false);
            });
          } else {
            runBoundedSingleRestCheck();
          }
        } catch (err) {
          runBoundedSingleRestCheck();
          emitError(err);
        }
      };

      let unsubAuth: (() => void) | null = null;
      let unsubAdminAuth: (() => void) | null = null;
      waitForFirebaseAuthReady().then(() => {
        if (isDisposed) return;
        attachListeners();
        try {
          unsubAuth = onAuthStateChanged(auth, () => {
            attachListeners();
          });
        } catch {}
        try {
          unsubAdminAuth = onAuthStateChanged(adminAuth, () => {
            attachListeners();
          });
        } catch {}
      });

      return () => {
        isDisposed = true;
        cleanupActiveListeners();
        if (unsubAuth) {
          try {
            unsubAuth();
          } catch {}
        }
        if (unsubAdminAuth) {
          try {
            unsubAdminAuth();
          } catch {}
        }
      };
    },
    callback,
    options?.onError
  );
}

export async function deleteSupportTicketFromFirestore(ticketId: string): Promise<void> {
  if (!ticketId || isFirestoreQuotaExceeded()) return;
  const { firestore: targetDb } = getActiveAdminAuthContext();
  let sdkDeleted = false;
  try {
    await deleteDoc(doc(targetDb, 'support_tickets', ticketId));
    sdkDeleted = true;
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
  }
  if (!sdkDeleted) {
    await deleteSupportTicketViaRestFallback(ticketId);
  }
  try {
    if (!isFirestoreQuotaExceeded()) {
      const q = query(collection(targetDb, 'support_tickets'), where('id', '==', ticketId));
      const snap = await getDocs(q);
      const deletePromises: Promise<void>[] = [];
      snap.forEach((docItem) => {
        deletePromises.push(deleteDoc(docItem.ref));
      });
      if (deletePromises.length > 0) {
        await Promise.all(deletePromises);
      }
    }
  } catch {}
}

// Contest Entries Firestore Cloud Database Persistence
export function getScopedContestEntryDocId(entry: Pick<ContestEntry, 'contestId' | 'entryId' | 'ownerUid'>): string {
  const safeEntryId = String(entry.entryId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!entry.contestId) return safeEntryId.slice(0, 120);
  const safeContestId = String(entry.contestId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeOwner = entry.ownerUid
    ? `__${String(entry.ownerUid).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}`
    : '';
  return `${safeContestId}__${safeEntryId}${safeOwner}`.slice(0, 120);
}

export async function saveContestEntryToFirestore(entry: ContestEntry): Promise<void> {
  if (!entry || !entry.entryId || isFirestoreQuotaExceeded()) return;
  const docId = getScopedContestEntryDocId(entry);
  const path = `contest_entries/${docId}`;
  try {
    // Strip stale cross-contest fields cleanly when writing active initial/unreplaced entries
    await setDoc(doc(db, 'contest_entries', docId), {
      ...entry,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    console.warn(`Firestore contest entry save notice (${path}):`, error);
  }
}

export async function fetchContestEntriesWithStatusFromFirestore(contestId: string): Promise<{
  entries: ContestEntry[];
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
}> {
  if (!contestId) return { entries: [], ok: true };
  if (isFirestoreQuotaExceeded()) {
    return { entries: [], ok: false, errorCode: 'resource-exhausted', errorMessage: 'Firestore quota exceeded' };
  }
  const path = 'contest_entries';
  try {
    const q = query(collection(db, path), where('contestId', '==', contestId));
    const snap = await getDocs(q);
    const list: ContestEntry[] = [];
    snap.forEach((docItem) => {
      const data = docItem.data();
      if (data && data.entryId) {
        list.push(data as ContestEntry);
      }
    });
    return { entries: list, ok: true };
  } catch (error: any) {
    handlePossibleQuotaError(error);
    return {
      entries: [],
      ok: false,
      errorCode: error?.code || 'unknown',
      errorMessage: error?.message || 'Failed to load contest entries'
    };
  }
}

export async function fetchContestEntriesFromFirestore(contestId: string): Promise<ContestEntry[]> {
  const res = await fetchContestEntriesWithStatusFromFirestore(contestId);
  return res.entries;
}

export function subscribeToContestEntriesFromFirestore(
  contestId: string,
  callback: (entries: ContestEntry[]) => void,
  onError?: (error: { code?: string; message?: string }) => void
): () => void {
  if (!contestId || isFirestoreQuotaExceeded()) return () => {};
  const path = 'contest_entries';
  return subscribeMultiplexedStream<ContestEntry[]>(
    `contest_entries:${contestId}`,
    'contest_entries:subscribe',
    (emitData, emitError) => {
      try {
        const q = query(collection(db, path), where('contestId', '==', contestId));
        return onSnapshot(
          q,
          (snap) => {
            recordFirestoreTelemetry('read', Math.max(1, snap.size), 'contest_entries:subscribe');
            const list: ContestEntry[] = [];
            snap.forEach((docItem) => {
              const data = docItem.data();
              if (data && data.entryId) {
                list.push(data as ContestEntry);
              }
            });
            emitData(list);
          },
          (error: any) => {
            handlePossibleQuotaError(error);
            recordFirestoreErrorTelemetry(error, 'subscribeToContestEntriesFromFirestore');
            console.warn(`Firestore contest entries subscription notice (${contestId}):`, error);
            emitError({
              code: error?.code || 'unknown',
              message: error?.message || 'Failed to sync leaderboard entries'
            });
          }
        );
      } catch (err: any) {
        emitError({ code: err?.code || 'unknown', message: err?.message || 'Failed to subscribe' });
        return () => {};
      }
    },
    callback,
    onError ? (err: any) => onError({ code: err?.code, message: err?.message }) : undefined
  );
}

export async function fetchAllContestEntriesFromFirestore(): Promise<ContestEntry[]> {
  if (isFirestoreQuotaExceeded()) return [];
  const path = 'contest_entries';
  try {
    const snap = await getDocs(collection(db, path));
    const list: ContestEntry[] = [];
    snap.forEach((docItem) => {
      const data = docItem.data();
      if (data && data.entryId) {
        list.push(data as ContestEntry);
      }
    });
    return list;
  } catch (error) {
    return [];
  }
}

export async function fetchUserSettledContestEntriesFromFirestore(
  candidateUids: string[],
  userEmail?: string
): Promise<ContestEntry[]> {
  if (isFirestoreQuotaExceeded()) return [];
  const cleanEmail = (userEmail || '').trim().toLowerCase();
  const uids = Array.from(new Set((candidateUids || []).map((s) => (s || '').trim()).filter(Boolean))).slice(0, 6);
  if (uids.length === 0 && !cleanEmail) return [];
  const map = new Map<string, ContestEntry>();
  const tasks: Promise<void>[] = [];

  uids.forEach((uid) => {
    tasks.push(
      getDocs(query(collection(db, 'contest_entries'), where('ownerUid', '==', uid)))
        .then((snap) => {
          snap.forEach((docItem) => {
            const data = docItem.data() as ContestEntry;
            if (data && data.entryId && data.settlementStatus === 'settled' && (data.settledPrizeRupees || 0) > 0) {
              map.set(`${data.contestId || ''}::${data.entryId}`, data);
            }
          });
        })
        .catch(() => {})
    );
  });

  if (cleanEmail) {
    tasks.push(
      getDocs(query(collection(db, 'contest_entries'), where('userEmail', '==', cleanEmail)))
        .then((snap) => {
          snap.forEach((docItem) => {
            const data = docItem.data() as ContestEntry;
            if (data && data.entryId && data.settlementStatus === 'settled' && (data.settledPrizeRupees || 0) > 0) {
              map.set(`${data.contestId || ''}::${data.entryId}`, data);
            }
          });
        })
        .catch(() => {})
    );
  }

  await Promise.all(tasks);
  return Array.from(map.values());
}


// Financial Ledger Audit Records Persistence
export async function saveFinancialLedgerToFirestore(record: FinancialLedgerRecord): Promise<void> {
  if (!record || !record.transactionId || isFirestoreQuotaExceeded()) return;
  const path = `financial_ledgers/${record.transactionId}`;
  try {
    await setDoc(doc(db, 'financial_ledgers', record.transactionId), {
      ...record,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    if (handlePossibleQuotaError(error)) return;
    console.warn(`Firestore ledger save notice (${record.transactionId}):`, error);
  }
}

export async function fetchFinancialLedgersFromFirestore(contestId?: string, ownerUid?: string): Promise<FinancialLedgerRecord[]> {
  if (isFirestoreQuotaExceeded()) return [];
  const path = 'financial_ledgers';
  try {
    let q = query(collection(db, path));
    if (contestId) {
      q = query(collection(db, path), where('contestId', '==', contestId));
    } else if (ownerUid) {
      q = query(collection(db, path), where('ownerUid', '==', ownerUid));
    }
    const snap = await getDocs(q);
    const list: FinancialLedgerRecord[] = [];
    snap.forEach((docItem) => {
      const data = docItem.data();
      if (data && data.transactionId) {
        list.push(data as FinancialLedgerRecord);
      }
    });
    list.sort((a, b) => b.timestampMs - a.timestampMs);
    return list;
  } catch (error) {
    return [];
  }
}

// Contest Final Settlement Wallet Credit Helper with strict Idempotency Guard across split user docs
export async function creditWalletForSettlementWithStatus(
  ownerUid: string,
  amountRupees: number,
  contestId?: string,
  fallbackUserId?: string,
  userEmail?: string
): Promise<{
  credited: boolean;
  alreadyCredited?: boolean;
  walletBalance?: number;
  totalWonAmount?: number;
  error?: string;
}> {
  if (!ownerUid || amountRupees <= 0 || isFirestoreQuotaExceeded()) {
    return { credited: false, error: 'Invalid settlement parameters or quota exceeded.' };
  }
  await waitForFirebaseAuthReady();
  try {
    const cleanEmail = (userEmail || '').trim().toLowerCase();
    const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    const strippedOwnerUid = ownerUid.replace(/^usr-/, '');
    const adminCtx = getActiveAdminAuthContext();
    const isAdminActor = isFirebaseVerifiedAdmin(adminCtx.user);
    const targetDb = isAdminActor ? adminCtx.firestore : db;

    const currentAuthEmail = (auth.currentUser?.email || '').trim().toLowerCase();
    const authMatchesTarget = Boolean(auth.currentUser?.uid && (!cleanEmail || !currentAuthEmail || currentAuthEmail === cleanEmail));
    const authMatchUid = authMatchesTarget && auth.currentUser?.uid ? auth.currentUser.uid : '';

    const candidateUserDocIds = Array.from(
      new Set(
        [safeEmailDocId, authMatchUid, ownerUid, strippedOwnerUid, fallbackUserId]
          .map((s) => (s || '').trim())
          .filter((s) => Boolean(s) && !s.startsWith('usr-') && !s.startsWith('QK-USR-'))
      )
    );
    const candidateUserRefs = candidateUserDocIds.map((id) => doc(targetDb, 'users', id));

    const settlementDocIds = contestId
      ? Array.from(
          new Set(
            [
              `settlement_${contestId}_${ownerUid}`,
              safeEmailDocId ? `settlement_${contestId}_${safeEmailDocId}` : '',
              authMatchUid ? `settlement_${contestId}_${authMatchUid}` : ''
            ].filter(Boolean)
          )
        )
      : [];
    const settlementRefs = settlementDocIds.map((id) => doc(targetDb, 'contest_settlements', id));
    const primarySettlementRef = settlementRefs[0] || null;

    const txResult = await runTransaction(targetDb, async (transaction) => {
      // 1. ALL reads first (settlement lock docs + all candidate user docs)
      const settlementSnaps = await Promise.all(
        settlementRefs.map((ref) => transaction.get(ref).catch(() => null))
      );
      const userSnaps = await Promise.all(
        candidateUserRefs.map((ref) => transaction.get(ref).catch(() => null))
      );

      let freshestData: any = null;
      let freshestUpdatedMs = -1;
      let maxExistingTotalWon = 0;
      const existingRefs: typeof candidateUserRefs = [];
      userSnaps.forEach((snap, idx) => {
        if (snap && snap.exists()) {
          const d = snap.data();
          if (d?.isDeleted || d?.status === 'deleted') return;
          existingRefs.push(candidateUserRefs[idx]);
          maxExistingTotalWon = Math.max(maxExistingTotalWon, Number(d?.totalWonAmount) || 0);
          const rawMs = new Date(d?.updatedAt || 0).getTime();
          const ms = Number.isFinite(rawMs) ? rawMs : 0;
          if (!freshestData || ms >= freshestUpdatedMs) {
            freshestData = d;
            freshestUpdatedMs = ms;
          }
        }
      });

      const alreadySettled = settlementSnaps.some((s) => Boolean(s && s.exists()));
      if (alreadySettled) {
        return {
          credited: false,
          alreadyCredited: true,
          walletBalance: freshestData ? Math.max(0, Number(freshestData.walletBalance) || 0) : undefined,
          totalWonAmount: freshestData ? Math.max(maxExistingTotalWon, Number(freshestData.totalWonAmount) || 0) : undefined
        };
      }

      const nowIso = new Date().toISOString();
      const currentBal = freshestData ? Math.max(0, Number(freshestData.walletBalance) || 0) : 0;
      const currentWon = freshestData ? Math.max(maxExistingTotalWon, Number(freshestData.totalWonAmount) || 0) : 0;
      const nextWalletBalance = currentBal + amountRupees;
      const nextTotalWon = currentWon + amountRupees;

      // 2. Atomic writes across all matching user docs + settlement lock doc
      if (existingRefs.length > 0) {
        existingRefs.forEach((uRef) => {
          transaction.set(
            uRef,
            {
              walletBalance: nextWalletBalance,
              totalWonAmount: nextTotalWon,
              updatedAt: nowIso
            },
            { merge: true }
          );
        });
      } else {
        const chosenRef =
          (safeEmailDocId ? doc(targetDb, 'users', safeEmailDocId) : null) ||
          (authMatchUid ? doc(targetDb, 'users', authMatchUid) : null) ||
          doc(targetDb, 'users', ownerUid);
        transaction.set(
          chosenRef,
          {
            id: fallbackUserId || ownerUid,
            uid: authMatchUid || ownerUid,
            email: cleanEmail,
            walletBalance: nextWalletBalance,
            totalWonAmount: nextTotalWon,
            quizzesPlayed: 1,
            updatedAt: nowIso
          },
          { merge: true }
        );
      }

      if (primarySettlementRef) {
        transaction.set(primarySettlementRef, {
          contestId: contestId || '',
          ownerUid: authMatchUid || ownerUid,
          originalOwnerUid: ownerUid,
          userEmail: cleanEmail,
          prizeRupees: amountRupees,
          creditedAt: nowIso
        });
      }

      return {
        credited: true,
        alreadyCredited: false,
        walletBalance: nextWalletBalance,
        totalWonAmount: nextTotalWon
      };
    });

    return txResult;
  } catch (err: any) {
    handlePossibleQuotaError(err);
    console.warn(`Wallet credit transaction notice for ${ownerUid}:`, err);
    return { credited: false, error: err?.message || String(err || '') };
  }
}

export async function creditWalletForSettlement(
  ownerUid: string,
  amountRupees: number,
  contestId?: string,
  fallbackUserId?: string,
  userEmail?: string
): Promise<boolean> {
  const res = await creditWalletForSettlementWithStatus(ownerUid, amountRupees, contestId, fallbackUserId, userEmail);
  return res.credited;
}

export async function updateQuizAttemptPrizeInFirestore(
  contestId: string,
  ownerUid: string,
  finalPrizeRupees: number,
  finalRank?: number,
  entryId?: string,
  fallbackUserId?: string,
  userEmail?: string
): Promise<void> {
  if (!contestId || (!ownerUid && !fallbackUserId && !userEmail) || isFirestoreQuotaExceeded()) return;
  try {
    const targetUids = Array.from(new Set([ownerUid, fallbackUserId, auth.currentUser?.uid].filter(Boolean))) as string[];
    for (const uid of targetUids) {
      const q = query(collection(db, 'quiz_attempts'), where('ownerUid', '==', uid));
      const snap = await getDocs(q);
      snap.forEach((docItem) => {
        const data = docItem.data();
        if (data && (data.contestId === contestId || docItem.id.includes(contestId))) {
          if (!entryId || !data.entryId || data.entryId === entryId) {
            updateDoc(doc(db, 'quiz_attempts', docItem.id), {
              finalPrizeRupees,
              rewardAmount: finalPrizeRupees,
              rewardWon: finalPrizeRupees > 0 ? `₹${finalPrizeRupees} Won` : 'Better Luck Next Time',
              settlementStatus: 'settled',
              ...(finalRank ? { rank: finalRank } : {}),
              ...(entryId ? { entryId } : {}),
              updatedAt: new Date().toISOString()
            }).catch(() => {});
          }
        }
      });

      // Also check where userId == uid
      const qUser = query(collection(db, 'quiz_attempts'), where('userId', '==', uid));
      const snapUser = await getDocs(qUser);
      snapUser.forEach((docItem) => {
        const data = docItem.data();
        if (data && (data.contestId === contestId || docItem.id.includes(contestId))) {
          if (!entryId || !data.entryId || data.entryId === entryId) {
            updateDoc(doc(db, 'quiz_attempts', docItem.id), {
              finalPrizeRupees,
              rewardAmount: finalPrizeRupees,
              rewardWon: finalPrizeRupees > 0 ? `₹${finalPrizeRupees} Won` : 'Better Luck Next Time',
              settlementStatus: 'settled',
              ...(finalRank ? { rank: finalRank } : {}),
              ...(entryId ? { entryId } : {}),
              updatedAt: new Date().toISOString()
            }).catch(() => {});
          }
        }
      });
    }

    const cleanEmail = (userEmail || '').trim().toLowerCase();
    if (cleanEmail) {
      const qEmail = query(collection(db, 'quiz_attempts'), where('userEmail', '==', cleanEmail));
      const snapEmail = await getDocs(qEmail);
      snapEmail.forEach((docItem) => {
        const data = docItem.data();
        if (data && (data.contestId === contestId || docItem.id.includes(contestId))) {
          if (!entryId || !data.entryId || data.entryId === entryId) {
            updateDoc(doc(db, 'quiz_attempts', docItem.id), {
              finalPrizeRupees,
              rewardAmount: finalPrizeRupees,
              rewardWon: finalPrizeRupees > 0 ? `₹${finalPrizeRupees} Won` : 'Better Luck Next Time',
              settlementStatus: 'settled',
              ...(finalRank ? { rank: finalRank } : {}),
              ...(entryId ? { entryId } : {}),
              updatedAt: new Date().toISOString()
            }).catch(() => {});
          }
        }
      });
    }
  } catch (err) {
    console.warn('Failed to update quiz attempt prize in Firestore:', err);
  }
}

export async function syncUserNameAcrossContestEntriesInFirestore(
  ownerUid: string,
  newUserName: string,
  avatarUrl?: string,
  alternateIds?: string[]
): Promise<void> {
  const targetIds = Array.from(
    new Set([ownerUid, ...(alternateIds || [])].filter((id): id is string => Boolean(id && id.trim())))
  );
  if (targetIds.length === 0 || !newUserName || !newUserName.trim() || isFirestoreQuotaExceeded()) return;
  const cleanName = newUserName.trim();
  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = {
    userName: cleanName,
    updatedAt: nowIso
  };
  if (avatarUrl !== undefined) {
    patch.avatarUrl = avatarUrl;
  }
  try {
    const updatedEntryIds = new Set<string>();
    const updatedAttemptIds = new Set<string>();
    const updatedLeaderboardIds = new Set<string>();

    for (const uid of targetIds) {
      // 1. Synchronize name & photo on all active contest entries for this ownerUid
      const qEntries = query(collection(db, 'contest_entries'), where('ownerUid', '==', uid));
      const snapEntries = await getDocs(qEntries);
      snapEntries.forEach((docItem) => {
        if (updatedEntryIds.has(docItem.id)) return;
        const data = docItem.data();
        if (data && data.isActive && data.status === 'active') {
          updatedEntryIds.add(docItem.id);
          updateDoc(doc(db, 'contest_entries', docItem.id), patch).catch(() => {});
        }
      });

      // 2. Synchronize name on quiz attempts for this ownerUid
      const qAttempts = query(collection(db, 'quiz_attempts'), where('ownerUid', '==', uid));
      const snapAttempts = await getDocs(qAttempts);
      snapAttempts.forEach((docItem) => {
        if (updatedAttemptIds.has(docItem.id)) return;
        updatedAttemptIds.add(docItem.id);
        updateDoc(doc(db, 'quiz_attempts', docItem.id), {
          userName: cleanName,
          updatedAt: nowIso
        }).catch(() => {});
      });

      // 3. Synchronize name & avatar on leaderboard docs for this ownerUid
      const qLeaderboard = query(collection(db, 'leaderboard'), where('ownerUid', '==', uid));
      const snapLeaderboard = await getDocs(qLeaderboard);
      snapLeaderboard.forEach((docItem) => {
        if (updatedLeaderboardIds.has(docItem.id)) return;
        updatedLeaderboardIds.add(docItem.id);
        updateDoc(doc(db, 'leaderboard', docItem.id), {
          userName: cleanName,
          ...(avatarUrl !== undefined ? { avatar: avatarUrl } : {}),
          updatedAt: nowIso
        }).catch(() => {});
      });
    }
  } catch (err) {
    console.warn('Failed to sync user name across contest entries in Firestore:', err);
  }
}

export interface LifetimePlatformBackupSnapshot {
  exportedAt: string;
  projectId: string;
  firestoreDatabaseId: string;
  collections: {
    users: UserProfile[];
    quiz_attempts: QuizAttemptResult[];
    contest_entries: ContestEntry[];
    contest_settlements: Record<string, any>[];
    financial_ledgers: FinancialLedgerRecord[];
    deposits: DepositRequest[];
    withdrawals: WithdrawalRequest[];
    support_tickets: SupportTicket[];
    contests: ActiveContest[];
  };
}

export async function exportLifetimePlatformBackup(): Promise<{
  ok: boolean;
  snapshot?: LifetimePlatformBackupSnapshot;
  error?: string;
}> {
  if (isFirestoreQuotaExceeded()) {
    return { ok: false, error: 'Firestore quota exceeded.' };
  }
  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user)) {
    return { ok: false, error: 'Admin Google authorization required for full platform backup export.' };
  }
  const targetDb = adminCtx.firestore;
  try {
    const [
      usersSnap,
      attemptsSnap,
      entriesSnap,
      settlementsSnap,
      ledgersSnap,
      depositsSnap,
      withdrawalsSnap,
      ticketsSnap,
      contestsSnap
    ] = await Promise.all([
      getDocs(collection(targetDb, 'users')),
      getDocs(collection(targetDb, 'quiz_attempts')),
      getDocs(collection(targetDb, 'contest_entries')),
      getDocs(collection(targetDb, 'contest_settlements')),
      getDocs(collection(targetDb, 'financial_ledgers')),
      getDocs(collection(targetDb, 'deposits')),
      getDocs(collection(targetDb, 'withdrawals')),
      getDocs(collection(targetDb, 'support_tickets')),
      getDocs(collection(targetDb, 'contests'))
    ]);

    const snapshot: LifetimePlatformBackupSnapshot = {
      exportedAt: new Date().toISOString(),
      projectId: firebaseConfig.projectId,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      collections: {
        users: usersSnap.docs.map((d) => ({ ...d.data(), id: d.data().id || d.id }) as UserProfile),
        quiz_attempts: attemptsSnap.docs.map((d) => ({ ...d.data(), attemptId: d.data().attemptId || d.id }) as QuizAttemptResult),
        contest_entries: entriesSnap.docs.map((d) => d.data() as ContestEntry),
        contest_settlements: settlementsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
        financial_ledgers: ledgersSnap.docs.map((d) => d.data() as FinancialLedgerRecord),
        deposits: depositsSnap.docs.map((d) => normalizeDepositRecordFromFirestore(d.id, d.data())),
        withdrawals: withdrawalsSnap.docs.map((d) => normalizeWithdrawalRecordFromFirestore(d.id, d.data())),
        support_tickets: ticketsSnap.docs.map((d) => normalizeSupportTicketFromFirestore(d.id, d.data())),
        contests: contestsSnap.docs.map((d) => ({ ...d.data(), id: d.data().id || d.id }) as ActiveContest)
      }
    };
    return { ok: true, snapshot };
  } catch (error: any) {
    handlePossibleQuotaError(error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error || 'Backup export failed.')
    };
  }
}

const securityIncidentClientQueue = {
  tail: Promise.resolve() as Promise<unknown>
};

function enqueueClientSecurityIncidentOp<T>(task: () => Promise<T>): Promise<T> {
  const next = securityIncidentClientQueue.tail.catch(() => undefined).then(task);
  securityIncidentClientQueue.tail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function extractSequentialSecurityIncidentNumber(rawId?: string | number | null): number {
  if (rawId === undefined || rawId === null) return 0;
  const trimmed = String(rawId).trim().toUpperCase();
  const match = trimmed.match(/^QK-SEC-(\d{4,6})$/);
  if (!match || !match[1]) return 0;
  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num) || num < 1001 || num >= 1000000) return 0;
  return num;
}

/**
 * Allocates the next global sequential security incident ID (QK-SEC-1001, 1002, ...)
 * via the trusted Express backend (/api/security-incidents/allocate-id), falling back to an
 * atomic Firestore runTransaction on settings/security_incident_counter when /api is unavailable.
 */
export async function allocateGlobalSequentialSecurityIncidentId(params: {
  ownerUid?: string;
  attemptId?: string;
  contestId?: string;
}): Promise<string | null> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const res = await fetch('/api/security-incidents/allocate-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerUid: params.ownerUid || '',
          attemptId: params.attemptId || '',
          contestId: params.contestId || ''
        })
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const serverId = String(json?.incidentId || '').trim().toUpperCase();
        if (/^QK-SEC-\d{4,6}$/.test(serverId)) {
          return serverId;
        }
      }
    } catch {
      // Static-only host or offline /api route -> fall through to atomic Firestore transaction
    }
  }

  if (isFirestoreQuotaExceeded()) return null;

  return enqueueClientSecurityIncidentOp(async () => {
    const counterRef = doc(db, 'settings', 'security_incident_counter');
    let bootstrappedBaseline = 1000;
    try {
      const preSnap = await getDoc(counterRef);
      if (!preSnap.exists()) {
        const adminCtx = getActiveAdminAuthContext();
        if (isFirebaseVerifiedAdmin(adminCtx.user)) {
          const snap = await getDocs(
            query(collection(adminCtx.firestore, 'quiz_attempts'), where('securityBreached', '==', true))
          ).catch(() => null);
          snap?.forEach((d) => {
            const data = d.data() as Record<string, unknown> | undefined;
            [data?.securityIncidentId, data?.incidentDisplayId, d.id].forEach((cand) => {
              const seq = extractSequentialSecurityIncidentNumber(cand as string);
              if (seq > bootstrappedBaseline) bootstrappedBaseline = seq;
            });
          });
        }
      }
    } catch {}

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await runTransaction(db, async (tx) => {
          const counterSnap = await tx.get(counterRef);
          let currentCounter = 1000;
          if (counterSnap.exists()) {
            const data = counterSnap.data() as Record<string, unknown> | undefined;
            const stored = Number(data?.lastIncidentNumber ?? data?.count);
            currentCounter = Number.isFinite(stored) && stored >= 1000 ? Math.floor(stored) : 1000;
          } else {
            currentCounter = Math.max(1000, bootstrappedBaseline);
          }
          const nextNum = currentCounter + 1;
          const candidateId = `QK-SEC-${nextNum}`;
          const nowIso = new Date().toISOString();
          tx.set(
            counterRef,
            {
              lastIncidentNumber: nextNum,
              lastAssignedId: candidateId,
              lastAssignedAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );
          return candidateId;
        });
      } catch (err: any) {
        const codeStr = String(err?.code || '').toLowerCase();
        if (!isRetryableTransientFirestoreError(err) && codeStr !== 'aborted') {
          break;
        }
        await new Promise((r) => setTimeout(r, 80 * Math.pow(2, attempt) + Math.floor(Math.random() * 60)));
      }
    }
    return null;
  });
}

const LEGACY_DEMO_SECURITY_NAMES = new Set([
  'Vikram Mehta',
  'Kunal Singhania',
  'Ananya Roy',
  'Harsh Vardhan',
  'Siddharth Rao',
  'Pooja Bhatt',
  'Manish Agrawal',
  'Alok Verma',
  'Divya Sen'
]);

const LEGACY_DEMO_SECURITY_DEVICES = new Set([
  'Desktop Windows 11 • Chromium Keyboard Trap',
  'Desktop Mac OS • Multi-Monitor Blur',
  'Laptop Keyboard • OS Clipboard Intercept',
  'Mobile Android • Overlay Detection Engine'
]);

function isDemoQuizAttemptForSecurityAudit(data: Record<string, any>, docId: string): boolean {
  if (!data) return true;
  if (
    data.isDemo === true ||
    data.isTest === true ||
    data.isSimulated === true ||
    data.isPracticeMode === true
  ) {
    return true;
  }
  const attId = String(data.attemptId || docId || '').trim();
  if (attId.startsWith('ATT-DEMO-') || /^SEC-89\d\d$/i.test(attId)) return true;
  const email = String(data.userEmail || '').trim().toLowerCase();
  const ownerUid = String(data.ownerUid || data.userId || '').trim().toLowerCase();
  const userName = String(data.userName || '').trim();
  const deviceInfo = String(data.securityDeviceInfo || data.deviceInfo || '').trim();

  if (LEGACY_DEMO_SECURITY_NAMES.has(userName) && LEGACY_DEMO_SECURITY_DEVICES.has(deviceInfo)) {
    return true;
  }

  if (
    ownerUid.startsWith('demo-') ||
    ownerUid.startsWith('seed-') ||
    ownerUid.startsWith('test_uid_') ||
    isConfirmedFakeDisplayUser({
      id: String(data.userId || ''),
      customUserId: String(data.customUserId || data.userId || ''),
      name: userName
    }) ||
    isDemoSeedUser({
      email,
      uid: ownerUid,
      id: String(data.userId || ''),
      name: userName
    })
  ) {
    return true;
  }
  return false;
}

function mapQuizAttemptDocToSecurityLog(docId: string, data: Record<string, any>): SecurityViolationLog | null {
  if (!data || isDemoQuizAttemptForSecurityAudit(data, docId)) return null;
  const attemptId = String(data.attemptId || docId).trim();
  if (!attemptId) return null;

  const reviewStatus = String(data.securityReviewStatus || '').trim();
  const resolvedStatus: SecurityViolationLog['status'] =
    reviewStatus === 'Disqualified' ||
    reviewStatus === 'Cleared' ||
    reviewStatus === 'Reviewed' ||
    reviewStatus === 'Under Review'
      ? (reviewStatus as SecurityViolationLog['status'])
      : 'Under Review';

  const incidentDisplayId =
    typeof data.securityIncidentId === 'string' && /^QK-SEC-\d{4,6}$/i.test(data.securityIncidentId.trim())
      ? data.securityIncidentId.trim().toUpperCase()
      : undefined;

  const rawSubmittedAt = typeof data.submittedAt === 'string' ? data.submittedAt : '';
  const formattedTs = rawSubmittedAt ? formatDepositTimestamp(rawSubmittedAt, rawSubmittedAt) : (data.quizDate || '');

  return {
    id: attemptId,
    firestoreDocId: docId,
    incidentDisplayId,
    attemptId,
    entryId: data.entryId ? String(data.entryId) : undefined,
    contestId: data.contestId ? String(data.contestId) : undefined,
    ownerUid: data.ownerUid ? String(data.ownerUid) : undefined,
    userId: data.userId ? String(data.userId) : undefined,
    userEmail: data.userEmail ? String(data.userEmail) : undefined,
    userName: String(data.userName || 'Unknown').trim() || 'Unknown',
    timestamp: formattedTs,
    submittedAt: rawSubmittedAt || undefined,
    violationType: String(data.securityBreachReason || 'Proctor violation detected').trim(),
    severity: 'Critical (Disqualified)',
    actionTaken: 'Auto-submitted upon proctor violation',
    deviceInfo: String(data.securityDeviceInfo || '').trim(),
    deviceModel: data.securityDeviceModel ? String(data.securityDeviceModel) : undefined,
    score: data.score !== undefined ? Number(data.score) : undefined,
    totalQuestions: data.totalQuestions !== undefined ? Number(data.totalQuestions) : undefined,
    timeTakenSeconds: data.timeTakenSeconds !== undefined ? Number(data.timeTakenSeconds) : undefined,
    settlementStatus: data.settlementStatus === 'settled' ? 'settled' : 'pending',
    securityBreached: Boolean(data.securityBreached),
    status: resolvedStatus,
    reviewedBy: data.securityReviewedBy ? String(data.securityReviewedBy) : undefined,
    reviewedAt: data.securityReviewedAt ? String(data.securityReviewedAt) : undefined,
    reviewAction: data.securityReviewAction || undefined,
    reviewNote: data.securityReviewNote ? String(data.securityReviewNote) : undefined,
    source: 'firestore'
  };
}

function sortSecurityLogsNewestFirst(list: SecurityViolationLog[]): SecurityViolationLog[] {
  return [...list].sort((a, b) => {
    const ta = new Date(a.submittedAt || 0).getTime() || 0;
    const tb = new Date(b.submittedAt || 0).getTime() || 0;
    if (tb !== ta) return tb - ta;
    return String(b.incidentDisplayId || b.id).localeCompare(String(a.incidentDisplayId || a.id));
  });
}

/**
 * Fetches genuine anti-cheat security incidents from Firestore quiz_attempts
 * (both active securityBreached=true records and previously reviewed/cleared records).
 */
export async function fetchSecurityBreachedAttemptsFromFirestore(): Promise<{
  ok: boolean;
  incidents: SecurityViolationLog[];
  error?: string;
}> {
  if (isFirestoreQuotaExceeded()) {
    return { ok: false, incidents: [], error: 'Firestore quota exceeded.' };
  }
  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user)) {
    return { ok: false, incidents: [], error: 'Admin Google authorization required to query security incidents.' };
  }
  const targetDb = adminCtx.firestore;

  try {
    const [breachedSnap, reviewedSnap] = await Promise.all([
      getDocs(query(collection(targetDb, 'quiz_attempts'), where('securityBreached', '==', true))),
      getDocs(
        query(
          collection(targetDb, 'quiz_attempts'),
          where('securityReviewStatus', 'in', ['Under Review', 'Reviewed', 'Cleared', 'Disqualified'])
        )
      ).catch(() => null)
    ]);

    const byAttemptId = new Map<string, SecurityViolationLog>();
    const consumeSnap = (snap: typeof breachedSnap | null) => {
      if (!snap) return;
      snap.forEach((docSnap) => {
        const data = docSnap.data() as Record<string, any> | undefined;
        if (!data) return;
        const mapped = mapQuizAttemptDocToSecurityLog(docSnap.id, data);
        if (mapped) {
          byAttemptId.set(mapped.id, mapped);
        }
      });
    };

    consumeSnap(breachedSnap);
    consumeSnap(reviewedSnap);

    return { ok: true, incidents: sortSecurityLogsNewestFirst(Array.from(byAttemptId.values())) };
  } catch (error: any) {
    handlePossibleQuotaError(error);
    return {
      ok: false,
      incidents: [],
      error: error instanceof Error ? error.message : String(error || 'Failed to fetch security incidents.')
    };
  }
}

/**
 * Live multiplexed Firestore onSnapshot subscription for genuine security & anti-cheat incidents
 * (quiz_attempts with securityBreached == true or explicit securityReviewStatus).
 */
export function subscribeToSecurityIncidentsFromFirestore(
  onData: (incidents: SecurityViolationLog[]) => void,
  onError?: (err: { code?: string; message?: string }) => void
): () => void {
  return subscribeMultiplexedStream<SecurityViolationLog[]>(
    'security_incidents:admin',
    'security:subscribe',
    (emitData, emitError) => {
      let isDisposed = false;
      let activeUnsubs: Array<() => void> = [];
      let lastBoundAuthKey = '__unset__';
      let quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;

      const breachedBucket = new Map<string, SecurityViolationLog>();
      const reviewedBucket = new Map<string, SecurityViolationLog>();

      const emitMerged = () => {
        if (isDisposed) return;
        const merged = new Map<string, SecurityViolationLog>();
        breachedBucket.forEach((v, k) => merged.set(k, v));
        reviewedBucket.forEach((v, k) => merged.set(k, v));
        emitData(sortSecurityLogsNewestFirst(Array.from(merged.values())));
      };

      const cleanupListeners = () => {
        activeUnsubs.forEach((u) => {
          try {
            u();
          } catch {}
        });
        activeUnsubs = [];
        if (quotaRetryTimer) {
          clearTimeout(quotaRetryTimer);
          quotaRetryTimer = null;
        }
      };

      const attachListeners = () => {
        if (isDisposed) return;
        const adminCtx = getActiveAdminAuthContext();
        if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) {
          lastBoundAuthKey = '__unauth__';
          cleanupListeners();
          return;
        }
        if (isFirestoreQuotaExceeded()) {
          cleanupListeners();
          const remainingMs = Math.max(1500, QUOTA_COOLDOWN_MS - (Date.now() - quotaExceededTimestamp) + 300);
          quotaRetryTimer = setTimeout(() => {
            quotaRetryTimer = null;
            if (!isDisposed) {
              lastBoundAuthKey = '__unset__';
              attachListeners();
            }
          }, remainingMs);
          emitError({ code: 'resource-exhausted', message: 'Firestore quota exceeded.' });
          return;
        }

        const nextAuthKey = `${adminCtx.user.uid}:${(adminCtx.user.email || '').toLowerCase()}:${adminCtx.firestore === adminDb ? 'admin' : 'primary'}`;
        if (nextAuthKey === lastBoundAuthKey && activeUnsubs.length > 0) return;
        lastBoundAuthKey = nextAuthKey;
        cleanupListeners();

        const targetDb = adminCtx.firestore;
        try {
          const unsubBreached = onSnapshot(
            query(collection(targetDb, 'quiz_attempts'), where('securityBreached', '==', true)),
            (snap) => {
              if (isDisposed) return;
              clearFirestoreQuotaExceeded();
              recordFirestoreTelemetry('read', Math.max(1, snap.size), 'security:subscribeBreached');
              breachedBucket.clear();
              snap.forEach((docSnap) => {
                const mapped = mapQuizAttemptDocToSecurityLog(docSnap.id, docSnap.data() as Record<string, any>);
                if (mapped) breachedBucket.set(mapped.id, mapped);
              });
              emitMerged();
            },
            (err: any) => {
              handlePossibleQuotaError(err);
              const info = recordFirestoreErrorTelemetry(err, 'subscribeToSecurityIncidentsFromFirestore:breached');
              emitError({ code: info.code, message: getFriendlyFirestoreErrorMessage(err, 'sync security incidents') });
            }
          );

          const unsubReviewed = onSnapshot(
            query(
              collection(targetDb, 'quiz_attempts'),
              where('securityReviewStatus', 'in', ['Under Review', 'Reviewed', 'Cleared', 'Disqualified'])
            ),
            (snap) => {
              if (isDisposed) return;
              clearFirestoreQuotaExceeded();
              recordFirestoreTelemetry('read', Math.max(1, snap.size), 'security:subscribeReviewed');
              reviewedBucket.clear();
              snap.forEach((docSnap) => {
                const mapped = mapQuizAttemptDocToSecurityLog(docSnap.id, docSnap.data() as Record<string, any>);
                if (mapped) reviewedBucket.set(mapped.id, mapped);
              });
              emitMerged();
            },
            () => {
              // Secondary query error should not suppress primary breached stream
            }
          );

          activeUnsubs.push(unsubBreached, unsubReviewed);
        } catch (err: any) {
          const info = recordFirestoreErrorTelemetry(err, 'subscribeToSecurityIncidentsFromFirestore');
          emitError({ code: info.code, message: getFriendlyFirestoreErrorMessage(err, 'sync security incidents') });
        }
      };

      let unsubAuth: (() => void) | null = null;
      let unsubAdminAuth: (() => void) | null = null;
      waitForFirebaseAuthReady().then(() => {
        if (isDisposed) return;
        attachListeners();
        try {
          unsubAuth = onAuthStateChanged(auth, () => attachListeners());
        } catch {}
        try {
          unsubAdminAuth = onAuthStateChanged(adminAuth, () => attachListeners());
        } catch {}
      });

      return () => {
        isDisposed = true;
        cleanupListeners();
        if (unsubAuth) {
          try {
            unsubAuth();
          } catch {}
        }
        if (unsubAdminAuth) {
          try {
            unsubAdminAuth();
          } catch {}
        }
      };
    },
    onData,
    onError
  );
}

/**
 * Persists an admin incident review decision (Confirm Disqualification, Clear Violation, or Keep Under Review)
 * to Firestore quiz_attempts (and entry/leaderboard securityBreached flag when present).
 */
export async function updateSecurityIncidentReviewInFirestore(params: {
  attemptId: string;
  entryId?: string;
  action: 'confirm_disqualification' | 'clear_violation' | 'keep_under_review';
  reviewNote?: string;
}): Promise<{
  ok: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
  status?: 'Under Review' | 'Cleared' | 'Disqualified';
  securityBreached?: boolean;
  error?: string;
}> {
  if (isFirestoreQuotaExceeded()) {
    return { ok: false, error: 'Firestore quota exceeded.' };
  }
  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user)) {
    return {
      ok: false,
      error: 'Authorized Admin Google sign-in required to save review decisions.'
    };
  }

  const targetDb = adminCtx.firestore;
  const adminEmail = (adminCtx.user?.email || AUTHORIZED_ADMIN_EMAIL).trim().toLowerCase();
  const reviewedAt = new Date().toISOString();

  const nextStatus: 'Under Review' | 'Cleared' | 'Disqualified' =
    params.action === 'confirm_disqualification'
      ? 'Disqualified'
      : params.action === 'clear_violation'
      ? 'Cleared'
      : 'Under Review';

  const nextBreached = params.action === 'clear_violation' ? false : true;

  try {
    await updateDoc(doc(targetDb, 'quiz_attempts', params.attemptId), {
      securityReviewStatus: nextStatus,
      securityReviewedBy: adminEmail,
      securityReviewedAt: reviewedAt,
      securityReviewAction: params.action,
      ...(params.reviewNote !== undefined ? { securityReviewNote: params.reviewNote.trim().slice(0, 500) } : {}),
      ...(params.action !== 'keep_under_review' ? { securityBreached: nextBreached } : {})
    });

    if (params.entryId && params.action !== 'keep_under_review') {
      await updateDoc(doc(targetDb, 'contest_entries', params.entryId), {
        securityBreached: nextBreached
      }).catch(() => {});
      await updateDoc(doc(targetDb, 'leaderboard', params.entryId), {
        securityBreached: nextBreached,
        ...(nextBreached
          ? { rewardText: 'Disqualified (Violation)', rewardType: 'none', rewardAmount: 0 }
          : {})
      }).catch(() => {});
    }

    return {
      ok: true,
      reviewedBy: adminEmail,
      reviewedAt,
      status: nextStatus,
      securityBreached: nextBreached
    };
  } catch (error: any) {
    handlePossibleQuotaError(error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error || 'Could not save review decision.')
    };
  }
}

/**
 * Permanently deletes selected Anti-Cheat / Security audit log documents from Firestore quiz_attempts.
 * Restricted strictly to the verified Admin Google account.
 */
export async function deleteSecurityIncidentsFromFirestore(
  targets: Array<{ id: string; attemptId?: string; firestoreDocId?: string; incidentDisplayId?: string }>
): Promise<{
  ok: boolean;
  deletedIds: string[];
  failed: Array<{ id: string; error: string }>;
  error?: string;
}> {
  if (!Array.isArray(targets) || targets.length === 0) {
    return { ok: true, deletedIds: [], failed: [] };
  }

  await waitForFirebaseAuthReady();
  const adminCtx = getActiveAdminAuthContext();
  if (!isFirebaseVerifiedAdmin(adminCtx.user) || !adminCtx.user) {
    const authErr = `Authorized Admin Google sign-in required (${AUTHORIZED_ADMIN_EMAIL}) to permanently delete security audit logs.`;
    return {
      ok: false,
      deletedIds: [],
      failed: targets.map((t) => ({ id: t.id, error: authErr })),
      error: authErr
    };
  }

  if (typeof adminCtx.user.getIdToken === 'function') {
    await adminCtx.user.getIdToken(false).catch(() => '');
  }

  const targetDb = adminCtx.firestore;
  const deletedIds: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];

  const deleteAttemptDocViaSdkOrRest = async (docId: string): Promise<void> => {
    const docRef = doc(targetDb, 'quiz_attempts', docId);
    try {
      await runWithTransientFirestoreBackoff(async () => {
        await deleteDoc(docRef);
        recordFirestoreTelemetry('write', 1, 'security:delete');
      }, { maxRetries: 1 });
      return;
    } catch (sdkErr: any) {
      let activeErr = sdkErr;
      const initialInfo = classifyFirestoreError(activeErr);
      if (initialInfo.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
        try {
          await adminCtx.user.getIdToken(true);
          await deleteDoc(docRef);
          recordFirestoreTelemetry('write', 1, 'security:delete');
          return;
        } catch (retryErr) {
          activeErr = retryErr;
        }
      }

      const finalInfo = classifyFirestoreError(activeErr);
      if (finalInfo.canonicalCode === 'RESOURCE_EXHAUSTED') {
        handlePossibleQuotaError(activeErr);
        throw activeErr;
      }

      if (
        (finalInfo.canonicalCode === 'PERMISSION_DENIED' || finalInfo.canonicalCode === 'UNAUTHENTICATED') &&
        typeof fetch !== 'undefined'
      ) {
        const res = await fetchFirestoreRestWithAuthRetry(
          `${getFirestoreRestBase()}/quiz_attempts/${encodeURIComponent(docId)}`,
          { method: 'DELETE' },
          true
        );
        if (res.ok || res.status === 404) {
          recordFirestoreTelemetry('write', 1, 'security:restDelete');
          return;
        }
        const bodyText = await res.text().catch(() => '');
        const restErr = classifyRestHttpStatusError(res.status, bodyText);
        if (restErr.code === 'resource-exhausted') {
          handlePossibleQuotaError(restErr);
        }
        throw restErr;
      }

      throw activeErr;
    }
  };

  const resolveAttemptDocIds = async (target: {
    id: string;
    attemptId?: string;
    firestoreDocId?: string;
    incidentDisplayId?: string;
  }): Promise<string[]> => {
    const matchedDocIds = new Set<string>();
    const directCandidates = Array.from(
      new Set([target.firestoreDocId, target.attemptId, target.id].map((v) => String(v || '').trim()).filter(Boolean))
    );

    let readErr: any = null;

    for (const candidate of directCandidates) {
      try {
        const snap = await getDoc(doc(targetDb, 'quiz_attempts', candidate));
        recordFirestoreTelemetry('read', 1, 'security:resolveDelete');
        if (snap.exists()) {
          matchedDocIds.add(snap.id);
        }
      } catch (err: any) {
        const info = classifyFirestoreError(err);
        if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
          handlePossibleQuotaError(err);
          throw err;
        }
        if (info.canonicalCode === 'UNAUTHENTICATED' && adminCtx.user && typeof adminCtx.user.getIdToken === 'function') {
          try {
            await adminCtx.user.getIdToken(true);
            const retrySnap = await getDoc(doc(targetDb, 'quiz_attempts', candidate));
            if (retrySnap.exists()) {
              matchedDocIds.add(retrySnap.id);
              continue;
            }
          } catch (retryErr) {
            readErr = retryErr;
          }
        } else {
          readErr = err;
        }
      }
    }

    if (matchedDocIds.size === 0) {
      const attemptLookupVal = String(target.attemptId || target.id || '').trim();
      if (attemptLookupVal) {
        try {
          const qSnap = await getDocs(
            query(collection(targetDb, 'quiz_attempts'), where('attemptId', '==', attemptLookupVal), limit(5))
          );
          recordFirestoreTelemetry('read', Math.max(1, qSnap.size), 'security:queryDeleteAttemptId');
          qSnap.forEach((d) => matchedDocIds.add(d.id));
        } catch (err: any) {
          const info = classifyFirestoreError(err);
          if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
            handlePossibleQuotaError(err);
            throw err;
          }
          if (!readErr) readErr = err;
        }
      }

      if (matchedDocIds.size === 0 && target.incidentDisplayId) {
        try {
          const qSec = await getDocs(
            query(
              collection(targetDb, 'quiz_attempts'),
              where('securityIncidentId', '==', target.incidentDisplayId),
              limit(5)
            )
          );
          recordFirestoreTelemetry('read', Math.max(1, qSec.size), 'security:queryDeleteSecId');
          qSec.forEach((d) => matchedDocIds.add(d.id));
        } catch (err: any) {
          const info = classifyFirestoreError(err);
          if (info.canonicalCode === 'RESOURCE_EXHAUSTED') {
            handlePossibleQuotaError(err);
            throw err;
          }
          if (!readErr) readErr = err;
        }
      }
    }

    if (matchedDocIds.size === 0 && readErr) {
      throw readErr;
    }

    return Array.from(matchedDocIds);
  };

  for (const target of targets) {
    if (!target || !target.id) continue;
    try {
      const resolvedDocIds = await resolveAttemptDocIds(target);
      for (const docId of resolvedDocIds) {
        await deleteAttemptDocViaSdkOrRest(docId);
      }
      deletedIds.push(target.id);
    } catch (err: any) {
      handlePossibleQuotaError(err);
      recordFirestoreErrorTelemetry(err, 'deleteSecurityIncidentsFromFirestore');
      failed.push({
        id: target.id,
        error: getFriendlyFirestoreErrorMessage(err, 'delete security audit record')
      });
    }
  }

  if (deletedIds.length > 0) {
    clearFirestoreQuotaExceeded();
  }

  return {
    ok: failed.length === 0,
    deletedIds,
    failed,
    error: failed[0]?.error
  };
}

