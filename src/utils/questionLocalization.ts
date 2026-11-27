import { Question } from '../types';
import { HINDI_QUESTION_MAP } from '../data/quizTranslations';

export type QuizLanguage = 'English' | 'Hindi';
export type ShortLanguageCode = 'en' | 'hi';

export interface LocalizedQuestionContent {
  question: string;
  options: [string, string, string, string];
  explanation: string;
  resolvedLanguage: ShortLanguageCode;
  isTranslated: boolean;
}

export interface TranslatedQuestionPayload {
  sourceLanguage: ShortLanguageCode;
  targetLanguage: ShortLanguageCode;
  questionEn: string;
  questionHi: string;
  optionsEn: [string, string, string, string];
  optionsHi: [string, string, string, string];
  explanationEn: string;
  explanationHi: string;
  translationStatus: 'complete' | 'partial' | 'failed';
  translationError?: string;
  translatedAt?: string;
}

const DEVANAGARI_REGEX = /[\u0900-\u097F]/g;
const LATIN_LETTER_REGEX = /[A-Za-z]/g;

/**
 * Detects whether text (question + options) is primarily Hindi (Devanagari script) or English.
 */
export function detectTextLanguage(text: string): ShortLanguageCode {
  if (!text || typeof text !== 'string') return 'en';
  const devanagariMatches = text.match(DEVANAGARI_REGEX);
  const latinMatches = text.match(LATIN_LETTER_REGEX);
  const devCount = devanagariMatches ? devanagariMatches.length : 0;
  const latCount = latinMatches ? latinMatches.length : 0;
  if (devCount > 0 && devCount >= latCount * 0.25) {
    return 'hi';
  }
  return 'en';
}

export function detectQuestionLanguage(
  q: Pick<Question, 'question' | 'stem' | 'options' | 'sourceLanguage'>
): ShortLanguageCode {
  if (q.sourceLanguage === 'hi' || q.sourceLanguage === 'en') {
    const sample = `${q.stem || q.question || ''} ${(q.options || []).join(' ')}`.trim();
    if (!sample) return q.sourceLanguage;
    return q.sourceLanguage;
  }
  const combined = `${q.stem || q.question || ''} ${(q.options || []).join(' ')}`;
  return detectTextLanguage(combined);
}

function normalizeFourOptions(raw: unknown): [string, string, string, string] | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const normalized = raw.slice(0, 4).map((opt) => String(opt ?? '').trim());
  if (normalized.some((opt) => !opt)) return null;
  return [normalized[0], normalized[1], normalized[2], normalized[3]];
}

function hasValidFourOptions(raw: unknown): raw is [string, string, string, string] {
  return normalizeFourOptions(raw) !== null;
}

/**
 * Non-destructively populates missing bilingual fields on a Question from existing
 * fields and legacy static seed map (for IDs 1..19), without mutating correctIndex.
 */
export function normalizeQuestionBilingualFields(q: Question): Question {
  if (!q) return q;
  const primaryStem = String(q.stem || q.question || '').trim();
  const primaryOptions = normalizeFourOptions(q.options) || [
    String(q.options?.[0] ?? ''),
    String(q.options?.[1] ?? ''),
    String(q.options?.[2] ?? ''),
    String(q.options?.[3] ?? '')
  ];
  const primaryExplanation = String(q.explanation || '').trim();
  const detectedLang = q.sourceLanguage || detectTextLanguage(`${primaryStem} ${primaryOptions.join(' ')}`);

  let questionEn = q.questionEn ? String(q.questionEn).trim() : '';
  let questionHi = q.questionHi ? String(q.questionHi).trim() : '';
  let optionsEn = normalizeFourOptions(q.optionsEn) || undefined;
  let optionsHi = normalizeFourOptions(q.optionsHi) || undefined;
  let explanationEn = q.explanationEn ? String(q.explanationEn).trim() : '';
  let explanationHi = q.explanationHi ? String(q.explanationHi).trim() : '';

  if (detectedLang === 'hi') {
    if (!questionHi && primaryStem) questionHi = primaryStem;
    if (!optionsHi && hasValidFourOptions(primaryOptions)) optionsHi = primaryOptions;
    if (!explanationHi && primaryExplanation) explanationHi = primaryExplanation;
  } else {
    if (!questionEn && primaryStem) questionEn = primaryStem;
    if (!optionsEn && hasValidFourOptions(primaryOptions)) optionsEn = primaryOptions;
    if (!explanationEn && primaryExplanation) explanationEn = primaryExplanation;
  }

  // Hydrate legacy seed Hindi translation when ID matches built-in seed questions (1..19)
  const legacyHi = HINDI_QUESTION_MAP[Number(q.id)];
  if (legacyHi && !q.isCustom && detectedLang === 'en') {
    if (!questionHi && legacyHi.question) questionHi = legacyHi.question;
    if (!optionsHi && hasValidFourOptions(legacyHi.options)) {
      optionsHi = normalizeFourOptions(legacyHi.options) || undefined;
    }
  }

  const hasEn = Boolean(questionEn && optionsEn);
  const hasHi = Boolean(questionHi && optionsHi);
  const translationStatus: Question['translationStatus'] =
    hasEn && hasHi
      ? 'complete'
      : q.translationStatus === 'failed'
      ? 'failed'
      : 'partial';

  return {
    ...q,
    sourceLanguage: detectedLang,
    ...(questionEn ? { questionEn } : {}),
    ...(questionHi ? { questionHi } : {}),
    ...(optionsEn ? { optionsEn } : {}),
    ...(optionsHi ? { optionsHi } : {}),
    ...(explanationEn ? { explanationEn } : {}),
    ...(explanationHi ? { explanationHi } : {}),
    translationStatus
  };
}

