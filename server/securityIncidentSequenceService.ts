import {
  serverDb,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  runTransaction
} from './db.ts';
import type { Firestore } from 'firebase/firestore';

export interface AllocateSecurityIncidentIdOptions {
  firestore?: Firestore;
  counterCollection?: string;
  counterDocId?: string;
  attemptsCollection?: string;
}

export interface AllocatedSecurityIncidentIdResult {
  incidentId: string;
  sequenceNumber: number;
  initializedFromExisting: number;
}

const allocationQueueByKey = new Map<string, Promise<unknown>>();

export function extractSequentialSecurityIncidentNumber(rawId?: string | number | null): number {
  if (rawId === undefined || rawId === null) return 0;
  const trimmed = String(rawId).trim().toUpperCase();
  const match = trimmed.match(/^QK-SEC-(\d{4,6})$/);
  if (!match || !match[1]) return 0;
  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num) || num < 1001 || num >= 1000000) return 0;
  return num;
}

async function detectHighestAssignedIncidentNumber(
  targetDb: Firestore,
  attemptsCollection: string
): Promise<number> {
  let highest = 1000;
  try {
    const snap = await getDocs(
      query(collection(targetDb, attemptsCollection), where('securityBreached', '==', true))
    );
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown> | undefined;
      const candidates = [data?.securityIncidentId, data?.incidentDisplayId, docSnap.id];
      for (const candidate of candidates) {
        const num = extractSequentialSecurityIncidentNumber(candidate as string);
        if (num > highest) {
          highest = num;
        }
      }
    });
  } catch (err) {
    console.warn('[SecurityIncidentSequence] Inspection fallback to baseline 1000:', (err as Error)?.message || err);
  }
  return highest;
}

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
 * Allocates the next global sequential anti-cheat incident ID (QK-SEC-1001, QK-SEC-1002, ...)
 * atomically via Firestore runTransaction on settings/security_incident_counter.
 * Starts at QK-SEC-1001 when no counter or sequential IDs exist, and never reuses an ID.
 */
export async function allocateGlobalSequentialSecurityIncidentIdServer(
  options?: AllocateSecurityIncidentIdOptions
): Promise<AllocatedSecurityIncidentIdResult> {
  const targetDb = options?.firestore || serverDb;
  const counterCollection = options?.counterCollection || 'settings';
  const counterDocId = options?.counterDocId || 'security_incident_counter';
  const attemptsCollection = options?.attemptsCollection || 'quiz_attempts';
  const queueKey = `${counterCollection}/${counterDocId}::${attemptsCollection}`;

  return enqueueCounterOperation(queueKey, async () => {
    const counterRef = doc(targetDb, counterCollection, counterDocId);

    let bootstrappedBaseline = 1000;
    try {
      const preSnap = await getDoc(counterRef);
      if (!preSnap.exists()) {
        bootstrappedBaseline = await detectHighestAssignedIncidentNumber(targetDb, attemptsCollection);
      }
    } catch {
      bootstrappedBaseline = await detectHighestAssignedIncidentNumber(targetDb, attemptsCollection);
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await runTransaction(targetDb, async (tx) => {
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

          return {
            incidentId: candidateId,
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

    throw lastErr instanceof Error ? lastErr : new Error('Failed to allocate global sequential security incident ID.');
  });
}
