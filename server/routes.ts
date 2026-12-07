import { Router, type Request, type Response } from 'express';
import { initializeApp as initializeAdminApp, getApps as getAdminApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { 
  joinContestAtomic, 
  getContestRealJoins, 
  getContestEntries,
  calculateFinancialSplit,
  submitEntryQuiz,
  abandonEntryQuiz
} from './entryService.ts';
import {
  recalculateContestRankings,
  recalculateLiveContestEntries,
  getSanitizedLeaderboard,
  getEntryPayoutStatus
} from './rankingEngine.ts';
import {
  calculateWaterfallPrizes,
  calculateWinnerSlots
} from './prizeEngine.ts';
import { allocateGlobalSequentialWithdrawalId } from './withdrawalSequenceService.ts';
import { allocateGlobalSequentialSecurityIncidentIdServer } from './securityIncidentSequenceService.ts';
import { allocateGlobalSequentialUserIdServer } from './userSequenceService.ts';
import {
  ensureUserReferralCodeServer,
  validateReferralCodeServer,
  markReferralClaimWindowClosedServer,
  bindReferralRelationServer,
  getReferralProgramConfigServer,
  saveReferralProgramConfigServer,
  evaluateReferralDepositEventServer,
  approveReferralRewardServer,
  rejectReferralRewardServer,
  payReferralRewardServer,
  listReferralAdminDataServer,
  getUserReferralSummaryServer
} from './referralService.ts';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import crypto from 'crypto';

export const apiRouter = Router();

const AUTHORIZED_ADMIN_EMAIL = 'nmlcompany720@gmail.com';
const ADMIN_SESSION_COOKIE_NAME = 'qk_admin_session';
const ADMIN_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days persistent HttpOnly session
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function getFirebaseAdminAuthInstance() {
  const existing = getAdminApps().find((a) => a.name === 'qk-token-verifier');
  const adminApp = existing || initializeAdminApp({ projectId: firebaseConfig.projectId }, 'qk-token-verifier');
  return getAdminAuth(adminApp);
}

function signAdminSessionCookiePayload(payload: { uid: string; email: string; exp: number }): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyAdminSessionCookieValue(rawCookie?: string): { uid: string; email: string; exp: number } | null {
  if (!rawCookie || !rawCookie.includes('.')) return null;
  const parts = rawCookie.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.email !== 'string' ||
      parsed.email.trim().toLowerCase() !== AUTHORIZED_ADMIN_EMAIL ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookiesHeader(cookieHeader?: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  cookieHeader.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  });
  return map;
}

// Health check endpoint
apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'QuizKart Entry, Payment & Ranking Engine',
    timestamp: new Date().toISOString()
  });
});

/**
 * POST /api/admin/verify-session
 * Verifies the Google Firebase ID token server-side via firebase-admin/auth
 * and issues a signed HttpOnly cookie so Admin auth never relies on localStorage tokens.
 */