export function hasCompleteBilingualTranslation(q: Question): boolean {
  const norm = normalizeQuestionBilingualFields(q);
  return Boolean(
    norm.questionEn &&
    norm.questionHi &&
    hasValidFourOptions(norm.optionsEn) &&
    hasValidFourOptions(norm.optionsHi)
  );
}

/**
 * Single authoritative localization resolver used by QuizArena and QuizResult.
 * Always keeps option indices [0, 1, 2, 3] aligned with correctIndex/correctKey.
 */
export function getLocalizedQuestionContent(
  q: Question,
  language: QuizLanguage
): LocalizedQuestionContent {
  const normalized = normalizeQuestionBilingualFields(q);
  const fallbackStem = String(q.question || q.stem || '').trim();
  const fallbackOptions: [string, string, string, string] = [
    String(q.options?.[0] ?? ''),
    String(q.options?.[1] ?? ''),
    String(q.options?.[2] ?? ''),
    String(q.options?.[3] ?? '')
  ];
  const fallbackExplanation = String(q.explanation || '').trim();

  if (language === 'Hindi') {
    const hiStem = normalized.questionHi || '';
    const hiOptions = normalizeFourOptions(normalized.optionsHi);
    const hiExplanation = normalized.explanationHi || fallbackExplanation;

    if (hiStem && hiOptions) {
      return {
        question: hiStem,
        options: hiOptions,
        explanation: hiExplanation,
        resolvedLanguage: 'hi',
        isTranslated: true
      };
    }

    if (hiStem || hiOptions) {
      return {
        question: hiStem || fallbackStem,
        options: hiOptions || fallbackOptions,
        explanation: hiExplanation,
        resolvedLanguage: hiStem ? 'hi' : (normalized.sourceLanguage || 'en'),
        isTranslated: Boolean(hiStem || hiOptions)
      };
    }

    return {
      question: fallbackStem,
      options: fallbackOptions,
      explanation: fallbackExplanation,
      resolvedLanguage: normalized.sourceLanguage || 'en',
      isTranslated: normalized.sourceLanguage === 'hi'
    };
  }

  // English mode
  const enStem = normalized.questionEn || '';
  const enOptions = normalizeFourOptions(normalized.optionsEn);
  const enExplanation = normalized.explanationEn || fallbackExplanation;

  if (enStem && enOptions) {
    return {
      question: enStem,
      options: enOptions,
      explanation: enExplanation,
      resolvedLanguage: 'en',
      isTranslated: true
    };
  }

  if (enStem || enOptions) {
    return {
      question: enStem || fallbackStem,
      options: enOptions || fallbackOptions,
      explanation: enExplanation,
      resolvedLanguage: enStem ? 'en' : (normalized.sourceLanguage || 'hi'),
      isTranslated: Boolean(enStem || enOptions)
    };
  }

  return {
    question: fallbackStem,
    options: fallbackOptions,
    explanation: fallbackExplanation,
    resolvedLanguage: normalized.sourceLanguage || 'en',
    isTranslated: normalized.sourceLanguage === 'en'
  };
}

export interface TranslationApiResponse {
  ok: boolean;
  translated?: TranslatedQuestionPayload;
  errorCode?: 'server_unavailable' | 'quota_exceeded' | 'unauthenticated' | 'permission_denied' | 'invalid_input' | 'translation_failed';
  errorMessage?: string;
}

