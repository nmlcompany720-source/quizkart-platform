export type QuestionCategory = 'Maths' | 'Reasoning' | 'Science' | 'GK' | 'English';

export interface Question {
  id: number;
  stem?: string; // Question text
  question: string; // Question text (supports both stem and question)
  options: [string, string, string, string];
  correctIndex: number;
  correctKey?: 'A' | 'B' | 'C' | 'D';
  answer?: {
    key: 'A' | 'B' | 'C' | 'D';
    text: string;
  };
  category: QuestionCategory | 'General Knowledge' | 'Science & Tech' | 'Indian Heritage' | 'Current Affairs' | 'Geography & Nature' | string;
  explanation: string;
  difficulty: 'Easy' | 'Medium' | 'Hard' | 'Expert';
  createdAt?: string;
  updatedAt?: string;
  sessionUserId?: string;
  sessionId?: string;
  slotIndex?: number;
  isShuffledFallback?: boolean;
  assignedUserId?: string;
  isCustom?: boolean;
  isRetake?: boolean;
  originalSourceId?: number;
  subject?: string;
  blockNumber?: number;
  isDynamicBlock?: boolean;
  sourceLanguage?: 'en' | 'hi';
  questionEn?: string;
  questionHi?: string;
  optionsEn?: [string, string, string, string];
  optionsHi?: [string, string, string, string];
  explanationEn?: string;
  explanationHi?: string;
  translationStatus?: 'complete' | 'partial' | 'failed' | 'pending';
  translationError?: string;
  translatedAt?: string;
}

export interface UserAddress {
  fullName: string;
  phoneNumber: string;
  flatHouse?: string;
  area?: string;
  streetAddress: string;
  city: string;
  state: string;
  pincode: string;
  landmark?: string;
}

export interface EmailSubscriptionPreferences {
  isSubscribed: boolean;
  email: string;
  notifyJackpots: boolean;
  notifyDailyResults: boolean;
  notifyPrizeDispatch?: boolean;
  frequency: 'instant' | 'daily_digest';
  subscribedAt?: string;
}

export type ReferralProgramType = 'deposit_share' | 'fixed_bonus';

export type ReferralProgramStatus = 'disabled_pending_legal_review' | 'active';

export type ReferralProgramStackingRule =
  | 'highest_only'
  | 'both'
  | 'deposit_share_only'
  | 'fixed_bonus_only';

export type ReferralHistoryDisplayStatus =
  | 'Registered'
  | 'Pending Qualification'
  | 'Qualified'
  | 'Reward Pending'
  | 'Approved'
  | 'Paid'
  | 'Rejected'
  | 'credited'
  | 'pending'
  | 'disabled_pending_legal_review'
  | 'ineligible';

export type ReferralRewardLedgerStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'PAID'
  | 'REJECTED'
  | 'CANCELLED';

export interface ReferralRecord {
  id: string;
  friendName: string;
  friendMobileMasked: string;
  signupDate: string;
  bonusAmount: number;
  status: ReferralHistoryDisplayStatus;
  programType?: ReferralProgramType;
  rewardType?: string;
  transactionRef?: string;
  referralEventId?: string;
  referredUserUid?: string;
  eligible?: boolean;
  ineligibleReason?: string;
  qualifyingEventStatus?: string;
  paymentStatus?: 'Paid' | 'Approved' | 'Pending' | 'Rejected' | 'Cancelled' | 'Disabled — Pending Legal Review';
  rewardId?: string;
  calculationDetails?: string;
  rejectionReason?: string;
  paidAt?: string;
}

export interface ReferralDetails {
  referralCode: string;
  referralLink: string;
  totalReferralsCount: number;
  totalBonusEarned: number;
  rewardPerReferral: number;
  friendBonus: number;
  history: ReferralRecord[];
}

export interface ReferralEligibilitySettings {
  excludeSelfReferral: boolean;
  excludeDuplicateAccounts: boolean;
  excludeFailedCancelledRefundedDeposits: boolean;
  excludeSuspiciousActivity: boolean;
}

