import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  app,
  auth,
  AUTHORIZED_ADMIN_EMAIL,
  formatAuthOrRegistrationError,
  handlePossibleQuotaError,
  clearFirestoreQuotaExceeded,
  syncUserProfile,
  verifyAdminSessionAndLoadUsers,
  fetchAllUsersWithStatusFromFirestore,
  subscribeToAllUsersFromFirestore
} from '../src/firebase';

const rootDir = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART: AUTH QUOTA, AUTHORIZED DOMAIN, GOOGLE ADMIN & REGISTERED USERS UI TEST');
  console.log('==============================================================================\n');

  const firebaseSrc = readSrc('src/firebase.ts');
  const authModalSrc = readSrc('src/components/AuthModal.tsx');
  const appSrc = readSrc('src/App.tsx');
  const adminPageSrc = readSrc('src/components/AdminPage.tsx');
  const rulesSrc = readSrc('firestore.rules');
  const configJson = JSON.parse(readSrc('firebase-applet-config.json'));

  let passed = 0;
  let failed = 0;

  const check = (label: string, fn: () => void) => {
    try {
      fn();
      console.log(`[PASS] ${label}`);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ${label}: ${err?.message || err}`);
      failed++;
    }
  };

  const checkAsync = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`[PASS] ${label}`);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ${label}: ${err?.message || err}`);
      failed++;
    }
  };

  // TEST A: Existing registered user enters correct credentials
  await checkAsync('TEST A: Existing user login separates from registration and never fails on quota circuit breaker', async () => {
    assert.ok(appSrc.includes('const isExistingLoginFlow = Boolean(userData.isExistingLogin || baseMatch);'));
    assert.ok(appSrc.includes('syncUserProfile(updatedProfile, { isExistingLogin: true }).catch(() => {});'));
    assert.ok(authModalSrc.includes('isExistingLogin: true'));

    // Simulate quota circuit-breaker active during existing user login
    handlePossibleQuotaError(new Error('Quota limit exceeded: resource-exhausted'));
    await syncUserProfile(
      {
        id: 'QK-USR-1001',
        uid: 'existing_uid_1',
        name: 'Existing User',
        email: 'existing@example.com',
        mobile: '9876543210',
        walletBalance: 120,
        quizzesPlayed: 1,
        totalWonAmount: 20,
        productsWonCount: 0,
        isRegistered: true
      } as any,
      { throwOnError: true, isExistingLogin: true }
    );
    clearFirestoreQuotaExceeded();
  });

  // TEST B: New user registration within permitted limits
  check('TEST B: New user registration path requires Terms and persists atomically via throwOnError: true', () => {
    assert.ok(authModalSrc.includes('setIsExistingUser(false);'));
    assert.ok(authModalSrc.includes('if (!agreedToTerms)'));
    assert.ok(authModalSrc.includes('isExistingLogin: false'));
    assert.match(
      appSrc,
      /if\s*\(!isExistingLoginFlow\)\s*\{\s*[\s\S]*?await syncUserProfile\(updatedProfile,\s*\{\s*throwOnError:\s*true\s*\}\);\s*setUserProfile\(updatedProfile\);\s*setIsUserAuthenticated\(true\);\s*setIsAuthModalOpen\(false\);/
    );
  });

  // TEST C: Actual registration quota exhaustion
  check('TEST C: Actual registration & lookup quota exhaustion return accurate non-password messages', () => {
    const regQuotaMsg = formatAuthOrRegistrationError({ code: 'resource-exhausted', message: 'Quota limit exceeded' }, 'register');
    assert.equal(regQuotaMsg, 'Registration server quota limit reached. Please try again later.');

    const lookupQuotaMsg = formatAuthOrRegistrationError({ code: 'resource-exhausted', message: 'Free daily read units' }, 'lookup');
    assert.equal(lookupQuotaMsg, 'Account verification server quota limit reached. Please try again later.');

    const netMsg = formatAuthOrRegistrationError({ code: 'unavailable', message: 'client is offline' }, 'register');
    assert.equal(netMsg, 'Unable to connect to the authentication server. Please check your internet connection and try again.');

    assert.ok(authModalSrc.includes('else if (!existingUser && lookupErr)'), 'AuthModal must halt instead of misrouting failed lookup into new registration');
    assert.ok(authModalSrc.includes('else if (lookupFailureMessage)'), 'AuthModal must render lookup failure error accurately');
  });

  // TEST D: Invalid password
  check('TEST D: Invalid password produces password error without misclassifying as server quota error', () => {
    const wrongPassMsg = formatAuthOrRegistrationError({ code: 'auth/wrong-password' }, 'login');
    assert.equal(wrongPassMsg, 'Incorrect password. Please enter the correct password for this account.');
    const invalidCredMsg = formatAuthOrRegistrationError({ code: 'auth/invalid-credential' }, 'login');
    assert.equal(invalidCredMsg, 'Incorrect password. Please enter the correct password for this account.');
    assert.ok(authModalSrc.includes("setAuthError('Incorrect password. Please enter the correct password for this account.');"));
  });

  // TEST E: Repeated registration requests
  check('TEST E: Concurrent/repeated registration attempts are blocked from creating duplicate accounts', () => {
    assert.ok(authModalSrc.includes('submitInFlightRef.current || isSubmitting'), 'AuthModal must enforce synchronous in-flight submission lock');
    assert.ok(
      appSrc.includes("if (userData.isExistingLogin === false && baseMatch && baseMatch.isRegistered !== false)") &&
      appSrc.includes("An account with this email already exists. Please sign in instead."),
      'App.tsx must reject duplicate registration requests for an existing email'
    );
  });

  // TEST F: Authorized Netlify production domain contract & guidance
  check('TEST F: Firebase config matches project & auth/unauthorized-domain surfaces actionable Console guidance', () => {
    assert.equal(app.options.projectId, 'quantum-tomorrow-r0bnn');
    assert.equal(app.options.authDomain, 'quantum-tomorrow-r0bnn.firebaseapp.com');
    assert.equal(configJson.oAuthClientId, '357659413011-afv4jch26vr7ocsjtsedo9ip6qe81udh.apps.googleusercontent.com');
    assert.ok(firebaseSrc.includes("if (errorCode === 'auth/unauthorized-domain')"));
    assert.ok(firebaseSrc.includes('Authorized Domains'));
    assert.ok(adminPageSrc.includes('Add this domain in Firebase Console → Authentication → Settings → Authorized domains.'));
  });

  // TEST G: Authorized administrator check & rules
  check('TEST G: Admin authentication enforces verified nmlcompany720@gmail.com identity & /users admin rule', () => {
    assert.equal(AUTHORIZED_ADMIN_EMAIL, 'nmlcompany720@gmail.com');
    assert.ok(firebaseSrc.includes("cleanEmail !== AUTHORIZED_ADMIN_EMAIL"));
    assert.ok(firebaseSrc.includes("user.emailVerified !== true"));
    assert.ok(rulesSrc.includes("request.auth.token.email == 'nmlcompany720@gmail.com'"));
    assert.ok(rulesSrc.includes("request.auth.token.email_verified == true"));
    assert.ok(rulesSrc.includes('allow list: if isAdmin();'));
  });

  // TEST H: Unauthorized Google account / anonymous access denied
  await checkAsync('TEST H: Unauthorized & unauthenticated sessions are denied access to registered users data', async () => {
    assert.strictEqual(auth.currentUser, null);
    const verifyRes = await verifyAdminSessionAndLoadUsers();
    assert.equal(verifyRes.status, 'unauthenticated');

    const listRes = await fetchAllUsersWithStatusFromFirestore();
    assert.equal(listRes.errorCode, 'permission-denied');
    assert.deepEqual(listRes.users, []);

    const subErr = await new Promise<string>((resolve) => {
      const unsub = subscribeToAllUsersFromFirestore(
        () => {},
        (err) => {
          unsub();
          resolve(err.code);
        }
      );
      setTimeout(() => {
        unsub();
        resolve('timeout');
      }, 2500);
    });
    assert.equal(subErr, 'permission-denied');
    assert.ok(rulesSrc.includes('match /admins/{adminId}') && rulesSrc.includes('allow write: if isAdmin();'));
  });

  // TEST I: Mobile browser Google Sign-In redirect support
  check('TEST I: Mobile top-level Google Sign-In falls back to signInWithRedirect & recovers via getRedirectResult', () => {
    assert.ok(firebaseSrc.includes('signInWithRedirect'));
    assert.ok(firebaseSrc.includes('isTopLevelMobileBrowser()'));
    assert.ok(firebaseSrc.includes("errorCode === 'auth/popup-blocked' || errorCode === 'auth/operation-not-supported-in-this-environment'"));
    assert.ok(firebaseSrc.includes('getRedirectResult(auth)'));
    assert.ok(firebaseSrc.includes("status: 'redirecting'"));
    assert.ok(adminPageSrc.includes("result.status === 'redirecting'"));
  });

  // TEST J: Registered Users heading and badges containment
  check('TEST J: Registered Users heading, Total badge, and Active badge stay wrapped cleanly inside container', () => {
    const boxStart = adminPageSrc.indexOf('id="admin-registered-users-box"');
    const boxEnd = adminPageSrc.indexOf('Search & Date Preset Filter Controls', boxStart);
    assert.ok(boxStart > -1 && boxEnd > boxStart);
    const headerBlock = adminPageSrc.slice(boxStart, boxEnd);

    assert.ok(headerBlock.includes('flex-wrap items-center gap-1.5 min-w-0 flex-1 max-w-full'), 'Header title & badges must wrap safely inside container on narrow mobile');
    assert.ok(!headerBlock.includes('flex-nowrap shrink-0'), 'Old overflowing flex-nowrap shrink-0 class must be removed');
    assert.ok(headerBlock.includes('Registered Users'));
    assert.ok(headerBlock.includes('Total: {registeredUsersList.length}'));
    assert.ok(headerBlock.includes('Active: {registeredUsersList.filter((u) => isUserSessionActive(u)).length}'));
    assert.ok(headerBlock.includes('text-[10px] sm:text-[11px] font-bold'), 'Total and Active badges must be smaller and compact');
  });

  // TEST K: Admin Verification Required compact card
  check('TEST K: Admin Verification Required card uses compact layout, updated copy, and compact button', () => {
    const bannerStart = adminPageSrc.indexOf('id="admin-users-cloud-auth-banner"');
    const bannerEnd = adminPageSrc.indexOf('{!isUsersCloudAuthRequired && adminCloudAuthStatus', bannerStart);
    assert.ok(bannerStart > -1 && bannerEnd > bannerStart);
    const bannerBlock = adminPageSrc.slice(bannerStart, bannerEnd);

    assert.ok(bannerBlock.includes('max-w-2xl rounded-xl border px-3 py-2.5 sm:px-3.5 sm:py-2.5'));
    assert.ok(bannerBlock.includes("'Admin Verification Required'"));
    assert.ok(bannerBlock.includes("'Admin Sign-In Error'"));
    assert.ok(bannerBlock.includes('Sign in with your authorized Google account to view live registered users.'));
    assert.ok(!bannerBlock.includes('to securely access live registered users.'), 'Old longer description should be replaced');
    assert.ok(bannerBlock.includes('px-3 py-1.5 rounded-lg text-[11px] font-bold'));
    assert.ok(bannerBlock.includes("'Authorize Google Sync'"));
    assert.ok(bannerBlock.includes('<ShieldCheck className="w-4 h-4" />'));
    assert.ok(bannerBlock.includes('<Loader2 className="w-3.5 h-3.5 animate-spin" />'));
  });

  // TEST L: Mobile responsiveness across Registered Users card
  check('TEST L: Registered Users container & controls enforce overflow-hidden, box-border, and mobile wrapping', () => {
    const boxStart = adminPageSrc.indexOf('id="admin-registered-users-box"');
    const tableStart = adminPageSrc.indexOf('<table', boxStart);
    assert.ok(boxStart > -1 && tableStart > boxStart);
    const sectionHeaderAndBanner = adminPageSrc.slice(boxStart, tableStart);

    assert.ok(sectionHeaderAndBanner.includes('overflow-hidden max-w-full box-border'));
    assert.ok(sectionHeaderAndBanner.includes('min-w-[120px] max-w-full box-border overflow-hidden'));
    assert.ok(sectionHeaderAndBanner.includes('break-words'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Fatal error running tests:', err);
  process.exit(1);
});