export interface BatchTranslationApiResponse {
  ok: boolean;
  results: Array<{
    id?: number;
    ok: boolean;
    translated?: TranslatedQuestionPayload;
    errorMessage?: string;
  }>;
  errorCode?: 'server_unavailable' | 'quota_exceeded' | 'unauthenticated' | 'permission_denied' | 'invalid_input' | 'translation_failed';
  errorMessage?: string;
}

async function getAdminBearerToken(forceRefresh = false): Promise<string> {
  try {
    const { getActiveAdminAuthContext } = await import('../firebase');
    const ctx = getActiveAdminAuthContext();
    if (ctx.user) {
      return (await ctx.user.getIdToken(forceRefresh).catch(() => '')) || '';
    }
  } catch {}
  return '';
}

function mapHttpStatusToErrorCode(
  status: number,
  bodyCode?: string
): TranslationApiResponse['errorCode'] {
  if (status === 401 || bodyCode === 'UNAUTHENTICATED') return 'unauthenticated';
  if (status === 403 || bodyCode === 'FORBIDDEN') return 'permission_denied';
  if (status === 429 || bodyCode === 'QUOTA_EXCEEDED') return 'quota_exceeded';
  if (status === 400 || bodyCode === 'INVALID_INPUT') return 'invalid_input';
  if (status === 503 || status === 502 || status === 504 || bodyCode === 'SERVER_UNAVAILABLE') {
    return 'server_unavailable';
  }
  return 'translation_failed';
}

export async function requestQuestionTranslationFromServer(input: {
  question: string;
  options: [string, string, string, string];
  explanation?: string;
  sourceLanguage?: ShortLanguageCode;
  correctIndex?: number;
}): Promise<TranslationApiResponse> {
  const execFetch = async (forceRefresh: boolean) => {
    const token = await getAdminBearerToken(forceRefresh);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch('/api/admin/translate-question', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(input)
    });
  };

  try {
    let res = await execFetch(false);
    if (res.status === 401) {
      res = await execFetch(true);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok || !json?.translated) {
      return {
        ok: false,
        errorCode: mapHttpStatusToErrorCode(res.status, json?.code),
        errorMessage: json?.error || `Translation server returned HTTP ${res.status}.`
      };
    }
    return { ok: true, translated: json.translated as TranslatedQuestionPayload };
  } catch (err: any) {
    return {
      ok: false,
      errorCode: 'server_unavailable',
      errorMessage: err?.message || 'Unable to reach translation server.'
    };
  }
}

export async function requestBatchQuestionTranslationFromServer(
  items: Array<{
    id?: number;
    question: string;
    options: [string, string, string, string];
    explanation?: string;
    sourceLanguage?: ShortLanguageCode;
    correctIndex?: number;
  }>
): Promise<BatchTranslationApiResponse> {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, results: [] };
  }

  const execFetch = async (forceRefresh: boolean) => {
    const token = await getAdminBearerToken(forceRefresh);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch('/api/admin/translate-questions-batch', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ questions: items })
    });
  };

  try {
    let res = await execFetch(false);
    if (res.status === 401) {
      res = await execFetch(true);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        ok: false,
        results: Array.isArray(json?.results) ? json.results : [],
        errorCode: mapHttpStatusToErrorCode(res.status, json?.code),
        errorMessage: json?.error || `Batch translation failed with HTTP ${res.status}.`
      };
    }
    return {
      ok: true,
      results: Array.isArray(json.results) ? json.results : []
    };
  } catch (err: any) {
    return {
      ok: false,
      results: [],
      errorCode: 'server_unavailable',
      errorMessage: err?.message || 'Unable to reach translation server.'
    };
  }
}

/**
 * Merges a server-translated bilingual payload back onto a Question object
 * while strictly keeping correctIndex / correctKey / answer untouched.
 */
export function applyTranslatedPayloadToQuestion(
  q: Question,
  translated: TranslatedQuestionPayload
): Question {
  const correctIdx =
    typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
      ? q.correctIndex
      : 0;
  const correctKey = (['A', 'B', 'C', 'D'][correctIdx] as 'A' | 'B' | 'C' | 'D') || q.correctKey || 'A';

  return normalizeQuestionBilingualFields({
    ...q,
    sourceLanguage: translated.sourceLanguage,
    questionEn: translated.questionEn,
    questionHi: translated.questionHi,
    optionsEn: translated.optionsEn,
    optionsHi: translated.optionsHi,
    explanationEn: translated.explanationEn,
    explanationHi: translated.explanationHi,
    correctIndex: correctIdx,
    correctKey,
    translationStatus: translated.translationStatus,
    translationError: translated.translationError || '',
    translatedAt: translated.translatedAt || new Date().toISOString()
  });
}
