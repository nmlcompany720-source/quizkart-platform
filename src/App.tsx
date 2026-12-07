import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { WalletEntryConfirmModal } from './components/WalletEntryConfirmModal';
import { QuizArena } from './components/QuizArena';
import { QuizResult, PAYOUT_STATUS_OPTIONS } from './components/QuizResult';
import { LiveLeaderboard } from './components/LiveLeaderboard';
import { TransparencySection } from './components/TransparencySection';
import { ProfileWallet } from './components/ProfileWallet';
import { DepositPage } from './components/DepositPage';
import { TransactionHistoryPage } from './components/TransactionHistoryPage';
import { EditProfilePage } from './components/EditProfilePage';
import { WithdrawalPage } from './components/WithdrawalPage';
import { AdminAuthModal } from './components/AdminAuthModal';
import { AdminPage } from './components/AdminPage';
import { AuthModal } from './components/AuthModal';
import { LegalPolicyPage } from './components/LegalPolicyPage';
import { SupportPage } from './components/SupportPage';
import { SupportTicketsPage } from './components/SupportTicketsPage';
import { ReferralHistoryPage } from './components/ReferralHistoryPage';
import { ProgramDetailsPage } from './components/ProgramDetailsPage';

import { 
  TODAY_PRIZE, 
  INITIAL_LEADERBOARD, 
  DEFAULT_USER_PROFILE, 
  DEFAULT_REGISTERED_USERS,
  isDemoSeedUser,
  INITIAL_POOL_ECONOMICS,
  DEFAULT_BANNER_SLIDES,
  ensureTenSlides,
  DEFAULT_ANNOUNCEMENT_SETTINGS,
  DEFAULT_DEPOSIT_REQUESTS,
  DEFAULT_WITHDRAWAL_REQUESTS
} from './data/quizData';
import { 
  UserProfile, 
  LeaderboardEntry, 
  QuizAttemptResult, 
  PoolEconomics,
  DailyPrizeItem,
  Question,
  ActiveContest,
  BannerSlide,
  AnnouncementSettings,
  DepositRequest,
  WithdrawalRequest
} from './types';
import { AnnouncementBar } from './components/AnnouncementBar';
import { BannerSlider } from './components/BannerSlider';
import { soundFx } from './utils/audio';
import { 
  auth,
  adminAuth,
  AUTHORIZED_ADMIN_EMAIL,
  isFirebaseVerifiedAdmin,
  subscribeToAuth, 
  signInWithGoogle, 
  logOutUser, 
  syncUserProfile, 
  fetchUserProfile, 
  fetchUserProfileWithStatus,
  subscribeToUserProfileFromFirestore,
  fetchQuestionsFromFirestore, 
  fetchLeaderboardFromFirestore, 
  recordQuizAttemptInFirestore,
  fetchContestsFromFirestore,
  fetchContestsFromFirestoreAuthoritative,
  subscribeToContestsFromFirestore,
  removeContestFromFirestore,
  saveContestToFirestore,
  fetchDepositsWithStatusFromFirestore,
  saveDepositToFirestore,
  submitDepositTransaction,
  subscribeToDepositsFromFirestore,
  reconcileUncreditedApprovedDeposit,
  fetchWithdrawalsWithStatusFromFirestore,
  saveWithdrawalToFirestore,
  submitWithdrawalTransaction,
  subscribeToWithdrawalsFromFirestore,
  fetchDepositQrFromFirestore,
  subscribeToUserQuizAttempts,
  subscribeToQuizTimer,
  saveQuizTimerToFirestore,
  fetchBannerSlidesFromFirestore,
  saveBannerSlidesToFirestore,
  isFirestoreQuotaExceeded,
  isWithinRetentionWindow,
  saveQuestionToFirestore,
  removeQuestionFromFirestore,
  updateUserPresenceInFirestore,
  assignSequentialUserIdViaTransaction,
  extractNumericUserNumber,
  deleteUserProfileFromFirestore,
  saveContestEntryToFirestore,
  fetchContestEntriesFromFirestore,
  fetchContestEntriesWithStatusFromFirestore,
  subscribeToContestEntriesFromFirestore,
  fetchAllContestEntriesFromFirestore,
  saveFinancialLedgerToFirestore,
  creditWalletForSettlement,
  creditWalletForSettlementWithStatus,
  updateQuizAttemptPrizeInFirestore,
  syncUserNameAcrossContestEntriesInFirestore,
  fetchUserQuizAttemptsFromFirestore,
  saveLeaderboardEntryToFirestore,
  allocateGlobalSequentialSecurityIncidentId,
  ensureUserReferralCodeViaBackend,
  bindReferralRelationViaBackend,
  closeReferralClaimWindowViaBackend
} from './firebase';

