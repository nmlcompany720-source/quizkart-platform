import {
  serverDb,
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction
} from './db.ts';
import type { Firestore } from 'firebase/firestore';

export interface AllocateWithdrawalIdOptions {
  firestore?: Firestore;
  counterCollection?: string;
  counterDocId?: string;
  withdrawalsCollection?: string;
}

export interface AllocatedWithdrawalIdResult {
  withdrawalId: string;
  sequenceNumber: number;
  initializedFromExisting: number;
}

const allocationQueueByKey = new Map<string, Promise<unknown>>();

/**
 * Extracts strictly sequential 4-to-5 digit QK-WTH numbers (1001..99999).
 * Intentionally ignores legacy random 6-digit IDs (e.g. QK-WTH-765504) and long timestamps.
 */
export function extractSequentialWithdrawalNumber(rawId?: string | number | null): number {
  if (rawId === undefined || rawId === null) return 0;
  const trimmed = String(rawId).trim().toUpperCase();
  const match = trimmed.match(/^QK-WTH-(\d{4,5})$/);
  if (!match || !match[1]) return 0;
  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num) || num < 1001 || num >= 100000) return 0;
  return num;
}

/**
 * Inspects existing sequential QK-WTH-XXXX documents ONLY when the global counter
 * does not exist yet so initialization never collides with existing sequence numbers.
 */
async function detectHighestAssignedSequenceNumber(
  targetDb: Firestore,
  withdrawalsCollection: string
): Promise<number> {
  let highest = 1000;
  try {
    const snap = await getDocs(collection(targetDb, withdrawalsCollection));
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown> | undefined;
      const candidates = [docSnap.id, data?.id, data?.requestId];
      for (const candidate of candidates) {
        const num = extractSequentialWithdrawalNumber(candidate as string);
        if (num > highest) {
          highest = num;
        }
      }
    });
  } catch (err) {
    console.warn('[WithdrawalSequence] Inspection fallback to baseline 1000:', (err as Error)?.message || err);
  }
  return highest;
}

/**
 * Enforces in-process serialization per counter key on top of Firestore runTransaction,
 * ensuring simultaneous HTTP requests cannot receive duplicate sequential IDs.
 */
function enqueueCounterOperation<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = allocationQueueByKey.get(queueKey) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanupPromise = next.then(
    () => undefined,
    () => undefined
  );
  allocationQueueByKey.set(queueKey, cleanupPromise);
  cleanupPromise.finally(() => {
    if (allocationQueueByKey.get(queueKey) === cleanupPromise) {
      allocationQueueByKey.delete(queueKey);
    }
  });
  return next;
}

/**
 * Allocates the next global sequential withdrawal ID (QK-WTH-1001, QK-WTH-1002, ...)
 * atomically via Firestore runTransaction on settings/withdrawal_counter.
 * - Starts at QK-WTH-1001 (counter initialized at 1000) when no counter or sequential IDs exist.
 * - Never overwrites an existing counter document.
 * - Never reuses rejected/cancelled/deleted IDs.
 * - Collision-guards every candidate ID against existing withdrawal docs inside the transaction.
 */
export async function allocateGlobalSequentialWithdrawalId(
  options?: AllocateWithdrawalIdOptions
): Promise<AllocatedWithdrawalIdResult> {
  const targetDb = options?.firestore || serverDb;
  const counterCollection = options?.counterCollection || 'settings';
  const counterDocId = options?.counterDocId || 'withdrawal_counter';
  const withdrawalsCollection = options?.withdrawalsCollection || 'withdrawals';
  const queueKey = `${counterCollection}/${counterDocId}::${withdrawalsCollection}`;

  return enqueueCounterOperation(queueKey, async () => {
    const counterRef = doc(targetDb, counterCollection, counterDocId);

    // Inspect existing withdrawal records ONLY when counter does not yet exist
    let bootstrappedBaseline = 1000;
    try {
      const preSnap = await getDoc(counterRef);
      if (!preSnap.exists()) {
        bootstrappedBaseline = await detectHighestAssignedSequenceNumber(targetDb, withdrawalsCollection);
      }
    } catch {
      bootstrappedBaseline = await detectHighestAssignedSequenceNumber(targetDb, withdrawalsCollection);
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await runTransaction(targetDb, async (tx) => {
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

          // Verify inside transaction that candidateId has never been assigned to any withdrawal doc
          for (let probe = 0; probe < 25; probe++) {
            const existingDocSnap = await tx.get(doc(targetDb, withdrawalsCollection, candidateId)).catch(() => null);
            if (!existingDocSnap || !existingDocSnap.exists()) {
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

          return {
            withdrawalId: candidateId,
            sequenceNumber: nextNum,
            initializedFromExisting: counterSnap.exists() ? currentCounter : bootstrappedBaseline
          };
        });
      } catch (err) {
        lastErr = err;
        const rawCode = String((err as { code?: unknown })?.code || '').toLowerCase();
        const rawMsg = String((err as Error)?.message || err || '').toLowerCase();
        const isNonRetryable =
          rawCode.includes('resource-exhausted') ||
          rawCode.includes('resource_exhausted') ||
          rawCode.includes('permission-denied') ||
          rawCode.includes('permission_denied') ||
          rawCode.includes('unauthenticated') ||
          rawCode.includes('failed-precondition') ||
          rawCode.includes('invalid-argument') ||
          rawMsg.includes('quota exceeded') ||
          rawMsg.includes('resource_exhausted');
        const isTransientRetryable =
          !isNonRetryable &&
          (rawCode.includes('aborted') ||
            rawCode.includes('unavailable') ||
            rawCode.includes('deadline-exceeded') ||
            rawCode.includes('deadline_exceeded') ||
            rawMsg.includes('aborted') ||
            rawMsg.includes('unavailable') ||
            rawMsg.includes('timed out'));
        if (!isTransientRetryable) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('Failed to allocate global sequential withdrawal ID.');
  });
}