apiRouter.post('/admin/verify-session', async (req: Request, res: Response): Promise<void> => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const idToken = bearerToken || (typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '');

    if (!idToken) {
      res.status(401).json({ authorized: false, error: 'Missing Firebase ID token.' });
      return;
    }

    const decoded = await getFirebaseAdminAuthInstance().verifyIdToken(idToken);
    const cleanEmail = (decoded.email || '').trim().toLowerCase();
    if (cleanEmail !== AUTHORIZED_ADMIN_EMAIL || decoded.email_verified !== true) {
      res.status(403).json({ authorized: false, error: 'Unauthorized Google account.' });
      return;
    }

    const exp = Date.now() + ADMIN_SESSION_MAX_AGE_SECONDS * 1000;
    const cookieVal = signAdminSessionCookiePayload({ uid: decoded.uid, email: cleanEmail, exp });
    const isProd = process.env.NODE_ENV === 'production';
    const cookieParts = [
      `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}`,
      `Max-Age=${ADMIN_SESSION_MAX_AGE_SECONDS}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax'
    ];
    if (isProd) cookieParts.push('Secure');

    res.setHeader('Set-Cookie', cookieParts.join('; '));
    res.status(200).json({ authorized: true, email: cleanEmail, uid: decoded.uid, exp });
  } catch (err: any) {
    res.status(401).json({
      authorized: false,
      error: err?.message || 'Admin session token verification failed.'
    });
  }
});

/**
 * GET /api/admin/session
 * Checks whether a valid signed HttpOnly Admin session cookie is active.
 */
apiRouter.get('/admin/session', (req: Request, res: Response): void => {
  const cookies = parseCookiesHeader(req.headers.cookie);
  const session = verifyAdminSessionCookieValue(cookies[ADMIN_SESSION_COOKIE_NAME]);
  if (!session) {
    res.status(200).json({ authorized: false });
    return;
  }
  res.status(200).json({ authorized: true, email: session.email, uid: session.uid, exp: session.exp });
});

/**
 * POST /api/admin/logout
 * Explicitly clears the HttpOnly Admin session cookie when Admin chooses to sign out.
 */
apiRouter.post('/admin/logout', (_req: Request, res: Response): void => {
  res.setHeader('Set-Cookie', `${ADMIN_SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`);
  res.status(200).json({ ok: true });
});

/**
 * POST /api/contests/:contestId/join
 * Server-authoritative atomic contest join endpoint.
 * Supports WALLET or verified GATEWAY payment.
 */
apiRouter.post('/contests/:contestId/join', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    const { ownerUid, customUserId, paymentMethod, paymentDetails } = req.body;

    if (!contestId) {
      res.status(400).json({ error: 'INVALID_ARGUMENT: contestId path parameter is required' });
      return;
    }
    if (!ownerUid) {
      res.status(400).json({ error: 'INVALID_ARGUMENT: ownerUid (Firebase UID) is required' });
      return;
    }
    if (!paymentMethod || !['WALLET', 'GATEWAY'].includes(paymentMethod)) {
      res.status(400).json({ error: 'INVALID_ARGUMENT: paymentMethod must be WALLET or GATEWAY' });
      return;
    }

    const joinResult = await joinContestAtomic({
      contestId,
      ownerUid,
      customUserId,
      paymentMethod,
      paymentDetails
    });

    res.status(200).json(joinResult);
  } catch (error: any) {
    const msg = error?.message || 'Internal server error';
    console.error('[/api/contests/join error]:', msg);

    if (msg.startsWith('INSUFFICIENT_WALLET_BALANCE')) {
      res.status(402).json({ error: msg, code: 'INSUFFICIENT_FUNDS' });
      return;
    }
    if (msg.startsWith('CONTEST_FULL')) {
      res.status(409).json({ error: msg, code: 'CONTEST_FULL' });
      return;
    }
    if (msg.startsWith('CONTEST_EXPIRED') || msg.startsWith('JOINING_DEADLINE_PASSED') || msg.startsWith('CONTEST_INACTIVE')) {
      res.status(403).json({ error: msg, code: 'CONTEST_NOT_JOINABLE' });
      return;
    }
    if (msg.startsWith('DUPLICATE_PAYMENT_CALLBACK')) {
      res.status(409).json({ error: msg, code: 'DUPLICATE_PAYMENT' });
      return;
    }
    if (msg.startsWith('GATEWAY_CONFIGURATION_MISSING') || msg.startsWith('INVALID_PAYMENT_SIGNATURE')) {
      res.status(400).json({ error: msg, code: 'PAYMENT_VERIFICATION_FAILED' });
      return;
    }
    if (msg.startsWith('USER_BLOCKED')) {
      res.status(403).json({ error: msg, code: 'USER_BLOCKED' });
      return;
    }
    if (msg.startsWith('CONTEST_NOT_FOUND') || msg.startsWith('USER_NOT_FOUND')) {
      res.status(404).json({ error: msg, code: 'NOT_FOUND' });
      return;
    }

    res.status(500).json({ error: msg, code: 'SERVER_ERROR' });
  }
});

/**
 * POST /api/payments/verify
 * Server-authoritative webhook callback verification for payment gateways (Razorpay, PhonePe, Cashfree).
 * Validates cryptographic signature and webhook configuration before creating contest entry.
 */
apiRouter.post('/payments/verify', async (req: Request, res: Response): Promise<void> => {
  try {
    const { 
      gateway, 
      paymentId, 
      orderId, 
      contestId, 
      ownerUid, 
      amountPaise, 
      signature 
    } = req.body;

    const gatewaySecret = process.env.PAYMENT_GATEWAY_SECRET;

    // Check gateway configuration
    if (!gatewaySecret && !process.env.ALLOW_TEST_GATEWAY_WEBHOOK) {
      res.status(400).json({
        error: 'GATEWAY_CONFIGURATION_MISSING: Live payment gateway webhook secret is not configured on server. Unverified payments cannot be marked as paid.',
        code: 'GATEWAY_NOT_CONFIGURED'
      });
      return;
    }

    if (!paymentId || !contestId || !ownerUid || !amountPaise) {
      res.status(400).json({
        error: 'INVALID_PAYLOAD: paymentId, contestId, ownerUid, and amountPaise are required',
        code: 'INVALID_PAYLOAD'
      });
      return;
    }

    // Cryptographic signature check
    if (gatewaySecret) {
      const hmac = crypto.createHmac('sha256', gatewaySecret);
      const expectedSignature = hmac.update(`${orderId || paymentId}|${paymentId}`).digest('hex');
      if (signature !== expectedSignature) {
        res.status(400).json({
          error: 'INVALID_SIGNATURE: Payment webhook signature verification failed.',
          code: 'SIGNATURE_MISMATCH'
        });
        return;
      }
    }

    // Atomic join contest with verified gateway payment
    const joinResult = await joinContestAtomic({
      contestId,
      ownerUid,
      paymentMethod: 'GATEWAY',
      paymentDetails: {
        paymentId,
        gateway: gateway || 'RAZORPAY',
        gatewayTxnId: orderId || paymentId,
        signature
      }
    });

    res.status(200).json({
      verified: true,
      ...joinResult
    });
  } catch (error: any) {
    console.error('[/api/payments/verify error]:', error.message);
    res.status(400).json({ error: error.message });
  }
});

/**
 * GET /api/contests/:contestId/real-joins
 * Returns authoritative realJoins count and revenue stats directly from database.
 */
apiRouter.get('/contests/:contestId/real-joins', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    const stats = await getContestRealJoins(contestId);
    res.json(stats);
  } catch (error: any) {
    res.status(404).json({ error: error.message });
  }
});

/**
 * GET /api/contests/:contestId/entries
 * Returns list of entries for a contest.
 * If ?ownerUid=... is provided, filters for that user's entries only (strict privacy).
 */
apiRouter.get('/contests/:contestId/entries', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    const ownerUid = req.query.ownerUid as string | undefined;
    const entries = await getContestEntries(contestId, ownerUid);
    res.json({
      contestId,
      count: entries.length,
      entries
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/contests/:contestId/entries/:entryId/submit
 * Authoritative quiz submission endpoint.
 * Evaluates answers against server answer key with fixed-precision centipoint scoring,
 * updates entry document, and triggers immediate rankings and prize pool recalculation.
 */
apiRouter.post('/contests/:contestId/entries/:entryId/submit', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId, entryId } = req.params;
    const { ownerUid, answers, timeTakenMs, totalQuestions, answerKey } = req.body;

    if (!contestId || !entryId) {
      res.status(400).json({ error: 'INVALID_PATH: contestId and entryId path parameters are required' });
      return;
    }
    if (!ownerUid) {
      res.status(400).json({ error: 'INVALID_PAYLOAD: ownerUid is required' });
      return;
    }

    const submissionResult = await submitEntryQuiz({
      contestId,
      entryId,
      ownerUid,
      answers: answers || {},
      timeTakenMs: Number(timeTakenMs) || 0,
      totalQuestions: totalQuestions ? Number(totalQuestions) : 10,
      answerKey
    });

    res.status(200).json(submissionResult);
  } catch (error: any) {
    const msg = error?.message || 'Internal server error';
    console.error('[/api/contests/entries/submit error]:', msg);

    if (msg.startsWith('ALREADY_SUBMITTED')) {
      res.status(409).json({ error: msg, code: 'ALREADY_SUBMITTED' });
      return;
    }
    if (msg.startsWith('UNAUTHORIZED')) {
      res.status(403).json({ error: msg, code: 'UNAUTHORIZED' });
      return;
    }
    if (msg.startsWith('ENTRY_NOT_FOUND')) {
      res.status(404).json({ error: msg, code: 'ENTRY_NOT_FOUND' });
      return;
    }
    if (msg.startsWith('PAYMENT_UNCONFIRMED')) {
      res.status(402).json({ error: msg, code: 'PAYMENT_REQUIRED' });
      return;
    }

    res.status(500).json({ error: msg, code: 'SERVER_ERROR' });
  }
});

/**
 * POST /api/contests/:contestId/entries/:entryId/abandon
 * Marks an entry as abandoned and recalculates rankings.
 */
apiRouter.post('/contests/:contestId/entries/:entryId/abandon', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId, entryId } = req.params;
    const { ownerUid } = req.body;

    if (!contestId || !entryId || !ownerUid) {
      res.status(400).json({ error: 'INVALID_ARGUMENT: contestId, entryId, and ownerUid are required' });
      return;
    }

    const result = await abandonEntryQuiz(contestId, entryId, ownerUid);
    res.status(200).json(result);
  } catch (error: any) {
    const msg = error?.message || 'Internal server error';
    res.status(400).json({ error: msg });
  }
});

/**
 * POST /api/contests/:contestId/recalculate
 * Triggers server-authoritative recalculation of all ranks, winner slots, and waterfall prizes.
 */
apiRouter.post('/contests/:contestId/recalculate', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    if (!contestId) {
      res.status(400).json({ error: 'contestId is required' });
      return;
    }

    const summary = await recalculateContestRankings(contestId);
    res.status(200).json({
      success: true,
      summary
    });
  } catch (error: any) {
    const msg = error?.message || 'Recalculation failed';
    res.status(500).json({ error: msg });
  }
});

/**
 * POST /api/contests/:contestId/recalculate-live
 * Authoritative server-side ranking & prize pool recalculation on live `contest_entries` collection.
 */
apiRouter.post('/contests/:contestId/recalculate-live', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    if (!contestId) {
      res.status(400).json({ error: 'contestId is required' });
      return;
    }

    const summary = await recalculateLiveContestEntries(contestId);
    res.status(200).json({
      success: true,
      summary
    });
  } catch (error: any) {
    const msg = error?.message || 'Live recalculation failed';
    res.status(500).json({ error: msg });
  }
});

/**
 * GET /api/contests/:contestId/leaderboard
 * Returns sanitized, public leaderboard sorted by rank (1..N).
 * Strictly excludes private payment IDs, gateway signatures, phone numbers, and emails.
 */
apiRouter.get('/contests/:contestId/leaderboard', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    const leaderboard = await getSanitizedLeaderboard(contestId);
    res.status(200).json({
      contestId,
      count: leaderboard.length,
      leaderboard
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/contests/:contestId/entries/:entryId/payout-status
 * Authoritative dynamic Payout Status data contract:
 * Returns dynamic rank, projected prize, eligibility, winner slots, and calculation timestamp.
 */
apiRouter.get('/contests/:contestId/entries/:entryId/payout-status', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId, entryId } = req.params;
    const payoutStatus = await getEntryPayoutStatus(contestId, entryId);
    res.status(200).json(payoutStatus);
  } catch (error: any) {
    const msg = error?.message || 'Error fetching payout status';
    if (msg.startsWith('ENTRY_NOT_FOUND')) {
      res.status(404).json({ error: msg, code: 'ENTRY_NOT_FOUND' });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

/**
 * GET /api/contests/:contestId/prize-plan
 * Returns calculated waterfall prize plan for a contest based on real joins.
 */
apiRouter.get('/contests/:contestId/prize-plan', async (req: Request, res: Response): Promise<void> => {
  try {
    const { contestId } = req.params;
    const stats = await getContestRealJoins(contestId);
    const plan = calculateWaterfallPrizes(stats.realJoins, 10000);
    res.status(200).json({
      contestId,
      ...plan
    });
  } catch (error: any) {
    res.status(404).json({ error: error.message });
  }
});

/**
 * POST /api/withdrawals/allocate-id
 * Server-authoritative atomic allocation of the next global sequential withdrawal ID (QK-WTH-1001, 1002, ...).
 * Ignores any client-provided ID so users can never choose or tamper with withdrawal IDs.
 */
apiRouter.post('/withdrawals/allocate-id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { ownerUid, userEmail, amount } = req.body || {};
    const cleanUid = typeof ownerUid === 'string' ? ownerUid.trim() : '';
    const cleanEmail = typeof userEmail === 'string' ? userEmail.trim().toLowerCase() : '';

    if (!cleanUid && !cleanEmail) {
      res.status(400).json({
        success: false,
        error: 'INVALID_ARGUMENT: ownerUid or userEmail is required to allocate withdrawal ID.'
      });
      return;
    }

    if (amount !== undefined) {
      const numericAmt = Number(amount);
      if (!Number.isFinite(numericAmt) || numericAmt < 100 || numericAmt > 5000) {
        res.status(400).json({
          success: false,
          error: 'INVALID_ARGUMENT: withdrawal amount must be between ₹100 and ₹5000.'
        });
        return;
      }
    }

    const allocated = await allocateGlobalSequentialWithdrawalId();
    res.status(200).json({
      success: true,
      withdrawalId: allocated.withdrawalId,
      sequenceNumber: allocated.sequenceNumber
    });
  } catch (error: any) {
    console.error('[/api/withdrawals/allocate-id error]:', error?.message || error);
    res.status(500).json({
      success: false,
      error: error?.message || 'Unable to allocate sequential withdrawal ID.'
    });
  }
});

/**
 * POST /api/security-incidents/allocate-id
 * Server-authoritative atomic allocation of the next global sequential security incident ID (QK-SEC-1001, 1002, ...).
 */
apiRouter.post('/security-incidents/allocate-id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { ownerUid, attemptId, contestId } = req.body || {};
    const cleanUid = typeof ownerUid === 'string' ? ownerUid.trim() : '';
    const cleanAttempt = typeof attemptId === 'string' ? attemptId.trim() : '';
    const cleanContest = typeof contestId === 'string' ? contestId.trim() : '';

    if (!cleanUid && !cleanAttempt && !cleanContest) {
      res.status(400).json({
        success: false,
        error: 'INVALID_ARGUMENT: ownerUid, attemptId, or contestId is required to allocate an incident ID.'
      });
      return;
    }

    const allocated = await allocateGlobalSequentialSecurityIncidentIdServer();
    res.status(200).json({
      success: true,
      incidentId: allocated.incidentId,
      sequenceNumber: allocated.sequenceNumber
    });
  } catch (error: any) {
    console.error('[/api/security-incidents/allocate-id error]:', error?.message || error);
    res.status(500).json({
      success: false,
      error: error?.message || 'Unable to allocate sequential security incident ID.'
    });
  }
});

/**
 * POST /api/users/allocate-id
 * Server-authoritative atomic allocation of sequential user IDs (QK-USR-1001, QK-USR-1002, ...).
 * Preserves existing IDs for returning users and prevents duplicates on concurrent registrations.
 */
apiRouter.post('/users/allocate-id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { uid, email, minKnownNumber } = req.body || {};
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!cleanUid && !cleanEmail) {
      res.status(400).json({
        success: false,
        error: 'INVALID_ARGUMENT: uid or email is required to allocate user ID.'
      });
      return;
    }

    const parsedMinFloor =
      minKnownNumber !== undefined && Number.isFinite(Number(minKnownNumber))
        ? Number(minKnownNumber)
        : undefined;

    const allocated = await allocateGlobalSequentialUserIdServer({
      uid: cleanUid,
      email: cleanEmail,
      minKnownNumber: parsedMinFloor
    });

    res.status(200).json({
      success: true,
      customUserId: allocated.customUserId,
      userNumber: allocated.userNumber,
      alreadyAssigned: allocated.alreadyAssigned
    });
  } catch (error: any) {
    console.error('[/api/users/allocate-id error]:', error?.message || error);
    res.status(500).json({
      success: false,
      error: error?.message || 'Unable to allocate sequential user ID.'
    });
  }
});

// ---------------------------------------------------------------------------
// ADMIN BILINGUAL QUESTION TRANSLATION ENGINE (GEMINI SERVER-SIDE PROXY)
// ---------------------------------------------------------------------------

interface AdminAuthCheckResult {
  authorized: boolean;
  status: number;
  code?: string;
  error?: string;
  email?: string;
  uid?: string;
}

async function verifyAdminRequestAuth(req: Request): Promise<AdminAuthCheckResult> {
  const cookies = parseCookiesHeader(req.headers.cookie);
  const cookieSession = verifyAdminSessionCookieValue(cookies[ADMIN_SESSION_COOKIE_NAME]);
  if (cookieSession) {
    return {
      authorized: true,
      status: 200,
      email: cookieSession.email,
      uid: cookieSession.uid
    };
  }

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearerToken) {
    return {
      authorized: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: 'Admin Google authorization required to translate questions.'
    };
  }

  try {
    const decoded = await getFirebaseAdminAuthInstance().verifyIdToken(bearerToken);
    const cleanEmail = (decoded.email || '').trim().toLowerCase();
    if (cleanEmail !== AUTHORIZED_ADMIN_EMAIL || decoded.email_verified !== true) {
      return {
        authorized: false,
        status: 403,
        code: 'FORBIDDEN',
        error: `Unauthorized Google account (${decoded.email || decoded.uid}). Only ${AUTHORIZED_ADMIN_EMAIL} is authorized.`
      };
    }
    return {
      authorized: true,
      status: 200,
      email: cleanEmail,
      uid: decoded.uid
    };
  } catch (err: any) {
    return {
      authorized: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: err?.message || 'Admin session token expired or invalid. Please re-authorize.'
    };
  }
}

function detectScriptLangServer(text: string): 'en' | 'hi' {
  const devMatches = text.match(/[\u0900-\u097F]/g);
  const latMatches = text.match(/[A-Za-z]/g);
  const devCount = devMatches ? devMatches.length : 0;
  const latCount = latMatches ? latMatches.length : 0;
  return devCount > 0 && devCount >= latCount * 0.25 ? 'hi' : 'en';
}

function getServerGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
  });
}

async function translateSingleQuestionWithGemini(
  ai: GoogleGenAI,
  input: {
    question: string;
    options: [string, string, string, string];
    explanation?: string;
    sourceLanguage?: 'en' | 'hi';
  }
) {
  const cleanQuestion = String(input.question || '').trim();
  const cleanOptions: [string, string, string, string] = [
    String(input.options[0] || '').trim(),
    String(input.options[1] || '').trim(),
    String(input.options[2] || '').trim(),
    String(input.options[3] || '').trim()
  ];
  const cleanExplanation = String(input.explanation || '').trim();

  if (!cleanQuestion || cleanOptions.some((o) => !o)) {
    throw new Error('INVALID_INPUT: Question stem and all 4 options (A-D) are required.');
  }

  const detectedSource: 'en' | 'hi' =
    input.sourceLanguage === 'hi' || input.sourceLanguage === 'en'
      ? input.sourceLanguage
      : detectScriptLangServer(`${cleanQuestion} ${cleanOptions.join(' ')}`);
  const targetLanguage: 'en' | 'hi' = detectedSource === 'hi' ? 'en' : 'hi';
  const targetLangLabel = targetLanguage === 'hi' ? 'Hindi (Devanagari script)' : 'English';
  const sourceLangLabel = detectedSource === 'hi' ? 'Hindi (Devanagari script)' : 'English';

  const prompt = [
    `Translate this competitive exam multiple-choice question from ${sourceLangLabel} to natural, accurate ${targetLangLabel}.`,
    'STRICT RULES:',
    '1. Preserve exact factual meaning, mathematical expressions, numbers, dates, units, symbols, chemical/math formulas, and proper nouns.',
    '2. Keep options in the EXACT same order [index 0, 1, 2, 3] so the answer key index does NOT change.',
    '3. Do NOT add A), B), C), D) prefixes inside option strings unless present semantically as part of the choice itself.',
    '4. For Hindi output use clean standard Devanagari Hindi; for English output use clear standard English.',
    '5. If explanation is empty, return an empty string for explanation.',
    '',
    `Source Question: ${cleanQuestion}`,
    `Option 0: ${cleanOptions[0]}`,
    `Option 1: ${cleanOptions[1]}`,
    `Option 2: ${cleanOptions[2]}`,
    `Option 3: ${cleanOptions[3]}`,
    `Explanation: ${cleanExplanation}`
  ].join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          },
          explanation: { type: Type.STRING }
        },
        required: ['question', 'options', 'explanation']
      }
    }
  });

  const rawText = (response.text || '').trim();
  if (!rawText) {
    throw new Error('Translation model returned an empty response.');
  }

  const parsed = JSON.parse(rawText);
  const translatedQuestion = String(parsed?.question || '').trim();
  const rawTranslatedOptions = Array.isArray(parsed?.options) ? parsed.options : [];
  if (!translatedQuestion || rawTranslatedOptions.length < 4) {
    throw new Error('Translation output did not preserve question and 4 valid options.');
  }
  const translatedOptions: [string, string, string, string] = [
    String(rawTranslatedOptions[0] || '').trim(),
    String(rawTranslatedOptions[1] || '').trim(),
    String(rawTranslatedOptions[2] || '').trim(),
    String(rawTranslatedOptions[3] || '').trim()
  ];
  if (translatedOptions.some((o) => !o)) {
    throw new Error('One or more translated options were empty.');
  }
  const translatedExplanation = String(parsed?.explanation ?? cleanExplanation ?? '').trim();

  const nowIso = new Date().toISOString();
  const isSourceEn = detectedSource === 'en';

  return {
    sourceLanguage: detectedSource,
    targetLanguage,
    questionEn: isSourceEn ? cleanQuestion : translatedQuestion,
    questionHi: isSourceEn ? translatedQuestion : cleanQuestion,
    optionsEn: isSourceEn ? cleanOptions : translatedOptions,
    optionsHi: isSourceEn ? translatedOptions : cleanOptions,
    explanationEn: isSourceEn ? cleanExplanation : translatedExplanation,
    explanationHi: isSourceEn ? translatedExplanation : cleanExplanation,
    translationStatus: 'complete' as const,
    translatedAt: nowIso
  };
}

/**
 * POST /api/admin/translate-question
 * Server-side bilingual translation endpoint protected by Admin verification.
 */
apiRouter.post('/admin/translate-question', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  const ai = getServerGeminiClient();
  if (!ai) {
    res.status(503).json({
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      error: 'Translation service is not configured on the server (missing GEMINI_API_KEY).'
    });
    return;
  }

  try {
    const body = req.body || {};
    const options = Array.isArray(body.options) ? body.options : [];
    if (!body.question || options.length !== 4) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        error: 'Valid question text and 4 options are required for translation.'
      });
      return;
    }

    const translated = await translateSingleQuestionWithGemini(ai, {
      question: String(body.question),
      options: [String(options[0]), String(options[1]), String(options[2]), String(options[3])],
      explanation: typeof body.explanation === 'string' ? body.explanation : '',
      sourceLanguage: body.sourceLanguage === 'hi' ? 'hi' : body.sourceLanguage === 'en' ? 'en' : undefined
    });

    res.status(200).json({ ok: true, translated });
  } catch (err: any) {
    const msg = err?.message || String(err || 'Translation failed.');
    const lower = msg.toLowerCase();
    if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')) {
      res.status(429).json({ ok: false, code: 'QUOTA_EXCEEDED', error: 'Translation API rate/quota limit reached. Please retry shortly.' });
      return;
    }
    if (msg.startsWith('INVALID_INPUT')) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', error: msg });
      return;
    }
    res.status(502).json({
      ok: false,
      code: 'TRANSLATION_FAILED',
      error: msg
    });
  }
});

/**
 * POST /api/admin/translate-questions-batch
 * Bounded batch translation (max 20 per call) for bulk import & Admin Question Library sync.
 */
apiRouter.post('/admin/translate-questions-batch', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  const ai = getServerGeminiClient();
  if (!ai) {
    res.status(503).json({
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      error: 'Translation service is not configured on the server (missing GEMINI_API_KEY).',
      results: []
    });
    return;
  }

  const rawItems = Array.isArray(req.body?.questions) ? req.body.questions : [];
  if (rawItems.length === 0) {
    res.status(400).json({
      ok: false,
      code: 'INVALID_INPUT',
      error: 'No questions supplied for batch translation.',
      results: []
    });
    return;
  }

  const bounded = rawItems.slice(0, 20);
  const results: Array<{
    id?: number;
    ok: boolean;
    translated?: Awaited<ReturnType<typeof translateSingleQuestionWithGemini>>;
    errorMessage?: string;
  }> = [];

  for (const item of bounded) {
    const opts = Array.isArray(item?.options) ? item.options : [];
    if (!item?.question || opts.length !== 4) {
      results.push({
        id: item?.id,
        ok: false,
        errorMessage: 'Question text or 4 options missing.'
      });
      continue;
    }
    try {
      const translated = await translateSingleQuestionWithGemini(ai, {
        question: String(item.question),
        options: [String(opts[0]), String(opts[1]), String(opts[2]), String(opts[3])],
        explanation: typeof item.explanation === 'string' ? item.explanation : '',
        sourceLanguage: item.sourceLanguage === 'hi' ? 'hi' : item.sourceLanguage === 'en' ? 'en' : undefined
      });
      results.push({ id: item?.id, ok: true, translated });
    } catch (err: any) {
      results.push({
        id: item?.id,
        ok: false,
        errorMessage: err?.message || 'Translation failed for this item.'
      });
    }
  }

  res.status(200).json({ ok: true, results });
});

// ---------------------------------------------------------------------------
// REFERRAL PROGRAM ENDPOINTS (DISABLED PENDING LEGAL REVIEW FOR CASH REWARDS)
// ---------------------------------------------------------------------------

apiRouter.post('/referrals/ensure-code', async (req: Request, res: Response): Promise<void> => {
  try {
    const { uid, email, customUserId } = req.body || {};
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanCustomId = typeof customUserId === 'string' ? customUserId.trim() : '';

    if (!cleanUid && !cleanEmail) {
      res.status(400).json({
        ok: false,
        error: 'INVALID_ARGUMENT: uid or email is required.'
      });
      return;
    }

    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
    const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || '';
    const origin = host ? `${proto}://${host}` : undefined;

    const result = await ensureUserReferralCodeServer({
      uid: cleanUid,
      email: cleanEmail,
      customUserId: cleanCustomId,
      origin
    });

    res.status(200).json({ ok: true, ...result });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Unable to ensure unique referral code.'
    });
  }
});