import { 
  contestBackend, 
  mapEntriesToLeaderboard, 
  calculateContestPool, 
  calculateTrustedScore,
  type ContestEntry 
} from './backend/contestEngine';
import { 
  getNextDepositId, 
  formatDepositId, 
  formatWithdrawalId, 
  formatDepositTimestamp, 
  getCurrentFormattedTimestamp,
  getDeletedDepositIds,
  getDeletedWithdrawalIds,
  parseTransactionTimeMs
} from './utils/depositUtils';
import { parseTargetTimestamp, getCountdown } from './utils/timerUtils';
import { calculateDynamicPool } from './utils/poolUtils';
import { isDemoContestEntry, isDemoLeaderboardEntry } from './utils/demoContestSimulator';
import { sanitizeContestSynchronous } from './utils/imageCompressor';
import { getActiveDepositQr, setActiveDepositQr } from './utils/qrConfig';
import {
  compactBannerSlidesForLocalCache,
  compactContestsForLocalCache,
  compactDepositsForLocalCache,
  compactRegisteredUsersForLocalCache,
  safeSetLocalStorageJson
} from './utils/storageHygiene';
import { 
  questionPoolManager, 
  getAssignedQuestionsForUser, 
  createRetakeBlockForUser, 
  autoAssignNextBlockToUser,
  assignNextSequentialBlockOnDemand,
  canonicalizeUserId,
  isOldMockQuestion,
  getUserInitialAssignedQuestions,
  getUserInitialBlockNumber,
  sanitizeAndEnsureInitialBlockMapping,
  setBlockAssignedUserId,
  getQuestionCorrectIndex
} from './utils/questionPoolManager';
import { User } from 'firebase/auth';
import { Bell, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export default function App() {
  const checkIsUserAuthenticated = (): boolean => {
    try {
      const isAuthFlag = localStorage.getItem('quizkart_is_authenticated') === 'true';
      const manuallySaved = localStorage.getItem('quizkart_profile_manually_saved') === 'true';
      if (!isAuthFlag && !manuallySaved) return false;
      const raw = localStorage.getItem('quizkart_user_profile');
      if (!raw) return false;
      const parsed: UserProfile = JSON.parse(raw);
      if (!parsed || !parsed.email || !parsed.isRegistered || parsed.isDeleted || isDemoSeedUser(parsed)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const [isUserAuthenticated, setIsUserAuthenticated] = useState<boolean>(() => checkIsUserAuthenticated());

  const [currentTab, setCurrentTab] = useState<'home' | 'quiz_arena' | 'leaderboard' | 'transparency' | 'profile' | 'deposit' | 'history' | 'edit_profile' | 'withdrawal' | 'terms_conditions' | 'privacy_policy' | 'support' | 'support_tickets' | 'referral_history' | 'referral_details'>(() => {
    try {
      const saved = localStorage.getItem('quizkart_current_tab');
      if (saved && ['home', 'leaderboard', 'transparency', 'profile', 'deposit', 'history', 'edit_profile', 'withdrawal', 'terms_conditions', 'privacy_policy', 'support', 'support_tickets', 'referral_history', 'referral_details'].includes(saved)) {
        return saved as any;
      }
    } catch {}
    return 'home';
  });

  const [historyInitialTab, setHistoryInitialTab] = useState<'deposits' | 'withdrawals'>('deposits');

  useEffect(() => {
    try {
      localStorage.setItem('quizkart_current_tab', currentTab);
    } catch {}
  }, [currentTab]);
  const [isWalletConfirmModalOpen, setIsWalletConfirmModalOpen] = useState<boolean>(false);
  const [isPracticeMode, setIsPracticeMode] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [isAdminAuthModalOpen, setIsAdminAuthModalOpen] = useState<boolean>(false);
  const [isAdminPageActive, setIsAdminPageActive] = useState<boolean>(() => {
    try {
      return (
        sessionStorage.getItem('quizkart_admin_authenticated') === 'true' ||
        localStorage.getItem('quizkart_admin_authenticated') === 'true'
      );
    } catch {
      return false;
    }
  });
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(() => !checkIsUserAuthenticated());
  const [authModalStep, setAuthModalStep] = useState<1 | 2 | 3>(1);
  const [isEmailChangeMode, setIsEmailChangeMode] = useState<boolean>(false);

  // PWA Deferred App Install Prompt state
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isAppInstalled, setIsAppInstalled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any)?.standalone === true;
    }
    return false;
  });
  const [appLanguage, setAppLanguage] = useState<'English' | 'Hindi'>(() => {
    try {
      const saved = localStorage.getItem('quizkart_selected_language') || sessionStorage.getItem('quizkart_selected_language');
      if (saved === 'Hindi' || saved === 'English') return saved;
    } catch {}
    return 'English';
  });

  useEffect(() => {
    const syncLanguage = () => {
      try {
        const saved = localStorage.getItem('quizkart_selected_language') || sessionStorage.getItem('quizkart_selected_language');
        if (saved === 'Hindi' || saved === 'English') {
          setAppLanguage(saved);
        }
      } catch {}
    };
    window.addEventListener('storage', syncLanguage);
    window.addEventListener('focus', syncLanguage);
    return () => {
      window.removeEventListener('storage', syncLanguage);
      window.removeEventListener('focus', syncLanguage);
    };
  }, []);

  const [isInstallBannerDismissed, setIsInstallBannerDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('pwaDismissedSession') === 'true';
    } catch {
      return false;
    }
  });

  // Capture and defer beforeinstallprompt event, preventing the default browser prompt
  useEffect(() => {
    const checkStandalone = () => {
      if (typeof window !== 'undefined') {
        const isStandalone =
          window.matchMedia('(display-mode: standalone)').matches ||
          (window.navigator as any)?.standalone === true;
        if (isStandalone) {
          setIsAppInstalled(true);
        }
      }
    };
    checkStandalone();

    const handleBeforeInstallPrompt = (e: Event) => {
      // Prevent browser's default prompt banner from showing automatically at inconvenient times
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsAppInstalled(true);
      setDeferredPrompt(null);
      setIsInstallBannerDismissed(true);
      try {
        sessionStorage.setItem('pwaDismissedSession', 'true');
      } catch {}
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  // Capture ?ref=CODE invite parameter safely for server-side validation on new user signup
  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const rawRef = (params.get('ref') || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (rawRef && rawRef.length >= 4 && rawRef.length <= 32) {
        localStorage.setItem('quizkart_pending_referral_code', rawRef);
      }
    } catch {}
  }, []);

  // Enforce redirect to Registration/Login page for non-logged-in users attempting to access internal app pages
  useEffect(() => {
    if (!isUserAuthenticated && !isAdminPageActive && !isAdminAuthModalOpen && currentTab !== 'terms_conditions' && currentTab !== 'privacy_policy') {
      if (!isAuthModalOpen) {
        setAuthModalStep(1);
        setIsAuthModalOpen(true);
      }
    }
  }, [isUserAuthenticated, isAdminPageActive, isAdminAuthModalOpen, currentTab, isAuthModalOpen]);

  const handleOpenAuthModal = useCallback((step: 1 | 2 | 3 = 1) => {
    setIsEmailChangeMode(false);
    setAuthModalStep(step);
    setIsAuthModalOpen(true);
  }, []);

  const handleLogoutAndOpenStep1 = useCallback(async () => {
    try {
      localStorage.removeItem('quizkart_is_authenticated');
      localStorage.removeItem('quizkart_profile_manually_saved');
      localStorage.removeItem('quizkart_last_result');
      localStorage.setItem('quizkart_current_tab', 'home');
      await logOutUser();
    } catch {}
    setIsUserAuthenticated(false);
    setIsEmailChangeMode(false);
    setLastQuizResult(null);
    setUserQuizAttempts([]);
    setCurrentTab('home');
    setAuthModalStep(1);
    setIsAuthModalOpen(true);
  }, []);

  const handleShowNotice = useCallback((msg: string) => {
    setToastNotice(msg);
    setTimeout(() => setToastNotice(null), 4500);
  }, []);

  // Persistent contests collection: reliable storage without hardcoded fake demo contest
  const [contests, setContests] = useState<ActiveContest[]>(() => {
    try {
      let deletedList: string[] = [];
      try {
        deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
      } catch {}
      const saved = localStorage.getItem('quizkart_active_contests');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const list = parsed
            .filter((c: any) => c && c.id && c.isDeleted !== true && !deletedList.includes(c.id) && c.id !== 'CNT-CASH-LIVE' && c.id !== 'CNT-FALLBACK-PLACEHOLDER' && c.id !== 'CNT-PROD-101' && c.id !== 'CNT-CASH-202')
            .map(sanitizeContestSynchronous);
          if (list.length > 0) return list;
        }
      }
    } catch {}
    return [];
  });

  const deletingContestIdsRef = useRef<Set<string>>(new Set());
  const recentlySavedContestsRef = useRef<Map<string, number>>(new Map());
  const lastSavedContestSigRef = useRef<Map<string, string>>(new Map());

  const saveContestIfChanged = useCallback((contest?: ActiveContest | null) => {
    if (!contest || !contest.id || isFirestoreQuotaExceeded()) return;
    const sig = `${contest.id}|${contest.status}|${contest.activatedAt || ''}|${contest.endTime || ''}`;
    if (lastSavedContestSigRef.current.get(contest.id) === sig) return;
    lastSavedContestSigRef.current.set(contest.id, sig);
    saveContestToFirestore(contest).catch(() => {
      if (lastSavedContestSigRef.current.get(contest.id) === sig) {
        lastSavedContestSigRef.current.delete(contest.id);
      }
    });
  }, []);

  // Persistent active contest pointer: only real active contests
  const [activeContestId, setActiveContestId] = useState<string | null>(() => {
    try {
      let deletedList: string[] = [];
      try {
        deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
      } catch {}
      const saved = localStorage.getItem('quizkart_active_contest_id');
      if (saved && !deletedList.includes(saved) && saved !== 'CNT-CASH-LIVE' && saved !== 'CNT-FALLBACK-PLACEHOLDER') {
        return saved;
      }
      return null;
    } catch {
      return null;
    }
  });

  // Determine active contest accurately: strictly prioritize LIVE active contests across all devices
  // so a stale completed contest ID cached on one device never overrides a newly activated contest.
  const activeContest: ActiveContest | null = useMemo(() => {
    let deletedList: string[] = [];
    try {
      deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
    } catch {}
    const nonDeleted = contests.filter(c => c && c.id && !deletedList.includes(c.id) && c.id !== 'CNT-CASH-LIVE' && c.id !== 'CNT-FALLBACK-PLACEHOLDER' && c.id !== 'CNT-PROD-101' && c.id !== 'CNT-CASH-202');

    // 1. Always prioritize currently active live contests (if activeContestId itself is active, keep it; otherwise pick latest active)
    const activeContests = nonDeleted.filter(c => c.status === 'active');
    if (activeContests.length > 0) {
      if (activeContestId) {
        const matchedActive = activeContests.find(c => c.id === activeContestId);
        if (matchedActive) return matchedActive;
      }
      const sortedActive = [...activeContests].sort((a, b) => {
        const tA = new Date(a.activatedAt || a.createdAt || 0).getTime();
        const tB = new Date(b.activatedAt || b.createdAt || 0).getTime();
        return tB - tA;
      });
      return sortedActive[0];
    }

    // 2. Next prefer scheduled upcoming contests
    const scheduledContests = nonDeleted.filter(c => c.status === 'scheduled');
    if (scheduledContests.length > 0) {
      if (activeContestId) {
        const matchedSched = scheduledContests.find(c => c.id === activeContestId);
        if (matchedSched) return matchedSched;
      }
      return scheduledContests[0];
    }

    // 3. Fallback: keep matched contest (e.g. completed/expired until Admin deletes it) or newest non-deleted contest
    if (activeContestId && !deletedList.includes(activeContestId)) {
      const matched = nonDeleted.find(c => c.id === activeContestId);
      if (matched) return matched;
    }
    return nonDeleted[0] || null;
  }, [contests, activeContestId]);

  const settlementTxInFlightRef = useRef<number>(0);
  const settlementDisbInFlightKeysRef = useRef<Set<string>>(new Set());

  // Authoritative, Idempotent Winner Settlement for Wallet Credits & Total Won
  const settleAndDisburseContest = useCallback((contestId: string) => {
    if (!contestId) return;
    try {
      const allEntries = contestBackend.getContestEntries(contestId);
      const activeEntries = allEntries.filter(e => e.isActive && e.isValid && e.status === 'active');

      let disbursements: { ownerUid: string; entryId: string; rank: number; prizeRupees: number }[] = [];

      if (!contestBackend.isContestSettled(contestId)) {
        const directSettle = contestBackend.settleContest(contestId);
        disbursements = directSettle.disbursements || [];
      } else {
        disbursements = contestBackend.getContestDisbursements(contestId);
      }

      if (disbursements.length === 0) {
        const payoutLedgers = contestBackend.getFinancialLedgers(contestId).filter(l => l.type === 'PRIZE_PAYOUT');
        disbursements = payoutLedgers.map(p => ({
          ownerUid: p.ownerUid,
          entryId: p.entryId,
          rank: (allEntries.find(e => e.entryId === p.entryId && e.ownerUid === p.ownerUid)?.rank) || 1,
          prizeRupees: p.amountRupees
        }));
      }

      const currentProfile = (() => {
        try {
          const p = localStorage.getItem('quizkart_user_profile');
          return p ? JSON.parse(p) : null;
        } catch {
          return null;
        }
      })();

      const currentEmail = (currentProfile?.email || auth.currentUser?.email || '').trim().toLowerCase();
      const userEmailOwnerUid = currentEmail ? `usr-${currentEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : '';

      const attemptsToCheck = (() => {
        try {
          const s = localStorage.getItem('quizkart_user_quiz_attempts');
          return s ? JSON.parse(s) : [];
        } catch {
          return [];
        }
      })();

      // 1. Process winning disbursements
      if (disbursements && disbursements.length > 0) {
        for (const disb of disbursements) {
          if (!disb || disb.prizeRupees <= 0) continue;
          const matchingEntry = allEntries.find(
            (e) => (disb.entryId && e.entryId === disb.entryId) || e.ownerUid === disb.ownerUid
          );
          const isUser =
            disb.ownerUid === currentProfile?.uid ||
            disb.ownerUid === currentProfile?.id ||
            disb.ownerUid === currentProfile?.customUserId ||
            disb.ownerUid === auth.currentUser?.uid ||
            (userEmailOwnerUid && disb.ownerUid === userEmailOwnerUid) ||
            (currentEmail && disb.ownerUid.replace(/^usr-/, '').toLowerCase() === currentEmail.replace(/[^a-zA-Z0-9_-]/g, '_')) ||
            (currentEmail && matchingEntry?.userEmail && matchingEntry.userEmail.trim().toLowerCase() === currentEmail) ||
            attemptsToCheck.some((att: any) => att && (
              (att.entryId && att.entryId === disb.entryId) ||
              (att.ownerUid && att.ownerUid === disb.ownerUid) ||
              (att.userId && att.userId === disb.ownerUid) ||
              (userEmailOwnerUid && att.ownerUid === userEmailOwnerUid)
            ));

          if (isUser) {
            // Strict Idempotency Guard: prevent duplicate local or Firestore wallet crediting
            const creditLedgerKey = `quizkart_settlement_wallet_credited_${contestId}_${disb.entryId || disb.ownerUid}`;
            if (settlementDisbInFlightKeysRef.current.has(creditLedgerKey)) {
              continue;
            }
            const alreadyCreditedLocally = localStorage.getItem(creditLedgerKey) === 'true';

            settlementDisbInFlightKeysRef.current.add(creditLedgerKey);
            settlementTxInFlightRef.current += 1;

            if (!alreadyCreditedLocally) {
              setUserProfile(prev => {
                const currentWon = Number(prev.totalWonAmount) || 0;
                const currentBal = Number(prev.walletBalance) || 0;
                const nowIso = new Date().toISOString();

                try {
                  localStorage.setItem(creditLedgerKey, 'true');
                } catch {}

                const newBal = currentBal + disb.prizeRupees;
                const newWon = currentWon + disb.prizeRupees;
                const updated = {
                  ...prev,
                  walletBalance: newBal,
                  totalWonAmount: newWon,
                  updatedAt: nowIso
                };
                // Suppress redundant auto-sync write while authoritative creditWalletForSettlementWithStatus runs
                lastCloudSyncedUpdatedAtRef.current = nowIso;
                lastSyncedProfileDigestRef.current = buildProfileSyncDigest(updated);
                try {
                  localStorage.setItem('quizkart_user_profile', JSON.stringify(updated));
                } catch {}

                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new Event('quizkart_profile_updated'));
                  window.dispatchEvent(new CustomEvent('quizkart_wallet_updated', {
                    detail: { contestId, addedAmount: disb.prizeRupees }
                  }));
                }
                return updated;
              });
            }

            // Atomic idempotent wallet credit in Firestore (no competing syncUserProfile)
            creditWalletForSettlementWithStatus(disb.ownerUid, disb.prizeRupees, contestId, currentProfile?.id, currentEmail)
              .then((res) => {
                try {
                  localStorage.setItem(creditLedgerKey, 'true');
                } catch {}
                if ((res.credited || res.alreadyCredited) && res.walletBalance !== undefined) {
                  const syncIso = new Date().toISOString();
                  setUserProfile((prev) => {
                    const nextWon = res.totalWonAmount !== undefined
                      ? Math.max(Number(prev.totalWonAmount) || 0, Number(res.totalWonAmount))
                      : Number(prev.totalWonAmount) || 0;
                    const nextBal = Math.max(0, Number(res.walletBalance));
                    if (Number(prev.walletBalance) === nextBal && Number(prev.totalWonAmount) === nextWon) {
                      return prev;
                    }
                    const reconciled = {
                      ...prev,
                      walletBalance: nextBal,
                      totalWonAmount: nextWon,
                      updatedAt: syncIso
                    };
                    lastCloudSyncedUpdatedAtRef.current = syncIso;
                    lastSyncedProfileDigestRef.current = buildProfileSyncDigest(reconciled);
                    try {
                      localStorage.setItem('quizkart_user_profile', JSON.stringify(reconciled));
                    } catch {}
                    return reconciled;
                  });
                }
              })
              .catch(() => {})
              .finally(() => {
                settlementTxInFlightRef.current = Math.max(0, settlementTxInFlightRef.current - 1);
                settlementDisbInFlightKeysRef.current.delete(creditLedgerKey);
              });

            // Sync attempt prize to Firestore for winner using contestId, ownerUid and entryId
            updateQuizAttemptPrizeInFirestore(contestId, disb.ownerUid, disb.prizeRupees, disb.rank, disb.entryId, currentProfile?.id, currentEmail).catch(() => {});
          } else if (!disb.ownerUid.startsWith('demo-') && !disb.ownerUid.startsWith('seed-')) {
            // Credit winner in Firestore even when Admin settles or deletes contest from another session
            creditWalletForSettlement(disb.ownerUid, disb.prizeRupees, contestId, disb.entryId, matchingEntry?.userEmail).catch(() => {});
            updateQuizAttemptPrizeInFirestore(contestId, disb.ownerUid, disb.prizeRupees, disb.rank, disb.entryId, undefined, matchingEntry?.userEmail).catch(() => {});
          }
        }
      }

      // 2. Process non-winning active entries (set to ₹0)
      for (const entry of activeEntries) {
        const isWinner = disbursements.some(d => (entry.entryId && d.entryId === entry.entryId) || d.ownerUid === entry.ownerUid);
        if (!isWinner && !entry.ownerUid.startsWith('demo-') && !entry.ownerUid.startsWith('seed-')) {
          updateQuizAttemptPrizeInFirestore(contestId, entry.ownerUid, 0, entry.rank, entry.entryId, currentProfile?.id, entry.userEmail).catch(() => {});
        }
      }

      // 3. Update all contest attempts in state and localStorage
      setUserQuizAttempts(prev => {
        const updated = prev.map(att => {
          const attContest = att.contestId || att.competitionId;
          const matchesContest = attContest ? attContest === contestId : att.attemptId.includes(contestId);
          if (matchesContest) {
            const matchingDisb = disbursements.find(d => 
              d.ownerUid === att.ownerUid || 
              d.ownerUid === att.userId ||
              (userEmailOwnerUid && d.ownerUid === userEmailOwnerUid) ||
              (!d.ownerUid && att.entryId && d.entryId === att.entryId)
            );
            const prize = matchingDisb ? matchingDisb.prizeRupees : 0;
            const rank = matchingDisb ? matchingDisb.rank : (att.rank || 1);
            const settledAtt: QuizAttemptResult = {
              ...att,
              rank,
              rewardAmount: prize,
              finalPrizeRupees: prize,
              rewardWon: prize > 0 ? `₹${prize} Won` : 'Better Luck Next Time',
              settlementStatus: 'settled' as const
            };
            recordQuizAttemptInFirestore(settledAtt).catch(() => {});
            return settledAtt;
          }
          return att;
        });

        try {
          localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(updated));
          if (currentProfile?.email) {
            localStorage.setItem(`quizkart_user_quiz_attempts_${currentProfile.email.toLowerCase()}`, JSON.stringify(updated));
          }
        } catch {}

        return updated;
      });

      // Update lastQuizResult if it matches settled contest
      setLastQuizResult(prev => {
        const prevContest = prev?.contestId || prev?.competitionId;
        if (prev && (prevContest ? prevContest === contestId : prev.attemptId.includes(contestId))) {
          const matchingDisb = disbursements.find(d => 
            (prev.entryId && d.entryId === prev.entryId) ||
            d.ownerUid === prev.ownerUid || 
            d.ownerUid === prev.userId ||
            (userEmailOwnerUid && d.ownerUid === userEmailOwnerUid)
          );
          const prize = matchingDisb ? matchingDisb.prizeRupees : 0;
          const rank = matchingDisb ? matchingDisb.rank : (prev.rank || 1);
          const updatedResult: QuizAttemptResult = {
            ...prev,
            rank,
            rewardAmount: prize,
            finalPrizeRupees: prize,
            rewardWon: prize > 0 ? `₹${prize} Won` : 'Better Luck Next Time',
            settlementStatus: 'settled' as const
          };
          try {
            localStorage.setItem('quizkart_last_result', JSON.stringify(updatedResult));
          } catch {}
          return updatedResult;
        }
        return prev;
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('quizkart_attempts_updated'));
      }

      // 4. Save audit payout ledgers and authoritative settled contest entries to Firestore
      const allLedgers = contestBackend.getFinancialLedgers(contestId);
      const payoutLedgers = allLedgers.filter(l => l.type === 'PRIZE_PAYOUT');
      for (const pl of payoutLedgers) {
        saveFinancialLedgerToFirestore(pl).catch(() => {});
      }

      const settledCloudEntries = contestBackend.getContestEntries(contestId).filter(
        e => e.settlementStatus === 'settled' && !e.ownerUid.startsWith('demo-') && !e.ownerUid.startsWith('seed-')
      );
      for (const settledEntry of settledCloudEntries) {
        saveContestEntryToFirestore(settledEntry).catch(() => {});
      }
      const updatedLeaderboardEntries = mapEntriesToLeaderboard(settledCloudEntries);
      updatedLeaderboardEntries.forEach(lb => {
        saveLeaderboardEntryToFirestore(lb).catch(() => {});
      });
    } catch (err) {
      console.warn('Contest settlement execution notice:', err);
    }
  }, []);

  // Immediate permanent deletion handler to synchronize front-end and Firestore
  const handleDeleteContest = useCallback(async (contestId: string): Promise<boolean> => {
    // 1. FIRST finalize contest using current valid ranking and settle winner's prize (Req 4)
    settleAndDisburseContest(contestId);

    deletingContestIdsRef.current.add(contestId);
    recentlySavedContestsRef.current.delete(contestId);

    try {
      const deletedList: string[] = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
      if (!deletedList.includes(contestId)) {
        deletedList.push(contestId);
        localStorage.setItem('quizkart_deleted_contests', JSON.stringify(deletedList));
      }
    } catch {}

    setContests(prev => {
      const filtered = prev.filter(c => c && c.id !== contestId);
      let nextActiveId: string | null = null;
      let updatedList = filtered;

      // If active contest was deleted, automatically transition next queued upcoming contest into LIVE NOW
      if (activeContestId === contestId || !filtered.some(c => c.status === 'active')) {
        const queuedUpcoming = filtered
          .filter(c => c.status === 'scheduled')
          .sort((a, b) => parseTargetTimestamp(a.scheduledTime) - parseTargetTimestamp(b.scheduledTime));
        const nextToPromote = queuedUpcoming[0] || null;

        if (nextToPromote) {
          nextActiveId = nextToPromote.id;
          updatedList = filtered.map(c => {
            if (c.id === nextToPromote.id) {
              return { ...c, status: 'active' as const, activatedAt: new Date().toISOString() };
            }
            return c;
          });
          saveContestIfChanged({ ...nextToPromote, status: 'active' });
        }
      }

      try {
        localStorage.setItem('quizkart_active_contests', JSON.stringify(updatedList));
        if (nextActiveId) {
          localStorage.setItem('quizkart_active_contest_id', nextActiveId);
          localStorage.setItem('quizkart_current_active_contest', JSON.stringify(updatedList.find(c => c.id === nextActiveId)));
        } else if (activeContestId === contestId || updatedList.length === 0) {
          localStorage.removeItem('quizkart_current_active_contest');
          localStorage.setItem('quizkart_active_contest_id', '');
          if (updatedList.length === 0) {
            localStorage.removeItem('quizkart_today_prize');
          }
        }
      } catch {}

      if (nextActiveId) {
        setActiveContestId(nextActiveId);
        const nextEntries = contestBackend.getActiveEntries(nextActiveId);
        const currUid = auth.currentUser?.uid || (() => { try { const p = localStorage.getItem('quizkart_user_profile'); return p ? (JSON.parse(p)?.uid || JSON.parse(p)?.id) : undefined; } catch { return undefined; } })();
        const mapped = nextEntries.length > 0 
          ? contestBackend.getLeaderboard(nextActiveId, currUid)
          : [];
        setLeaderboard(mapped);
        setRealActiveParticipants(mapped.length);
        try {
          localStorage.setItem('quizkart_leaderboard', JSON.stringify(mapped));
          localStorage.setItem('quizkart_real_active_participants', String(mapped.length));
        } catch {}
      } else if (activeContestId === contestId || updatedList.length === 0) {
        setActiveContestId(null);
        setLeaderboard([]);
        setRealActiveParticipants(0);
        if (updatedList.length === 0) {
          setTodayPrize(TODAY_PRIZE);
          setPoolData(INITIAL_POOL_ECONOMICS);
        }
        try {
          localStorage.setItem('quizkart_leaderboard', JSON.stringify([]));
          localStorage.setItem('quizkart_real_active_participants', '0');
        } catch {}
      }

      return updatedList;
    });

    const deletedOk = await removeContestFromFirestore(contestId).catch(err => {
      console.warn('Firestore remove error:', err);
      return false;
    });

    if (deletedOk) {
      deletingContestIdsRef.current.delete(contestId);
    }
    return deletedOk;
  }, [activeContestId, settleAndDisburseContest]);

  // Track strictly real-time participant active joins for Admin visibility
  const [realActiveParticipants, setRealActiveParticipants] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('quizkart_real_active_participants');
      if (saved !== null) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 0) return parsed;
      }
    } catch {}
    return 0; // Genuine user entries only
  });

  const setActiveContest = (contest: ActiveContest | null) => {
    if (contest) {
      const nowIso = new Date().toISOString();
      try {
        localStorage.setItem(`quizkart_contest_activated_${contest.id}`, String(Date.now()));
      } catch {}
      setActiveContestId(contest.id);
      try {
        localStorage.setItem('quizkart_active_contest_id', contest.id);
      } catch {}
      setContests(prev => {
        const updated = prev.map(c => {
          if (c.id === contest.id) {
            return { ...c, status: 'active' as const, activatedAt: c.activatedAt || nowIso };
          }
          if (c.status === 'active') {
            return { ...c, status: 'completed' as const };
          }
          return c;
        }).map(sanitizeContestSynchronous);
        safeSetLocalStorageJson('quizkart_active_contests', compactContestsForLocalCache(updated));
        return updated;
      });
    } else {
      setActiveContestId(null);
      try {
        localStorage.removeItem('quizkart_active_contest_id');
      } catch {}
    }
  };

  // Sync contests to localStorage safely (compacting oversized Base64 images already in Firestore)
  useEffect(() => {
    const safe = contests.map(sanitizeContestSynchronous);
    safeSetLocalStorageJson('quizkart_active_contests', compactContestsForLocalCache(safe));
  }, [contests]);

  // Authoritative real-time Firestore sync for contests (never resurrects deleted contests from localStorage)
  useEffect(() => {
    const isSyntheticId = (id: string) =>
      id === 'CNT-CASH-LIVE' ||
      id === 'CNT-FALLBACK-PLACEHOLDER' ||
      id === 'CNT-PROD-101' ||
      id === 'CNT-CASH-202';

    const applyAuthoritativeCloudContests = (cloudContests: ActiveContest[]) => {
      let deletedList: string[] = [];
      try {
        deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
      } catch {}
      const now = Date.now();

      const validCloud = (cloudContests || []).filter(
        (c: any) =>
          c &&
          c.id &&
          c.isDeleted !== true &&
          !isSyntheticId(c.id) &&
          !deletedList.includes(c.id) &&
          !deletingContestIdsRef.current.has(c.id)
      );

      setContests(prev => {
        const prevMap = new Map<string, ActiveContest>();
        prev.forEach(p => prevMap.set(p.id, p));

        const map = new Map<string, ActiveContest>();
        validCloud.forEach(c => {
          const localExisting = prevMap.get(c.id);
          const preservedCashImage = localExisting?.cashConfig?.cashImageUrl?.startsWith('data:image/')
            ? localExisting.cashConfig.cashImageUrl
            : c.cashConfig?.cashImageUrl;
          const preservedProdImage = localExisting?.productConfig?.productImageUrl?.startsWith('data:image/')
            ? localExisting.productConfig.productImageUrl
            : c.productConfig?.productImageUrl;

          const mergedContest: ActiveContest = {
            ...c,
            cashConfig: c.cashConfig ? { ...c.cashConfig, cashImageUrl: preservedCashImage } : c.cashConfig,
            productConfig: c.productConfig ? { ...c.productConfig, productImageUrl: preservedProdImage } : c.productConfig,
          };
          map.set(c.id, mergedContest);
        });

        // Keep ONLY brand-new locally created contests whose Firestore write settled within the last 12 seconds
        prev.forEach(c => {
          if (!c || !c.id || map.has(c.id)) return;
          if (c.isDeleted === true || isSyntheticId(c.id) || deletedList.includes(c.id) || deletingContestIdsRef.current.has(c.id)) return;
          const savedAt = recentlySavedContestsRef.current.get(c.id);
          if (savedAt && now - savedAt < 12_000) {
            map.set(c.id, c);
          }
        });

        const nextList = Array.from(map.values());
        safeSetLocalStorageJson('quizkart_active_contests', compactContestsForLocalCache(nextList));
        return nextList;
      });

      setActiveContestId(curr => {
        const currCloudContest = curr ? validCloud.find(c => c.id === curr) : undefined;
        const currentIsFreshLocal = Boolean(
          curr &&
          !deletedList.includes(curr) &&
          !deletingContestIdsRef.current.has(curr) &&
          (recentlySavedContestsRef.current.get(curr) || 0) > now - 12_000
        );

        // Keep curr ONLY if it is a fresh local creation OR still active, OR still exists when no active contest supersedes it
        const cloudHasActive = validCloud.some((c: any) => c.status === 'active');
        const currentIsStillLive = Boolean(currCloudContest && currCloudContest.status === 'active');
        const currentAcceptableWhenNoActive = Boolean(currCloudContest && !cloudHasActive);

        if (currentIsFreshLocal || currentIsStillLive || currentAcceptableWhenNoActive) {
          return curr;
        }

        const activePool = validCloud
          .filter((c: any) => c.status === 'active')
          .sort((a: any, b: any) => new Date(b.activatedAt || b.createdAt || 0).getTime() - new Date(a.activatedAt || a.createdAt || 0).getTime());

        const nextActive =
          activePool[0] ||
          validCloud.find((c: any) => c.status === 'scheduled') ||
          validCloud[0] ||
          null;

        if (nextActive) {
          try {
            localStorage.setItem('quizkart_active_contest_id', nextActive.id);
          } catch {}
          return nextActive.id;
        }

        try {
          localStorage.removeItem('quizkart_current_active_contest');
          localStorage.setItem('quizkart_active_contest_id', '');
        } catch {}
        return null;
      });
    };

    let active = true;
    const unsubscribe = subscribeToContestsFromFirestore(
      (liveContests) => {
        if (active) {
          applyAuthoritativeCloudContests(liveContests);
        }
      },
      (err) => {
        console.warn('Firestore contests real-time listener notice:', err);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Timed transition handler: automatically transition contest to LIVE when start timer triggers
  const handleContestStarted = useCallback((contestId: string) => {
    const nowIso = new Date().toISOString();
    try {
      localStorage.setItem(`quizkart_contest_activated_${contestId}`, String(Date.now()));
    } catch {}

    setContests(prev => {
      const target = prev.find(c => c.id === contestId);
      if (!target || target.status === 'active') return prev;

      const updated = prev.map(c => {
        if (c.id === contestId) {
          return { ...c, status: 'active' as const, activatedAt: nowIso };
        }
        if (c.status === 'active') {
          return { ...c, status: 'completed' as const };
        }
        return c;
      });

      setActiveContestId(contestId);
      try {
        localStorage.setItem('quizkart_active_contest_id', contestId);
        localStorage.setItem('quizkart_active_contests', JSON.stringify(updated));
      } catch {}

      // Automatically update state in Admin Panel database (Firestore) only on actual state transition
      const liveContest = updated.find(c => c.id === contestId);
      if (liveContest) {
        saveContestIfChanged(liveContest);
      }

      return updated;
    });
  }, []);

  // Front-End Website & Contest Sync & Auto-Rotation Logic:
  // When an active tournament ends (00:00:00), immediately auto-promote next queued upcoming contest into LIVE NOW
  const handleContestExpired = useCallback((expiredContestId: string) => {
    // 1. Authoritative final settlement upon timer expiry (Req 4)
    settleAndDisburseContest(expiredContestId);

    setContests(prev => {
      const contestToExpire = prev.find(c => c.id === expiredContestId);
      if (!contestToExpire || contestToExpire.status === 'completed') {
        return prev;
      }

      const updated = prev.map(c => {
        if (c.id === expiredContestId) {
          return { ...c, status: 'completed' as const };
        }
        return c;
      });

      // Find the next queued upcoming tournament sorted by scheduled time
      const queuedUpcoming = updated
        .filter(c => c.id !== expiredContestId && c.status === 'scheduled')
        .sort((a, b) => parseTargetTimestamp(a.scheduledTime) - parseTargetTimestamp(b.scheduledTime));

      const nextToPromote = queuedUpcoming[0] || null;

      if (nextToPromote) {
        const withPromoted = updated.map(c => {
          if (c.id === nextToPromote.id) {
            return { ...c, status: 'active' as const, activatedAt: new Date().toISOString() };
          }
          if (c.status === 'active' && c.id !== nextToPromote.id) {
            return { ...c, status: 'completed' as const };
          }
          return c;
        });

        setTimeout(() => {
          setActiveContestId(nextToPromote.id);
          const nextEntries = contestBackend.getActiveEntries(nextToPromote.id);
          const currUid = auth.currentUser?.uid || (() => { try { const p = localStorage.getItem('quizkart_user_profile'); return p ? (JSON.parse(p)?.uid || JSON.parse(p)?.id) : undefined; } catch { return undefined; } })();
          const mapped = nextEntries.length > 0 
            ? contestBackend.getLeaderboard(nextToPromote.id, currUid)
            : [];
          setLeaderboard(mapped);
          setRealActiveParticipants(mapped.length);
          try {
            localStorage.setItem('quizkart_leaderboard', JSON.stringify(mapped));
            localStorage.setItem('quizkart_real_active_participants', String(mapped.length));
            localStorage.setItem('quizkart_active_contest_id', nextToPromote.id);
            localStorage.setItem('quizkart_active_contests', JSON.stringify(withPromoted));
            localStorage.setItem('quizkart_current_active_contest', JSON.stringify(nextToPromote));
          } catch {}

          // Automatically sync updated statuses to Firestore only when transition changes
          saveContestIfChanged(nextToPromote);
        }, 0);

        return withPromoted;
      } else {
        setTimeout(() => {
          // ISSUE 1 FIX: Contest persistence — do NOT nullify activeContestId or wipe the leaderboard!
          // Keep expiredContestId active so the website continues displaying the expired contest and its final standings/winners!
          setActiveContestId(expiredContestId);
          try {
            localStorage.setItem('quizkart_active_contest_id', expiredContestId);
            localStorage.setItem('quizkart_active_contests', JSON.stringify(updated));
            const expiredContest = updated.find(c => c.id === expiredContestId);
            if (expiredContest) {
              localStorage.setItem('quizkart_current_active_contest', JSON.stringify(expiredContest));
              saveContestIfChanged(expiredContest);
            }
          } catch {}
        }, 0);

        return updated;
      }
    });
  }, []);

  // Real-Time Interval checking for scheduled starts and automatic rotation on expiration
  useEffect(() => {
    const syncContests = () => {
      const now = Date.now();
      setContests(prev => {
        // 1. Check if an active contest's endTime has expired or is 1 minute before completion (delayed payout trigger)
        const currentActive = prev.find(c => c.status === 'active');
        if (currentActive && currentActive.endTime) {
          const endMs = parseTargetTimestamp(currentActive.endTime);
          const remainingMs = endMs - now;

          if (endMs > 0 && now >= endMs) {
            setTimeout(() => {
              handleContestExpired(currentActive.id);
            }, 0);
            return prev;
          }
        }

        // 2. Strict Single-Live Rule: If NO contest is currently active, promote next queued upcoming contest if ready
        if (!currentActive) {
          const queuedUpcoming = prev
            .filter(c => c.status === 'scheduled')
            .sort((a, b) => parseTargetTimestamp(a.scheduledTime) - parseTargetTimestamp(b.scheduledTime));

          const readyContest = queuedUpcoming.find(c => {
            const startMs = parseTargetTimestamp(c.scheduledTime);
            return startMs > 0 && now >= startMs;
          });

          if (readyContest) {
            const finalized = prev.map(c => {
              if (c.id === readyContest.id) {
                return { ...c, status: 'active' as const, activatedAt: new Date().toISOString() };
              }
              if (c.status === 'active') {
                return { ...c, status: 'completed' as const };
              }
              return c;
            });
            setActiveContestId(readyContest.id);
            try {
              localStorage.setItem('quizkart_active_contest_id', readyContest.id);
              localStorage.setItem('quizkart_active_contests', JSON.stringify(finalized));
              localStorage.setItem('quizkart_current_active_contest', JSON.stringify(readyContest));
            } catch {}

            saveContestIfChanged(readyContest);

            return finalized;
          }
        }

        return prev;
      });
    };

    const interval = setInterval(syncContests, 1000);
    return () => clearInterval(interval);
  }, [handleContestExpired]);

  // When activeContest changes, sync todayPrize and poolData in real-time (or reset cleanly when none exists)
  useEffect(() => {
    if (!activeContest) {
      if (contests.length === 0) {
        setTodayPrize(prev => (prev.id ? TODAY_PRIZE : prev));
        setPoolData(prev => (prev.totalPoolAmount !== 0 || prev.activeParticipants !== 0 || prev.entryFee !== 0 ? INITIAL_POOL_ECONOMICS : prev));
      }
      return;
    }

    if (activeContest.type === 'product' && activeContest.productConfig) {
      setTodayPrize(prev => {
        if (prev.id === activeContest.id && prev.retailValue === activeContest.productConfig?.retailValue) {
          return prev;
        }
        return {
          id: activeContest.id,
          title: activeContest.title,
          badge: activeContest.badge || 'RANK #1',
          brand: activeContest.title,
          mrp: activeContest.productConfig.marketValue,
          retailValue: activeContest.productConfig.retailValue,
          category: 'Product Tournament',
          imageUrl: activeContest.productConfig.productImageUrl,
          deliveryPartner: activeContest.productConfig.deliveryPartner,
          estimatedDeliveryDays: activeContest.productConfig.estimatedDeliveryDays,
          features: [
            '100% Skill-based Speed Quiz',
            'Rank 1 wins product with free door delivery',
            'Real-time live leaderboard rank tracking',
            'Assured dispatch via Amazon/Meesho'
          ]
        };
      });
      setPoolData(prev => {
        if (
          prev.entryFee === activeContest.entryFee &&
          prev.productPrizeValue === activeContest.productConfig?.retailValue &&
          prev.targetParticipants === (activeContest.maxParticipants || prev.targetParticipants)
        ) {
          return prev;
        }
        return {
          ...prev,
          entryFee: activeContest.entryFee,
          productPrizeValue: activeContest.productConfig!.retailValue,
          targetParticipants: activeContest.maxParticipants || prev.targetParticipants
        };
      });
    } else if (activeContest.type === 'cash' && activeContest.cashConfig) {
      setTodayPrize(prev => {
        if (prev.id === activeContest.id && prev.retailValue === activeContest.cashConfig?.prizePool) {
          return prev;
        }
        return {
          id: activeContest.id,
          title: activeContest.title,
          badge: activeContest.badge || 'INSTANT UPI',
          brand: activeContest.title,
          mrp: activeContest.cashConfig.prizePool,
          retailValue: activeContest.cashConfig.prizePool,
          category: 'Cash Tournament',
          imageUrl: activeContest.cashConfig.cashImageUrl || 'https://images.unsplash.com/photo-1579621970563-ebec7560ff3e?w=800&auto=format&fit=crop&q=80',
          deliveryPartner: 'Instant UPI Payout',
          estimatedDeliveryDays: 'Instant',
          features: [
            activeContest.cashConfig.winnerShareSummary || 'Instant UPI Payout to Top Rankers',
            'Speed and accuracy determine ranking',
            'Transparent automated platform settlement'
          ]
        };
      });
      setPoolData(prev => {
        if (
          prev.entryFee === activeContest.entryFee &&
          prev.totalPoolAmount === activeContest.cashConfig?.prizePool &&
          prev.targetParticipants === (activeContest.maxParticipants || prev.targetParticipants)
        ) {
          return prev;
        }
        return {
          ...prev,
          entryFee: activeContest.entryFee,
          totalPoolAmount: activeContest.cashConfig!.prizePool,
          targetParticipants: activeContest.maxParticipants || prev.targetParticipants
        };
      });
    }
  }, [activeContest]);

  // Top Moving Ticker Announcement State
  const [announcement, setAnnouncement] = useState<AnnouncementSettings>(() => {
    try {
      const saved = localStorage.getItem('quizkart_announcement_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!parsed.text || parsed.text.includes('MEGA CASH JACKPOT')) {
          return DEFAULT_ANNOUNCEMENT_SETTINGS;
        }
        return parsed;
      }
      return DEFAULT_ANNOUNCEMENT_SETTINGS;
    } catch {
      return DEFAULT_ANNOUNCEMENT_SETTINGS;
    }
  });

  // Front-Page Carousel Banners State (10 Slots)
  const [bannerSlides, setBannerSlides] = useState<BannerSlide[]>(() => {
    try {
      const saved = localStorage.getItem('quizkart_banner_slides');
      return ensureTenSlides(saved ? JSON.parse(saved) : DEFAULT_BANNER_SLIDES);
    } catch {
      return ensureTenSlides(DEFAULT_BANNER_SLIDES);
    }
  });

  const handleUpdateAnnouncement = (settings: AnnouncementSettings) => {
    setAnnouncement(settings);
    try {
      localStorage.setItem('quizkart_announcement_settings', JSON.stringify(settings));
    } catch {}
  };

  const handleUpdateBannerSlides = (slides: BannerSlide[]) => {
    const validated = ensureTenSlides(slides);
    setBannerSlides(validated);
    safeSetLocalStorageJson('quizkart_banner_slides', compactBannerSlidesForLocalCache(validated));
    saveBannerSlidesToFirestore(validated).catch(() => {});
  };

  // Load Banner Slides from Firestore on mount & merge
  useEffect(() => {
    async function loadCloudBanners() {
      try {
        const cloudBanners = await fetchBannerSlidesFromFirestore();
        if (cloudBanners && cloudBanners.length > 0) {
          setBannerSlides(prev => {
            const validated = ensureTenSlides(cloudBanners);
            const merged = validated.map((b, idx) => {
              const local = prev[idx];
              const img = local?.imageUrl && local.imageUrl.startsWith('data:image/') ? local.imageUrl : b.imageUrl;
              return { ...b, imageUrl: img };
            });
            safeSetLocalStorageJson('quizkart_banner_slides', compactBannerSlidesForLocalCache(merged));
            return merged;
          });
        }
      } catch (err) {
        console.warn('Firestore load banners notice:', err);
      }
    }
    loadCloudBanners();
  }, []);

  // Front-Page Carousel Banners Visibility Toggle (Admin Controlled)
  const [bannerSliderEnabled, setBannerSliderEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('quizkart_banner_slider_enabled');
      return saved !== null ? JSON.parse(saved) : true;
    } catch {
      return true;
    }
  });

  const handleUpdateBannerSliderEnabled = (enabled: boolean) => {
    setBannerSliderEnabled(enabled);
    try {
      localStorage.setItem('quizkart_banner_slider_enabled', JSON.stringify(enabled));
    } catch {}
  };

  // Local storage synced states for dynamically configurable Quiz Data & Today's Prize
  const [todayPrize, setTodayPrize] = useState<DailyPrizeItem>(() => {
    try {
      const saved = localStorage.getItem('quizkart_today_prize');
      return saved ? JSON.parse(saved) : TODAY_PRIZE;
    } catch {
      return TODAY_PRIZE;
    }
  });

  // Real-time ticking clock for dynamic contest state & hero slider synchronization
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Dynamic check: true if any non-deleted created tournament exists on the website
  const hasRealActiveOrUpcomingContest = useMemo(() => {
    let deletedList: string[] = [];
    try {
      deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
    } catch {}

    const nonDeleted = (contests || []).filter(c => 
      c && c.id && !deletedList.includes(c.id) && 
      c.id !== 'CNT-CASH-LIVE' && c.id !== 'CNT-FALLBACK-PLACEHOLDER' && 
      c.id !== 'CNT-PROD-101' && c.id !== 'CNT-CASH-202'
    );

    return nonDeleted.length > 0;
  }, [contests]);

  // Track live state reported from HeroSection (guarantees 100% synchronicity with 'Join Now' vs 'Coming Soon' state)
  const [heroReportedLive, setHeroReportedLive] = useState<boolean | null>(null);

  // Compute contest status: checks whether the current contest is in 'STARTS IN' (upcoming) or 'ENDS IN' (live) state
  const currentPrimaryContest = useMemo(() => {
    let deletedList: string[] = [];
    try {
      deletedList = JSON.parse(localStorage.getItem('quizkart_deleted_contests') || '[]');
    } catch {}

    const isRealActive = (c?: ActiveContest | null) => {
      if (!c || !c.id) return false;
      if (deletedList.includes(c.id)) return false;
      if (c.id === 'CNT-CASH-LIVE' || c.id === 'CNT-FALLBACK-PLACEHOLDER' || c.id === 'CNT-PROD-101' || c.id === 'CNT-CASH-202') return false;
      if (c.status !== 'active' && c.status !== 'full') return false;
      const timeStr = c.endTime || c.scheduledTime;
      if (timeStr) {
        const target = parseTargetTimestamp(timeStr);
        if (target > 0 && nowMs >= target) return false;
      }
      return true;
    };

    if (isRealActive(activeContest)) return activeContest;
    const valid = (contests || []).find(isRealActive);
    if (valid) return valid;

    const isRealUpcoming = (c?: ActiveContest | null) => {
      if (!c || !c.id) return false;
      if (deletedList.includes(c.id)) return false;
      if (c.id === 'CNT-CASH-LIVE' || c.id === 'CNT-FALLBACK-PLACEHOLDER' || c.id === 'CNT-PROD-101' || c.id === 'CNT-CASH-202') return false;
      if (c.status === 'scheduled') return true;
      if (c.scheduledTime) {
        const target = parseTargetTimestamp(c.scheduledTime);
        if (target > 0 && target > nowMs) return true;
      }
      return false;
    };

    if (isRealUpcoming(activeContest)) return activeContest;
    const upcoming = (contests || []).find(isRealUpcoming);
    if (upcoming) return upcoming;

    // ISSUE 1: If contest is expired, keep it visible until explicit Admin deletion!
    const isRealNonDeleted = (c?: ActiveContest | null) => {
      if (!c || !c.id) return false;
      if (deletedList.includes(c.id)) return false;
      if (c.id === 'CNT-CASH-LIVE' || c.id === 'CNT-FALLBACK-PLACEHOLDER' || c.id === 'CNT-PROD-101' || c.id === 'CNT-CASH-202') return false;
      return true;
    };

    if (isRealNonDeleted(activeContest)) return activeContest;
    const anyContest = (contests || []).find(isRealNonDeleted);
    return anyContest || null;
  }, [activeContest, contests, nowMs]);

  // Check whether the tournament is currently in the pre-contest / 'STARTS IN' state
  const isCurrentContestUpcoming = useMemo(() => {
    if (!currentPrimaryContest) return true;
    if (currentPrimaryContest.status === 'scheduled') {
      const target = parseTargetTimestamp(currentPrimaryContest.scheduledTime);
      if (target > 0) return nowMs < target;
      return true;
    }
    if (currentPrimaryContest.scheduledTime) {
      const target = parseTargetTimestamp(currentPrimaryContest.scheduledTime);
      if (target > 0 && nowMs < target) return true;
    }
    return false;
  }, [currentPrimaryContest, nowMs]);

  // Check if a contest is actively LIVE ('Join Now' state):
  // True ONLY when an active contest exists, the start countdown has finished, and it is NOT upcoming or expired!
  const isContestLive = useMemo(() => {
    if (heroReportedLive !== null) {
      return heroReportedLive;
    }
    if (!currentPrimaryContest) return false;
    if (isCurrentContestUpcoming) return false;
    if (currentPrimaryContest.status === 'completed' || currentPrimaryContest.status === 'expired') return false;
    if (currentPrimaryContest.endTime) {
      const endTarget = parseTargetTimestamp(currentPrimaryContest.endTime);
      if (endTarget > 0 && nowMs >= endTarget) return false;
    }
    return true;
  }, [heroReportedLive, currentPrimaryContest, isCurrentContestUpcoming, nowMs]);

  // Dynamic Hero Slider Synchronization:
  // - WHEN AN ACTIVE / UPCOMING CONTEST EXISTS: Automatically HIDE the top Hero Banner Slider.
  // - WHEN CONTEST ENDS OR NO ACTIVE/UPCOMING CONTEST EXISTS: Immediately SHOW the Hero Banner Slider.
  const showHeroSlider = !hasRealActiveOrUpcomingContest;

  // Sleek User-Friendly Notification Toast State
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);

  const showTunedToast = useCallback((customMsg?: string) => {
    soundFx.playClick();
    const msg = customMsg || "No contest live right now. Stay tuned for the next round!";
    setGlobalNotice(msg);
  }, []);

  useEffect(() => {
    if (!globalNotice) return;
    const timer = setTimeout(() => {
      setGlobalNotice(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [globalNotice]);

  // PWA Install Handlers
  const handleInstallApp = async () => {
    soundFx.playClick();
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          setIsAppInstalled(true);
        }
        setDeferredPrompt(null);
        setIsInstallBannerDismissed(true);
        try {
          sessionStorage.setItem('pwaDismissedSession', 'true');
        } catch {}
      } catch (err) {
        console.warn('Install prompt error:', err);
        setIsInstallBannerDismissed(true);
      }
    } else {
      // Guide user if running in browser or iOS Safari
      showTunedToast(appLanguage === 'Hindi'
        ? 'QuizKart ऐप इंस्टॉल करने के लिए: ब्राउज़र मेनू पर टैप करें और "होम स्क्रीन में जोड़ें" चुनें।'
        : 'To install QuizKart on your home screen, tap your browser menu (or Safari Share) and choose "Add to Home Screen".');
      setIsInstallBannerDismissed(true);
      try {
        sessionStorage.setItem('pwaDismissedSession', 'true');
      } catch {}
    }
  };

  const handleDismissInstallBanner = () => {
    soundFx.playClick();
    setIsInstallBannerDismissed(true);
    try {
      sessionStorage.setItem('pwaDismissedSession', 'true');
    } catch {}
  };

  const [globalQuizTimer, setGlobalQuizTimer] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('quizkart_global_quiz_timer');
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val > 0) return val;
      }
    } catch {}
    return 600; // 600 seconds (10 minutes) locked master default
  });

  const [quizQuestions, setQuizQuestions] = useState<Question[]>(() => {
    try {
      let deletedIds: number[] = [];
      try {
        deletedIds = JSON.parse(localStorage.getItem('quizkart_deleted_question_ids') || '[]');
      } catch {}
      const deletedSet = new Set(deletedIds.map(Number));

      const saved = localStorage.getItem('quizkart_questions');
      if (saved !== null) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((q): q is Question => Boolean(q && q.id != null && !deletedSet.has(Number(q.id))));
          return sanitizeAndEnsureInitialBlockMapping(valid);
        }
      }
      return [];
    } catch {
      return [];
    }
  });

  const [userProfile, setUserProfile] = useState<UserProfile>(() => {
    try {
      const saved = localStorage.getItem('quizkart_user_profile');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          if (parsed.id && /^(?:QK-)?USR-\d+$/i.test(parsed.id)) {
            parsed.id = parsed.id.startsWith('QK-') ? parsed.id : (parsed.id.startsWith('USR-') ? `QK-${parsed.id}` : `QK-USR-${parsed.id}`);
            parsed.customUserId = parsed.customUserId || parsed.id;
          }
          return parsed;
        }
      }
      return DEFAULT_USER_PROFILE;
    } catch {
      return DEFAULT_USER_PROFILE;
    }
  });



  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>(() => {
    try {
      const savedActiveContestId = localStorage.getItem('quizkart_active_contest_id') || '';
      const saved = localStorage.getItem('quizkart_leaderboard');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter((e): e is LeaderboardEntry => Boolean(
            e &&
            e.id != null &&
            !isDemoLeaderboardEntry(e) &&
            (!savedActiveContestId || !e.contestId || e.contestId === savedActiveContestId)
          ));
          if (valid.length > 0) return valid;
        }
      }
      if (savedActiveContestId) {
        const initialActive = contestBackend.getActiveEntries(savedActiveContestId);
        if (initialActive.length > 0) {
          const mapped = mapEntriesToLeaderboard(initialActive);
          if (mapped.length > 0) return mapped;
        }
      }
      return [];
    } catch {
      return [];
    }
  });

  const [isLeaderboardLoading, setIsLeaderboardLoading] = useState<boolean>(false);
  const [leaderboardSyncError, setLeaderboardSyncError] = useState<string | null>(null);

  const [poolData, setPoolData] = useState<PoolEconomics>(() => {
    try {
      const saved = localStorage.getItem('quizkart_pool');
      return saved ? JSON.parse(saved) : INITIAL_POOL_ECONOMICS;
    } catch {
      return INITIAL_POOL_ECONOMICS;
    }
  });

  const contestMetaRef = useRef({
    entryFee: activeContest?.entryFee,
    type: activeContest?.type,
    brand: todayPrize?.brand,
    retailValue: todayPrize?.retailValue
  });
  contestMetaRef.current = {
    entryFee: activeContest?.entryFee,
    type: activeContest?.type,
    brand: todayPrize?.brand,
    retailValue: todayPrize?.retailValue
  };

  // Persistent Real Joins & Leaderboard synchronization with Firestore in real-time
  useEffect(() => {
    const contestId = activeContest?.id;
    if (!contestId) {
      setLeaderboard([]);
      setRealActiveParticipants(0);
      setIsLeaderboardLoading(false);
      setLeaderboardSyncError(null);
      return;
    }

    let isEffectActive = true;
    setIsLeaderboardLoading(true);
    setLeaderboardSyncError(null);
    // Clear any cached leaderboard entries from a different contest so stale contest winners never flash
    setLeaderboard(prev => prev.filter(item => item && (!item.contestId || item.contestId === contestId)));

    const syncEntries = (cloudEntries: ContestEntry[]) => {
      if (!isEffectActive || !cloudEntries) return;
      setIsLeaderboardLoading(false);
      setLeaderboardSyncError(null);
      const genuineCloudEntries = cloudEntries.filter(entry => entry && !isDemoContestEntry(entry));
      contestBackend.loadContestEntries(contestId, genuineCloudEntries);
      const activeList = contestBackend.getActiveEntries(contestId);
      const feeRupees = contestMetaRef.current.entryFee || 100;
      const poolCalc = contestBackend.getPoolCalculation(contestId, feeRupees);
      const confirmedCount = poolCalc.confirmedPaidEntries;

      setRealActiveParticipants(confirmedCount);
      try {
        localStorage.setItem('quizkart_real_active_participants', String(confirmedCount));
      } catch {}

      setContests(prev => {
        let changed = false;
        const updated = prev.map(c => {
          if (c.id === contestId) {
            const targetCap = c.maxParticipants || poolData.targetParticipants || 50;
            const nextStatus = confirmedCount >= targetCap && c.status === 'active' ? ('full' as const) : c.status;
            const cashPoolChanged = Boolean(
              c.type === 'cash' &&
              c.cashConfig &&
              c.cashConfig.prizePool !== poolCalc.prizePoolRupees
            );
            if (
              c.realJoins !== confirmedCount ||
              c.confirmedPaidEntries !== confirmedCount ||
              c.totalRevenue !== poolCalc.totalRevenueRupees ||
              c.prizePoolPaise !== poolCalc.prizePoolPaise ||
              c.winnerSlots !== poolCalc.winnerSlots ||
              c.status !== nextStatus ||
              cashPoolChanged
            ) {
              changed = true;
              return {
                ...c,
                realJoins: confirmedCount,
                confirmedPaidEntries: confirmedCount,
                totalRevenue: poolCalc.totalRevenueRupees,
                prizePoolPaise: poolCalc.prizePoolPaise,
                referralPoolPaise: poolCalc.referralPoolPaise,
                platformMarginPaise: poolCalc.platformMarginPaise,
                winnerSlots: poolCalc.winnerSlots,
                status: nextStatus,
                ...(c.type === 'cash' && c.cashConfig
                  ? {
                      cashConfig: {
                        ...c.cashConfig,
                        prizePool: poolCalc.prizePoolRupees
                      }
                    }
                  : {})
              };
            }
          }
          return c;
        });
        if (changed) {
          try {
            localStorage.setItem('quizkart_active_contests', JSON.stringify(updated));
          } catch {}
          return updated;
        }
        return prev;
      });

      setPoolData(prev => {
        if (
          prev.activeParticipants === confirmedCount &&
          prev.totalPoolAmount === poolCalc.prizePoolRupees
        ) {
          return prev;
        }
        return {
          ...prev,
          activeParticipants: confirmedCount,
          totalPoolAmount: poolCalc.prizePoolRupees,
          productPrizeValue: poolCalc.prizePoolRupees
        };
      });

      const currUid = auth.currentUser?.uid || userProfile?.uid || userProfile?.id;
      const mapped = activeList.length > 0
        ? mapEntriesToLeaderboard(
            activeList,
            currUid,
            contestMetaRef.current.type === 'product',
            contestMetaRef.current.brand,
            contestMetaRef.current.retailValue
          )
        : [];
      if (mapped.length > 0) {
        setLeaderboard(mapped);
        try {
          localStorage.setItem('quizkart_leaderboard', JSON.stringify(mapped));
        } catch {}
      } else {
        const hasVeryRecentLocalSubmission = activeList.some(
          e => e.isSubmitted && e.submittedTimestampMs && Date.now() - e.submittedTimestampMs < 15_000
        );
        if (!hasVeryRecentLocalSubmission) {
          setLeaderboard([]);
          try {
            localStorage.setItem('quizkart_leaderboard', JSON.stringify([]));
          } catch {}
        }
      }
    };

    const unsub = subscribeToContestEntriesFromFirestore(
      contestId,
      syncEntries,
      (err) => {
        if (!isEffectActive) return;
        setIsLeaderboardLoading(false);
        console.warn('Firestore leaderboard sync notice:', err?.code || err?.message);
        setLeaderboardSyncError('Connection interrupted while syncing live standings. Showing last synced data.');
      }
    );
    return () => {
      isEffectActive = false;
      unsub();
    };
  }, [activeContest?.id, currentUser?.uid, userProfile?.uid, userProfile?.id]);

  const [deposits, setDeposits] = useState<DepositRequest[]>(() => {
    try {
      const saved = localStorage.getItem('quizkart_admin_deposits');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((d: DepositRequest) => d && d.id)
            .map((d: DepositRequest, idx: number) => ({
              ...d,
              id: formatDepositId(d.id, idx + 1),
              timestamp: formatDepositTimestamp(d.timestamp, d.createdAt, d.date)
            }));
        }
      }
      return DEFAULT_DEPOSIT_REQUESTS
        .filter((d) => d && d.id)
        .map((d, idx) => ({
          ...d,
          id: formatDepositId(d.id, idx + 1)
        }));
    } catch {
      return DEFAULT_DEPOSIT_REQUESTS;
    }
  });

  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>(() => {
    const isBuggedSeedWth = (w: WithdrawalRequest) =>
      Boolean(
        w &&
        (w.id === 'QK-WTH-1001' || formatWithdrawalId(w.id) === 'QK-WTH-1001') &&
        Number(w.amount) === 250 &&
        (String(w.timestamp || '').includes('2026-09-20') || String(w.date || '').includes('2026-09-20'))
      );
    try {
      const deletedWithdrawals = getDeletedWithdrawalIds();
      const saved = localStorage.getItem('quizkart_admin_withdrawals');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((w: WithdrawalRequest) => w && w.id && !isBuggedSeedWth(w) && !deletedWithdrawals.includes(w.id) && !deletedWithdrawals.includes(formatWithdrawalId(w.id)))
            .map((w: WithdrawalRequest) => ({
              ...w,
              id: formatWithdrawalId(w.id),
              timestamp: formatDepositTimestamp(w.timestamp, w.createdAt, w.date)
            }));
        }
      }
      return DEFAULT_WITHDRAWAL_REQUESTS
        .filter((w) => w && w.id && !isBuggedSeedWth(w) && !deletedWithdrawals.includes(w.id) && !deletedWithdrawals.includes(formatWithdrawalId(w.id)))
        .map((w) => ({
          ...w,
          id: formatWithdrawalId(w.id)
        }));
    } catch {
      return DEFAULT_WITHDRAWAL_REQUESTS;
    }
  });

  useEffect(() => {
    safeSetLocalStorageJson('quizkart_admin_deposits', compactDepositsForLocalCache(deposits));
  }, [deposits]);

  useEffect(() => {
    try {
      localStorage.setItem('quizkart_admin_withdrawals', JSON.stringify(withdrawals));
    } catch {}
  }, [withdrawals]);

  // Synchronize deposits & withdrawals across tabs and view changes immediately
  useEffect(() => {
    const handleSync = () => {
      try {
        const deletedWithdrawals = getDeletedWithdrawalIds();
        const savedW = localStorage.getItem('quizkart_admin_withdrawals');
        if (savedW) {
          const parsed = JSON.parse(savedW);
          if (Array.isArray(parsed)) {
            setWithdrawals(
              parsed.filter((w: WithdrawalRequest) => w && w.id && !deletedWithdrawals.includes(w.id) && !deletedWithdrawals.includes(formatWithdrawalId(w.id)))
            );
          }
        }
      } catch {}

      try {
        const savedD = localStorage.getItem('quizkart_admin_deposits');
        if (savedD) {
          const parsed = JSON.parse(savedD);
          if (Array.isArray(parsed)) {
            setDeposits(
              parsed.filter((d: DepositRequest) => d && d.id)
            );
          }
        }
      } catch {}
    };

    const handleBlockSync = () => {
      try {
        const savedProf = localStorage.getItem('quizkart_user_profile');
        if (savedProf) {
          const parsed = JSON.parse(savedProf);
          if (parsed && typeof parsed.isBlocked === 'boolean') {
            setUserProfile((prev) => ({
              ...prev,
              isBlocked: parsed.isBlocked,
              blockReason: parsed.blockReason || ''
            }));
          }
        }
      } catch {}
    };

    window.addEventListener('quizkart_withdrawal_status_changed', handleSync);
    window.addEventListener('quizkart_deposit_status_changed', handleSync);
    window.addEventListener('quizkart_user_block_changed', handleBlockSync);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener('quizkart_withdrawal_status_changed', handleSync);
      window.removeEventListener('quizkart_deposit_status_changed', handleSync);
      window.removeEventListener('quizkart_user_block_changed', handleBlockSync);
      window.removeEventListener('storage', handleSync);
    };
  }, []);

  const processedDepositTxIdsRef = useRef<Set<string>>(new Set());

  // Authoritative real-time Firestore synchronization for deposits (all auth types: Google + Email/Phone + Admin Panel)
  useEffect(() => {
    const targetEmail = (
      (isUserAuthenticated && userProfile?.email)
        ? userProfile.email
        : (userProfile?.email || currentUser?.email || '')
    ).trim().toLowerCase();
    const candidateUids = Array.from(new Set(
      [currentUser?.uid, userProfile?.uid, userProfile?.id, userProfile?.customUserId]
        .filter(Boolean)
        .map((v) => String(v).trim())
    ));
    const targetUid = candidateUids[0] || '';
    const isVerifiedAdmin = isFirebaseVerifiedAdmin(adminAuth.currentUser) || isFirebaseVerifiedAdmin(currentUser);
    const isAdmin = (targetEmail === AUTHORIZED_ADMIN_EMAIL && isVerifiedAdmin) || isAdminPageActive;

    // Wait until a user signs in or Admin Panel opens before querying user-scoped / admin deposits
    if (!isAdmin && !isUserAuthenticated && !currentUser && !targetEmail && candidateUids.length === 0) {
      return;
    }

    let hasCloudSnapshot = false;

    const matchesCandidateUid = (ownerUid?: string, userId?: string) => {
      const stripUsr = (v: string) => v.replace(/^usr-/, '');
      const o = String(ownerUid || '').trim();
      const u = String(userId || '').trim();
      return candidateUids.some((cid) => {
        const sc = stripUsr(cid);
        return (o && (o === cid || stripUsr(o) === sc)) || (u && (u === cid || stripUsr(u) === sc));
      });
    };

    const mergeCloudDeposits = (cloudDeposits: DepositRequest[], isAuthoritativeSnapshot = true) => {
      if (!cloudDeposits) return;
      if (isAuthoritativeSnapshot) {
        hasCloudSnapshot = true;
      }
      const deletedDeposits = getDeletedDepositIds();
      setDeposits((prev) => {
        const map = new Map<string, DepositRequest>();
        const prevStatusById = new Map<string, string>();
        const coveredIds = new Set<string>();
        prev.forEach((p) => {
          if (p && p.id) {
            const st = String(p.status || 'pending').trim().toLowerCase();
            prevStatusById.set(p.id, st);
            prevStatusById.set(formatDepositId(p.id), st);
          }
        });

        let statusChangedDetail: { id: string; status: string } | null = null;

        cloudDeposits.forEach((d) => {
          if (d && d.id) {
            const normId = formatDepositId(d.id);
            const dedupKey = d.firestoreDocId || d.id;
            const normalizedStatus = String(d.status || 'pending').trim().toLowerCase() as DepositRequest['status'];
            const isDeletedResolved = normalizedStatus !== 'pending' && (deletedDeposits.includes(d.id) || deletedDeposits.includes(normId) || Boolean((d as any).adminHidden));
            if (!(isAdmin && isDeletedResolved)) {
              const prevSt = prevStatusById.get(d.id) || prevStatusById.get(normId);
              if (prevSt === 'pending' && normalizedStatus !== 'pending') {
                statusChangedDetail = { id: d.id, status: normalizedStatus };
              }
              coveredIds.add(d.id);
              coveredIds.add(normId);
              map.set(dedupKey, {
                ...d,
                id: d.id,
                status: normalizedStatus,
                timestamp: formatDepositTimestamp(d.timestamp, d.createdAt, d.date)
              });
            }
          }
        });

        prev.forEach((d) => {
          if (d && d.id) {
            const normId = formatDepositId(d.id);
            const dedupKey = d.firestoreDocId || d.id;
            const prevEmail = (d.userEmail || d.email || '').trim().toLowerCase();
            // Strict cross-user isolation: non-admin sessions must never retain another user's cached deposits
            if (!isAdmin && targetEmail && prevEmail && prevEmail !== targetEmail) return;
            const prevSt = String(d.status || 'pending').trim().toLowerCase() as DepositRequest['status'];
            const isDeletedResolved = prevSt !== 'pending' && (deletedDeposits.includes(d.id) || deletedDeposits.includes(normId) || Boolean((d as any).adminHidden));
            const isInFlightSubmit = processedDepositTxIdsRef.current.has(d.id) || processedDepositTxIdsRef.current.has(normId);
            // Once authoritative Firestore snapshot arrives, prune stale unpersisted/local pending caches
            if (hasCloudSnapshot && prevSt === 'pending' && !isInFlightSubmit && !coveredIds.has(d.id) && !coveredIds.has(normId)) {
              return;
            }
            if (!(isAdmin && isDeletedResolved) && !map.has(dedupKey) && !coveredIds.has(d.id) && !coveredIds.has(normId)) {
              coveredIds.add(d.id);
              coveredIds.add(normId);
              map.set(dedupKey, {
                ...d,
                id: d.id,
                status: prevSt,
                timestamp: formatDepositTimestamp(d.timestamp, d.createdAt, d.date)
              });
            }
          }
        });

        const merged = Array.from(map.values()).sort((a, b) => {
          const timeA = parseTransactionTimeMs(a.timestamp, a.createdAt, a.date);
          const timeB = parseTransactionTimeMs(b.timestamp, b.createdAt, b.date);
          return timeB - timeA;
        });

        safeSetLocalStorageJson('quizkart_admin_deposits', compactDepositsForLocalCache(merged));
        try {
          if (targetEmail && !isAdmin) {
            const emailKey = `quizkart_user_deposits_permanent_${targetEmail}`;
            const userScoped = merged.filter((item) => {
              const e = (item.userEmail || item.email || '').trim().toLowerCase();
              return e === targetEmail || matchesCandidateUid(item.ownerUid, item.userId);
            });
            if (userScoped.length > 0 || hasCloudSnapshot) {
              localStorage.setItem(emailKey, JSON.stringify(compactDepositsForLocalCache(userScoped)));
            }
          }
          const activePendingId = localStorage.getItem('quizkart_active_pending_deposit_id');
          if (activePendingId) {
            const normActive = formatDepositId(activePendingId);
            const matched = merged.find((item) => item.id === activePendingId || item.requestId === activePendingId || formatDepositId(item.id) === normActive);
            if ((matched && matched.status !== 'pending') || (hasCloudSnapshot && !matched && !processedDepositTxIdsRef.current.has(activePendingId) && !processedDepositTxIdsRef.current.has(normActive))) {
              localStorage.removeItem('quizkart_active_pending_deposit_id');
              window.dispatchEvent(new CustomEvent('quizkart_deposit_status_changed', { detail: { id: matched?.id || activePendingId, status: matched?.status || 'resolved' } }));
            }
          }
          if (statusChangedDetail) {
            window.dispatchEvent(new CustomEvent('quizkart_deposit_status_changed', { detail: statusChangedDetail }));
          }
        } catch {}
        return merged;
      });
    };

    // Real-time subscription to Firestore /deposits collection
    const unsub = subscribeToDepositsFromFirestore(
      (cloudDeposits) => {
        mergeCloudDeposits(cloudDeposits, true);
      },
      isAdmin ? undefined : candidateUids,
      isAdmin ? undefined : targetEmail
    );

    return () => {
      unsub();
    };
  }, [isUserAuthenticated, currentUser?.uid, currentUser?.email, userProfile?.uid, userProfile?.email, isAdminPageActive]);

  // Authoritative real-time Firestore synchronization for withdrawals (all auth types: Google + Email/Phone + Admin Panel)
  useEffect(() => {
    const targetEmail = (
      (isUserAuthenticated && userProfile?.email)
        ? userProfile.email
        : (userProfile?.email || currentUser?.email || '')
    ).trim().toLowerCase();
    const candidateUids = Array.from(new Set(
      [currentUser?.uid, userProfile?.uid, userProfile?.id, userProfile?.customUserId]
        .filter(Boolean)
        .map((v) => String(v).trim())
    ));
    const isVerifiedAdmin = isFirebaseVerifiedAdmin(adminAuth.currentUser) || isFirebaseVerifiedAdmin(currentUser);
    const isAdmin = (targetEmail === AUTHORIZED_ADMIN_EMAIL && isVerifiedAdmin) || isAdminPageActive;

    if (!isAdmin && !isUserAuthenticated && !currentUser && !targetEmail && candidateUids.length === 0) {
      return;
    }

    let hasCloudSnapshot = false;

    const matchesCandidateUid = (ownerUid?: string, userId?: string) => {
      const stripUsr = (v: string) => v.replace(/^usr-/, '');
      const o = String(ownerUid || '').trim();
      const u = String(userId || '').trim();
      return candidateUids.some((cid) => {
        const sc = stripUsr(cid);
        return (o && (o === cid || stripUsr(o) === sc)) || (u && (u === cid || stripUsr(u) === sc));
      });
    };

    const mergeCloudWithdrawals = (cloudWithdrawals: WithdrawalRequest[], isAuthoritativeSnapshot = true) => {
      if (!cloudWithdrawals) return;
      if (isAuthoritativeSnapshot) {
        hasCloudSnapshot = true;
      }
      const deletedWithdrawals = getDeletedWithdrawalIds();
      setWithdrawals((prev) => {
        const map = new Map<string, WithdrawalRequest>();
        const prevStatusById = new Map<string, string>();
        const coveredIds = new Set<string>();
        prev.forEach((p) => {
          if (p && p.id) {
            const st = String(p.status || 'pending').trim().toLowerCase();
            prevStatusById.set(p.id, st);
            prevStatusById.set(formatWithdrawalId(p.id), st);
          }
        });

        let statusChangedDetail: { id: string; status: string } | null = null;

        cloudWithdrawals.forEach((w) => {
          if (w && w.id) {
            const normId = formatWithdrawalId(w.id);
            const dedupKey = w.firestoreDocId || w.id;
            const normalizedStatus = String(w.status || 'pending').trim().toLowerCase() as WithdrawalRequest['status'];
            const isDeletedResolved = normalizedStatus !== 'pending' && (deletedWithdrawals.includes(w.id) || deletedWithdrawals.includes(normId) || Boolean(w.adminHidden));
            if (!(isAdmin && isDeletedResolved)) {
              const prevSt = prevStatusById.get(w.id) || prevStatusById.get(normId);
              if (prevSt === 'pending' && normalizedStatus !== 'pending') {
                statusChangedDetail = { id: w.id, status: normalizedStatus };
              }
              coveredIds.add(w.id);
              coveredIds.add(normId);
              map.set(dedupKey, {
                ...w,
                id: w.id,
                status: normalizedStatus,
                timestamp: formatDepositTimestamp(w.timestamp, w.createdAt, w.date)
              });
            }
          }
        });

        prev.forEach((w) => {
          if (w && w.id) {
            const normId = formatWithdrawalId(w.id);
            const dedupKey = w.firestoreDocId || w.id;
            const prevEmail = (w.userEmail || w.email || '').trim().toLowerCase();
            // Strict cross-user isolation: non-admin sessions must never retain another user's cached withdrawals
            if (!isAdmin && targetEmail && prevEmail && prevEmail !== targetEmail) return;
            const prevSt = String(w.status || 'pending').trim().toLowerCase() as WithdrawalRequest['status'];
            const isDeletedResolved = prevSt !== 'pending' && (deletedWithdrawals.includes(w.id) || deletedWithdrawals.includes(normId) || Boolean(w.adminHidden));
            const isInFlightSubmit = processedWithdrawalTxIdsRef.current.has(w.id) || processedWithdrawalTxIdsRef.current.has(normId);
            // Once authoritative Firestore snapshot arrives, prune stale unpersisted local pending caches
            if (hasCloudSnapshot && prevSt === 'pending' && !isInFlightSubmit && !coveredIds.has(w.id) && !coveredIds.has(normId)) {
              return;
            }
            if (!(isAdmin && isDeletedResolved) && !map.has(dedupKey) && !coveredIds.has(w.id) && !coveredIds.has(normId)) {
              coveredIds.add(w.id);
              coveredIds.add(normId);
              map.set(dedupKey, {
                ...w,
                id: w.id,
                status: prevSt,
                timestamp: formatDepositTimestamp(w.timestamp, w.createdAt, w.date)
              });
            }
          }
        });

        const merged = Array.from(map.values()).sort((a, b) => {
          const timeA = parseTransactionTimeMs(a.timestamp, a.createdAt, a.date);
          const timeB = parseTransactionTimeMs(b.timestamp, b.createdAt, b.date);
          return timeB - timeA;
        });

        try {
          localStorage.setItem('quizkart_admin_withdrawals', JSON.stringify(merged));
          if (targetEmail && !isAdmin) {
            const emailKey = `quizkart_user_withdrawals_permanent_${targetEmail}`;
            const userScoped = merged.filter((item) => {
              const e = (item.userEmail || item.email || '').trim().toLowerCase();
              return e === targetEmail || matchesCandidateUid(item.ownerUid, item.userId);
            });
            if (userScoped.length > 0 || hasCloudSnapshot) {
              localStorage.setItem(emailKey, JSON.stringify(userScoped));
            }
          }
          const activePendingId = localStorage.getItem('quizkart_active_pending_withdrawal_id');
          if (activePendingId) {
            const normActive = formatWithdrawalId(activePendingId);
            const matched = merged.find((item) => item.id === activePendingId || item.requestId === activePendingId || formatWithdrawalId(item.id) === normActive);
            if ((matched && matched.status !== 'pending') || (hasCloudSnapshot && !matched && !processedWithdrawalTxIdsRef.current.has(activePendingId) && !processedWithdrawalTxIdsRef.current.has(normActive))) {
              localStorage.removeItem('quizkart_active_pending_withdrawal_id');
              window.dispatchEvent(new CustomEvent('quizkart_withdrawal_status_changed', { detail: { id: matched?.id || activePendingId, status: matched?.status || 'resolved' } }));
            }
          }
          if (statusChangedDetail) {
            window.dispatchEvent(new CustomEvent('quizkart_withdrawal_status_changed', { detail: statusChangedDetail }));
          }
        } catch {}
        return merged;
      });
    };

    const unsubWithdrawals = subscribeToWithdrawalsFromFirestore(
      (cloudWithdrawals) => {
        mergeCloudWithdrawals(cloudWithdrawals, true);
      },
      isAdmin ? undefined : candidateUids,
      isAdmin ? undefined : targetEmail
    );

    return () => {
      unsubWithdrawals();
    };
  }, [isUserAuthenticated, currentUser?.uid, currentUser?.email, userProfile?.uid, userProfile?.email, isAdminPageActive]);

  // Boot-time + real-time Firestore profile sync for authenticated email/phone users (ensures Wallet & Total Won stay synchronized on reload and after atomic withdrawal/refund transactions)
  useEffect(() => {
    if (!isUserAuthenticated || !userProfile?.email || isDemoSeedUser(userProfile)) return;
    const cleanEmail = userProfile.email.trim().toLowerCase();
    const targetUid = userProfile.uid || currentUser?.uid || '';

    const applyRemoteProfile = (remoteProfile: Partial<UserProfile> | null) => {
      if (withdrawalTxInFlightRef.current > 0 || settlementTxInFlightRef.current > 0) return;
      if (!remoteProfile || (remoteProfile as any).isDeleted) return;
      const remoteEmail = (remoteProfile.email || '').trim().toLowerCase();
      if (remoteEmail && remoteEmail !== cleanEmail) return;

      setUserProfile((prev) => {
        const prevEmail = (prev.email || '').trim().toLowerCase();
        if (prevEmail !== cleanEmail) return prev;
        const toValidMs = (v: any) => {
          const t = new Date(v || 0).getTime();
          return Number.isFinite(t) ? t : 0;
        };
        const remoteUpdatedMs = toValidMs((remoteProfile as any).updatedAt);
        const localUpdatedMs = toValidMs((prev as any).updatedAt);
        const remoteIsNewerOrEqual = remoteUpdatedMs >= localUpdatedMs;
        const hasNewRemoteDepositCredit = Boolean(
          (remoteProfile as any).lastCreditedDepositId &&
          (remoteProfile as any).lastCreditedDepositId !== (prev as any).lastCreditedDepositId
        );
        const nextWallet = remoteProfile.walletBalance !== undefined && (
          remoteIsNewerOrEqual ||
          prev.walletBalance === undefined ||
          hasNewRemoteDepositCredit
        )
          ? Math.max(0, Number(remoteProfile.walletBalance))
          : Math.max(0, Number(prev.walletBalance || 0));
        const nextTotalWon = Math.max(Number(remoteProfile.totalWonAmount || 0), Number(prev.totalWonAmount || 0));
        const nextWinningsSpent = Math.max(
          Number(remoteProfile.winningsSpentOnEntries || 0),
          Number(prev.winningsSpentOnEntries || 0)
        );
        const nextQuizzesPlayed = Math.max(Number(remoteProfile.quizzesPlayed || 0), Number(prev.quizzesPlayed || 0));
        const nextBlocked = remoteProfile.isBlocked !== undefined ? Boolean(remoteProfile.isBlocked) : Boolean(prev.isBlocked);

        const nextName = remoteIsNewerOrEqual && remoteProfile.name?.trim()
          ? remoteProfile.name.trim()
          : prev.name;
        const nextMobile = remoteIsNewerOrEqual && remoteProfile.mobile !== undefined && String(remoteProfile.mobile).trim()
          ? String(remoteProfile.mobile).trim()
          : prev.mobile;
        const nextCountryCode = remoteIsNewerOrEqual && remoteProfile.countryCode?.trim()
          ? remoteProfile.countryCode.trim()
          : prev.countryCode;
        const nextAvatarUrl = remoteIsNewerOrEqual && remoteProfile.avatarUrl !== undefined && String(remoteProfile.avatarUrl).trim()
          ? remoteProfile.avatarUrl
          : prev.avatarUrl;
        const nextEmail = remoteIsNewerOrEqual && remoteEmail
          ? remoteEmail
          : prev.email;
        const nextCustomId = remoteProfile.customUserId || prev.customUserId;

        const profileFieldsChanged =
          nextName !== prev.name ||
          nextMobile !== prev.mobile ||
          nextCountryCode !== prev.countryCode ||
          nextAvatarUrl !== prev.avatarUrl ||
          nextEmail !== prev.email;

        if (
          !hasNewRemoteDepositCredit &&
          !profileFieldsChanged &&
          nextWallet === Number(prev.walletBalance || 0) &&
          nextTotalWon === Number(prev.totalWonAmount || 0) &&
          nextWinningsSpent === Number(prev.winningsSpentOnEntries || 0) &&
          nextQuizzesPlayed === Number(prev.quizzesPlayed || 0) &&
          nextBlocked === Boolean(prev.isBlocked) &&
          (!remoteProfile.customUserId || remoteProfile.customUserId === prev.customUserId)
        ) {
          lastCloudSyncedUpdatedAtRef.current = (remoteProfile as any).updatedAt || prev.updatedAt || '';
          lastSyncedProfileDigestRef.current = buildProfileSyncDigest(prev);
          return prev;
        }

        const merged: UserProfile = remoteIsNewerOrEqual
          ? {
              ...prev,
              ...remoteProfile,
              id: nextCustomId || remoteProfile.id || prev.id,
              customUserId: nextCustomId || prev.id,
              name: nextName,
              mobile: nextMobile,
              countryCode: nextCountryCode,
              avatarUrl: nextAvatarUrl,
              email: nextEmail,
              walletBalance: nextWallet,
              totalWonAmount: nextTotalWon,
              winningsSpentOnEntries: nextWinningsSpent,
              quizzesPlayed: nextQuizzesPlayed,
              isBlocked: nextBlocked,
              updatedAt: (remoteProfile as any).updatedAt || prev.updatedAt || new Date().toISOString()
            }
          : {
              ...prev,
              id: nextCustomId || prev.id,
              customUserId: nextCustomId || prev.customUserId || prev.id,
              walletBalance: nextWallet,
              totalWonAmount: nextTotalWon,
              winningsSpentOnEntries: nextWinningsSpent,
              quizzesPlayed: nextQuizzesPlayed,
              isBlocked: nextBlocked,
              lastCreditedDepositId: hasNewRemoteDepositCredit
                ? (remoteProfile as any).lastCreditedDepositId
                : prev.lastCreditedDepositId
            };
        lastCloudSyncedUpdatedAtRef.current = merged.updatedAt || '';
        lastSyncedProfileDigestRef.current = buildProfileSyncDigest(merged);
        try {
          safeSetLocalStorageJson('quizkart_user_profile', merged);
        } catch {}
        return merged;
      });
    };

    const unsubProfile = subscribeToUserProfileFromFirestore(targetUid, cleanEmail, applyRemoteProfile);
    return () => {
      unsubProfile();
    };
  }, [isUserAuthenticated, userProfile?.email, currentUser?.uid]);

  // Sanitize permanent user transaction history so only records with an explicit email are retained (never match or seed by phone/name)
  useEffect(() => {
    try {
      const savedPermW = localStorage.getItem('quizkart_user_withdrawals_permanent');
      if (savedPermW) {
        const parsedW = JSON.parse(savedPermW);
        if (Array.isArray(parsedW)) {
          const emailBoundW = parsedW.filter((w: any) => w && Boolean((w.userEmail || w.email || '').trim()));
          localStorage.setItem('quizkart_user_withdrawals_permanent', JSON.stringify(emailBoundW));
        }
      }
      const savedPermD = localStorage.getItem('quizkart_user_deposits_permanent');
      if (savedPermD) {
        const parsedD = JSON.parse(savedPermD);
        if (Array.isArray(parsedD)) {
          const emailBoundD = parsedD.filter((d: any) => d && Boolean((d.userEmail || d.email || '').trim()));
          localStorage.setItem('quizkart_user_deposits_permanent', JSON.stringify(emailBoundD));
        }
      }
    } catch {}
  }, [userProfile.email]);

  const buildProfileSyncDigest = (p?: Partial<UserProfile> | null) =>
    JSON.stringify([
      Number(p?.walletBalance) || 0,
      Number(p?.totalWonAmount) || 0,
      Number(p?.winningsSpentOnEntries) || 0,
      Number(p?.quizzesPlayed) || 0,
      (p?.name || '').trim(),
      (p?.email || '').trim().toLowerCase(),
      (p?.mobile || '').trim(),
      (p?.countryCode || '').trim(),
      p?.avatarUrl || '',
      Boolean(p?.isBlocked),
      Boolean(p?.isRegistered)
    ]);

  const userProfileRef = useRef<UserProfile>(userProfile);
  userProfileRef.current = userProfile;
  const lastCloudSyncedUpdatedAtRef = useRef<string>('');
  const lastSyncedProfileDigestRef = useRef<string>('');
  const lastWrittenPresenceStateRef = useRef<boolean | null>(null);

  const handleAddDeposit = useCallback(async (newDeposit: Partial<DepositRequest> & { amount: number }): Promise<{
    success: boolean;
    deposit?: DepositRequest;
    error?: string;
  }> => {
    const currentSnap = userProfileRef.current;
    const resolvedEmail = (newDeposit.userEmail || newDeposit.email || currentSnap.email || '').trim().toLowerCase();
    const depId = newDeposit.id ? formatDepositId(newDeposit.id) : getNextDepositId(deposits);
    const nowIso = new Date().toISOString();

    const fullDeposit: DepositRequest = {
      ...newDeposit,
      id: depId,
      requestId: newDeposit.requestId || depId,
      ownerUid: newDeposit.ownerUid || currentSnap.uid || currentSnap.id || '',
      userId: newDeposit.userId || currentSnap.id || currentSnap.uid || '',
      userName: newDeposit.userName || currentSnap.name,
      userEmail: resolvedEmail,
      email: resolvedEmail,
      phone: newDeposit.phone || currentSnap.mobile,
      upiId: newDeposit.upiId || currentSnap.upiId || 'Contestant UPI',
      amount: Number(newDeposit.amount),
      utrNumber: (newDeposit.utrNumber || '').trim(),
      screenshotUrl: newDeposit.screenshotUrl,
      app: (newDeposit.app as any) || 'PhonePe',
      timestamp: formatDepositTimestamp(newDeposit.timestamp, newDeposit.createdAt, newDeposit.date),
      date: newDeposit.date || nowIso.split('T')[0],
      createdAt: newDeposit.createdAt || nowIso,
      status: 'pending',
      walletCredited: false
    };

    processedDepositTxIdsRef.current.add(depId);

    setDeposits((prev) => {
      const exists = prev.some((d) => d && (d.id === depId || formatDepositId(d.id) === depId));
      const nextList = exists
        ? prev.map((d) => (d && (d.id === depId || formatDepositId(d.id) === depId) ? fullDeposit : d))
        : [fullDeposit, ...prev];
      safeSetLocalStorageJson('quizkart_admin_deposits', compactDepositsForLocalCache(nextList));
      return nextList;
    });

    try {
      const savedPerm = localStorage.getItem('quizkart_user_deposits_permanent');
      const list = savedPerm ? JSON.parse(savedPerm) : [];
      if (Array.isArray(list)) {
        const filtered = list.filter((item: any) => item && item.id !== depId);
        localStorage.setItem('quizkart_user_deposits_permanent', JSON.stringify(compactDepositsForLocalCache([fullDeposit, ...filtered])));
      }
      if (resolvedEmail) {
        const emailKey = `quizkart_user_deposits_permanent_${resolvedEmail}`;
        const savedEmailPerm = localStorage.getItem(emailKey);
        const emailList = savedEmailPerm ? JSON.parse(savedEmailPerm) : [];
        if (Array.isArray(emailList)) {
          const filteredEmail = emailList.filter((item: any) => item && item.id !== depId);
          localStorage.setItem(emailKey, JSON.stringify(compactDepositsForLocalCache([fullDeposit, ...filteredEmail])));
        }
      }
    } catch {}

    try {
      const txRes = await submitDepositTransaction(fullDeposit, currentSnap);
      if (!txRes.success) {
        processedDepositTxIdsRef.current.delete(depId);
        setDeposits((prev) => {
          const rolledBack = prev.filter((d) => d && d.id !== depId && formatDepositId(d.id) !== depId);
          safeSetLocalStorageJson('quizkart_admin_deposits', compactDepositsForLocalCache(rolledBack));
          return rolledBack;
        });
        try {
          localStorage.removeItem('quizkart_active_pending_deposit_id');
          const permList = JSON.parse(localStorage.getItem('quizkart_user_deposits_permanent') || '[]');
          if (Array.isArray(permList)) {
            localStorage.setItem('quizkart_user_deposits_permanent', JSON.stringify(permList.filter((item: any) => item && item.id !== depId)));
          }
          if (resolvedEmail) {
            const emailKey = `quizkart_user_deposits_permanent_${resolvedEmail}`;
            const emailList = JSON.parse(localStorage.getItem(emailKey) || '[]');
            if (Array.isArray(emailList)) {
              localStorage.setItem(emailKey, JSON.stringify(emailList.filter((item: any) => item && item.id !== depId)));
            }
          }
        } catch {}
        if (txRes.error) {
          showTunedToast(txRes.error);
        }
        return { success: false, error: txRes.error || 'Failed to save deposit request.' };
      }

      const finalDep: DepositRequest = txRes.deposit
        ? {
            ...fullDeposit,
            ...txRes.deposit,
            id: txRes.deposit.id || depId,
            requestId: txRes.deposit.requestId || txRes.deposit.id || depId,
            timestamp: formatDepositTimestamp(txRes.deposit.timestamp || fullDeposit.timestamp, txRes.deposit.createdAt || fullDeposit.createdAt, txRes.deposit.date || fullDeposit.date)
          }
        : fullDeposit;

      processedDepositTxIdsRef.current.add(finalDep.id);
      if (finalDep.id !== depId) {
        setDeposits((prev) => {
          const nextList = [finalDep, ...prev.filter((d) => d && d.id !== depId && d.id !== finalDep.id && formatDepositId(d.id) !== depId)];
          safeSetLocalStorageJson('quizkart_admin_deposits', compactDepositsForLocalCache(nextList));
          return nextList;
        });
        try {
          localStorage.setItem('quizkart_active_pending_deposit_id', finalDep.id);
          const permList = JSON.parse(localStorage.getItem('quizkart_user_deposits_permanent') || '[]');
          if (Array.isArray(permList)) {
            const updatedPerm = [finalDep, ...permList.filter((item: any) => item && item.id !== depId && item.id !== finalDep.id)];
            localStorage.setItem('quizkart_user_deposits_permanent', JSON.stringify(compactDepositsForLocalCache(updatedPerm)));
          }
          if (resolvedEmail) {
            const emailKey = `quizkart_user_deposits_permanent_${resolvedEmail}`;
            const emailList = JSON.parse(localStorage.getItem(emailKey) || '[]');
            if (Array.isArray(emailList)) {
              const updatedEmail = [finalDep, ...emailList.filter((item: any) => item && item.id !== depId && item.id !== finalDep.id)];
              localStorage.setItem(emailKey, JSON.stringify(compactDepositsForLocalCache(updatedEmail)));
            }
          }
        } catch {}
      }

      return { success: true, deposit: finalDep };
    } catch (err: any) {
      console.warn('Firestore atomic deposit transaction notice:', err);
      saveDepositToFirestore(fullDeposit).catch(() => {});
      return { success: true, deposit: fullDeposit };
    }
  }, [deposits, showTunedToast]);

  const processedWithdrawalTxIdsRef = useRef<Set<string>>(new Set());
  const withdrawalTxInFlightRef = useRef<number>(0);
  const userQuizAttemptsRef = useRef<QuizAttemptResult[]>([]);

  const handleAddWithdrawal = useCallback(async (newWithdrawal: Partial<WithdrawalRequest> & { amount: number }): Promise<{
    success: boolean;
    error?: string;
    withdrawal?: WithdrawalRequest;
  } | undefined> => {
    if (withdrawalTxInFlightRef.current > 0) return;
    const reqAmt = Number(newWithdrawal.amount);
    if (isNaN(reqAmt) || reqAmt < 100 || reqAmt > 5000) {
      const errMsg = reqAmt < 100
        ? 'Minimum withdrawal amount is ₹100.'
        : (reqAmt > 5000 ? 'Maximum withdrawal amount is ₹5000 per request.' : 'Please enter a valid withdrawal amount.');
      showTunedToast(errMsg);
      return { success: false, error: errMsg };
    }

    const currentSnap = userProfileRef.current;
    const preTxBalance = Math.max(0, Number(currentSnap.walletBalance) || 0);
    const resolvedEmail = (newWithdrawal.userEmail || newWithdrawal.email || currentSnap.email || '').trim();
    const resolvedEmailLower = resolvedEmail.toLowerCase();
    const submissionLockKey = resolvedEmailLower || currentSnap.uid || currentSnap.id || 'active_user';
    const eligibilityCheck = contestBackend.validateAndSubmitWithdrawal(
      { ...newWithdrawal, id: '', amount: reqAmt },
      currentSnap.uid || currentSnap.id || '',
      resolvedEmailLower,
      withdrawals,
      currentSnap.totalWonAmount,
      preTxBalance,
      userQuizAttemptsRef.current,
      {
        entryFeesSpentOnWinnings: Math.max(0, Number(currentSnap.winningsSpentOnEntries) || 0)
      }
    );
    if (!eligibilityCheck.success) {
      const errMsg = eligibilityCheck.error || 'Withdrawal validation failed.';
      showTunedToast(errMsg);
      return { success: false, error: errMsg };
    }

    if (reqAmt > preTxBalance) {
      const errMsg = `Insufficient wallet balance. You only have ₹${preTxBalance} available.`;
      showTunedToast(errMsg);
      return { success: false, error: errMsg };
    }

    // Strict idempotency guard: prevent concurrent double-submit or duplicate active pending withdrawal
    if (processedWithdrawalTxIdsRef.current.has(`INFLIGHT::${submissionLockKey}`)) {
      return { success: false, error: 'A withdrawal submission is already in progress. Please wait.' };
    }
    const existingAlreadyRecorded = (withdrawals || []).some((w) => {
      if (!w) return false;
      const wEmail = (w.userEmail || w.email || '').trim().toLowerCase();
      return Boolean(resolvedEmailLower && wEmail === resolvedEmailLower && w.status === 'pending');
    });
    if (existingAlreadyRecorded) {
      return {
        success: false,
        error: 'A withdrawal request is currently pending verification. You cannot submit another withdrawal until the active request is processed.'
      };
    }

    processedWithdrawalTxIdsRef.current.add(`INFLIGHT::${submissionLockKey}`);
    withdrawalTxInFlightRef.current += 1;

    const nowIso = new Date().toISOString();
    // Ignore any client-chosen withdrawal ID; sequential ID is assigned exclusively by trusted backend
    const fullWithdrawal: WithdrawalRequest = {
      ...newWithdrawal,
      id: '',
      requestId: '',
      ownerUid: newWithdrawal.ownerUid || currentSnap.uid || currentSnap.id || '',
      userId: newWithdrawal.userId || currentSnap.id || currentSnap.uid || '',
      userName: newWithdrawal.userName || currentSnap.name,
      userEmail: resolvedEmailLower,
      email: resolvedEmailLower,
      phone: newWithdrawal.phone || currentSnap.mobile,
      accountHolderName: newWithdrawal.accountHolderName || currentSnap.name,
      accountNumber: newWithdrawal.accountNumber || '',
      confirmAccountNumber: newWithdrawal.confirmAccountNumber || newWithdrawal.accountNumber || '',
      ifscCode: newWithdrawal.ifscCode || '',
      amount: reqAmt,
      timestamp: newWithdrawal.timestamp || getCurrentFormattedTimestamp(),
      date: newWithdrawal.date || nowIso.split('T')[0],
      createdAt: newWithdrawal.createdAt || nowIso,
      updatedAt: nowIso,
      status: 'pending',
      walletDeducted: false,
      walletRefunded: false
    };

    try {
      // Execute atomic backend withdrawal transaction + sequential ID allocation FIRST
      const txRes = await submitWithdrawalTransaction(fullWithdrawal, currentSnap);
      if (!txRes.success || !txRes.withdrawal?.id) {
        const errMsg = txRes.error || 'Unable to submit withdrawal request right now. Please try again.';
        showTunedToast(errMsg);
        return { success: false, error: errMsg };
      }

      const assignedId = formatWithdrawalId(txRes.withdrawal.id);
      const finalWth: WithdrawalRequest = {
        ...fullWithdrawal,
        ...txRes.withdrawal,
        id: assignedId,
        requestId: txRes.withdrawal.requestId || assignedId,
        walletDeducted: true,
        walletDeductedAmount: reqAmt,
        walletRefunded: false
      };
      processedWithdrawalTxIdsRef.current.add(finalWth.id);

      const authoritativeBal = txRes.newWalletBalance !== undefined
        ? Math.max(0, Number(txRes.newWalletBalance))
        : Math.max(0, preTxBalance - reqAmt);
      const syncIso = finalWth.updatedAt || new Date().toISOString();

      const syncedProfile: UserProfile = {
        ...userProfileRef.current,
        walletBalance: authoritativeBal,
        updatedAt: syncIso
      };
      lastCloudSyncedUpdatedAtRef.current = syncIso;
      lastSyncedProfileDigestRef.current = buildProfileSyncDigest(syncedProfile);
      setUserProfile(syncedProfile);

      try {
        localStorage.setItem('quizkart_user_profile', JSON.stringify(syncedProfile));
        localStorage.setItem('quizkart_active_pending_withdrawal_id', finalWth.id);
        const cleanEmailLower = resolvedEmail.toLowerCase();
        const existingUsers: UserProfile[] = JSON.parse(localStorage.getItem('quizkart_registered_users') || '[]');
        if (Array.isArray(existingUsers)) {
          const idx = existingUsers.findIndex(
            (u) =>
              (u.email && cleanEmailLower && u.email.toLowerCase() === cleanEmailLower) ||
              (u.id && currentSnap.id && u.id === currentSnap.id)
          );
          if (idx >= 0) {
            existingUsers[idx] = { ...existingUsers[idx], walletBalance: authoritativeBal, updatedAt: syncIso };
            localStorage.setItem('quizkart_registered_users', JSON.stringify(existingUsers));
          }
        }
      } catch {}

      setWithdrawals((prev) => {
        const nextList = [finalWth, ...prev.filter((w) => w && formatWithdrawalId(w.id) !== assignedId && w.id !== finalWth.id)];
        try {
          localStorage.setItem('quizkart_admin_withdrawals', JSON.stringify(nextList));
        } catch {}
        return nextList;
      });

      try {
        const cleanEmail = resolvedEmail.toLowerCase();
        if (cleanEmail) {
          const emailKey = `quizkart_user_withdrawals_permanent_${cleanEmail}`;
          const savedEmailPerm = localStorage.getItem(emailKey);
          const emailList = savedEmailPerm ? JSON.parse(savedEmailPerm) : [];
          if (Array.isArray(emailList)) {
            const updatedEmailList = [finalWth, ...emailList.filter((item: any) => item && formatWithdrawalId(item.id) !== assignedId && item.id !== finalWth.id)];
            localStorage.setItem(emailKey, JSON.stringify(updatedEmailList));
          }
        }
        const savedPerm = localStorage.getItem('quizkart_user_withdrawals_permanent');
        const list = savedPerm ? JSON.parse(savedPerm) : [];
        if (Array.isArray(list)) {
          const updatedPerm = [finalWth, ...list.filter((item: any) => item && formatWithdrawalId(item.id) !== assignedId && item.id !== finalWth.id)];
          localStorage.setItem('quizkart_user_withdrawals_permanent', JSON.stringify(updatedPerm));
        }
      } catch {}

      return { success: true, withdrawal: finalWth };
    } catch (err: any) {
      console.warn('Firestore atomic withdrawal transaction notice:', err);
      const errMsg = err?.message || 'Unable to submit withdrawal request right now. Please try again.';
      showTunedToast(errMsg);
      return { success: false, error: errMsg };
    } finally {
      processedWithdrawalTxIdsRef.current.delete(`INFLIGHT::${submissionLockKey}`);
      withdrawalTxInFlightRef.current = Math.max(0, withdrawalTxInFlightRef.current - 1);
    }
  }, [withdrawals, showTunedToast]);

  // Dynamic Active Deposit QR state synced with Firestore & LocalStorage
  const [activeDepositQr, setActiveDepositQrState] = useState<string>(() => {
    return getActiveDepositQr();
  });

  useEffect(() => {
    fetchDepositQrFromFirestore().then((remoteQr) => {
      if (remoteQr && remoteQr.trim().length > 0) {
        setActiveDepositQrState(remoteQr);
        setActiveDepositQr(remoteQr);
      }
    }).catch(() => {});
  }, []);

  // Global Quiz Timer Firestore Synchronization & Lock Subscription
  useEffect(() => {
    const unsubscribeTimer = subscribeToQuizTimer((remoteTimer) => {
      if (typeof remoteTimer === 'number' && remoteTimer > 0) {
        setGlobalQuizTimer(remoteTimer);
        try {
          localStorage.setItem('quizkart_global_quiz_timer', remoteTimer.toString());
        } catch {}
      }
    });

    return () => {
      unsubscribeTimer();
    };
  }, []);

  const handleUpdateDepositQr = useCallback((newQr: string) => {
    setActiveDepositQrState(newQr);
    setActiveDepositQr(newQr);
  }, []);

  const [lastQuizResult, setLastQuizResult] = useState<QuizAttemptResult | null>(() => {
    try {
      const saved = localStorage.getItem('quizkart_last_result');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // User's Real-time Quiz Attempts (Permanent Historical Records in Firestore)
  const [userQuizAttempts, setUserQuizAttempts] = useState<QuizAttemptResult[]>(() => {
    try {
      const saved = localStorage.getItem('quizkart_user_quiz_attempts');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(a => a && a.attemptId);
        }
      }
    } catch {}
    return [];
  });
  userQuizAttemptsRef.current = userQuizAttempts;

  const reconciledDepositIdsRef = useRef<Set<string>>(new Set());

  // Safe one-time reconciliation for an existing approved (SUCCESS) deposit whose wallet credit was never recorded before this fix
  useEffect(() => {
    if (!isUserAuthenticated || !userProfile?.email || isDemoSeedUser(userProfile)) return;
    if (withdrawalTxInFlightRef.current > 0) return;
    if ((Number(userProfile.walletBalance) || 0) !== 0) return;
    if ((Number(userProfile.quizzesPlayed) || 0) !== 0) return;
    if ((Number(userProfile.totalWonAmount) || 0) !== 0) return;
    if ((userQuizAttempts || []).length > 0) return;

    const cleanEmail = userProfile.email.trim().toLowerCase();
    const targetUid = (userProfile.uid || currentUser?.uid || '').trim();

    const userWithdrawals = (withdrawals || []).filter((w) => {
      if (!w) return false;
      const wEmail = (w.userEmail || w.email || '').trim().toLowerCase();
      const wUid = (w.ownerUid || w.userId || '').trim();
      return (cleanEmail && wEmail === cleanEmail) || (targetUid && wUid === targetUid);
    });
    if (userWithdrawals.length > 0) return;

    const uncreditedApproved = (deposits || []).find((d) => {
      if (!d || !d.id || d.status !== 'approved') return false;
      if (d.walletCredited === true || Boolean(d.creditedAt) || Number(d.walletCreditedAmount || 0) > 0) return false;
      if ((Number(d.amount) || 0) <= 0) return false;
      if (reconciledDepositIdsRef.current.has(d.id)) return false;
      const dEmail = (d.userEmail || d.email || '').trim().toLowerCase();
      const dUid = (d.ownerUid || d.userId || '').trim();
      return (cleanEmail && dEmail === cleanEmail) || (targetUid && dUid === targetUid);
    });

    if (!uncreditedApproved) return;
    reconciledDepositIdsRef.current.add(uncreditedApproved.id);

    reconcileUncreditedApprovedDeposit(uncreditedApproved.id, {
      ownerUid: targetUid,
      userEmail: cleanEmail,
      firestoreDocId: uncreditedApproved.firestoreDocId
    })
      .then((res) => {
        if (res.success && res.credited && res.newWalletBalance !== undefined) {
          const syncedIso = new Date().toISOString();
          setDeposits((prev) =>
            prev.map((item) =>
              item && item.id === uncreditedApproved.id
                ? {
                    ...item,
                    walletCredited: true,
                    walletCreditedAmount: Number(res.creditedAmount ?? item.amount),
                    creditedAt: syncedIso,
                    updatedAt: syncedIso
                  }
                : item
            )
          );
          setUserProfile((prev) => {
            const prevEmail = (prev.email || '').trim().toLowerCase();
            if (prevEmail !== cleanEmail) return prev;
            const updated: UserProfile = {
              ...prev,
              walletBalance: res.newWalletBalance!,
              lastCreditedDepositId: uncreditedApproved.id,
              updatedAt: syncedIso
            };
            try {
              localStorage.setItem('quizkart_user_profile', JSON.stringify(updated));
            } catch {}
            return updated;
          });
        }
      })
      .catch(() => {});
  }, [
    isUserAuthenticated,
    userProfile?.email,
    userProfile?.uid,
    userProfile?.walletBalance,
    userProfile?.quizzesPlayed,
    userProfile?.totalWonAmount,
    currentUser?.uid,
    deposits,
    withdrawals,
    userQuizAttempts
  ]);

  // Subscribe to real-time user quiz attempts from Firestore permanently (all history retained across sessions/devices)
  useEffect(() => {
    const activeTargetUid = currentUser?.uid || userProfile?.uid || userProfile?.id;
    const activeTargetEmail = (userProfile?.email || currentUser?.email || '').trim().toLowerCase();

    if (!activeTargetUid && !activeTargetEmail) return;

    const identifier = {
      ownerUid: activeTargetUid,
      userId: userProfile?.id || activeTargetUid,
      userEmail: activeTargetEmail || undefined
    };

    const unsubscribe = subscribeToUserQuizAttempts(identifier, (cloudAttempts) => {
      if (!cloudAttempts) return;
      let resolvedUniqueRealCount = 0;
      let resolvedSettledWonSum = 0;
      setUserQuizAttempts(prev => {
        const map = new Map<string, QuizAttemptResult>();
        const ingest = (a: QuizAttemptResult) => {
          if (!a || !a.attemptId) return;
          const aEmail = (a.userEmail || '').trim().toLowerCase();
          if (activeTargetEmail && aEmail && aEmail !== activeTargetEmail) return;
          const existing = map.get(a.attemptId);
          if (!existing) {
            map.set(a.attemptId, a);
          } else {
            const preferIncoming =
              (a.settlementStatus === 'settled' && existing.settlementStatus !== 'settled') ||
              ((Number(a.finalPrizeRupees) || 0) > (Number(existing.finalPrizeRupees) || 0));
            map.set(a.attemptId, preferIncoming ? { ...existing, ...a } : { ...a, ...existing });
          }
        };
        prev.forEach(ingest);
        cloudAttempts.forEach(ingest);
        const merged = Array.from(map.values()).sort((a, b) => {
          const timeA = new Date(a.submittedAt || 0).getTime();
          const timeB = new Date(b.submittedAt || 0).getTime();
          return timeB - timeA;
        });

        const uniqueWonKeys = new Set<string>();
        merged.forEach((att) => {
          if (att && !att.isPracticeMode && !(att as any).isDemo && !String(att.attemptId || '').startsWith('ATT-DEMO-')) {
            resolvedUniqueRealCount += 1;
            const wonKey = att.contestId || att.attemptId;
            if (att.rewardType !== 'product' && wonKey && !uniqueWonKeys.has(wonKey) && att.settlementStatus === 'settled') {
              const prize = Number(att.finalPrizeRupees ?? att.rewardAmount ?? 0) || 0;
              if (prize > 0) {
                resolvedSettledWonSum += prize;
                uniqueWonKeys.add(wonKey);
              }
            }
          }
        });

        try {
          localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(merged));
          if (activeTargetEmail) {
            localStorage.setItem(`quizkart_user_quiz_attempts_${activeTargetEmail}`, JSON.stringify(merged));
          }
        } catch {}
        return merged;
      });

      // Keep lifetime QUIZZES PLAYED and TOTAL WON synchronized without altering WALLET CREDITS
      if (resolvedUniqueRealCount > 0 || resolvedSettledWonSum > 0) {
        setUserProfile((prev) => {
          const prevEmail = (prev.email || '').trim().toLowerCase();
          if (activeTargetEmail && prevEmail && prevEmail !== activeTargetEmail) return prev;
          const nextPlayed = Math.max(Number(prev.quizzesPlayed) || 0, resolvedUniqueRealCount);
          const nextTotalWon = Math.max(Number(prev.totalWonAmount) || 0, resolvedSettledWonSum);
          if (nextPlayed === (Number(prev.quizzesPlayed) || 0) && nextTotalWon === (Number(prev.totalWonAmount) || 0)) {
            return prev;
          }
          const updated: UserProfile = {
            ...prev,
            quizzesPlayed: nextPlayed,
            totalWonAmount: nextTotalWon,
            updatedAt: new Date().toISOString()
          };
          try {
            safeSetLocalStorageJson('quizkart_user_profile', updated);
          } catch {}
          return updated;
        });
      }
    });
    return () => unsubscribe();
  }, [currentUser?.uid, userProfile?.uid, userProfile?.id, userProfile?.email]);

  // Listen for background settlement updates (Req 4 & 5)
  useEffect(() => {
    const handleProfileUpdate = (evt?: Event) => {
      try {
        const customDetail = (evt as CustomEvent)?.detail as Partial<UserProfile> | undefined;
        const saved = localStorage.getItem('quizkart_user_profile');
        const parsed: Partial<UserProfile> | null =
          customDetail && typeof customDetail === 'object' && (customDetail.email || customDetail.name || customDetail.id)
            ? customDetail
            : (saved ? JSON.parse(saved) : null);
        if (!parsed || typeof parsed !== 'object') return;
        setUserProfile((prev) => {
          const rawPrevMs = new Date(prev?.updatedAt || 0).getTime();
          const rawNextMs = new Date(parsed?.updatedAt || 0).getTime();
          const prevMs = Number.isFinite(rawPrevMs) ? rawPrevMs : 0;
          const nextMs = Number.isFinite(rawNextMs) ? rawNextMs : 0;
          if (nextMs > 0 && prevMs > 0 && nextMs < prevMs) {
            return prev;
          }
          return {
            ...prev,
            ...parsed
          } as UserProfile;
        });
      } catch {}
    };

    const handleAttemptsUpdate = () => {
      try {
        const saved = localStorage.getItem('quizkart_user_quiz_attempts');
        if (saved) {
          setUserQuizAttempts(JSON.parse(saved));
        }
      } catch {}
    };

    window.addEventListener('quizkart_profile_updated', handleProfileUpdate);
    window.addEventListener('quizkart_attempts_updated', handleAttemptsUpdate);
    return () => {
      window.removeEventListener('quizkart_profile_updated', handleProfileUpdate);
      window.removeEventListener('quizkart_attempts_updated', handleAttemptsUpdate);
    };
  }, []);

  // Auto-settle any pending attempts for contests that have completed or expired
  useEffect(() => {
    const now = Date.now();
    userQuizAttempts.forEach(att => {
      if (att && att.contestId && att.settlementStatus !== 'settled') {
        const contestObj = contests.find(c => c.id === att.contestId);
        const isEnded = 
          contestBackend.isContestSettled(att.contestId) ||
          (contestObj && contestObj.status === 'completed') ||
          (contestObj?.endTime && parseTargetTimestamp(contestObj.endTime) <= now);

        if (isEnded) {
          settleAndDisburseContest(att.contestId);
        }
      }
    });
  }, [contests, userQuizAttempts, settleAndDisburseContest]);

  // Track joined contest IDs per user for dynamic button state (Join Now vs RE - JOIN)
  const [joinedContestKeys, setJoinedContestKeys] = useState<string[]>(() => {
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('quizkart_user_contest_joined_')) {
          keys.push(k.replace('quizkart_user_contest_joined_', ''));
        }
      }
      return keys;
    } catch {
      return [];
    }
  });

  // Dynamic attempt-based participation check for currently active competition:
  // - FIRST ATTEMPT: Returns false ("Join Now") for any newly launched active competition
  // - SUBSEQUENT ATTEMPTS (RE-JOIN): Returns true ("RE - JOIN") if user has already joined/completed an attempt for that specific active competition
  // - Resets fresh (false) for every newly created daily/weekly contest
  const hasUserCompletedCurrentContest = useMemo(() => {
    if (!isUserAuthenticated || !activeContest?.id || !userProfile?.id) return false;
    const canonicalUserId = canonicalizeUserId(userProfile.id);
    const joinKey = `${canonicalUserId}_${activeContest.id}`;

    // 1. User clicked to join / entered arena for this specific active competition
    if (joinedContestKeys.includes(joinKey)) {
      return true;
    }
    try {
      if (localStorage.getItem(`quizkart_user_contest_joined_${joinKey}`) === 'true') {
        return true;
      }
    } catch {}

    // 2. User has a recorded attempt result for this specific competition
    const hasAttempt = userQuizAttempts.some(a => {
      if (!a) return false;
      const matchesUser = (a.userId && canonicalizeUserId(a.userId) === canonicalUserId) || a.userName === userProfile.name;
      if (!matchesUser) return false;

      // Direct match on competition/contest ID; never let another competition's attempt satisfy this contest
      if (a.contestId || a.competitionId) {
        return a.contestId === activeContest.id || a.competitionId === activeContest.id;
      }

      // Legacy fallback title match only when attempt has no explicit contestId
      if (activeContest.title && a.title === activeContest.title) {
        if (activeContest.activatedAt) {
          const actTime = new Date(activeContest.activatedAt).getTime();
          const subTime = new Date(a.submittedAt || 0).getTime();
          if (subTime >= actTime - 60000) return true;
        } else if (activeContest.createdAt) {
          const createTime = new Date(activeContest.createdAt).getTime();
          const subTime = new Date(a.submittedAt || 0).getTime();
          if (subTime >= createTime - 60000) return true;
        }
      }
      return false;
    });

    return hasAttempt;
  }, [isUserAuthenticated, activeContest, userProfile, joinedContestKeys, userQuizAttempts]);

  // Strictly map User ID only to its assigned questions configured in the Admin Panel
  // First Join ("Join Now"): loads designated pre-allocated block (Rule 4)
  // Re-Join ("RE - JOIN"): loads dynamically allocated unassigned block / dynamic block (Rule 5 & 6)
  const userAssignedQuestions = useMemo(() => {
    return getAssignedQuestionsForUser(userProfile?.id, quizQuestions, hasUserCompletedCurrentContest);
  }, [userProfile?.id, quizQuestions, hasUserCompletedCurrentContest]);

  // Save changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('quizkart_today_prize', JSON.stringify(todayPrize));
    } catch {}
  }, [todayPrize]);

  useEffect(() => {
    questionPoolManager.loadAllQuestions([]).then((loaded) => {
      if (Array.isArray(loaded)) {
        const sanitized = sanitizeAndEnsureInitialBlockMapping(loaded);
        setQuizQuestions(sanitized);
      }
    });
  }, []);

  useEffect(() => {
    questionPoolManager.saveAllQuestions(quizQuestions).catch(() => {});
  }, [quizQuestions]);

  useEffect(() => {
    try {
      safeSetLocalStorageJson('quizkart_user_profile', userProfile);
      if (userProfile && userProfile.email && !isDemoSeedUser(userProfile)) {
        const rawUsers = localStorage.getItem('quizkart_registered_users');
        const parsedList: UserProfile[] = rawUsers ? JSON.parse(rawUsers) : [];
        const list = Array.isArray(parsedList) ? parsedList.filter((u) => u && !isDemoSeedUser(u)) : [];
        const idx = list.findIndex(
          (u) =>
            u &&
            ((u.email && u.email.toLowerCase() === userProfile.email.toLowerCase()) ||
              (u.id && userProfile.id && u.id === userProfile.id))
        );
        const userProfileId = (userProfile.id && /^(?:QK-)?USR-\d+$/i.test(userProfile.id))
          ? (userProfile.id.startsWith('QK-') ? userProfile.id : `QK-${userProfile.id}`)
          : (userProfile.customUserId && /^(?:QK-)?USR-\d+$/i.test(userProfile.customUserId))
          ? (userProfile.customUserId.startsWith('QK-') ? userProfile.customUserId : `QK-${userProfile.customUserId}`)
          : '';
        const existingListId = (idx >= 0 && list[idx] && (list[idx].customUserId || list[idx].id))
          ? (((list[idx].customUserId || list[idx].id)!.startsWith('QK-') ? (list[idx].customUserId || list[idx].id)! : `QK-${list[idx].customUserId || list[idx].id}`))
          : '';
        // Prioritize active sequential ID (e.g., QK-USR-1011) over outdated cached list ID (e.g., QK-USR-1009)
        const resolvedId = userProfileId || existingListId || userProfile.customUserId || userProfile.id || '';

        if (idx >= 0) {
          list[idx] = {
            ...list[idx],
            ...userProfile,
            id: resolvedId,
            customUserId: resolvedId,
            registrationDate: list[idx].registrationDate || userProfile.registrationDate || getCurrentFormattedTimestamp(),
            passwordStatus:
              userProfile.passwordStatus && !userProfile.passwordStatus.includes('••••') && !userProfile.passwordStatus.includes('Secured')
                ? userProfile.passwordStatus
                : list[idx].passwordStatus && !list[idx].passwordStatus.includes('••••') && !list[idx].passwordStatus.includes('Secured')
                ? list[idx].passwordStatus
                : 'player@123'
          };
        } else {
          list.push({
            ...userProfile,
            id: resolvedId,
            customUserId: resolvedId
          });
        }
        safeSetLocalStorageJson('quizkart_registered_users', compactRegisteredUsersForLocalCache(list));
        window.dispatchEvent(new Event('quizkart_users_updated'));
      }
    } catch {}
  }, [userProfile]);

  useEffect(() => {
    try {
      localStorage.setItem('quizkart_leaderboard', JSON.stringify(leaderboard));
    } catch {}
  }, [leaderboard]);

  useEffect(() => {
    try {
      localStorage.setItem('quizkart_pool', JSON.stringify(poolData));
    } catch {}
  }, [poolData]);

  useEffect(() => {
    try {
      localStorage.setItem('quizkart_global_quiz_timer', globalQuizTimer.toString());
    } catch {}
  }, [globalQuizTimer]);

  useEffect(() => {
    try {
      if (lastQuizResult) {
        localStorage.setItem('quizkart_last_result', JSON.stringify(lastQuizResult));
      }
    } catch {}
  }, [lastQuizResult]);

  // Firebase Auth listener and Cloud Profile synchronization
  useEffect(() => {
    const resolveCanonicalUserId = (email?: string, fallbackId?: string): { id: string; userNumber: number } => {
      const cleanEmail = (email || '').trim().toLowerCase();
      try {
        const raw = localStorage.getItem('quizkart_registered_users');
        const parsed: UserProfile[] = raw ? JSON.parse(raw) : [];
        const list = Array.isArray(parsed) ? parsed.filter((u) => u && !isDemoSeedUser(u)) : [];
        if (cleanEmail) {
          const match = list.find((u) => u && u.email && u.email.trim().toLowerCase() === cleanEmail);
          if (match && (match.customUserId || match.id) && /^(?:QK-)?USR-\d+$/i.test(match.customUserId || match.id || '')) {
            const rawId = (match.customUserId || match.id)!.trim().toUpperCase();
            const idStr = rawId.startsWith('QK-') ? rawId : `QK-${rawId}`;
            const num = match.userNumber || extractNumericUserNumber(match);
            return { id: idStr, userNumber: num < 999999 ? num : 1001 };
          }
        }
      } catch {}
      if (fallbackId && /^(?:QK-)?USR-\d+$/i.test(fallbackId.trim())) {
        const raw = fallbackId.trim().toUpperCase();
        const idStr = raw.startsWith('QK-') ? raw : `QK-${raw}`;
        const match = idStr.match(/(\d+)/);
        const num = match ? parseInt(match[1], 10) : 1001;
        return { id: idStr, userNumber: num };
      }
      return { id: '', userNumber: 0 };
    };

    const unsubscribe = subscribeToAuth(async (user) => {
      setCurrentUser(user);
      if (user) {
        const isAdminAuthSession = (() => {
          try {
            return (
              (user.email || '').trim().toLowerCase() === AUTHORIZED_ADMIN_EMAIL &&
              (sessionStorage.getItem('quizkart_admin_authenticated') === 'true' ||
                localStorage.getItem('quizkart_admin_authenticated') === 'true')
            );
          } catch {
            return false;
          }
        })();
        if (isAdminAuthSession) {
          return;
        }
        try {
          let localSaved: Partial<UserProfile> = {};
          try {
            localSaved = JSON.parse(localStorage.getItem('quizkart_user_profile') || '{}');
          } catch {}

          // 1. Fetch live Firestore user profile from users/{user.uid} as the single source of truth
          const remoteProfile = await fetchUserProfile(user.uid, user.email || undefined);

          if (remoteProfile && (remoteProfile.customUserId || remoteProfile.id) && /^(?:QK-)?USR-\d+$/i.test(remoteProfile.customUserId || remoteProfile.id || '')) {
            // Existing registered user: strictly lock and preserve their assigned sequential ID from live Firestore!
            const canonicalId = (remoteProfile.customUserId || remoteProfile.id)!.trim().toUpperCase();
            const normalizedId = canonicalId.startsWith('QK-') ? canonicalId : `QK-${canonicalId}`;
            const userNum = remoteProfile.userNumber || extractNumericUserNumber(remoteProfile);

            setUserProfile(prev => {
              const resolvedEmail = (remoteProfile.email || user.email || localSaved.email || prev.email || '').trim().toLowerCase();
              const sameLocalUser = Boolean(localSaved.email && localSaved.email.trim().toLowerCase() === resolvedEmail);
              const toValidMs = (v: any) => {
                const t = new Date(v || 0).getTime();
                return Number.isFinite(t) ? t : 0;
              };
              const remoteUpdatedMs = toValidMs((remoteProfile as any).updatedAt);
              const localUpdatedMs = toValidMs((localSaved as any).updatedAt);
              const hasNewRemoteDepositCredit = Boolean(
                (remoteProfile as any).lastCreditedDepositId &&
                (remoteProfile as any).lastCreditedDepositId !== (localSaved as any).lastCreditedDepositId
              );
              const resolvedWalletBalance =
                remoteProfile.walletBalance !== undefined && (!sameLocalUser || remoteUpdatedMs >= localUpdatedMs || hasNewRemoteDepositCredit)
                  ? Math.max(0, Number(remoteProfile.walletBalance))
                  : (sameLocalUser && localSaved.walletBalance !== undefined ? Math.max(0, Number(localSaved.walletBalance)) : Math.max(0, Number(remoteProfile.walletBalance ?? prev.walletBalance ?? 0)));
              const resolvedTotalWon = Math.max(
                Number(remoteProfile.totalWonAmount) || 0,
                sameLocalUser ? (Number(localSaved.totalWonAmount) || 0) : 0
              );

              const remoteIsNewerOrEqual = !sameLocalUser || remoteUpdatedMs >= localUpdatedMs;
              const merged: UserProfile = {
                ...prev,
                ...(remoteIsNewerOrEqual ? (sameLocalUser ? localSaved : {}) : remoteProfile),
                ...(remoteIsNewerOrEqual ? remoteProfile : localSaved),
                id: normalizedId,
                customUserId: normalizedId,
                userNumber: userNum < 999999 ? userNum : (normalizedId.match(/(\d+)/) ? parseInt(normalizedId.match(/(\d+)/)![1], 10) : undefined),
                uid: user.uid,
                name: (remoteIsNewerOrEqual
                  ? (remoteProfile.name || (sameLocalUser ? localSaved.name : ''))
                  : ((sameLocalUser ? localSaved.name : '') || remoteProfile.name)) || user.displayName || prev.name,
                email: resolvedEmail,
                avatarUrl: (remoteIsNewerOrEqual
                  ? (remoteProfile.avatarUrl || (sameLocalUser ? localSaved.avatarUrl : ''))
                  : ((sameLocalUser ? localSaved.avatarUrl : '') || remoteProfile.avatarUrl)) || user.photoURL || prev.avatarUrl,
                mobile: (remoteIsNewerOrEqual
                  ? (remoteProfile.mobile || (sameLocalUser ? localSaved.mobile : ''))
                  : ((sameLocalUser ? localSaved.mobile : '') || remoteProfile.mobile)) || prev.mobile,
                countryCode: (remoteIsNewerOrEqual
                  ? (remoteProfile.countryCode || (sameLocalUser ? localSaved.countryCode : ''))
                  : ((sameLocalUser ? localSaved.countryCode : '') || remoteProfile.countryCode)) || prev.countryCode || '+91',
                walletBalance: resolvedWalletBalance,
                totalWonAmount: resolvedTotalWon,
                isRegistered: true
              };
              try {
                safeSetLocalStorageJson('quizkart_user_profile', merged);
              } catch {}
              return merged;
            });
          } else {
            // New user registration via Google Sign-In or user without Firestore ID:
            // Check if local cache has an authentic, verified ID matching this exact user/email
            const resolvedEmail = (
              user.email ||
              (localSaved.uid === user.uid ? localSaved.email : '') ||
              userProfile.email ||
              ''
            ).trim().toLowerCase();
            const isSameLocalSavedUser = Boolean(
              (localSaved.uid && localSaved.uid === user.uid) ||
              (resolvedEmail && localSaved.email && localSaved.email.trim().toLowerCase() === resolvedEmail)
            );
            const existingResolved = resolveCanonicalUserId(
              resolvedEmail,
              isSameLocalSavedUser ? (localSaved.customUserId || localSaved.id) : undefined
            );

            let canonicalId = existingResolved.id;
            let userNum = existingResolved.userNumber;

            if (!canonicalId || !/^(?:QK-)?USR-\d+$/i.test(canonicalId)) {
              // Execute atomic backend/Firestore transaction to allocate next sequential user number and bind customUserId to their doc
              const assigned = await assignSequentialUserIdViaTransaction(
                user.uid,
                resolvedEmail
              );
              canonicalId = assigned.customUserId;
              userNum = assigned.userNumber;
            }

            const nowIso = new Date().toISOString();
            const initialSync: UserProfile = {
              ...userProfile,
              ...localSaved,
              id: canonicalId,
              customUserId: canonicalId,
              userNumber: userNum,
              uid: user.uid,
              name: localSaved.name || user.displayName || userProfile.name,
              email: resolvedEmail,
              avatarUrl: localSaved.avatarUrl || user.photoURL || userProfile.avatarUrl,
              countryCode: localSaved.countryCode || userProfile.countryCode || '+91',
              createdAt: localSaved.createdAt || nowIso,
              registrationDate: (localSaved.registrationDate || nowIso.split('T')[0]).split('|')[0].trim(),
              status: 'active',
              isRegistered: true,
              updatedAt: nowIso
            };
            setUserProfile(initialSync);
            try {
              localStorage.setItem('quizkart_user_profile', JSON.stringify(initialSync));
            } catch {}
            await syncUserProfile(initialSync);

            // Preserve referral attribution & ensure referral code for brand-new Google Sign-In users
            void (async () => {
              const codeRes = await ensureUserReferralCodeViaBackend({
                uid: user.uid,
                email: resolvedEmail,
                customUserId: canonicalId
              });
              if (codeRes?.referrals) {
                setUserProfile((prev) => {
                  if (!prev || (prev.uid !== user.uid && (prev.email || '').toLowerCase() !== resolvedEmail)) return prev;
                  const next = { ...prev, referrals: codeRes.referrals };
                  try {
                    localStorage.setItem('quizkart_user_profile', JSON.stringify(next));
                  } catch {}
                  return next;
                });
              }
              try {
                const pendingRef = (localStorage.getItem('quizkart_pending_referral_code') || '')
                  .trim()
                  .toUpperCase()
                  .replace(/[^A-Z0-9_-]/g, '');
                if (pendingRef) {
                  const bindRes = await bindReferralRelationViaBackend({
                    referralCode: pendingRef,
                    referredUid: user.uid,
                    referredEmail: resolvedEmail,
                    referredMobile: initialSync.mobile,
                    referredName: initialSync.name,
                    isNewRegistration: true
                  });
                  if (bindRes.bound) {
                    localStorage.removeItem('quizkart_pending_referral_code');
                  }
                } else {
                  await closeReferralClaimWindowViaBackend({
                    uid: user.uid,
                    email: resolvedEmail
                  });
                }
              } catch {}
            })();
          }
        } catch (err) {
          console.warn('Firebase profile sync notice:', err);
        }
      }
    });

    return () => unsubscribe();
  }, []);

  // Fetch Questions & Leaderboard from Firestore
  useEffect(() => {
    async function loadCloudData() {
      try {
        const deletedSet = questionPoolManager.getDeletedQuestionIds();
        const cloudQuestions = await fetchQuestionsFromFirestore();
        const cleanCloud = (cloudQuestions || []).filter(
          (q): q is Question => Boolean(q && q.id != null && !deletedSet.has(Number(q.id)) && !isOldMockQuestion(q))
        );

        setQuizQuestions(currentLocal => {
          const cleanLocal = (currentLocal || []).filter(
            q => q && q.id != null && !deletedSet.has(Number(q.id)) && !isOldMockQuestion(q)
          );

          // Merge by ID: cleanLocal takes precedence for newly imported/custom questions
          const map = new Map<number, Question>();
          for (const q of cleanCloud) {
            map.set(Number(q.id), q);
          }
          for (const q of cleanLocal) {
            map.set(Number(q.id), q);
          }

          const merged = Array.from(map.values()).sort((a, b) => Number(a.id) - Number(b.id));

          if (merged.length > 0) {
            questionPoolManager.saveAllQuestions(merged).catch(() => {});
            return merged;
          }
          return cleanLocal;
        });
      } catch (err) {
        console.warn('Firestore questions load notice:', err);
      }
    }

    loadCloudData();
  }, []);

  // Complete Registration / Login Handler (Dynamic State Logic for New User vs Returning Logged-In User)
  const handleCompleteSignUp = useCallback(async (userData: {
    email: string;
    password?: string;
    name: string;
    mobile: string;
    countryCode?: string;
    avatarUrl?: string;
    isExistingLogin?: boolean;
    referralCode?: string;
  }) => {
    const nowIso = new Date().toISOString();
    const todayDateOnly = nowIso.split('T')[0];
    let existingUsers: UserProfile[] = [];
    try {
      const raw = localStorage.getItem('quizkart_registered_users');
      const parsed = raw ? JSON.parse(raw) : [];
      existingUsers = Array.isArray(parsed) ? parsed.filter((u) => u && !isDemoSeedUser(u)) : [];
    } catch {
      existingUsers = [];
    }

    // Ensure current real userProfile is saved in existingUsers before switching
    if (userProfile && userProfile.email && !isDemoSeedUser(userProfile)) {
      const currentIdx = existingUsers.findIndex(
        (u) =>
          u &&
          ((u.id && userProfile.id && u.id === userProfile.id) ||
            (u.email && u.email.toLowerCase() === userProfile.email.toLowerCase()))
      );
      if (currentIdx >= 0) {
        existingUsers[currentIdx] = {
          ...existingUsers[currentIdx],
          ...userProfile,
          registrationDate: (existingUsers[currentIdx].registrationDate || userProfile.registrationDate || todayDateOnly).split('|')[0].trim(),
          passwordStatus:
            userProfile.passwordStatus && !userProfile.passwordStatus.includes('••••') && !userProfile.passwordStatus.includes('Secured')
              ? userProfile.passwordStatus
              : existingUsers[currentIdx].passwordStatus || 'player@123'
        };
      }
      try {
        localStorage.setItem(
          `quizkart_user_quiz_attempts_${userProfile.email.toLowerCase()}_${(userProfile.name || '').toLowerCase()}`,
          JSON.stringify(userQuizAttempts)
        );
      } catch {}
    }

    const cleanInputEmail = userData.email.trim().toLowerCase();
    const cleanInputMobile = userData.mobile.replace(/\D/g, '');
    const isCurrentUserMatching = Boolean(
      currentUser &&
      (!currentUser.email || currentUser.email.trim().toLowerCase() === cleanInputEmail)
    );
    const matchedFirebaseUid = isCurrentUserMatching && currentUser?.uid ? currentUser.uid : '';

    // Match returning real user by email from local registry and live Firestore
    const existingMatch = existingUsers.find((u) => {
      if (!u) return false;
      const uEmail = (u.email || '').trim().toLowerCase();
      return uEmail === cleanInputEmail;
    });

    let remoteUser: Partial<UserProfile> | null = null;
    let remoteLookupErrCode: string | undefined;
    try {
      const lookupRes = await fetchUserProfileWithStatus(matchedFirebaseUid || existingMatch?.uid || '', cleanInputEmail);
      if (lookupRes.profile && !(lookupRes.profile as any).isDeleted && (lookupRes.profile as any).status !== 'deleted') {
        remoteUser = lookupRes.profile;
      } else if (lookupRes.errorCode) {
        remoteLookupErrCode = lookupRes.errorCode;
      }
    } catch {}

    const plainPassword =
      userData.password && userData.password.trim()
        ? userData.password.trim()
        : (remoteUser?.passwordStatus &&
          !remoteUser.passwordStatus.includes('••••') &&
          !remoteUser.passwordStatus.includes('Secured')
          ? remoteUser.passwordStatus
          : existingMatch?.passwordStatus &&
            !existingMatch.passwordStatus.includes('••••') &&
            !existingMatch.passwordStatus.includes('Secured')
          ? existingMatch.passwordStatus
          : 'player@123');

    let updatedProfile: UserProfile;
    const remoteMatchUpdatedMs = (() => {
      const t = new Date((remoteUser as any)?.updatedAt || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    })();
    const localMatchUpdatedMs = (() => {
      const t = new Date((existingMatch as any)?.updatedAt || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    })();
    const baseMatch = (existingMatch || remoteUser)
      ? (remoteUser && (!existingMatch || remoteMatchUpdatedMs >= localMatchUpdatedMs)
          ? ({ ...(existingMatch || {}), ...remoteUser, avatarUrl: remoteUser.avatarUrl || existingMatch?.avatarUrl } as Partial<UserProfile>)
          : ({ ...(remoteUser || {}), ...(existingMatch || {}), avatarUrl: existingMatch?.avatarUrl || remoteUser?.avatarUrl } as Partial<UserProfile>))
      : null;

    // Duplicate registration protection: never create a duplicate account or overwrite existing user if new registration attempted for an existing email
    if (userData.isExistingLogin === false && baseMatch && baseMatch.isRegistered !== false) {
      throw new Error('An account with this email already exists. Please sign in instead.');
    }
    if (userData.isExistingLogin === false && !baseMatch && remoteLookupErrCode === 'resource-exhausted') {
      throw new Error('Registration server quota limit reached. Please try again later.');
    }

    const isExistingLoginFlow = Boolean(userData.isExistingLogin || baseMatch);

    if (baseMatch) {
      const existingId = baseMatch.customUserId || baseMatch.id || '';
      const userNum = baseMatch.userNumber || extractNumericUserNumber(baseMatch);
      let canonicalId = (existingId && /^(?:QK-)?USR-\d+$/i.test(existingId))
        ? (existingId.startsWith('QK-') ? existingId : `QK-${existingId}`)
        : (userNum < 999999 ? `QK-USR-${userNum}` : '');
      let finalUserNumber = userNum < 999999 ? userNum : (canonicalId.match(/(\d+)/) ? parseInt(canonicalId.match(/(\d+)/)![1], 10) : 0);

      const resolvedExistingUid = matchedFirebaseUid ||
        (baseMatch.uid && !baseMatch.uid.startsWith('QK-USR-') ? baseMatch.uid : '') ||
        `usr_${cleanInputEmail.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

      if (!canonicalId) {
        if (isExistingLoginFlow) {
          canonicalId = resolvedExistingUid;
          finalUserNumber = 0;
        } else {
          const assigned = await assignSequentialUserIdViaTransaction(
            resolvedExistingUid,
            cleanInputEmail
          );
          canonicalId = assigned.customUserId;
          finalUserNumber = assigned.userNumber;
        }
      }

      const remoteUpdatedMs = remoteMatchUpdatedMs;
      const localUpdatedMs = localMatchUpdatedMs;
      const hasNewRemoteDepositCredit = Boolean(
        (remoteUser as any)?.lastCreditedDepositId &&
        (remoteUser as any).lastCreditedDepositId !== (existingMatch as any)?.lastCreditedDepositId
      );
      const resolvedWalletBalance =
        remoteUser?.walletBalance !== undefined && (!existingMatch || remoteUpdatedMs >= localUpdatedMs || hasNewRemoteDepositCredit)
          ? Number(remoteUser.walletBalance)
          : (existingMatch?.walletBalance ?? remoteUser?.walletBalance ?? 0);
      const resolvedTotalWon = Math.max(
        Number(remoteUser?.totalWonAmount) || 0,
        Number(existingMatch?.totalWonAmount) || 0
      );
      const resolvedCreatedAt =
        baseMatch.createdAt ||
        (baseMatch.registrationDate && baseMatch.registrationDate.includes('T') ? baseMatch.registrationDate : undefined) ||
        nowIso;
      const resolvedUpdatedAt =
        (remoteUpdatedMs >= localUpdatedMs ? (remoteUser as any)?.updatedAt : (existingMatch as any)?.updatedAt) ||
        nowIso;

      // RETURNING LOGGED-IN USER: Persist and load their actual real-time database state without resetting
      updatedProfile = {
        ...baseMatch,
        id: canonicalId,
        customUserId: canonicalId,
        userNumber: finalUserNumber,
        uid: resolvedExistingUid,
        name: baseMatch.name || userData.name.trim(),
        mobile: baseMatch.mobile || cleanInputMobile,
        countryCode: baseMatch.countryCode || userData.countryCode || '+91',
        email: cleanInputEmail || (baseMatch.email || userData.email).trim().toLowerCase(),
        avatarUrl: baseMatch.avatarUrl || userData.avatarUrl,
        address: baseMatch.address || {
          fullName: baseMatch.name || userData.name.trim(),
          phoneNumber: baseMatch.mobile || cleanInputMobile,
          streetAddress: '',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001'
        },
        upiId: baseMatch.upiId || '',
        walletBalance: resolvedWalletBalance,
        totalWonAmount: resolvedTotalWon,
        quizzesPlayed: Math.max(Number(remoteUser?.quizzesPlayed) || 0, Number(existingMatch?.quizzesPlayed) || 0),
        productsWonCount: Math.max(Number(remoteUser?.productsWonCount) || 0, Number(existingMatch?.productsWonCount) || 0),
        isRegistered: true,
        isBlocked: baseMatch.isBlocked ?? false,
        status: baseMatch.isBlocked ? 'blocked' : (baseMatch.status || 'active'),
        registrationDate: (baseMatch.registrationDate || todayDateOnly).split('|')[0].trim().split('T')[0].trim(),
        createdAt: resolvedCreatedAt,
        updatedAt: resolvedUpdatedAt,
        passwordStatus: plainPassword,
        hasPassword: true
      };

      // Restore returning user's quiz attempts strictly isolated by email/ownerUid from localStorage & Firestore
      try {
        const savedUserAttempts = localStorage.getItem(`quizkart_user_quiz_attempts_${cleanInputEmail}`) ||
          localStorage.getItem(`quizkart_user_quiz_attempts_${updatedProfile.email.toLowerCase()}_${updatedProfile.name.toLowerCase()}`);
        if (savedUserAttempts) {
          const parsedAttempts = JSON.parse(savedUserAttempts);
          if (Array.isArray(parsedAttempts) && parsedAttempts.length > 0) {
            setUserQuizAttempts(parsedAttempts);
            localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(parsedAttempts));
            const lastAtt = parsedAttempts[0];
            if (lastAtt && (lastAtt.userId === updatedProfile.id || lastAtt.userName === updatedProfile.name)) {
              setLastQuizResult(lastAtt);
            }
          }
        }
      } catch {}

      // Always restore user's permanent historical quiz attempts from Firestore
      const targetIdentifier = {
        ownerUid: updatedProfile.uid || updatedProfile.id,
        userId: updatedProfile.id,
        userEmail: cleanInputEmail
      };
      fetchUserQuizAttemptsFromFirestore(targetIdentifier).then(cloudAttempts => {
        if (cloudAttempts && cloudAttempts.length > 0) {
          setUserQuizAttempts(prev => {
            const map = new Map<string, QuizAttemptResult>();
            prev.forEach(a => { if (a && a.attemptId) map.set(a.attemptId, a); });
            cloudAttempts.forEach(a => { if (a && a.attemptId) map.set(a.attemptId, a); });
            const merged = Array.from(map.values()).sort((a, b) => {
              const timeA = new Date(a.submittedAt || 0).getTime();
              const timeB = new Date(b.submittedAt || 0).getTime();
              return timeB - timeA;
            });
            try {
              localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(merged));
              localStorage.setItem(`quizkart_user_quiz_attempts_${cleanInputEmail}`, JSON.stringify(merged));
            } catch {}
            if (merged.length > 0) {
              setLastQuizResult(merged[0]);
            }
            return merged;
          });
        }
      }).catch(() => {});
    } else {
      // NEW USER REGISTRATION: Permanent owner UID + atomic sequential ID allocated via Firestore runTransaction()
      const generatedUid = matchedFirebaseUid || (
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `usr_${crypto.randomUUID()}`
          : `usr_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      );
      const assigned = await assignSequentialUserIdViaTransaction(
        generatedUid,
        cleanInputEmail
      );
      const sequentialId = assigned.customUserId;
      const nextSeqNum = assigned.userNumber;
      updatedProfile = {
        id: sequentialId,
        customUserId: sequentialId,
        userNumber: nextSeqNum,
        uid: generatedUid,
        name: userData.name.trim(),
        mobile: cleanInputMobile,
        countryCode: userData.countryCode || '+91',
        email: cleanInputEmail,
        avatarUrl: userData.avatarUrl || DEFAULT_USER_PROFILE.avatarUrl,
        address: {
          fullName: userData.name.trim(),
          phoneNumber: cleanInputMobile,
          streetAddress: '',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001'
        },
        upiId: '',
        walletBalance: 0,
        quizzesPlayed: 0,
        totalWonAmount: 0,
        productsWonCount: 0,
        isRegistered: true,
        isBlocked: false,
        status: 'active',
        registrationDate: todayDateOnly,
        createdAt: nowIso,
        updatedAt: nowIso,
        passwordStatus: plainPassword,
        hasPassword: true
      };

      // Clean slate initialization for brand new user accounts: completely empty transaction histories (₹0 Deposits, 0 Withdrawals)
      setUserQuizAttempts([]);
      setLastQuizResult(null);
      try {
        if (!localStorage.getItem(`quizkart_user_deposits_permanent_${cleanInputEmail}`)) {
          localStorage.setItem(`quizkart_user_deposits_permanent_${cleanInputEmail}`, JSON.stringify([]));
        }
        if (!localStorage.getItem(`quizkart_user_withdrawals_permanent_${cleanInputEmail}`)) {
          localStorage.setItem(`quizkart_user_withdrawals_permanent_${cleanInputEmail}`, JSON.stringify([]));
        }
        localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify([]));
        localStorage.removeItem('quizkart_last_result');
        localStorage.removeItem('quizkart_active_pending_withdrawal_id');
      } catch {}
    }

    if (!isExistingLoginFlow) {
      // NEW USER REGISTRATION: Persist complete registration record in Firestore BEFORE marking registration complete in UI
      await syncUserProfile(updatedProfile, { throwOnError: true });
      setUserProfile(updatedProfile);
      setIsUserAuthenticated(true);
      setIsAuthModalOpen(false);
    } else {
      // EXISTING USER SIGN-IN: Authenticate immediately and sync updates non-blockingly so quota never breaks returning login
      syncUserProfile(updatedProfile, { isExistingLogin: true }).catch(() => {});
      setUserProfile(updatedProfile);
      setIsUserAuthenticated(true);
      setIsAuthModalOpen(false);
    }
    try {
      localStorage.setItem('quizkart_user_profile', JSON.stringify(updatedProfile));
      localStorage.setItem('quizkart_profile_manually_saved', 'true');
      localStorage.setItem('quizkart_is_authenticated', 'true');

      const matchIdx = existingUsers.findIndex((u) => {
        if (!u) return false;
        if (existingMatch && u.id === existingMatch.id) return true;
        return (u.email || '').toLowerCase() === updatedProfile.email.toLowerCase();
      });

      if (matchIdx >= 0) {
        existingUsers[matchIdx] = updatedProfile;
      } else {
        existingUsers.push(updatedProfile);
      }
      safeSetLocalStorageJson('quizkart_registered_users', compactRegisteredUsersForLocalCache(existingUsers));
    } catch {}

    setCurrentTab('home');
    handleShowNotice(`Welcome ${updatedProfile.name}!`);

    // Ensure unique permanent referral code on backend & validate pending ?ref= invite on new registration
    const targetEmail = updatedProfile.email;
    const targetUid = updatedProfile.uid;
    const targetCustomId = updatedProfile.customUserId || updatedProfile.id;
    const targetMobile = updatedProfile.mobile;
    const targetName = updatedProfile.name;
    const shouldBindPendingRef = !isExistingLoginFlow;
    const submittedCode = String(userData.referralCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');

    void (async () => {
      const codeRes = await ensureUserReferralCodeViaBackend({
        uid: targetUid,
        email: targetEmail,
        customUserId: targetCustomId
      });
      if (codeRes?.referrals) {
        setUserProfile((prev) => {
          if (!prev || (prev.email || '').toLowerCase() !== (targetEmail || '').toLowerCase()) return prev;
          const next = { ...prev, referrals: codeRes.referrals };
          try {
            localStorage.setItem('quizkart_user_profile', JSON.stringify(next));
          } catch {}
          return next;
        });
      }
      if (shouldBindPendingRef) {
        try {
          const pendingRef =
            submittedCode ||
            (localStorage.getItem('quizkart_pending_referral_code') || '')
              .trim()
              .toUpperCase()
              .replace(/[^A-Z0-9_-]/g, '');
          if (pendingRef) {
            const bindRes = await bindReferralRelationViaBackend({
              referralCode: pendingRef,
              referredUid: targetUid,
              referredEmail: targetEmail,
              referredMobile: targetMobile,
              referredName: targetName,
              isNewRegistration: true
            });
            if (bindRes.bound) {
              localStorage.removeItem('quizkart_pending_referral_code');
            }
          } else {
            await closeReferralClaimWindowViaBackend({
              uid: targetUid,
              email: targetEmail
            });
          }
        } catch {}
      }
    })();
  }, [userProfile, currentUser, handleShowNotice, userQuizAttempts, quizQuestions]);

  // Dedicated profile update handler with synchronous localStorage & cloud persistence
  const handleUpdateProfile = useCallback((
    updatedRaw: UserProfile,
    options?: { skipCloudProfileSync?: boolean; previousEmail?: string }
  ) => {
    const previousEmail = (options?.previousEmail || userProfileRef.current?.email || '').trim().toLowerCase();
    const nowIso = updatedRaw.updatedAt || new Date().toISOString();
    const cleanUpdatedEmail = (updatedRaw.email || '').trim().toLowerCase();
    const updated: UserProfile = {
      ...updatedRaw,
      email: cleanUpdatedEmail || updatedRaw.email,
      updatedAt: nowIso
    };

    // 1. Persist localStorage caches FIRST so any listener reading storage gets fresh profile data immediately
    try {
      safeSetLocalStorageJson('quizkart_user_profile', updated);
      localStorage.setItem('quizkart_profile_manually_saved', 'true');

      const existingUsers: UserProfile[] = JSON.parse(localStorage.getItem('quizkart_registered_users') || '[]');
      if (Array.isArray(existingUsers)) {
        const idx = existingUsers.findIndex(
          (u) =>
            u &&
            ((u.uid && updated.uid && u.uid === updated.uid) ||
              (u.id && updated.id && u.id === updated.id) ||
              (u.email && cleanUpdatedEmail && u.email.trim().toLowerCase() === cleanUpdatedEmail) ||
              (u.email && previousEmail && u.email.trim().toLowerCase() === previousEmail))
        );
        if (idx >= 0) {
          existingUsers[idx] = { ...existingUsers[idx], ...updated };
        } else {
          existingUsers.push(updated);
        }
        safeSetLocalStorageJson('quizkart_registered_users', compactRegisteredUsersForLocalCache(existingUsers));
      }

      if (previousEmail && cleanUpdatedEmail && previousEmail !== cleanUpdatedEmail) {
        try {
          const oldAttemptsKey = `quizkart_user_quiz_attempts_${previousEmail}`;
          const newAttemptsKey = `quizkart_user_quiz_attempts_${cleanUpdatedEmail}`;
          const oldAtt = localStorage.getItem(oldAttemptsKey);
          if (oldAtt && !localStorage.getItem(newAttemptsKey)) {
            localStorage.setItem(newAttemptsKey, oldAtt);
          }
        } catch {}
      }
    } catch {}

    // 2. Update authoritative React userProfile state & ref immediately
    userProfileRef.current = updated;
    if (options?.skipCloudProfileSync) {
      lastCloudSyncedUpdatedAtRef.current = nowIso;
    }
    setUserProfile(updated);

    const primaryOwnerUid = auth.currentUser?.uid || updated.uid || updated.id;
    const ownerIds = Array.from(
      new Set(
        [primaryOwnerUid, updated.uid, updated.id, updated.customUserId].filter(
          (v): v is string => Boolean(v && v.trim())
        )
      )
    );

    if (ownerIds.length > 0) {
      const allModifiedEntries: ContestEntry[] = [];
      ownerIds.forEach((idKey) => {
        const modified = contestBackend.updateUserProfile(idKey, {
          userName: updated.name,
          avatarUrl: updated.avatarUrl,
          city: updated.address?.city,
          state: updated.address?.state
        });
        modified.forEach((entry) => {
          if (!allModifiedEntries.some((m) => m.entryId === entry.entryId)) {
            allModifiedEntries.push(entry);
          }
        });
      });

      // Synchronize modified active contest entries to Firestore
      allModifiedEntries.forEach(entry => {
        saveContestEntryToFirestore(entry).catch(() => {});
      });

      // Synchronize user name & photo in Firestore contest entries, quiz attempts & leaderboard across all owner IDs
      syncUserNameAcrossContestEntriesInFirestore(
        primaryOwnerUid || ownerIds[0],
        updated.name,
        updated.avatarUrl,
        ownerIds
      ).catch(() => {});

      const matchesUpdatedOwner = (entryOwnerUid?: string) =>
        Boolean(entryOwnerUid && ownerIds.includes(entryOwnerUid));

      if (activeContestId) {
        const activeList = contestBackend.getActiveEntries(activeContestId);
        if (activeList.length > 0) {
          const refreshed = contestBackend.getLeaderboard(
            activeContestId,
            primaryOwnerUid,
            activeContest?.type === 'product',
            todayPrize?.brand,
            todayPrize?.retailValue
          );
          setLeaderboard(refreshed);
          try {
            localStorage.setItem('quizkart_leaderboard', JSON.stringify(refreshed));
          } catch {}
        }
      } else {
        setLeaderboard(prev => {
          const refreshed = prev.map(item => {
            if (item && matchesUpdatedOwner(item.ownerUid)) {
              return { ...item, userName: updated.name, avatar: updated.avatarUrl || item.avatar };
            }
            return item;
          });
          try {
            localStorage.setItem('quizkart_leaderboard', JSON.stringify(refreshed));
          } catch {}
          return refreshed;
        });
      }

      // Synchronize user name in userQuizAttempts state and localStorage
      setUserQuizAttempts(prev => {
        const next = prev.map(att => {
          const attEmail = (att?.userEmail || '').trim().toLowerCase();
          const emailMatched = Boolean(
            attEmail && ((cleanUpdatedEmail && attEmail === cleanUpdatedEmail) || (previousEmail && attEmail === previousEmail))
          );
          if (
            att &&
            (matchesUpdatedOwner(att.ownerUid) || matchesUpdatedOwner(att.userId) || emailMatched)
          ) {
            return {
              ...att,
              userName: updated.name,
              ...(cleanUpdatedEmail ? { userEmail: cleanUpdatedEmail } : {})
            };
          }
          return att;
        });
        try {
          localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(next));
          if (cleanUpdatedEmail) {
            localStorage.setItem(`quizkart_user_quiz_attempts_${cleanUpdatedEmail}`, JSON.stringify(next));
          }
        } catch {}
        return next;
      });

      // Synchronize user name in lastQuizResult
      setLastQuizResult(prev => {
        if (
          prev &&
          (matchesUpdatedOwner(prev.ownerUid) || matchesUpdatedOwner(prev.userId))
        ) {
          const next = {
            ...prev,
            userName: updated.name,
            ...(cleanUpdatedEmail ? { userEmail: cleanUpdatedEmail } : {})
          };
          try {
            localStorage.setItem('quizkart_last_result', JSON.stringify(next));
          } catch {}
          return next;
        }
        return prev;
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('quizkart_profile_updated', { detail: updated }));
        window.dispatchEvent(new Event('quizkart_attempts_updated'));
        window.dispatchEvent(new Event('quizkart_users_updated'));
      }
    }

    if (!options?.skipCloudProfileSync && withdrawalTxInFlightRef.current === 0) {
      lastCloudSyncedUpdatedAtRef.current = nowIso;
      syncUserProfile(updated, {
        previousEmail: previousEmail && previousEmail !== cleanUpdatedEmail ? previousEmail : undefined
      }).catch(err => console.warn('Sync profile error:', err));
    }
  }, [activeContestId, activeContest?.type, todayPrize?.brand, todayPrize?.retailValue]);

  // Handler when user updates their Email from Edit Profile -> Initial Auth Screen
  const handleUpdateEmailOnly = useCallback(async (newEmail: string) => {
    const cleanEmail = newEmail.trim().toLowerCase();
    if (!cleanEmail) return;
    const prevEmail = (userProfileRef.current?.email || userProfile.email || '').trim().toLowerCase();

    const updated: UserProfile = {
      ...(userProfileRef.current || userProfile),
      email: cleanEmail,
      isRegistered: true,
      updatedAt: new Date().toISOString()
    };

    await syncUserProfile(updated, {
      throwOnError: true,
      previousEmail: prevEmail && prevEmail !== cleanEmail ? prevEmail : undefined
    });
    handleUpdateProfile(updated, { skipCloudProfileSync: true, previousEmail: prevEmail });
    setIsEmailChangeMode(false);
    handleShowNotice(`Email updated to ${cleanEmail} and synced with Admin Panel!`);
  }, [userProfile, handleUpdateProfile, handleShowNotice]);

  const lastFirestorePresencePingRef = useRef<number>(0);

  // Real-time Active User Session Presence Tracker (Firebase Firestore + Local Channel)
  useEffect(() => {
    const emailKey = (userProfile?.email || '').trim().toLowerCase();
    const isSessionLoggedOut = !isUserAuthenticated || (isAuthModalOpen && !isEmailChangeMode) || isDemoSeedUser(userProfile);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('quizkart_presence_channel');
      }
    } catch {}

    const notifyPresenceChannel = () => {
      window.dispatchEvent(new CustomEvent('quizkart_presence_updated'));
      try {
        bc?.postMessage({ type: 'presence_updated', timestamp: Date.now() });
      } catch {}
    };

    const updateSessionPresence = (isOnline: boolean) => {
      if (!emailKey) return;
      try {
        const raw = localStorage.getItem('quizkart_active_sessions');
        const sessions: Record<string, { email: string; lastSeen: number }> = raw ? JSON.parse(raw) : {};
        const now = Date.now();
        // Prune stale sessions (> 6 seconds old)
        Object.keys(sessions).forEach((k) => {
          if (!sessions[k] || !sessions[k].email || now - sessions[k].lastSeen > 6000) {
            delete sessions[k];
          }
        });
        if (isOnline && !isSessionLoggedOut && !userProfile?.isBlocked && !userProfile?.isDeleted) {
          sessions[emailKey] = {
            email: emailKey,
            lastSeen: now
          };
        } else {
          delete sessions[emailKey];
        }
        localStorage.setItem('quizkart_active_sessions', JSON.stringify(sessions));
        notifyPresenceChannel();
      } catch {}

      // Throttled Global Firebase Firestore presence heartbeat (120s interval + transition-only writes)
      if (!isSessionLoggedOut && isOnline && !userProfile?.isBlocked && !userProfile?.isDeleted) {
        const now = Date.now();
        if (lastWrittenPresenceStateRef.current !== true || now - lastFirestorePresencePingRef.current > 120000) {
          lastFirestorePresencePingRef.current = now;
          lastWrittenPresenceStateRef.current = true;
          updateUserPresenceInFirestore(userProfile, true).catch(() => {});
        }
      } else if (lastWrittenPresenceStateRef.current !== false) {
        lastFirestorePresencePingRef.current = 0;
        lastWrittenPresenceStateRef.current = false;
        updateUserPresenceInFirestore(userProfile, false).catch(() => {});
      }
    };

    if (isSessionLoggedOut) {
      updateSessionPresence(false);
      try {
        bc?.close();
      } catch {}
      return;
    }

    // Initial online presence ping (only once per mount / transition)
    lastFirestorePresencePingRef.current = Date.now();
    lastWrittenPresenceStateRef.current = true;
    updateUserPresenceInFirestore(userProfile, true).catch(() => {});
    updateSessionPresence(document.visibilityState !== 'hidden');

    const heartbeatInterval = setInterval(() => {
      updateSessionPresence(document.visibilityState !== 'hidden');
    }, 5000);

    const handleVisibilityChange = () => {
      const isVis = document.visibilityState !== 'hidden';
      if (isVis && lastWrittenPresenceStateRef.current !== true) {
        lastFirestorePresencePingRef.current = Date.now();
        lastWrittenPresenceStateRef.current = true;
        updateUserPresenceInFirestore(userProfile, true).catch(() => {});
      } else if (!isVis && lastWrittenPresenceStateRef.current !== false) {
        lastWrittenPresenceStateRef.current = false;
        updateUserPresenceInFirestore(userProfile, false).catch(() => {});
      }
      updateSessionPresence(isVis);
    };

    const handleUnload = () => {
      if (lastWrittenPresenceStateRef.current === true) {
        lastWrittenPresenceStateRef.current = false;
        updateUserPresenceInFirestore(userProfile, false).catch(() => {});
      }
      updateSessionPresence(false);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);

    return () => {
      clearInterval(heartbeatInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      try {
        bc?.close();
      } catch {}
    };
  }, [userProfile?.email, userProfile?.isBlocked, userProfile?.isDeleted, isUserAuthenticated, isAuthModalOpen, isEmailChangeMode]);

  // Sync user profile updates to centralized Firebase Firestore collection globally (zero remote-read echo writes)
  useEffect(() => {
    if (withdrawalTxInFlightRef.current > 0 || settlementTxInFlightRef.current > 0) return;
    if (userProfile?.updatedAt && userProfile.updatedAt === lastCloudSyncedUpdatedAtRef.current) return;
    const digest = buildProfileSyncDigest(userProfile);
    if (digest === lastSyncedProfileDigestRef.current) return;
    if (!isFirestoreQuotaExceeded() && userProfile?.isRegistered && !userProfile?.isDeleted && userProfile?.email) {
      lastCloudSyncedUpdatedAtRef.current = userProfile.updatedAt || new Date().toISOString();
      lastSyncedProfileDigestRef.current = digest;
      syncUserProfile(userProfile).catch(() => {});
    }
  }, [userProfile?.walletBalance, userProfile?.totalWonAmount, userProfile?.winningsSpentOnEntries, userProfile?.quizzesPlayed, userProfile?.name, userProfile?.email, userProfile?.mobile, userProfile?.countryCode, userProfile?.avatarUrl, userProfile?.isBlocked, userProfile?.isRegistered]);

  // JavaScript Dynamic URL & Hash Listener for Secret Admin Route (#admin-gate-99)
  useEffect(() => {
    const handleHashCheck = () => {
      if (typeof window === 'undefined') return;
      
      const currentHash = window.location.hash || '';
      const currentHref = window.location.href || '';
      const isTargetHash = currentHash === '#admin-gate-99' || 
                           currentHash.includes('admin-gate-99') || 
                           currentHref.endsWith('#admin-gate-99') ||
                           currentHref.includes('#admin-gate-99');

      if (isTargetHash) {
        if (!isAdminPageActive && !isAdminAuthModalOpen) {
          setIsAdminAuthModalOpen(true);
        }
      }
    };

    // Check hash on initial render
    handleHashCheck();

    // Listen to live hash changes and browser navigation events
    window.addEventListener('hashchange', handleHashCheck);
    window.addEventListener('popstate', handleHashCheck);

    const handleKeyCombo = (e: KeyboardEvent) => {
      if ((e.altKey && (e.key === 'a' || e.key === 'A')) || (e.ctrlKey && e.shiftKey && (e.key === 'a' || e.key === 'A'))) {
        setIsAdminAuthModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyCombo);

    // Polling interval to catch immediate address bar edits in all iframe & browser environments
    const intervalId = setInterval(handleHashCheck, 300);

    return () => {
      window.removeEventListener('hashchange', handleHashCheck);
      window.removeEventListener('popstate', handleHashCheck);
      window.removeEventListener('keydown', handleKeyCombo);
      clearInterval(intervalId);
    };
  }, [isAdminPageActive]);

  // Preserve browser/device Back navigation from dedicated Referral History / Program Details screens
  useEffect(() => {
    const handleReferralPopState = (event: PopStateEvent) => {
      const stateTab = event.state?.quizkartReferralTab;
      if (stateTab === 'referral_history' || stateTab === 'referral_details') {
        setCurrentTab(stateTab);
        return;
      }
      setCurrentTab((prev) =>
        prev === 'referral_history' || prev === 'referral_details' ? 'profile' : prev
      );
    };
    window.addEventListener('popstate', handleReferralPopState);
    return () => window.removeEventListener('popstate', handleReferralPopState);
  }, []);

  // Clean URL hash helper (removes #admin-gate-99 dynamically from address bar)
  const clearAdminHash = () => {
    if (typeof window === 'undefined') return;
    const currentHash = window.location.hash || '';
    const currentHref = window.location.href || '';

    if (currentHash.includes('admin-gate-99') || currentHref.includes('#admin-gate-99')) {
      try {
        const cleanUrl = window.location.pathname + window.location.search;
        window.history.replaceState(null, '', cleanUrl);
      } catch {
        window.location.hash = '';
      }
    }
  };

  // Dynamic active contest entry fee synced with active contest
  const activeContestEntryFee = useMemo(() => {
    if (activeContest?.entryFee) return activeContest.entryFee;
    if (poolData.entryFee) return poolData.entryFee;
    return 100;
  }, [activeContest, poolData.entryFee]);

  // Handler to open Wallet Confirmation Modal on 'Join Now' click
  const handleStartRealQuiz = () => {
    if (userProfile.isBlocked) {
      soundFx.playWrong();
      showTunedToast("Account Blocked by Admin: You are restricted from joining quizzes.");
      return;
    }
    if (!isContestLive) {
      showTunedToast("No contest live right now. Stay tuned for the next round!");
      return;
    }
    // Check if dynamic pool is full
    const maxCap = activeContest?.maxParticipants || poolData.targetParticipants || 50;
    const realJoinsCount = activeContest?.realJoins !== undefined ? activeContest.realJoins : realActiveParticipants;
    const poolMetrics = calculateDynamicPool({
      maxParticipants: maxCap,
      realJoinsCount,
      isUpcoming: activeContest?.status === 'scheduled',
      contestId: activeContest?.id || 'live_round',
      activatedAt: activeContest?.activatedAt,
      randomBasePercent: activeContest?.randomBasePercent
    });
    if (poolMetrics.isPoolFull || activeContest?.status === 'full') {
      showTunedToast("Contest Full! Stay tuned for the next contest.");
      return;
    }
    setIsPracticeMode(false);
    setIsWalletConfirmModalOpen(true);
  };

  // Handler to open Practice Demo Mode
  const handleStartPracticeDemo = () => {
    setIsPracticeMode(true);
    handleLaunchQuiz(true);
  };

  const isJoiningContestRef = React.useRef<boolean>(false);

  // Handler upon clicking 'Confirm & Join Arena' inside Wallet Entry Confirmation Modal
  const handleConfirmWalletEntry = () => {
    if (isJoiningContestRef.current) return;
    isJoiningContestRef.current = true;
    try {
      setIsWalletConfirmModalOpen(false);
      const feeToDeduct = isPracticeMode ? 0 : activeContestEntryFee;

      if (!isPracticeMode) {
        if (userProfile.isBlocked) {
          soundFx.playWrong();
          showTunedToast("Account Blocked by Admin: You are restricted from joining quizzes.");
          return;
        }
        if (!isContestLive || !activeContest?.id) {
          showTunedToast("No contest live right now. Stay tuned for the next round!");
          return;
        }
        const currentBal = Math.max(0, Number(userProfile.walletBalance) || 0);
        if (feeToDeduct > 0 && currentBal < feeToDeduct) {
          soundFx.playWrong();
          showTunedToast(`Insufficient wallet balance. Required ₹${feeToDeduct} to join this contest.`);
          return;
        }
        const maxCap = activeContest.maxParticipants || poolData.targetParticipants || 50;
        const activeJoinedCount = contestBackend.getActiveEntries(activeContest.id).length;
        if (activeJoinedCount >= maxCap && !contestBackend.getActiveUserEntry(activeContest.id, auth.currentUser?.uid || userProfile.uid || userProfile.id || '')) {
          soundFx.playWrong();
          showTunedToast("Contest Full! Stay tuned for the next contest.");
          return;
        }
      }

      // Instantly deduct entry fee from deposited funds first, overflowing into settled winnings only when deposit is exhausted
      if (feeToDeduct > 0) {
        setUserProfile(prev => {
          const currentBal = Math.max(0, Number(prev.walletBalance) || 0);
          const currentWinningsSpent = Math.max(0, Number(prev.winningsSpentOnEntries) || 0);
          const availBefore = contestBackend.getWithdrawableBalance(
            prev.uid || prev.id || '',
            prev.email,
            withdrawals,
            prev.totalWonAmount,
            currentBal,
            userQuizAttemptsRef.current,
            { entryFeesSpentOnWinnings: currentWinningsSpent }
          );
          const overflowFromWinnings = Math.max(
            0,
            Math.min(
              availBefore.withdrawableBalance,
              feeToDeduct - availBefore.depositedNonWithdrawableBalance
            )
          );
          const nextBal = Math.max(0, currentBal - feeToDeduct);
          const updated = {
            ...prev,
            walletBalance: nextBal,
            winningsSpentOnEntries: currentWinningsSpent + overflowFromWinnings,
            updatedAt: new Date().toISOString()
          };
          try {
            localStorage.setItem('quizkart_user_profile', JSON.stringify(updated));
          } catch {}
          return updated;
        });
      }

      // STRICT ON-DEMAND SEQUENTIAL ASSIGNMENT (JOIN/RE-JOIN):
      const deletedSet = questionPoolManager.getDeletedQuestionIds();
      const cleanPool = quizQuestions.filter(q => q && q.id != null && !deletedSet.has(Number(q.id)) && !isOldMockQuestion(q));

      if (cleanPool.length > 0) {
        const canonicalUserId = canonicalizeUserId(userProfile?.id);
        const isRetake = hasUserCompletedCurrentContest;

        const assignResult = assignNextSequentialBlockOnDemand({
          userId: canonicalUserId,
          allQuestions: quizQuestions,
          isRejoin: isRetake,
          onQuestionsUpdated: setQuizQuestions
        });

        if (assignResult.updatedPool && assignResult.updatedPool.length > 0) {
          setQuizQuestions(assignResult.updatedPool);
        }
      }

      if (!isPracticeMode && activeContest?.id && userProfile?.id) {
        const canonicalUserId = canonicalizeUserId(userProfile.id);
        const joinKey = `${canonicalUserId}_${activeContest.id}`;
        try {
          localStorage.setItem(`quizkart_user_contest_joined_${joinKey}`, 'true');
        } catch {}
        setJoinedContestKeys(prev => prev.includes(joinKey) ? prev : [...prev, joinKey]);

        // QUIZKART BACKEND: Atomic Join & Re-Join Processing
        try {
          const contestId = activeContest.id;
          const ownerUid = auth.currentUser?.uid || userProfile.uid || userProfile.id || (userProfile.email ? `usr-${userProfile.email.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${Date.now()}`);
          const userEmail = userProfile.email || auth.currentUser?.email || 'player@quizkart.in';
          const userName = userProfile.name || 'Contestant';
          const feeRupees = feeToDeduct > 0 ? feeToDeduct : (activeContest.entryFee || 100);

          const joinResult = contestBackend.joinContest({
            contestId,
            ownerUid,
            userEmail,
            userName,
            avatarUrl: userProfile.avatarUrl,
            city: userProfile.address?.city,
            state: userProfile.address?.state,
            entryFeeRupees: feeRupees,
            paymentVerified: true
          });

          try {
            sessionStorage.setItem(`quizkart_active_entry_${contestId}_${ownerUid}`, joinResult.entry.entryId);
          } catch {}

          setRealActiveParticipants(joinResult.poolCalculation.confirmedPaidEntries);
          try {
            localStorage.setItem('quizkart_real_active_participants', String(joinResult.poolCalculation.confirmedPaidEntries));
          } catch {}

          setContests(prev => {
            const updated = prev.map(c => {
              if (c.id === contestId) {
                const confirmedCount = joinResult.poolCalculation.confirmedPaidEntries;
                const rev = joinResult.poolCalculation.totalRevenueRupees;
                const targetCap = c.maxParticipants || poolData.targetParticipants || 50;
                const isNowFull = confirmedCount >= targetCap;
                return {
                  ...c,
                  realJoins: confirmedCount,
                  totalRevenue: rev,
                  confirmedPaidEntries: confirmedCount,
                  prizePoolPaise: joinResult.poolCalculation.prizePoolPaise,
                  referralPoolPaise: joinResult.poolCalculation.referralPoolPaise,
                  platformMarginPaise: joinResult.poolCalculation.platformMarginPaise,
                  winnerSlots: joinResult.poolCalculation.winnerSlots,
                  cashConfig: c.cashConfig ? {
                    ...c.cashConfig,
                    prizePool: joinResult.poolCalculation.prizePoolRupees
                  } : undefined,
                  status: isNowFull ? ('full' as const) : c.status
                };
              }
              return c;
            });
            try {
              localStorage.setItem('quizkart_active_contests', JSON.stringify(updated));
            } catch {}
            if (!isFirestoreQuotaExceeded()) {
              const joinedContest = updated.find(c => c.id === contestId);
              if (joinedContest) {
                saveContestToFirestore(joinedContest).catch(() => {});
              }
            }
            return updated;
          });

          setPoolData(prev => ({
            ...prev,
            activeParticipants: joinResult.poolCalculation.confirmedPaidEntries,
            totalPoolAmount: joinResult.poolCalculation.prizePoolRupees,
            productPrizeValue: joinResult.poolCalculation.prizePoolRupees
          }));

          // Persist entry, replaced old entry (if re-join), and audit ledger, then trigger server ranking sync
          const entryPersistTasks: Promise<void>[] = [
            saveContestEntryToFirestore(joinResult.entry).catch(() => {}),
            saveFinancialLedgerToFirestore(joinResult.ledgerRecord).catch(() => {})
          ];
          if (joinResult.replacedEntry) {
            entryPersistTasks.push(saveContestEntryToFirestore(joinResult.replacedEntry).catch(() => {}));
          }
          Promise.all(entryPersistTasks)
            .then(() => {
              fetch(`/api/contests/${encodeURIComponent(contestId)}/recalculate-live`, {
                method: 'POST'
              }).catch(() => {});
            })
            .catch(() => {});

          if (joinResult.isRejoin) {
            const updatedLb = mapEntriesToLeaderboard(
              joinResult.activeEntries,
              ownerUid,
              activeContest.type === 'product',
              todayPrize?.brand,
              todayPrize?.retailValue
            );
            setLeaderboard(updatedLb);
            try {
              localStorage.setItem('quizkart_leaderboard', JSON.stringify(updatedLb));
            } catch {}
          }
        } catch (backendJoinErr) {
          console.warn('Backend contest join error notice:', backendJoinErr);
        }
      }

      handleLaunchQuiz(isPracticeMode);
    } finally {
      setTimeout(() => {
        isJoiningContestRef.current = false;
      }, 600);
    }
  };

  // Handler when user clicks '+ Add Funds to Wallet' inside Wallet Modal
  const handleAddFundsFromModal = () => {
    setIsWalletConfirmModalOpen(false);
    setCurrentTab('deposit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Start actual Quiz Arena after wallet confirmation (immediately navigates to Language Selection)
  const handleLaunchQuiz = (practice: boolean) => {
    setIsWalletConfirmModalOpen(false);
    setIsPracticeMode(practice);
    setLastQuizResult(null);

    // If real quiz and contestBackend wasn't triggered yet, ensure realActiveParticipants is at least 1
    if (!practice) {
      setRealActiveParticipants(prev => Math.max(1, prev));
    }

    setCurrentTab('quiz_arena');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submittedEntryKeysRef = React.useRef<Set<string>>(new Set());

  // Process Quiz Submission & Score Calculation
  const handleQuizSubmit = (
    answers: Record<number, number>,
    markedForReview: number[],
    timeTakenSeconds: number,
    securityBreached?: boolean,
    securityBreachReason?: string
  ) => {
    const activeTestQuestions = (userAssignedQuestions || []).filter(q => q && q.id != null);

    // QUIZKART BACKEND: Trusted Backend Submission & Live Ranking (Req 3, 4, 5)
    const contestId = activeContest?.id || 'live_round';
    const ownerUid = auth.currentUser?.uid || userProfile.uid || userProfile.id || (userProfile.email ? `usr-${userProfile.email.replace(/[^a-zA-Z0-9]/g, '_')}` : `usr-${Date.now()}`);

    let activeEntry = contestBackend.getActiveUserEntry(contestId, ownerUid);
    if (!activeEntry) {
      const jRes = contestBackend.joinContest({
        contestId,
        ownerUid,
        userEmail: userProfile.email || auth.currentUser?.email || 'player@quizkart.in',
        userName: userProfile.name || 'Contestant',
        avatarUrl: userProfile.avatarUrl,
        city: userProfile.address?.city,
        state: userProfile.address?.state,
        entryFeeRupees: activeContest?.entryFee || 100,
        paymentVerified: true
      });
      activeEntry = jRes.entry;
    }

    const submissionGuardKey = `${contestId}::${activeEntry.entryId}::${ownerUid}`;
    const existingSavedAttempt = userQuizAttempts.find(a =>
      a &&
      (a.contestId === contestId || a.competitionId === contestId) &&
      a.entryId === activeEntry!.entryId &&
      (a.ownerUid === ownerUid || a.userId === canonicalizeUserId(userProfile?.id))
    );

    if (submittedEntryKeysRef.current.has(submissionGuardKey) || activeEntry.isSubmitted) {
      if (existingSavedAttempt) {
        setLastQuizResult(existingSavedAttempt);
        setCurrentTab('quiz_arena');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
    }

    submittedEntryKeysRef.current.add(submissionGuardKey);

    const safeOwnerSlug = String(ownerUid).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28);
    const scopedAttemptId = activeEntry.attemptId || `att-${contestId}-${activeEntry.entryId}-${safeOwnerSlug}-${Date.now()}`;

    const getSafeBreachDeviceSummary = (): string => {
      if (typeof navigator === 'undefined' || !navigator.userAgent) return 'Unknown';
      const ua = navigator.userAgent;
      let deviceType = 'Unknown';
      if (/ipad|tablet|playbook|silk/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) {
        deviceType = 'Tablet';
      } else if (/mobi|iphone|ipod|android.*mobile|windows phone/i.test(ua)) {
        deviceType = 'Mobile';
      } else if (/windows|macintosh|linux|cros|x11/i.test(ua)) {
        deviceType = 'Desktop';
      }
      let browser = '';
      const edgeMatch = ua.match(/Edg\/(\d+)/);
      const operaMatch = ua.match(/OPR\/(\d+)/);
      const chromeMatch = ua.match(/Chrome\/(\d+)/);
      const firefoxMatch = ua.match(/Firefox\/(\d+)/);
      const safariMatch = ua.match(/Version\/(\d+).*Safari\//);
      if (edgeMatch) browser = `Edge ${edgeMatch[1]}`;
      else if (operaMatch) browser = `Opera ${operaMatch[1]}`;
      else if (chromeMatch) browser = `Chrome ${chromeMatch[1]}`;
      else if (firefoxMatch) browser = `Firefox ${firefoxMatch[1]}`;
      else if (safariMatch) browser = `Safari ${safariMatch[1]}`;

      if (deviceType !== 'Unknown' && browser) return `${deviceType} • ${browser}`;
      if (deviceType !== 'Unknown') return deviceType;
      return browser || 'Unknown';
    };

    const safeBreachDeviceInfo = securityBreached ? getSafeBreachDeviceSummary() : '';
    const breachTimestampFormatted = securityBreached ? getCurrentFormattedTimestamp() : '';
    const shouldLogNewSecurityBreach = Boolean(securityBreached && !activeEntry.isSubmitted);

    const submitResult = contestBackend.submitQuiz({
      contestId,
      entryId: activeEntry.entryId,
      ownerUid,
      answers,
      questions: activeTestQuestions,
      timeTakenSeconds,
      securityBreached,
      securityBreachReason,
      quizId: contestId,
      attemptId: scopedAttemptId
    });

    const calculatedScore = submitResult.scoreResult ? submitResult.scoreResult.score : (submitResult.entry?.score || 0);
    const correctCount = submitResult.scoreResult?.correctCount ?? submitResult.entry?.correctCount ?? 0;
    const wrongCount = submitResult.scoreResult?.wrongCount ?? submitResult.entry?.wrongCount ?? 0;
    const calculatedAccuracy = submitResult.scoreResult?.accuracy ?? submitResult.entry?.accuracy ?? ((correctCount + wrongCount) > 0 ? Math.round((correctCount / (correctCount + wrongCount)) * 100) : 0);
    const immutableTimeTaken = submitResult.entry?.timeTakenSeconds ?? Math.round(timeTakenSeconds);
    const immutableAnswers = submitResult.entry?.answers ?? answers;
    const testTotalQuestions = activeTestQuestions.length > 0 ? activeTestQuestions.length : (submitResult.entry?.totalQuestions || 10);
    const isProductContest = activeContest?.type === 'product';

    const rankedLeaderboard = mapEntriesToLeaderboard(
      submitResult.rankedEntries || [],
      ownerUid,
      isProductContest,
      todayPrize?.brand,
      todayPrize?.retailValue
    );

    setLeaderboard(rankedLeaderboard);
    try {
      localStorage.setItem('quizkart_leaderboard', JSON.stringify(rankedLeaderboard));
    } catch {}

    // Update live metrics strictly for the submitted competition ID
    if (submitResult.poolCalculation) {
      setContests(prev => prev.map(c => {
        if (c.id === contestId) {
          return {
            ...c,
            realJoins: submitResult.poolCalculation!.confirmedPaidEntries,
            confirmedPaidEntries: submitResult.poolCalculation!.confirmedPaidEntries,
            prizePoolPaise: submitResult.poolCalculation!.prizePoolPaise,
            referralPoolPaise: submitResult.poolCalculation!.referralPoolPaise,
            platformMarginPaise: submitResult.poolCalculation!.platformMarginPaise,
            winnerSlots: submitResult.poolCalculation!.winnerSlots,
            cashConfig: c.cashConfig ? {
              ...c.cashConfig,
              prizePool: submitResult.poolCalculation!.prizePoolRupees
            } : undefined
          };
        }
        return c;
      }));
    }

    if (submitResult.entry) {
      saveContestEntryToFirestore(submitResult.entry)
        .then(() => {
          fetch(`/api/contests/${encodeURIComponent(contestId)}/recalculate-live`, {
            method: 'POST'
          }).catch(() => {});
        })
        .catch(() => {});
    }

    // Save ONLY the submitting user's own leaderboard entry to Firestore to avoid overwriting other users' scores
    rankedLeaderboard
      .filter(lbEntry => lbEntry.ownerUid === ownerUid && lbEntry.entryId === activeEntry!.entryId)
      .forEach(lbEntry => {
        saveLeaderboardEntryToFirestore(lbEntry).catch(() => {});
      });

    const userRank = submitResult.entry?.rank || 1;
    const prizeRupees = submitResult.entry?.projectedPrizeRupees || 0;
    let rewardWonText = 'Consolation Certificate';
    let rewardType: 'product' | 'cashback' | 'none' = 'none';
    let rewardAmount = 0;

    if (securityBreached) {
      rewardWonText = 'Disqualified (Violation)';
      rewardType = 'none';
      rewardAmount = 0;
    } else if (prizeRupees > 0) {
      if (userRank === 1 && isProductContest) {
        rewardWonText = `🎁 ${todayPrize?.brand || 'Premium'} Smartwatch`;
        rewardType = 'product';
        rewardAmount = todayPrize?.retailValue || 2999;
      } else {
        rewardWonText = `₹${prizeRupees} Cashback`;
        rewardType = 'cashback';
        rewardAmount = prizeRupees;
      }
    }

    const canonicalUserId = canonicalizeUserId(userProfile?.id);
    const attemptQuestions = [...userAssignedQuestions];

    // 3. Build Result Object with strictly bounded ranks (maxRank strictly equals total real joins)
    const totalParticipants = submitResult.poolCalculation?.confirmedPaidEntries || rankedLeaderboard.length || 1;
    const finalRank = Math.min(userRank, totalParticipants);
    const resolvedOwnerUid = userProfile.uid || currentUser?.uid || ownerUid || canonicalUserId;
    const resolvedUserEmail = (userProfile.email || '').trim().toLowerCase();

    const isContestSettled = contestBackend.isContestSettled(activeContest?.id || '');

    // Select one deterministic/random professional ongoing message upon quiz submission
    const randomOptionIndex = Math.floor(Math.random() * PAYOUT_STATUS_OPTIONS.length);
    const selectedPayoutMessage = PAYOUT_STATUS_OPTIONS[randomOptionIndex];

    const attemptResult: QuizAttemptResult = {
      attemptId: submitResult.entry?.attemptId || scopedAttemptId,
      entryId: activeEntry.entryId,
      userId: canonicalUserId,
      ownerUid: resolvedOwnerUid,
      userEmail: resolvedUserEmail,
      userName: userProfile.name,
      quizDate: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      score: calculatedScore,
      totalQuestions: testTotalQuestions,
      correctAnswers: correctCount,
      wrongAnswers: wrongCount,
      accuracy: calculatedAccuracy,
      timeTakenSeconds: immutableTimeTaken,
      answers: immutableAnswers,
      markedForReview,
      rank: finalRank,
      totalParticipants: totalParticipants,
      rewardWon: isContestSettled ? rewardWonText : 'Pending Settlement',
      rewardType,
      rewardAmount: isContestSettled ? prizeRupees : 0,
      finalPrizeRupees: isContestSettled ? prizeRupees : 0,
      settlementStatus: isContestSettled ? 'settled' : 'pending',
      provisionalPrizeRupees: prizeRupees,
      payoutMessage: selectedPayoutMessage,
      selectedMessageOption: randomOptionIndex + 1,
      deliveryAddress: userProfile.address,
      upiId: userProfile.upiId,
      securityBreached,
      securityBreachReason,
      ...(shouldLogNewSecurityBreach ? {
        securityDeviceInfo: safeBreachDeviceInfo,
        securityReviewStatus: 'Under Review' as const
      } : {}),
      title: activeContest?.title || 'Cash Tournament',
      submittedAt: submitResult.entry?.submittedAt || new Date().toISOString(),
      contestId: activeContest?.id || contestId,
      competitionId: activeContest?.id || contestId,
      quizId: contestId,
      questions: attemptQuestions
    };

    setLastQuizResult(attemptResult);
    try {
      sessionStorage.setItem(`quizkart_has_taken_${canonicalUserId}`, 'true');
      if (activeContest?.id) {
        const joinKey = `${canonicalUserId}_${activeContest.id}`;
        localStorage.setItem(`quizkart_user_contest_joined_${joinKey}`, 'true');
        setJoinedContestKeys(prev => prev.includes(joinKey) ? prev : [...prev, joinKey]);
      }
    } catch {}

    // Update real-time user quiz attempts immediately (Permanent user history)
    setUserQuizAttempts(prev => {
      const updated = [attemptResult, ...prev.filter(a => a.attemptId !== attemptResult.attemptId)];
      try {
        localStorage.setItem('quizkart_user_quiz_attempts', JSON.stringify(updated));
      } catch {}
      return updated;
    });

    // Isolate user quiz attempt history strictly by email
    const cleanUserEmail = resolvedUserEmail;
    if (cleanUserEmail) {
      try {
        const emailAttemptKey = `quizkart_user_quiz_attempts_${cleanUserEmail}`;
        const existingEmailAttempts = JSON.parse(localStorage.getItem(emailAttemptKey) || '[]');
        const updatedEmailAttempts = [attemptResult, ...(Array.isArray(existingEmailAttempts) ? existingEmailAttempts.filter((a: any) => a && a.attemptId !== attemptResult.attemptId) : [])];
        localStorage.setItem(emailAttemptKey, JSON.stringify(updatedEmailAttempts));
      } catch {}
    }

    // 4. Update user profile stats if not practice
    if (!isPracticeMode) {
      if (shouldLogNewSecurityBreach) {
        allocateGlobalSequentialSecurityIncidentId({
          ownerUid: resolvedOwnerUid,
          attemptId: attemptResult.attemptId,
          contestId: attemptResult.contestId
        })
          .then((allocatedIncidentId) => {
            const enrichedAttempt: QuizAttemptResult = {
              ...attemptResult,
              ...(allocatedIncidentId ? { securityIncidentId: allocatedIncidentId } : {}),
              securityDeviceInfo: safeBreachDeviceInfo,
              securityReviewStatus: 'Under Review'
            };
            try {
              const newViolation = {
                id: attemptResult.attemptId,
                ...(allocatedIncidentId ? { incidentDisplayId: allocatedIncidentId } : {}),
                attemptId: attemptResult.attemptId,
                entryId: attemptResult.entryId,
                contestId: attemptResult.contestId,
                ownerUid: resolvedOwnerUid,
                userId: canonicalUserId,
                userEmail: resolvedUserEmail,
                userName: userProfile.name || 'Contestant',
                timestamp: breachTimestampFormatted,
                submittedAt: attemptResult.submittedAt,
                violationType: securityBreachReason || 'Proctor Violation: Window blur or tab switch detected',
                severity: 'Critical (Disqualified)' as const,
                actionTaken: 'Auto-submitted upon proctor violation',
                deviceInfo: safeBreachDeviceInfo,
                score: attemptResult.score,
                totalQuestions: attemptResult.totalQuestions,
                timeTakenSeconds: attemptResult.timeTakenSeconds,
                settlementStatus: attemptResult.settlementStatus,
                securityBreached: true,
                status: 'Under Review' as const,
                source: 'local' as const
              };
              const existingLogs = localStorage.getItem('quizkart_security_logs');
              const parsed = existingLogs ? JSON.parse(existingLogs) : [];
              const deduped = Array.isArray(parsed)
                ? parsed.filter((item: any) => item && item.id !== newViolation.id && item.attemptId !== newViolation.attemptId)
                : [];
              localStorage.setItem('quizkart_security_logs', JSON.stringify([newViolation, ...deduped]));
            } catch {}
            return recordQuizAttemptInFirestore(enrichedAttempt);
          })
          .catch((err) => console.warn('Record security attempt error:', err));
      } else {
        // Save history persistently in Firestore
        recordQuizAttemptInFirestore(attemptResult).catch(err => console.warn('Record attempt error:', err));
      }

      // Store pending delayed payout (ensures prizes do not instantly credit on join)
      if (activeContest?.id && rewardAmount > 0 && (rewardType as string) === 'cashback') {
        try {
          const pendingPayout = {
            contestId: activeContest.id,
            userId: userProfile.id,
            rewardAmount,
            rewardType,
            rewardText: rewardWonText,
            timestamp: Date.now()
          };
          localStorage.setItem(`quizkart_pending_payout_${activeContest.id}`, JSON.stringify(pendingPayout));
        } catch {}
      }

      setUserProfile(prev => {
        const submitNowIso = new Date().toISOString();
        const uniquePlayedIds = new Set(
          userQuizAttempts
            .filter(a => a && !a.isPracticeMode && !(a as any).isDemo && !String(a.attemptId || '').startsWith('ATT-DEMO-'))
            .map(a => a.attemptId)
        );
        if (attemptResult?.attemptId) {
          uniquePlayedIds.add(attemptResult.attemptId);
        }
        const nextPlayedCount = Math.max((Number(prev.quizzesPlayed) || 0) + 1, uniquePlayedIds.size);
        const updatedProfile: UserProfile = {
          ...prev,
          quizzesPlayed: nextPlayedCount,
          productsWonCount: (Number(prev.productsWonCount) || 0) + (rewardType === 'product' ? 1 : 0),
          updatedAt: submitNowIso
          // Delayed payout: walletBalance and totalWonAmount are automatically transferred precisely 1 minute before contest ends
        };
        try {
          safeSetLocalStorageJson('quizkart_user_profile', updatedProfile);
        } catch {}
        return updatedProfile;
      });

      if (submitResult.poolCalculation) {
        setPoolData(prev => ({
          ...prev,
          activeParticipants: submitResult.poolCalculation!.confirmedPaidEntries,
          totalPoolAmount: submitResult.poolCalculation!.prizePoolRupees,
          productPrizeValue: submitResult.poolCalculation!.prizePoolRupees
        }));
      }
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isQuizActive = currentTab === 'quiz_arena' && !lastQuizResult;

  // If Admin Full-Screen Page is active, render it exclusively
  if (isAdminPageActive) {
    return (
      <AdminPage
        onExitAdmin={() => {
          try {
            localStorage.removeItem('quizkart_admin_authenticated');
            sessionStorage.removeItem('quizkart_admin_authenticated');
          } catch {}
          setIsAdminPageActive(false);
          clearAdminHash();
        }}
        questions={quizQuestions}
        onUpdateQuestions={setQuizQuestions}
        todayPrize={todayPrize}
        onUpdatePrize={setTodayPrize}
        leaderboard={leaderboard}
        onUpdateLeaderboard={setLeaderboard}
        poolData={poolData}
        onUpdatePoolData={setPoolData}
        globalQuizTimer={globalQuizTimer}
        onUpdateQuizTimer={setGlobalQuizTimer}
        userProfile={userProfile}
        onUpdateProfile={setUserProfile}
        activeContest={activeContest}
        onUpdateActiveContest={setActiveContest}
        contests={contests}
        onUpdateContests={(nextContests) => {
          const now = Date.now();
          (nextContests || []).forEach(c => {
            if (c && c.id && c.isDeleted !== true) {
              recentlySavedContestsRef.current.set(c.id, now);
            }
          });
          setContests(nextContests);
        }}
        onDeleteContest={handleDeleteContest}
        announcement={announcement}
        onUpdateAnnouncement={handleUpdateAnnouncement}
        bannerSlides={bannerSlides}
        onUpdateBannerSlides={handleUpdateBannerSlides}
        bannerSliderEnabled={bannerSliderEnabled}
        onToggleBannerSlider={handleUpdateBannerSliderEnabled}
        realParticipantsCount={realActiveParticipants}
        deposits={deposits}
        onUpdateDeposits={setDeposits}
        withdrawals={withdrawals}
        onUpdateWithdrawals={setWithdrawals}
        activeDepositQr={activeDepositQr}
        onUpdateDepositQr={handleUpdateDepositQr}
      />
    );
  }

  // If Full-Screen Legal Policy Page (Terms & Conditions or Privacy Policy) is active, render it exclusively
  if (currentTab === 'terms_conditions' || currentTab === 'privacy_policy') {
    return (
      <LegalPolicyPage
        policyType={currentTab === 'terms_conditions' ? 'terms' : 'privacy'}
        onBack={() => {
          setCurrentTab('home');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onSwitchPolicy={(nextType) => {
          setCurrentTab(nextType === 'terms' ? 'terms_conditions' : 'privacy_policy');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />
    );
  }

  // Strict Route Guard: Non-authenticated/unregistered users cannot view or access any internal app system;
  // they must strictly see the Login/Registration screen first, and logged-out users are redirected here.
  if (!isUserAuthenticated) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900 antialiased relative">
        <AuthModal
          isOpen={!isAdminAuthModalOpen}
          onClose={() => {}}
          initialStep={authModalStep}
          onGoogleSignInPopup={signInWithGoogle}
          onCompleteSignUp={handleCompleteSignUp}
          onUpdateEmailOnly={handleUpdateEmailOnly}
          isEmailChangeMode={false}
          prefilledEmail={userProfile.email}
          prefilledName={userProfile.name}
          prefilledMobile={userProfile.mobile}
          prefilledCountryCode={userProfile.countryCode || '+91'}
          prefilledAvatar={userProfile.avatarUrl}
          isAlreadySignedUp={Boolean(userProfile.isRegistered && userProfile.email)}
        />
        <AdminAuthModal
          isOpen={isAdminAuthModalOpen}
          onClose={() => {
            setIsAdminAuthModalOpen(false);
            clearAdminHash();
          }}
          onSuccess={() => {
            try {
              localStorage.setItem('quizkart_admin_authenticated', 'true');
              sessionStorage.setItem('quizkart_admin_authenticated', 'true');
            } catch {}
            setIsAdminAuthModalOpen(false);
            setIsAdminPageActive(true);
          }}
        />
      </div>
    );
  }

  const isTestTakingActive = currentTab === 'quiz_arena' && !lastQuizResult;
  const isStandalonePage = currentTab === 'deposit' || currentTab === 'history' || currentTab === 'edit_profile' || currentTab === 'withdrawal' || currentTab === 'referral_history' || currentTab === 'referral_details';

  return (
    <div className="min-h-screen flex flex-col bg-[#FFFFFF] text-slate-900 antialiased selection:bg-blue-600 selection:text-white relative" style={{ backgroundColor: '#FFFFFF' }}>
      {/* Top Blue Moving Ticker Announcement Strip - Hidden in Test Mode */}
      {!isStandalonePage && !isTestTakingActive && (
        <AnnouncementBar 
          text={announcement.text} 
          isEnabled={announcement.isEnabled} 
          speed={announcement.speed} 
        />
      )}

      {/* Global Sleek Floating Toast Notification */}
      {globalNotice && (
        <div 
          id="global-tuned-notice-toast"
          className="fixed top-6 left-1/2 -translate-x-1/2 z-50 max-w-md w-[92%] sm:w-auto px-5 py-3.5 rounded-2xl text-white shadow-lg flex items-center justify-center animate-in fade-in slide-in-from-top-4 duration-300"
          style={{
            background: 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)',
            color: '#FFFFFF',
            boxShadow: '0 4px 14px rgba(74, 125, 243, 0.35)'
          }}
        >
          <div className="text-xs sm:text-sm font-bold leading-snug text-center" style={{ color: '#FFFFFF' }}>
            {globalNotice}
          </div>
        </div>
      )}

      {/* Top Navigation - Completely hidden whenever a user is inside the active test-taking screen */}
      {!isStandalonePage && !isTestTakingActive && (
        <Navbar
          currentTab={currentTab}
          setCurrentTab={(tab) => {
            setLastQuizResult(null);
            setCurrentTab(tab);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          userProfile={userProfile}
          poolData={poolData}
          soundEnabled={soundEnabled}
          setSoundEnabled={setSoundEnabled}
          onEnterQuiz={handleStartRealQuiz}
          isQuizActive={isQuizActive}
          isContestLive={isContestLive}
          onShowNotice={showTunedToast}
          onTriggerAdmin={() => setIsAdminAuthModalOpen(true)}
          currentUser={currentUser}
          onGoogleSignIn={() => handleOpenAuthModal(1)}
          onLogoutAndOpenStep1={handleLogoutAndOpenStep1}
          onOpenAuthModal={handleOpenAuthModal}
        />
      )}

      {/* Main Content Area */}
      <main className={`flex-1 w-full mx-auto ${isTestTakingActive ? 'max-w-7xl px-3 sm:px-6 py-3' : isStandalonePage ? 'max-w-4xl px-4 sm:px-6 py-6' : 'max-w-7xl px-4 sm:px-6 lg:px-8 pt-4 pb-12'}`}>
        {/* VIEW 1: HOME */}
        {currentTab === 'home' && (
          <div className="space-y-6">
            {/* Clean, Sleek PWA Install Banner (ONLY on Home Tab) */}
            {!isAppInstalled && !isInstallBannerDismissed && (
              <div 
                id="pwa-install-banner"
                className="relative overflow-hidden rounded-2xl border border-slate-200/90 shadow-xs p-3.5 sm:p-4 transition-all duration-300"
                style={{ background: '#FFFFFF' }}
              >
                {/* Top Brand Accent Line */}
                <div 
                  className="absolute top-0 left-0 right-0 h-1"
                  style={{ background: 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)' }}
                />

                {/* Close ('X') Icon: Repositioned to top-right corner of container alongside main title area */}
                <button
                  type="button"
                  aria-label="Close"
                  onClick={handleDismissInstallBanner}
                  className="absolute top-3 right-3 sm:top-3.5 sm:right-3.5 p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer z-10"
                >
                  <X className="w-4 h-4" />
                </button>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 pr-7 sm:pr-8">
                  {/* Left: Clean Official QuizKart Logo + Title Strictly in English */}
                  <div className="flex items-center gap-3 min-w-0">
                    {/* Dedicated Official 'Q' Brand Logo Container (Strictly No Star/Gemini Icon) */}
                    <div 
                      className="relative flex w-10 h-10 aspect-square shrink-0 items-center justify-center rounded-xl font-bold text-white shadow-xs select-none"
                      style={{ 
                        background: 'linear-gradient(135deg, #4878F4 0%, #407EF5 25%, #3B8DDF 50%, #2998C6 75%, #19ABA0 100%)',
                        boxShadow: '0 2px 8px rgba(72, 120, 244, 0.25)',
                      }}
                    >
                      <span className="text-xl font-black text-white leading-none select-none tracking-tight pointer-events-none">
                        Q
                      </span>
                    </div>

                    {/* Title strictly 'Install QuizKart App' in English */}
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
                      Install QuizKart App
                    </h3>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 self-end sm:self-center w-full sm:w-auto justify-end">
                    <button
                      type="button"
                      id="pwa-later-btn"
                      onClick={handleDismissInstallBanner}
                      className="flex-1 sm:flex-none px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-white rounded-xl shadow-xs hover:opacity-95 active:scale-95 transition-all cursor-pointer text-center"
                      style={{ background: 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)' }}
                    >
                      Later
                    </button>

                    <button
                      type="button"
                      id="pwa-install-btn"
                      onClick={handleInstallApp}
                      className="flex-1 sm:flex-none px-5 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-white rounded-xl shadow-xs hover:opacity-95 active:scale-95 transition-all cursor-pointer text-center"
                      style={{ background: 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)' }}
                    >
                      Install
                    </button>
                  </div>
                </div>
              </div>
            )}
            {/* Front-Page Carousel Banner Slider: Fully preserved and rendered (Image 1000155983) */}
            {bannerSliderEnabled && (
              <BannerSlider 
                slides={bannerSlides} 
                isLiveContest={isContestLive}
                onSlideAction={(tab, customUrl) => {
                  if (tab === 'leaderboard' || (tab as any) === 'leaderboards') {
                    setCurrentTab('leaderboard');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  } else if (tab === 'quiz_arena' || (tab as any) === 'tournaments') {
                    if (isContestLive) {
                      handleStartRealQuiz();
                    } else {
                      setCurrentTab('home');
                      const tournamentSection = document.getElementById('upcoming-prizes-section') || document.getElementById('how-it-works-section');
                      if (tournamentSection) {
                        tournamentSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      } else {
                        window.scrollTo({ top: 380, behavior: 'smooth' });
                      }
                      showTunedToast("Explore Upcoming Tournaments below! Stay tuned for the next round.");
                    }
                  } else if (tab === 'refer_earn') {
                    setCurrentTab('profile');
                    showTunedToast("🎁 Refer & Earn: Share QuizKart with friends from your Profile & Wallet to earn bonus cash!");
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  } else if (tab === 'withdrawal_history') {
                    setCurrentTab('history');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  } else if (tab === 'custom_url') {
                    if (customUrl) {
                      if (customUrl.startsWith('http://') || customUrl.startsWith('https://')) {
                        window.location.href = customUrl;
                      } else {
                        window.location.href = `https://${customUrl}`;
                      }
                    }
                  } else {
                    setCurrentTab(tab as any);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                }} 
              />
            )}

            {/* Main Interactive Hero Tournament Dashboard: All UI sections preserved (Contest Details, Live Standings, Instructions, Upcoming Rounds) */}
            <HeroSection
              todayPrize={todayPrize}
              poolData={poolData}
              onEnterQuiz={handleStartRealQuiz}
              onViewLeaderboard={() => {
                setCurrentTab('leaderboard');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onViewTransparency={() => {
                setCurrentTab('transparency');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onShowNotice={showTunedToast}
              activeContest={activeContest}
              contests={contests}
              onContestExpired={handleContestExpired}
              onContestStarted={handleContestStarted}
              onLiveStateChange={setHeroReportedLive}
              contestDurationSeconds={globalQuizTimer}
              questions={userAssignedQuestions}
              hasCompletedBefore={hasUserCompletedCurrentContest}
              leaderboard={leaderboard}
              currentUserUid={currentUser?.uid || userProfile?.uid || userProfile?.id}
              isContestLive={isContestLive}
            />
          </div>
        )}

        {/* VIEW 2: QUIZ ARENA (Active Test or Results) */}
        {currentTab === 'quiz_arena' && (
          <>
            {lastQuizResult ? (
              <QuizResult
                result={lastQuizResult}
                questions={lastQuizResult.questions && lastQuizResult.questions.length > 0 ? lastQuizResult.questions : userAssignedQuestions}
                todayPrize={todayPrize}
                onViewLeaderboard={() => {
                  setCurrentTab('leaderboard');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onRetakeOrHome={() => {
                  setLastQuizResult(null);
                  setCurrentTab('home');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onRejoinContest={() => {
                  setLastQuizResult(null);
                  handleStartRealQuiz();
                }}
              />
            ) : (
              <QuizArena
                questions={userAssignedQuestions}
                onSubmitQuiz={handleQuizSubmit}
                isPractice={isPracticeMode}
                todayPrize={todayPrize}
                poolData={poolData}
                contestDurationSeconds={globalQuizTimer}
                onQuitQuiz={() => {
                  setCurrentTab('home');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              />
            )}
          </>
        )}

        {/* VIEW 3: LIVE LEADERBOARD */}
        {currentTab === 'leaderboard' && (
          <LiveLeaderboard
            leaderboard={leaderboard}
            currentUserId={userProfile.name}
            currentUserUid={currentUser?.uid || userProfile?.uid || userProfile?.id}
            userAvatar={userProfile.avatarUrl}
            userProfile={userProfile}
            activeContest={activeContest}
            isContestLive={isContestLive}
            todayPrize={todayPrize}
            hasUserCompletedAttempt={hasUserCompletedCurrentContest}
            isLoading={isLeaderboardLoading}
            syncError={leaderboardSyncError}
            onEnterQuiz={handleStartRealQuiz}
            isQuizActive={isQuizActive}
          />
        )}

        {/* VIEW 4: TRANSPARENCY & POOL ECONOMICS */}
        {currentTab === 'transparency' && (
          <TransparencySection
            initialPool={poolData}
            onEnterQuiz={handleStartRealQuiz}
            isQuizActive={isQuizActive}
            userProfile={userProfile}
            deposits={deposits}
            withdrawals={withdrawals}
            userQuizAttempts={userQuizAttempts}
            onShowToast={showTunedToast}
            onOpenSupport={() => {
              setCurrentTab('support');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 5: PROFILE & WALLET */}
        {currentTab === 'profile' && (
          <ProfileWallet
            userProfile={userProfile}
            onUpdateProfile={handleUpdateProfile}
            onEnterQuiz={handleStartRealQuiz}
            isQuizActive={isQuizActive}
            currentUser={currentUser}
            onGoogleSignIn={async () => handleOpenAuthModal(1)}
            onSignOut={async () => {
              try {
                localStorage.removeItem('quizkart_is_authenticated');
                localStorage.removeItem('quizkart_profile_manually_saved');
                localStorage.removeItem('quizkart_user_quiz_attempts');
                localStorage.removeItem('quizkart_active_pending_withdrawal_id');
                localStorage.setItem('quizkart_current_tab', 'home');
              } catch {}
              processedDepositTxIdsRef.current.clear();
              processedWithdrawalTxIdsRef.current.clear();
              setDeposits([]);
              setWithdrawals([]);
              setUserQuizAttempts([]);
              setIsUserAuthenticated(false);
              setCurrentTab('home');
              setAuthModalStep(1);
              setIsAuthModalOpen(true);
              await logOutUser();
            }}
            onDeleteAccount={async (deletedRecord) => {
              try {
                localStorage.removeItem('quizkart_is_authenticated');
                localStorage.removeItem('quizkart_profile_manually_saved');
                localStorage.removeItem('quizkart_user_quiz_attempts');
                localStorage.setItem('quizkart_current_tab', 'home');
                const targetEmail = deletedRecord?.email || userProfile.email;
                if (targetEmail) {
                  deleteUserProfileFromFirestore(targetEmail).catch(() => {});
                }
              } catch {}
              setUserQuizAttempts([]);
              setIsUserAuthenticated(false);
              setCurrentTab('home');
              await logOutUser();
              setAuthModalStep(1);
              setIsAuthModalOpen(true);
            }}
            onOpenAuthModal={handleOpenAuthModal}
            onShowNotice={showTunedToast}
            deposits={deposits}
            onAddDeposit={handleAddDeposit}
            withdrawals={withdrawals}
            onAddWithdrawal={handleAddWithdrawal}
            quizAttempts={userQuizAttempts}
            onOpenDeposit={() => {
              if (userProfile.isBlocked) {
                soundFx.playWrong();
                showTunedToast('Account Blocked by Admin: Deposits are restricted for your account.');
                return;
              }
              setCurrentTab('deposit');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenWithdraw={() => {
              if (userProfile.isBlocked) {
                soundFx.playWrong();
                showTunedToast('Account Blocked by Admin: Withdrawals are restricted for your account.');
                return;
              }
              setCurrentTab('withdrawal');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenEditProfile={() => {
              setCurrentTab('edit_profile');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenHistory={(tab) => {
              setHistoryInitialTab(tab || 'deposits');
              setCurrentTab('history');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenReferralHistory={() => {
              try {
                if (window.history?.pushState && window.history.state?.quizkartReferralTab !== 'referral_history') {
                  window.history.pushState({ quizkartReferralTab: 'referral_history' }, '');
                }
              } catch {}
              setCurrentTab('referral_history');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenProgramDetails={() => {
              try {
                if (window.history?.pushState && window.history.state?.quizkartReferralTab !== 'referral_details') {
                  window.history.pushState({ quizkartReferralTab: 'referral_details' }, '');
                }
              } catch {}
              setCurrentTab('referral_details');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 6: DEDICATED FULL-PAGE DEPOSIT SCREEN */}
        {currentTab === 'deposit' && (
          <DepositPage
            userProfile={userProfile}
            onUpdateProfile={handleUpdateProfile}
            deposits={deposits}
            onAddDeposit={handleAddDeposit}
            onBackToDashboard={() => {
              setCurrentTab('home');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onBackToProfile={() => {
              setCurrentTab('profile');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenHistory={() => {
              setHistoryInitialTab('deposits');
              setCurrentTab('history');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            activeDepositQr={activeDepositQr}
          />
        )}

        {/* VIEW 7: DEDICATED FULL-PAGE TRANSACTION HISTORY SCREEN */}
        {currentTab === 'history' && (
          <TransactionHistoryPage
            userProfile={userProfile}
            deposits={deposits}
            withdrawals={withdrawals}
            initialTab={historyInitialTab}
            onBack={() => {
              setCurrentTab('profile');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 8: DEDICATED FULL-PAGE EDIT PROFILE SCREEN (IMAGE 1 REF) */}
        {currentTab === 'edit_profile' && (
          <EditProfilePage
            userProfile={userProfile}
            currentUser={currentUser}
            onUpdateProfile={handleUpdateProfile}
            onRedirectToChangeEmail={() => {
              setIsEmailChangeMode(true);
              setAuthModalStep(1);
              setIsAuthModalOpen(true);
            }}
            onBack={() => {
              setCurrentTab('profile');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 9: DEDICATED FULL-PAGE WITHDRAWAL SCREEN (IMAGES 5 & 6 REF) */}
        {currentTab === 'withdrawal' && (
          <WithdrawalPage
            userProfile={userProfile}
            onUpdateProfile={handleUpdateProfile}
            onSubmitWithdrawal={handleAddWithdrawal}
            existingWithdrawals={withdrawals}
            quizAttempts={userQuizAttempts}
            onBackToProfile={() => {
              setCurrentTab('profile');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenHistory={() => {
              setHistoryInitialTab('withdrawals');
              setCurrentTab('history');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 10: DEDICATED FULL-PAGE CUSTOMER SUPPORT SCREEN */}
        {currentTab === 'support' && (
          <SupportPage
            userProfile={userProfile}
            deposits={deposits}
            withdrawals={withdrawals}
            userQuizAttempts={userQuizAttempts}
            onBack={() => {
              setCurrentTab('transparency');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onViewTickets={() => {
              setCurrentTab('support_tickets');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onShowToast={showTunedToast}
          />
        )}

        {/* VIEW 11: DEDICATED FULL-PAGE SUPPORT TICKETS SCREEN */}
        {currentTab === 'support_tickets' && (
          <SupportTicketsPage
            userProfile={userProfile}
            onBack={() => {
              setCurrentTab('support');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onShowToast={showTunedToast}
          />
        )}

        {/* VIEW 12: DEDICATED FULL-PAGE REFERRAL HISTORY SCREEN */}
        {currentTab === 'referral_history' && (
          <ReferralHistoryPage
            userProfile={userProfile}
            onBack={() => {
              setCurrentTab('profile');
              try {
                if (window.history?.state?.quizkartReferralTab) {
                  window.history.back();
                }
              } catch {}
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* VIEW 13: DEDICATED FULL-PAGE PROGRAM DETAILS SCREEN */}
        {currentTab === 'referral_details' && (
          <ProgramDetailsPage
            onBack={() => {
              setCurrentTab('profile');
              try {
                if (window.history?.state?.quizkartReferralTab) {
                  window.history.back();
                }
              } catch {}
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
      </main>

      {/* Wallet Entry Confirmation Modal */}
      <WalletEntryConfirmModal
        isOpen={isWalletConfirmModalOpen}
        onClose={() => setIsWalletConfirmModalOpen(false)}
        entryFee={activeContestEntryFee}
        walletBalance={userProfile.walletBalance}
        onConfirmAndJoin={handleConfirmWalletEntry}
        onAddFunds={handleAddFundsFromModal}
      />

      {/* 3-Step Google Authentication & Profile Setup Full-Page View */}
      <AuthModal
        isOpen={isAuthModalOpen && !isAdminPageActive && !isAdminAuthModalOpen}
        onClose={() => {
          if (isUserAuthenticated || isEmailChangeMode) {
            setIsAuthModalOpen(false);
            setIsEmailChangeMode(false);
          }
        }}
        initialStep={authModalStep}
        onGoogleSignInPopup={signInWithGoogle}
        onCompleteSignUp={handleCompleteSignUp}
        onUpdateEmailOnly={handleUpdateEmailOnly}
        isEmailChangeMode={isEmailChangeMode}
        prefilledEmail={userProfile.email}
        prefilledName={userProfile.name}
        prefilledMobile={userProfile.mobile}
        prefilledCountryCode={userProfile.countryCode || '+91'}
        prefilledAvatar={userProfile.avatarUrl}
        isAlreadySignedUp={Boolean(userProfile.isRegistered && userProfile.email)}
      />

      {/* Secret Admin Authentication Modal */}
      <AdminAuthModal
        isOpen={isAdminAuthModalOpen}
        onClose={() => {
          setIsAdminAuthModalOpen(false);
          clearAdminHash();
        }}
        onSuccess={() => {
          try {
            localStorage.setItem('quizkart_admin_authenticated', 'true');
            sessionStorage.setItem('quizkart_admin_authenticated', 'true');
          } catch {}
          setIsAdminAuthModalOpen(false);
          setIsAdminPageActive(true);
        }}
      />

      {/* Floating Notice Toast */}
      {toastNotice && (
        <div
          id="welcome-toast-banner"
          style={{
            background: 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)',
            color: '#FFFFFF'
          }}
          className="fixed bottom-6 right-6 z-50 flex items-center justify-center px-5 py-3 text-white rounded-xl shadow-2xl text-xs sm:text-sm font-bold animate-in fade-in slide-in-from-bottom-2"
        >
          <span>{toastNotice}</span>
        </div>
      )}
    </div>
  );
}
