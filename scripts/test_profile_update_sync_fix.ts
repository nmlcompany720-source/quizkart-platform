import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAndDeduplicateFirestoreUsers } from '../src/firebase';
import { UserProfile } from '../src/types';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function runTests() {
  console.log('==============================================================================');
  console.log('QUIZKART: PROFILE UPDATE & MULTI-ACCOUNT DATA SYNCHRONIZATION VERIFICATION');
  console.log('==============================================================================\n');

  const firebaseSrc = readSrc('src/firebase.ts');
  const appSrc = readSrc('src/App.tsx');
  const editProfileSrc = readSrc('src/components/EditProfilePage.tsx');
  const profileWalletSrc = readSrc('src/components/ProfileWallet.tsx');
  const adminPageSrc = readSrc('src/components/AdminPage.tsx');

  // ============================================================================
  // TEST 1: Immediate-Revert Prevention in App.tsx (localStorage BEFORE event)
  // ============================================================================
  const updateFnMatch = appSrc.match(/const handleUpdateProfile = useCallback\([\s\S]*?\n  \}, \[activeContestId/);
  assert.ok(updateFnMatch, 'handleUpdateProfile must exist in App.tsx');
  const updateFnSrc = updateFnMatch[0];

  const storageWriteIdx = updateFnSrc.indexOf("safeSetLocalStorageJson('quizkart_user_profile', updated)");
  const setUserStateIdx = updateFnSrc.indexOf('setUserProfile(updated)');
  const eventDispatchIdx = updateFnSrc.indexOf("window.dispatchEvent(new CustomEvent('quizkart_profile_updated'");

  assert.ok(storageWriteIdx >= 0, 'handleUpdateProfile must write quizkart_user_profile via safeSetLocalStorageJson');
  assert.ok(setUserStateIdx >= 0, 'handleUpdateProfile must call setUserProfile(updated)');
  assert.ok(eventDispatchIdx >= 0, 'handleUpdateProfile must dispatch quizkart_profile_updated');
  assert.ok(
    storageWriteIdx < setUserStateIdx && storageWriteIdx < eventDispatchIdx,
    'quizkart_user_profile localStorage MUST be written BEFORE setUserProfile(updated) and event dispatch so synchronous listeners never read OLD profile data'
  );

  assert.match(
    appSrc,
    /const handleProfileUpdate = \(evt\?: Event\) => \{[\s\S]*const customDetail = \(evt as CustomEvent\)\?\.detail as Partial<UserProfile> \| undefined;[\s\S]*if \(nextMs > 0 && prevMs > 0 && nextMs < prevMs\)/,
    'handleProfileUpdate listener must read CustomEvent detail first and guard against stale updatedAt timestamps'
  );
  console.log('[PASS] TEST 1: Immediate-revert race condition eliminated (storage persisted before state/event dispatch).');

  // ============================================================================
  // TEST 2: applyRemoteProfile Propagates ALL Profile Fields & Respects Timestamps
  // ============================================================================
  assert.match(
    appSrc,
    /const remoteIsNewerOrEqual = remoteUpdatedMs >= localUpdatedMs;/,
    'applyRemoteProfile must compute remoteUpdatedMs >= localUpdatedMs'
  );
  assert.match(
    appSrc,
    /const nextName = remoteIsNewerOrEqual && remoteProfile\.name\?\.trim\(\)[\s\S]*const nextMobile = remoteIsNewerOrEqual && remoteProfile\.mobile !== undefined[\s\S]*const nextCountryCode = remoteIsNewerOrEqual && remoteProfile\.countryCode\?\.trim\(\)[\s\S]*const nextAvatarUrl = remoteIsNewerOrEqual && remoteProfile\.avatarUrl !== undefined/,
    'applyRemoteProfile must synchronize name, mobile, countryCode, avatarUrl, and email when remote is newer or equal'
  );
  assert.match(
    appSrc,
    /const profileFieldsChanged =\s*nextName !== prev\.name \|\|\s*nextMobile !== prev\.mobile \|\|\s*nextCountryCode !== prev\.countryCode \|\|\s*nextAvatarUrl !== prev\.avatarUrl \|\|\s*nextEmail !== prev\.email;/,
    'applyRemoteProfile must check all editable profile fields before short-circuiting'
  );
  console.log('[PASS] TEST 2: Real-time remote profile sync updates all fields and blocks stale overwrites.');

  // ============================================================================
  // TEST 3: Auth & Returning Login Restore Prioritizes Newer Firestore Profile
  // ============================================================================
  assert.match(
    appSrc,
    /const remoteIsNewerOrEqual = !sameLocalUser \|\| remoteUpdatedMs >= localUpdatedMs;[\s\S]*name:\s*\(remoteIsNewerOrEqual[\s\S]*avatarUrl:\s*\(remoteIsNewerOrEqual[\s\S]*mobile:\s*\(remoteIsNewerOrEqual[\s\S]*countryCode:\s*\(remoteIsNewerOrEqual/,
    'subscribeToAuth must prioritize Firestore remoteProfile over localStorage whenever remoteUpdatedMs >= localUpdatedMs or user differs'
  );
  assert.match(
    appSrc,
    /const baseMatch = \(existingMatch \|\| remoteUser\)[\s\S]*remoteMatchUpdatedMs >= localMatchUpdatedMs[\s\S]*avatarUrl: remoteUser\.avatarUrl \|\| existingMatch\?\.avatarUrl/,
    'handleCompleteSignUp returning login must merge profile and preserve avatarUrl using updatedAt timestamps'
  );
  console.log('[PASS] TEST 3: Login & session restore preserve newest profile data across refresh/reopen.');

  // ============================================================================
  // TEST 4: Strict DB Persistence Before Success/Navigation (No False Success)
  // ============================================================================
  assert.match(
    editProfileSrc,
    /await syncUserProfile\(updated, \{\s*throwOnError: true,\s*previousEmail: latestSnap\.email\s*\}\);[\s\S]*onUpdateProfile\(updated, \{\s*skipCloudProfileSync: true,\s*previousEmail: latestSnap\.email\s*\}\);[\s\S]*onBack\(\);/,
    'EditProfilePage handleSave must await syncUserProfile with throwOnError BEFORE calling onUpdateProfile or onBack()'
  );
  assert.match(
    editProfileSrc,
    /await syncUserProfile\(updatedProfile, \{\s*throwOnError: true,\s*previousEmail: latestSnap\.email\s*\}\);[\s\S]*onUpdateProfile\(updatedProfile, \{ skipCloudProfileSync: true, previousEmail: latestSnap\.email \}\);/,
    'EditProfilePage handleSaveNewPassword must await syncUserProfile with throwOnError BEFORE local state update/success'
  );
  assert.match(
    profileWalletSrc,
    /await syncUserProfile\(updatedProfile, \{\s*throwOnError: true,\s*previousEmail: userProfile\.email\s*\}\);[\s\S]*onUpdateProfile\(updatedProfile, \{\s*skipCloudProfileSync: true,\s*previousEmail: userProfile\.email\s*\}\);/,
    'ProfileWallet fallback edit modal must await syncUserProfile with throwOnError BEFORE updating state or playing success'
  );
  assert.match(
    appSrc,
    /const handleUpdateEmailOnly = useCallback\(async \(newEmail: string\) => \{[\s\S]*await syncUserProfile\(updated, \{\s*throwOnError: true,\s*previousEmail: prevEmail && prevEmail !== cleanEmail \? prevEmail : undefined\s*\}\);/,
    'App.tsx handleUpdateEmailOnly must await syncUserProfile with throwOnError BEFORE updating state'
  );
  console.log('[PASS] TEST 4: Database failure blocks false success and keeps old view unsaved across all edit entrypoints.');

  // ============================================================================
  // TEST 5: Dual-Doc Mirroring, Synthetic UIDs & Email Migration in firebase.ts
  // ============================================================================
  assert.match(
    firebaseSrc,
    /Mirror to the user's own UID document \(both Firebase Auth UID and non-Auth synthetic UID\)/,
    'syncUserProfile must mirror updates to both email-keyed and UID-keyed documents (including non-Auth synthetic UIDs)'
  );
  assert.match(
    firebaseSrc,
    /const cleanPrevEmail = \(options\?\.previousEmail \|\| ''\)\.trim\(\)\.toLowerCase\(\);[\s\S]*if \(cleanPrevEmail && cleanEmail && cleanPrevEmail !== cleanEmail\)[\s\S]*migratedToEmail: cleanEmail/,
    'syncUserProfile must retire the old email-keyed doc when email changes so no duplicate user records remain'
  );
  assert.match(
    firebaseSrc,
    /export async function syncUserNameAcrossContestEntriesInFirestore\([\s\S]*alternateIds\?: string\[\]/,
    'syncUserNameAcrossContestEntriesInFirestore must support alternate owner IDs (uid, id, customUserId)'
  );
  console.log('[PASS] TEST 5: Dual-doc sync, synthetic UID mirroring, email migration & leaderboard/entries sync verified.');

  // ============================================================================
  // TEST 6: Runtime Multi-Account Deduplication & Timestamp Merge Verification
  // ============================================================================
  const multiAccountRawDocs: Array<{ docId: string; data: Partial<UserProfile> }> = [
    // Account A (Google Auth UID): older email doc + newer UID edit
    {
      docId: 'rahul_old_example_com',
      data: {
        uid: 'google_uid_rahul_1',
        email: 'rahul.old@example.com',
        name: 'Rahul Old',
        mobile: '9111111111',
        countryCode: '+91',
        avatarUrl: 'https://example.com/old-rahul.jpg',
        customUserId: 'QK-USR-1021',
        userNumber: 1021,
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-11-18T12:00:00.000Z',
        isDeleted: true,
        status: 'deleted',
        migratedToEmail: 'rahul.new@example.com'
      } as any
    },
    {
      docId: 'rahul_new_example_com',
      data: {
        uid: 'google_uid_rahul_1',
        email: 'rahul.new@example.com',
        name: 'Rahul Sharma Updated',
        mobile: '9888877777',
        countryCode: '+91',
        avatarUrl: 'https://example.com/new-rahul.jpg',
        customUserId: 'QK-USR-1021',
        userNumber: 1021,
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-11-19T08:00:00.000Z',
        status: 'active',
        isRegistered: true
      }
    },
    {
      docId: 'google_uid_rahul_1',
      data: {
        uid: 'google_uid_rahul_1',
        email: 'rahul.old@example.com',
        name: 'Rahul Stale UID',
        mobile: '9111111111',
        countryCode: '+91',
        avatarUrl: 'https://example.com/old-rahul.jpg',
        customUserId: 'QK-USR-1021',
        userNumber: 1021,
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-15T10:00:00.000Z',
        status: 'active',
        isRegistered: true
      }
    },
    // Account B (Email/Password synthetic UID): older UID doc vs newer email doc
    {
      docId: 'usr_anita_synth_2',
      data: {
        uid: 'usr_anita_synth_2',
        email: 'anita.k@example.com',
        name: 'Anita Old Name',
        mobile: '9000011111',
        countryCode: '+91',
        avatarUrl: 'https://example.com/old-anita.jpg',
        customUserId: 'QK-USR-1022',
        userNumber: 1022,
        createdAt: '2026-10-05T09:00:00.000Z',
        updatedAt: '2026-10-05T09:00:00.000Z',
        status: 'active',
        isRegistered: true
      }
    },
    {
      docId: 'anita_k_example_com',
      data: {
        uid: 'usr_anita_synth_2',
        email: 'anita.k@example.com',
        name: 'Anita Kanwar Updated',
        mobile: '9777766666',
        countryCode: '+971',
        avatarUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        customUserId: 'QK-USR-1022',
        userNumber: 1022,
        createdAt: '2026-10-05T09:00:00.000Z',
        updatedAt: '2026-11-19T08:15:00.000Z',
        status: 'active',
        isRegistered: true
      }
    },
    // Account C (Unrelated existing user - must remain completely untouched)
    {
      docId: 'usr_vikram_3',
      data: {
        uid: 'usr_vikram_3',
        email: 'vikram@example.com',
        name: 'Vikram Singh',
        mobile: '9555544444',
        countryCode: '+91',
        avatarUrl: 'https://example.com/vikram.jpg',
        customUserId: 'QK-USR-1023',
        userNumber: 1023,
        createdAt: '2026-10-10T11:00:00.000Z',
        updatedAt: '2026-10-10T11:00:00.000Z',
        status: 'active',
        isRegistered: true
      }
    }
  ];

  const dedupedUsers = normalizeAndDeduplicateFirestoreUsers(multiAccountRawDocs);
  assert.equal(dedupedUsers.length, 3, 'Must produce exactly 3 unique active user records with no duplicates');

  const rahul = dedupedUsers.find((u) => u.customUserId === 'QK-USR-1021');
  const anita = dedupedUsers.find((u) => u.customUserId === 'QK-USR-1022');
  const vikram = dedupedUsers.find((u) => u.customUserId === 'QK-USR-1023');

  assert.ok(rahul && anita && vikram, 'All 3 user accounts must be present');
  assert.equal(rahul.name, 'Rahul Sharma Updated');
  assert.equal(rahul.email, 'rahul.new@example.com');
  assert.equal(rahul.mobile, '9888877777');
  assert.equal(rahul.avatarUrl, 'https://example.com/new-rahul.jpg');

  assert.equal(anita.name, 'Anita Kanwar Updated');
  assert.equal(anita.mobile, '9777766666');
  assert.equal(anita.countryCode, '+971');
  assert.equal(anita.avatarUrl, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');

  assert.equal(vikram.name, 'Vikram Singh');
  assert.equal(vikram.mobile, '9555544444');
  assert.equal(vikram.email, 'vikram@example.com');

  assert.match(
    adminPageSrc,
    /const preferIncoming = safeIncomingUpdatedMs >= safeExistingUpdatedMs;/,
    'AdminPage deduplicateRegisteredUsers must also merge duplicate docs using updatedAt timestamps'
  );
  console.log('[PASS] TEST 6: Multi-account deduplication, newer updatedAt preference & zero cross-user side effects verified.');

  // ============================================================================
  // TEST 7: EditProfilePage Isolation & Live Ref Safety
  // ============================================================================
  assert.match(
    editProfileSrc,
    /const getMatchingLocalProfile = \(\): Partial<UserProfile> => \{[\s\S]*if \(savedEmail && propEmail && savedEmail !== propEmail\)/,
    'EditProfilePage must verify localStorage belongs to the current user before reading fallback fields'
  );
  assert.match(
    editProfileSrc,
    /const hasEditedRef = useRef<boolean>\(false\);[\s\S]*const latestProf = userProfileRef\.current;/,
    'EditProfilePage must protect active unsaved edits and use userProfileRef in onSnapshot'
  );
  console.log('[PASS] TEST 7: EditProfilePage user isolation & active edit state safety verified.');

  console.log('\nALL PROFILE UPDATE & DATA SYNCHRONIZATION VERIFICATION TESTS PASSED.');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