apiRouter.post('/referrals/validate-code', async (req: Request, res: Response): Promise<void> => {
  try {
    const { referralCode, candidateUid, candidateEmail, candidateMobile } = req.body || {};
    if (typeof referralCode !== 'string' || !referralCode.trim()) {
      res.status(400).json({
        ok: false,
        valid: false,
        code: 'INVALID_CODE_FORMAT',
        message: 'Please enter a referral code.'
      });
      return;
    }

    const result = await validateReferralCodeServer({
      referralCode,
      candidateUid: typeof candidateUid === 'string' ? candidateUid : undefined,
      candidateEmail: typeof candidateEmail === 'string' ? candidateEmail : undefined,
      candidateMobile: typeof candidateMobile === 'string' ? candidateMobile : undefined
    });

    res.status(result.valid ? 200 : 400).json({ ok: result.valid, ...result });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      valid: false,
      message: error?.message || 'Unable to validate referral code.'
    });
  }
});

apiRouter.post('/referrals/close-claim-window', async (req: Request, res: Response): Promise<void> => {
  try {
    const { uid, email } = req.body || {};
    const result = await markReferralClaimWindowClosedServer({
      uid: typeof uid === 'string' ? uid : undefined,
      email: typeof email === 'string' ? email : undefined
    });
    res.status(200).json({ ok: true, ...result });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Failed to finalize referral status.'
    });
  }
});

