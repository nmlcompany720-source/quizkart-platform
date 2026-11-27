import fs from 'fs';
import path from 'path';
import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import {
  app,
  adminApp,
  auth,
  adminAuth,
  db,
  adminDb,
  AUTHORIZED_ADMIN_EMAIL,
  isFirebaseVerifiedAdmin,
  isWithinRetentionWindow,
  pruneExpiredUserQuizAttempts,
  getActiveAdminAuthContext,
  exportLifetimePlatformBackup
} from '../src/firebase';

const rootDir = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  const check = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`  [PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  [FAIL] ${name}: ${err?.message || err}`);
      failed++;
    }
  };

  const checkAsync = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  [PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  [FAIL] ${name}: ${err?.message || err}`);
      failed++;
    }
  };

  console.log('\n=== QUIZKART PERMANENT ADMIN SESSION, QUOTA REDUCTION, PUBLIC UI SANITIZATION & LIFETIME DATA TEST ===\n');

  const firebaseTs = readFile('src/firebase.ts');
  const serverRoutesTs = readFile('server/routes.ts');
  const adminPageTsx = readFile('src/components/AdminPage.tsx');
  const appTsx = readFile('src/App.tsx');
  const liveLeaderboardTsx = readFile('src/components/LiveLeaderboard.tsx');
  const profileWalletTsx = readFile('src/components/ProfileWallet.tsx');
  const supportPageTsx = readFile('src/components/SupportPage.tsx');
  const supportTicketsPageTsx = readFile('src/components/SupportTicketsPage.tsx');

  // 1. Isolated Secondary Admin Firebase Auth & Session Persistence
  check('Isolated secondary Firebase Auth/Firestore instances exist for Admin so player signOut never clears Admin Google session', () => {
    assert.notStrictEqual(app.name, adminApp.name, 'adminApp must use a distinct Firebase App name');
    assert.notStrictEqual(auth, adminAuth, 'adminAuth must be isolated from player auth');
    assert.notStrictEqual(db, adminDb, 'adminDb must bind to adminApp');
    assert.ok(firebaseTs.includes("initializeApp(firebaseConfig, 'quizkart-admin')"), 'adminApp must initialize isolated app');
    assert.ok(firebaseTs.includes('signInWithPopup(adminAuth, provider)'), 'Admin Google sign-in must use adminAuth');
    assert.ok(firebaseTs.includes('signInWithRedirect(adminAuth, provider)'), 'Admin redirect sign-in must use adminAuth');
    assert.ok(firebaseTs.includes('onAuthStateChanged(adminAuth'), 'Listeners must react to adminAuth state changes');
    assert.ok(!firebaseTs.includes('localStorage.setItem(\'qk_admin_token'), 'Must NEVER store raw Admin ID tokens in localStorage');
  });

  // 2. Permanent Admin Session Error Resilience on Quota/Transient Errors
  check('Admin session stays authorized during Firestore quota/network errors instead of resetting to Admin Verification Required', () => {
    assert.ok(firebaseTs.includes("res.errorCode === 'resource-exhausted' || res.errorCode === 'unavailable'"));
    assert.ok(adminPageTsx.includes('verifyAdminSessionAndLoadUsers({ skipUsersFetch: true })'));
    assert.ok(
      adminPageTsx.includes('isQuotaOrTransient && isFirebaseVerifiedAdmin(activeAdminUser)'),
      'AdminPage must preserve authorized state when quota/transient error occurs for verified admin'
    );
  });

  // 3. Server-Side HttpOnly Admin Cookie Session Endpoints (Verify, Session, Logout)
  await checkAsync('Server /api/admin/verify-session, /api/admin/session & /api/admin/logout issue/clear HttpOnly cookie safely with zero hardcoded secrets', async () => {
    assert.ok(serverRoutesTs.includes("apiRouter.post('/admin/verify-session'"));
    assert.ok(serverRoutesTs.includes("apiRouter.get('/admin/session'"));
    assert.ok(serverRoutesTs.includes("apiRouter.post('/admin/logout'"));
    assert.ok(serverRoutesTs.includes("'HttpOnly'"));
    assert.ok(serverRoutesTs.includes('verifyIdToken'));
    assert.ok(!serverRoutesTs.includes('quizkart1_secret') && !serverRoutesTs.includes('hardcoded'));

    // Spin up lightweight Express mount matching server.ts middleware to test cookie roundtrip over real HTTP
    const testApp = express();
    testApp.use(express.json());
    const { apiRouter } = await import('../server/routes');
    testApp.use('/api', apiRouter);

    const server = http.createServer(testApp);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauthRes = await fetch(`${baseUrl}/api/admin/session`);
      assert.strictEqual(unauthRes.status, 200);
      const unauthJson = await unauthRes.json();
      assert.strictEqual(unauthJson.authorized, false);

      const badTokenRes = await fetch(`${baseUrl}/api/admin/verify-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'invalid.jwt.token' })
      });
      assert.strictEqual(badTokenRes.status, 401);
      const badTokenJson = await badTokenRes.json();
      assert.strictEqual(badTokenJson.authorized, false);

      const logoutRes = await fetch(`${baseUrl}/api/admin/logout`, { method: 'POST' });
      assert.strictEqual(logoutRes.status, 200);
      const logoutJson = await logoutRes.json();
      assert.strictEqual(logoutJson.ok, true);
      const setCookieHeader = logoutRes.headers.get('set-cookie') || '';
      assert.ok(setCookieHeader.includes('qk_admin_session=;'), 'Logout must clear qk_admin_session cookie');
      assert.ok(setCookieHeader.includes('HttpOnly'), 'Logout Set-Cookie must preserve HttpOnly');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 4. Firestore Quota Optimization: Zero 4-6s Polling Intervals & Zero Duplicate Initial getDocs + Presence Gating
  check('Zero 4s/5s/6s REST polling setInterval loops remain in firebase.ts', () => {
    assert.ok(!firebaseTs.includes('4000'), '4000ms polling loop must be removed from firebase.ts');
    assert.ok(!firebaseTs.includes('5000),\n') && !firebaseTs.includes('setInterval(syncAll'), 'setInterval polling loops must be removed');
    assert.ok(!firebaseTs.includes('setInterval(triggerUserRestSync'), 'User REST polling loop must be removed');
    assert.ok(firebaseTs.includes('REST_FALLBACK_TTL_MS = 60_000'), 'REST fallbacks must use 60s TTL cache');
    assert.ok(firebaseTs.includes('res.status === 429'), 'REST fallbacks must flag HTTP 429 quota exhaustion');
  });

  check('Duplicate initial getDocs before onSnapshot removed and presence reads/writes gated & throttled', () => {
    // AdminPage skips duplicate users, deposits, withdrawals, support_tickets, contest_entries initial fetches
    assert.ok(adminPageTsx.includes('activeTab !== \'users\') return;'), 'AdminPage must gate user_presence subscription to users tab');
    assert.ok(adminPageTsx.includes('now - globalPresence.lastSeen < 180000'), 'AdminPage presence window must align with 120s heartbeat');
    assert.ok(!appTsx.includes('fetchContestsFromFirestoreAuthoritative()'), 'App.tsx must not double-fetch contests before onSnapshot');
    assert.ok(appTsx.includes('now - lastFirestorePresencePingRef.current > 120000'), 'App.tsx presence ping must be throttled to 120s');
    assert.ok(appTsx.includes('lastSyncedProfileDigestRef'), 'App.tsx must guard against remote-read profile echo writes');
    assert.ok(!supportPageTsx.includes('fetchSupportTicketsFromFirestore('), 'SupportPage must not double-fetch tickets before onSnapshot');
    assert.ok(!supportTicketsPageTsx.includes('fetchSupportTicketsFromFirestore('), 'SupportTicketsPage must not double-fetch tickets before onSnapshot');
  });

  // 5. Public UI Error Sanitization (No Firestore / Quota / Firebase leaked publicly)
  check('Public UI screens never display raw Firestore quota, resource-exhausted, or permission-denied error banners', () => {
    assert.ok(
      liveLeaderboardTsx.includes('!/firestore|firebase|quota|resource-exhausted|permission-denied|insufficient permissions/i.test(syncError)'),
      'LiveLeaderboard must suppress technical Firestore/quota error banners from public UI'
    );
    assert.ok(
      appTsx.includes("console.warn('Firestore leaderboard sync notice:'") && appTsx.includes('setLeaderboardSyncError(null);'),
      'App.tsx must log leaderboard sync notices internally and keep public error cleared'
    );
  });

  // 6. Lifetime Data Persistence (Quiz Attempts, Quizzes Played, Total Won, Backup) & WALLET CREDITS Untouched
  check('30-day quiz_attempts deletion/expiry disabled; multi-field permanent query + lifetime stats & backup preserved', async () => {
    assert.strictEqual(isWithinRetentionWindow('2020-01-01T00:00:00.000Z'), true, 'Historical records older than 30 days must be retained permanently');
    await pruneExpiredUserQuizAttempts('test-uid'); // Should be a safe no-op
    assert.ok(firebaseTs.includes('RETENTION_DAYS = 36500'), 'Retention days must preserve permanent lifetime history');
    assert.ok(firebaseTs.includes("export async function exportLifetimePlatformBackup"), 'Platform backup export helper must exist');
    assert.strictEqual(typeof exportLifetimePlatformBackup, 'function');

    // ProfileWallet deduplicates attempts permanently & derives monotonic lifetimeQuizzesPlayed while leaving WALLET CREDITS intact
    assert.ok(profileWalletTsx.includes('const lifetimeQuizzesPlayed = useMemo('), 'ProfileWallet must compute monotonic lifetimeQuizzesPlayed');
    assert.ok(profileWalletTsx.includes('{lifetimeQuizzesPlayed}'), 'QUIZZES PLAYED card must display lifetimeQuizzesPlayed');
    assert.ok(
      profileWalletTsx.includes('<span>WALLET</span>\n              <span>CREDITS</span>') &&
      profileWalletTsx.includes('₹{currentWalletBalance}'),
      'WALLET CREDITS card must remain 100% untouched'
    );
    assert.ok(
      appTsx.includes('nextPlayedCount = Math.max((Number(prev.quizzesPlayed) || 0) + 1, uniquePlayedIds.size)'),
      'handleQuizSubmit must monotonically persist quizzesPlayed'
    );
  });

  check('isFirebaseVerifiedAdmin rejects non-admin and unverified accounts and accepts verified Admin email', () => {
    assert.strictEqual(isFirebaseVerifiedAdmin(null), false);
    assert.strictEqual(isFirebaseVerifiedAdmin({ email: 'player@gmail.com', emailVerified: true } as any), false);
    assert.strictEqual(isFirebaseVerifiedAdmin({ email: AUTHORIZED_ADMIN_EMAIL, emailVerified: false } as any), false);
    assert.strictEqual(isFirebaseVerifiedAdmin({ email: AUTHORIZED_ADMIN_EMAIL, emailVerified: true } as any), true);
    const ctx = getActiveAdminAuthContext();
    assert.ok(ctx.firestore, 'getActiveAdminAuthContext must return valid firestore instance');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