export interface DepositShareProgramConfig {
  id: 'deposit_share';
  name: 'Deposit Share Rewards';
  enabled: boolean;
  status: ReferralProgramStatus;
  percentage: number;
  minQualifyingDeposit?: number;
  rewardType: string;
  deductFromReferredDeposit: false;
  allowAutoEnable: false;
  requireCompletedDeposit: boolean;
  eligibility: ReferralEligibilitySettings;
  updatedAt?: string;
  updatedBy?: string;
}

export interface FixedReferralBonusProgramConfig {
  id: 'fixed_bonus';
  name: 'Fixed Referral Bonus';
  enabled: boolean;
  status: ReferralProgramStatus;
  fixedAmount: number;
  minQualifyingDeposit?: number;
  rewardType: string;
  idempotencyRequired: true;
  idempotencyKeyPattern: string;
  allowAutoEnable: false;
  minQualifyingAction: 'signup_and_verified_deposit' | 'signup_only';
  eligibility: ReferralEligibilitySettings;
  updatedAt?: string;
  updatedBy?: string;
}

export interface ReferralAdminAuditEntry {
  id: string;
  timestamp: string;
  adminEmail: string;
  program: ReferralProgramType | 'system';
  action: string;
  details: string;
}

export interface ReferralProgramConfig {
  depositShare: DepositShareProgramConfig;
  fixedBonus: FixedReferralBonusProgramConfig;
  stackingRule?: ReferralProgramStackingRule;
  auditLogs: ReferralAdminAuditEntry[];
  updatedAt: string;
  updatedBy?: string;
}