apiRouter.post('/referrals/bind', async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      referralCode,
      referredUid,
      referredEmail,
      referredMobile,
      referredName,
      isNewRegistration
    } = req.body || {};
    if (typeof referralCode !== 'string' || !referralCode.trim()) {
      res.status(400).json({
        ok: false,
        bound: false,
        error: 'INVALID_ARGUMENT: referralCode is required.'
      });
      return;
    }

    const result = await bindReferralRelationServer({
      referralCode,
      referredUid: typeof referredUid === 'string' ? referredUid : undefined,
      referredEmail: typeof referredEmail === 'string' ? referredEmail : undefined,
      referredMobile: typeof referredMobile === 'string' ? referredMobile : undefined,
      referredName: typeof referredName === 'string' ? referredName : undefined,
      isNewRegistration: Boolean(isNewRegistration)
    });

    if (
      !result.bound &&
      (result.code === 'SELF_REFERRAL_FORBIDDEN' ||
        result.code === 'EXISTING_USER_CANNOT_CLAIM_REFERRAL' ||
        result.code === 'DUPLICATE_ACCOUNT_REFERRAL_FORBIDDEN')
    ) {
      res.status(400).json({ ok: false, ...result });
      return;
    }

    res.status(200).json({ ok: true, ...result });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      bound: false,
      error: error?.message || 'Referral binding failed.'
    });
  }
});

apiRouter.get('/referrals/user-summary', async (req: Request, res: Response): Promise<void> => {
  try {
    const uid = typeof req.query.uid === 'string' ? req.query.uid : undefined;
    const email = typeof req.query.email === 'string' ? req.query.email : undefined;
    if (!uid && !email) {
      res.status(400).json({ ok: false, error: 'uid or email is required.' });
      return;
    }
    const summary = await getUserReferralSummaryServer({ uid, email });
    res.status(200).json({ ok: true, ...summary });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Unable to load user referral summary.'
    });
  }
});

apiRouter.get('/referrals/config', async (_req: Request, res: Response): Promise<void> => {
  try {
    const config = await getReferralProgramConfigServer();
    res.status(200).json({ ok: true, config });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Unable to load referral configuration.'
    });
  }
});

apiRouter.post('/admin/referral-config', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized || !authResult.email) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  try {
    const { config, auditContext } = req.body || {};
    if (!config || typeof config !== 'object' || !auditContext || typeof auditContext !== 'object') {
      res.status(400).json({
        ok: false,
        code: 'INVALID_ARGUMENT',
        error: 'Valid config and auditContext payload required.'
      });
      return;
    }

    const saved = await saveReferralProgramConfigServer({
      nextConfig: config,
      auditContext: {
        program:
          auditContext.program === 'deposit_share' || auditContext.program === 'fixed_bonus'
            ? auditContext.program
            : 'system',
        action: String(auditContext.action || 'Updated Referral Settings').slice(0, 160),
        details: String(auditContext.details || '').slice(0, 400)
      },
      adminEmail: authResult.email
    });

    res.status(200).json({ ok: true, config: saved });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Failed to persist referral configuration.'
    });
  }
});