export interface ReferralAttributionRecord {
  attributionId: string;
  referralCode: string;
  referrerUid: string;
  referrerEmail?: string;
  referrerName?: string;
  referredUid: string;
  referredEmail?: string;
  referredName: string;
  referredMasked: string;
  referredMobileLast10?: string;
  status: 'Registered' | 'Pending Qualification' | 'Qualified' | 'Reward Pending' | 'Approved' | 'Paid' | 'Rejected';
  qualifyingEventStatus: string;
  latestRewardId?: string;
  depositId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReferralRewardLedgerRecord {
  rewardId: string;
  attributionId: string;
  referrerUid: string;
  referrerEmail: string;
  referrerName: string;
  referredUid: string;
  referredName: string;
  referredMasked: string;
  referralCode: string;
  programId: ReferralProgramType;
  programName: string;
  depositId?: string;
  basisAmount: number;
  ratePercent?: number;
  fixedAmount?: number;
  calculationDetails: string;
  rewardAmount: number;
  status: ReferralRewardLedgerStatus;
  qualifyingEventStatus: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  paidAt?: string;
  paidBy?: string;
  paymentReference?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  reason?: string;
}

export interface UserProfile {
  name: string;
  mobile: string;
  email: string;
  address: UserAddress;
  upiId: string;
  walletBalance: number;
  quizzesPlayed: number;
  totalWonAmount: number;
  winningsSpentOnEntries?: number;
  productsWonCount: number;
  isRegistered: boolean;
  avatarUrl?: string;
  countryCode?: string;
  emailSubscription?: EmailSubscriptionPreferences;
  referrals?: ReferralDetails;
  referredBy?: {
    referrerUid: string;
    referrerEmail?: string;
    referrerCustomUserId?: string;
    referrerCode: string;
    boundAt: string;
    attributionId?: string;
  };
  referralClaimWindowClosed?: boolean;
  kycStatus?: 'Verified' | 'Pending' | 'Unverified';
  kycDocType?: 'Aadhaar' | 'PAN';
  kycDocNumberMasked?: string;
  isVerifiedForOneClickDispatch?: boolean;
  id?: string;
  customUserId?: string;
  userNumber?: number;
  uid?: string;
  isBlocked?: boolean;
  blockReason?: string;
  registrationDate?: string;
  passwordStatus?: string;
  hasPassword?: boolean;
  isDeleted?: boolean;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
  deletedTimestampMs?: number;
  lastCreditedDepositId?: string;
  quizActivity?: QuizAttemptResult[];
}

export type ContestType = 'cash' | 'product';

export interface CashContestConfig {
  entryFee: number;
  prizePool: number;
  shareBreakdownType: 'single_winner' | 'multi_rank' | 'top_10' | 'top_20' | 'top_25' | 'top_50' | string;
  winnerShareSummary: string;
  cashImageUrl?: string;
}

export interface ProductContestConfig {
  itemTitle: string;
  brand: string;
  marketValue: number;
  retailValue: number;
  productImageUrl: string;
  ecommerceFulfillmentLink: string;
  deliveryPartner: string;
  estimatedDeliveryDays: string;
}

export interface ActiveContest {
  id: string;
  type: ContestType;
  title: string;
  overlayTitle?: string;
  badge?: string;
  entryFee: number;
  maxParticipants?: number;
  winnersCount?: number;
  realJoins?: number;
  totalRevenue?: number;
  confirmedPaidEntries?: number;
  prizePoolPaise?: number;
  referralPoolPaise?: number;
  platformMarginPaise?: number;
  winnerSlots?: number;
  cashConfig?: CashContestConfig;
  productConfig?: ProductContestConfig;
  status: 'active' | 'scheduled' | 'completed' | 'expired' | 'full';
  scheduledTime?: string; // Start Timer (ISO timestamp)
  endTime?: string;       // End Timer (ISO timestamp)
  activatedAt?: string;   // Timestamp when contest went LIVE
  randomBasePercent?: number; // Single random base (25% - 45%) generated 30s after LIVE
  autoPilotRecurring?: boolean;
  isDeleted?: boolean;
  deletedAt?: string;
  questionIds: number[];
  createdAt: string;
}

export type BannerTargetPage = 'home' | 'quiz_arena' | 'leaderboard' | 'transparency' | 'profile' | 'refer_earn' | 'withdrawal_history' | 'custom_url';

export interface BannerSlide {
  id: string;
  imageUrl: string;
  title: string;
  subtitle?: string;
  badge?: string;
  actionText?: string;
  actionTab?: BannerTargetPage;
  customUrl?: string;
  isEnabled: boolean;
}

export interface AnnouncementSettings {
  text: string;
  isEnabled: boolean;
  speed?: 'normal' | 'slow' | 'fast';
}

export interface AutoPilotSettings {
  isEnabled: boolean;
  dailyTime: string; // e.g. "8:00 PM Daily Blitz"
  contestType: ContestType;
  entryFee: number;
  cashPrizePool?: number;
  productItemTitle?: string;
  productMarketValue?: number;
  productImageUrl?: string;
  ecommerceFulfillmentLink?: string;
  lastAutoRunDate?: string;
  nextRunTimeDisplay: string;
}

export interface LeaderboardEntry {
  id: string;
  entryId?: string;
  contestId?: string;
  ownerUid?: string;
  rank: number;
  userName: string;
  avatar: string;
  score: number;
  totalQuestions: number;
  timeTakenSeconds: number;
  formattedTime: string;
  city: string;
  state: string;
  rewardText: string;
  rewardType: 'product' | 'cashback' | 'none';
  rewardAmount?: number;
  settlementStatus?: 'pending' | 'settled';
  settledPrizeRupees?: number;
  provisionalPrizeRupees?: number;
  isCurrentUser?: boolean;
  timestamp: string;
  submittedAt: string;
  securityBreached?: boolean;
  isDemo?: boolean;
  isSimulated?: boolean;
  demoLabel?: string;
}

export interface QuizAttemptResult {
  attemptId: string;
  entryId?: string;
  userId?: string;
  ownerUid?: string;
  userEmail?: string;
  userName?: string;
  quizDate: string;
  score: number;
  totalQuestions: number;
  timeTakenSeconds: number;
  answers: Record<number, number>; // questionId -> selectedIndex
  markedForReview: number[];
  rank: number;
  totalParticipants: number;
  rewardWon: string;
  rewardType: 'product' | 'cashback' | 'none';
  rewardAmount?: number;
  finalPrizeRupees?: number;
  settlementStatus?: 'pending' | 'settled';
  provisionalPrizeRupees?: number;
  payoutMessage?: string;
  selectedMessageOption?: number;
  deliveryAddress?: UserAddress;
  upiId?: string;
  securityBreached?: boolean;
  securityBreachReason?: string;
  securityIncidentId?: string;
  securityDeviceInfo?: string;
  securityDeviceModel?: string;
  securityReviewStatus?: 'Under Review' | 'Reviewed' | 'Cleared' | 'Disqualified';
  securityReviewedBy?: string;
  securityReviewedAt?: string;
  securityReviewAction?: 'confirm_disqualification' | 'clear_violation' | 'keep_under_review';
  securityReviewNote?: string;
  title?: string;
  submittedAt?: string;
  contestId?: string;
  competitionId?: string;
  quizId?: string;
  correctAnswers?: number;
  wrongAnswers?: number;
  accuracy?: number;
  questions?: Question[];
  isPracticeMode?: boolean;
  isDemo?: boolean;
}

export interface DailyPrizeItem {
  id: string;
  title: string;
  badge?: string;
  mrp: number;
  retailValue: number;
  brand: string;
  category: string;
  imageUrl: string;
  features: string[];
  deliveryPartner: string;
  estimatedDeliveryDays: string;
}

export interface PoolEconomics {
  entryFee: number;
  activeParticipants: number;
  targetParticipants: number;
  totalPoolAmount: number;
  productSharePercentage: number; // 50%
  runnerUpCashbackPercentage: number; // 45%
  platformFeePercentage: number; // 5%
  productPrizeValue: number;
  runnerUpPoolValue: number;
  platformFeeValue: number;
}

export interface SecurityViolationLog {
  id: string;
  firestoreDocId?: string;
  incidentDisplayId?: string;
  attemptId?: string;
  entryId?: string;
  contestId?: string;
  ownerUid?: string;
  userId?: string;
  userEmail?: string;
  userName: string;
  phone?: string;
  city?: string;
  timestamp: string;
  submittedAt?: string;
  violationType: string;
  severity: 'Critical (Disqualified)' | 'High (Forced Termination)' | 'Warning';
  actionTaken: string;
  deviceInfo: string;
  deviceModel?: string;
  ipAddress?: string;
  score?: number;
  totalQuestions?: number;
  timeTakenSeconds?: number;
  settlementStatus?: 'pending' | 'settled';
  securityBreached?: boolean;
  status: 'Flagged' | 'Reviewed' | 'Dismissed' | 'Under Review' | 'Cleared' | 'Disqualified';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewAction?: 'confirm_disqualification' | 'clear_violation' | 'keep_under_review';
  reviewNote?: string;
  source?: 'firestore' | 'local';
  isDemo?: boolean;
  isTest?: boolean;
  isSimulated?: boolean;
}

export type PoolBreakdown = PoolEconomics;

export interface DepositRequest {
  id: string;
  requestId?: string;
  ownerUid?: string;
  userId?: string;
  userName: string;
  userEmail?: string;
  email?: string;
  phone: string;
  upiId?: string;
  amount: number;
  utrNumber: string;
  screenshotUrl?: string;
  app?: 'Google Pay' | 'PhonePe' | 'Paytm' | 'BHIM' | string;
  timestamp: string;
  date?: string;
  createdAt?: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  updatedAt?: string;
  adminActionBy?: string;
  adminActionAt?: string;
  approvedAt?: string;
  rejectedAt?: string;
  cancelledAt?: string;
  walletCredited?: boolean;
  walletCreditedAmount?: number;
  creditedAt?: string;
  firestoreDocId?: string;
}

export interface WithdrawalRequest {
  id: string;
  requestId?: string;
  ownerUid?: string;
  userId?: string;
  userName: string;
  userEmail?: string;
  email?: string;
  phone: string;
  accountHolderName: string;
  accountNumber: string;
  confirmAccountNumber?: string;
  ifscCode: string;
  amount: number;
  timestamp: string;
  date?: string;
  createdAt?: string;
  status: 'pending' | 'approved' | 'processing' | 'completed' | 'success' | 'paid' | 'rejected' | 'cancelled';
  payoutStatus?: 'pending' | 'processing' | 'completed' | 'failed' | 'refunded';
  referenceId?: string;
  adminActionBy?: string;
  adminActionAt?: string;
  approvedAt?: string;
  rejectedAt?: string;
  cancelledAt?: string;
  completedAt?: string;
  updatedAt?: string;
  walletDeducted?: boolean;
  walletDeductedAmount?: number;
  walletRefunded?: boolean;
  firestoreDocId?: string;
  adminHidden?: boolean;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'admin';
  senderName?: string;
  message: string;
  timestamp: number;
}

export interface SupportTicket {
  id: string;
  ownerUid?: string;
  userId?: string;
  userName: string;
  userEmail: string;
  userPhone: string;
  category: 'Deposit Issue' | 'Withdrawal Issue' | 'Quiz Issue' | 'Other Query';
  relatedTransactionId?: string;
  relatedTransactionDetails?: string;
  problemDescription: string;
  screenshotUrl?: string;
  imageUrls?: string[];
  status: 'Open' | 'In Progress' | 'Resolved';
  createdAt: number;
  updatedAt?: string;
  adminReply?: string;
  adminRepliedAt?: number;
  adminName?: string;
  userReadAdminReply?: boolean;
  messages?: ChatMessage[];
}

export interface ContestEntry {
  entryId: string; // e.g. "ENTRY-001"
  entrySequenceNumber: number;
  contestId: string;
  ownerUid: string;
  userEmail: string;
  userName: string;
  avatarUrl?: string;
  city?: string;
  state?: string;
  paidAmountPaise: number;
  entryFeePaise: number;
  entryFeeRupees?: number;
  paymentVerified: boolean;
  paymentTxId?: string;
  joinedAt: string;
  joinedTimestampMs: number;
  status: 'active' | 'replaced' | 'invalid' | 'settled';
  isActive: boolean;
  isValid: boolean;
  replacedByEntryId?: string;
  replacedAt?: string;
  isSubmitted: boolean;
  submittedAt?: string;
  submittedTimestampMs?: number;
  rawScore?: number;
  score?: number;
  totalQuestions?: number;
  correctCount?: number;
  wrongCount?: number;
  accuracy?: number;
  quizId?: string;
  attemptId?: string;
  timeTakenSeconds?: number;
  answers?: Record<number, number>;
  rank?: number;
  projectedPrizePaise?: number;
  projectedPrizeRupees?: number;
  settledPrizePaise?: number;
  settledPrizeRupees?: number;
  settlementStatus?: 'pending' | 'settled' | 'unsettled';
  settledAt?: string;
  securityBreached?: boolean;
  isDemo?: boolean;
  isSimulated?: boolean;
}

export interface ContestPoolCalculation {
  contestId: string;
  confirmedPaidEntries: number;
  totalConfirmedUsers: number;
  entryFeePaise: number;
  entryFeeRupees: number;
  totalRevenuePaise: number;
  totalRevenueRupees: number;
  prizePoolPaise: number;
  prizePoolRupees: number;
  referralPoolPaise: number;
  referralPoolRupees: number;
  platformMarginPaise: number;
  platformMarginRupees: number;
  winnerSlots: number;
  maxPrizePerWinnerPaise: number;
  maxPrizePerWinnerRupees: number;
  slotPayoutsPaise: { [rank: number]: number };
  slotPayoutsRupees: { [rank: number]: number };
  activeEntriesCount: number;
  submittedEntriesCount: number;
  lastRecalculatedAt: string;
}

export interface FinancialLedgerRecord {
  transactionId: string;
  contestId: string;
  entryId: string;
  ownerUid: string;
  userEmail: string;
  type: 'ENTRY_FEE' | 'REJOIN_FEE' | 'PRIZE_PAYOUT' | 'REFUND';
  amountPaise: number;
  amountRupees: number;
  timestamp: string;
  timestampMs: number;
  notes?: string;
  status?: string;
  isDemo?: boolean;
}