apiRouter.post('/referrals/evaluate-event', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required to evaluate referral events.'
    });
    return;
  }

  try {
    const { depositId } = req.body || {};
    if (typeof depositId !== 'string' || !depositId.trim()) {
      res.status(400).json({
        ok: false,
        error: 'INVALID_ARGUMENT: depositId is required.'
      });
      return;
    }

    const result = await evaluateReferralDepositEventServer(depositId.trim());
    res.status(200).json({ ok: true, ...result });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Referral event evaluation failed.'
    });
  }
});

apiRouter.get('/referrals/admin/overview', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  try {
    const overview = await listReferralAdminDataServer();
    res.status(200).json({ ok: true, ...overview });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error?.message || 'Unable to load referral admin overview.'
    });
  }
});

apiRouter.post('/referrals/admin/approve-reward', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized || !authResult.email) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  try {
    const { rewardId } = req.body || {};
    if (typeof rewardId !== 'string' || !rewardId.trim()) {
      res.status(400).json({ ok: false, error: 'rewardId is required.' });
      return;
    }
    const reward = await approveReferralRewardServer({
      rewardId: rewardId.trim(),
      adminEmail: authResult.email
    });
    res.status(200).json({ ok: true, reward });
  } catch (error: any) {
    res.status(400).json({
      ok: false,
      error: error?.message || 'Unable to approve referral reward.'
    });
  }
});

apiRouter.post('/referrals/admin/reject-reward', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized || !authResult.email) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  try {
    const { rewardId, reason } = req.body || {};
    if (typeof rewardId !== 'string' || !rewardId.trim() || typeof reason !== 'string' || !reason.trim()) {
      res.status(400).json({ ok: false, error: 'rewardId and reason are required.' });
      return;
    }
    const reward = await rejectReferralRewardServer({
      rewardId: rewardId.trim(),
      adminEmail: authResult.email,
      reason: reason.trim()
    });
    res.status(200).json({ ok: true, reward });
  } catch (error: any) {
    res.status(400).json({
      ok: false,
      error: error?.message || 'Unable to reject referral reward.'
    });
  }
});

apiRouter.post('/referrals/admin/pay-reward', async (req: Request, res: Response): Promise<void> => {
  const authResult = await verifyAdminRequestAuth(req);
  if (!authResult.authorized || !authResult.email) {
    res.status(authResult.status).json({
      ok: false,
      code: authResult.code || 'UNAUTHENTICATED',
      error: authResult.error || 'Admin authorization required.'
    });
    return;
  }

  try {
    const { rewardId, paymentReference } = req.body || {};
    if (typeof rewardId !== 'string' || !rewardId.trim()) {
      res.status(400).json({ ok: false, error: 'rewardId is required.' });
      return;
    }
    const result = await payReferralRewardServer({
      rewardId: rewardId.trim(),
      adminEmail: authResult.email,
      paymentReference: typeof paymentReference === 'string' ? paymentReference : undefined
    });
    res.status(200).json({ ok: true, ...result });
  } catch (error: any) {
    res.status(400).json({
      ok: false,
      error: error?.message || 'Unable to pay referral reward.'
    });
  }
});



