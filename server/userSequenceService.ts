import {
  serverDb,
  doc,
  runTransaction
} from './db.ts';
import type { Firestore } from 'firebase/firestore';

export interface AllocateUserIdOptions {
  firestore?: Firestore;
  uid?: string;
  email?: string;
  minKnownNumber?: number;
  counterCollection?: string;
  counterDocId?: string;
  usersCollection?: string;
}

export interface AllocatedUserIdResult {
  customUserId: string;
  userNumber: number;
  alreadyAssigned: boolean;
}

const userIdQueueByKey = new Map<string, Promise<unknown>>();

export function parseValidSequentialUserIdServer(
  rawId?: unknown,
  rawNumber?: unknown
): { customUserId: string; userNumber: number } | null {
  if (typeof rawId === 'string' && /^(?:QK-)?USR-\d+$/i.test(rawId.trim())) {
    const clean = rawId.trim().toUpperCase();
    const idStr = clean.startsWith('QK-') ? clean : `QK-${clean}`;
    const numMatch = idStr.match(/(\d+)/);
    const parsedFromId = numMatch ? parseInt(numMatch[1], 10) : 0;
    const numericHint = typeof rawNumber === 'number' ? rawNumber : Number(rawNumber);
    const num =
      Number.isFinite(numericHint) && numericHint >= 1000 && numericHint < 999999
        ? Math.floor(numericHint)
        : parsedFromId;
    if (num >= 1001 && num < 999999) {
      return { customUserId: idStr, userNumber: num };
    }
  }
  const numericHint = typeof rawNumber === 'number' ? rawNumber : Number(rawNumber);
  if (Number.isFinite(numericHint) && numericHint >= 1001 && numericHint < 999999) {
    const cleanNum = Math.floor(numericHint);
    return { customUserId: `QK-USR-${cleanNum}`, userNumber: cleanNum };
  }
  return null;
}

function enqueueUserCounterOperation<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = userIdQueueByKey.get(queueKey) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanupPromise = next.then(
    () => undefined,
    () => undefined
  );
  userIdQueueByKey.set(queueKey, cleanupPromise);
  cleanupPromise.finally(() => {
    if (userIdQueueByKey.get(queueKey) === cleanupPromise) {
      userIdQueueByKey.delete(queueKey);
    }
  });
  return next;
}

/**
 * Server-authoritative atomic allocation of sequential user IDs (QK-USR-1001, QK-USR-1002, ...).
 * - Checks existing user docs (by uid and email) inside the Firestore transaction so returning users
 *   ALWAYS keep their original ID and never consume a new sequence number.
 * - Serializes concurrent requests in-process and commits atomically via Firestore runTransaction
 *   on settings/user_counter so simultaneous registrations cannot produce duplicate IDs.
 * - Starts at QK-USR-1001 when no higher sequence exists, and preserves any existing higher floor.
 */
export async function allocateGlobalSequentialUserIdServer(
  options: AllocateUserIdOptions
): Promise<AllocatedUserIdResult> {
  const targetDb = options.firestore || serverDb;
  const counterCollection = options.counterCollection || 'settings';
  const counterDocId = options.counterDocId || 'user_counter';
  const usersCollection = options.usersCollection || 'users';
  const cleanUid = typeof options.uid === 'string' ? options.uid.trim() : '';
  const cleanEmail = typeof options.email === 'string' ? options.email.trim().toLowerCase() : '';
  const safeEmailDocId = cleanEmail ? cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_') : '';

  if (!cleanUid && !safeEmailDocId) {
    throw new Error('INVALID_ARGUMENT: uid or email is required to allocate a sequential user ID.');
  }

  const minFloorHint =
    typeof options.minKnownNumber === 'number' &&
    Number.isFinite(options.minKnownNumber) &&
    options.minKnownNumber >= 1000 &&
    options.minKnownNumber < 999999
      ? Math.floor(options.minKnownNumber)
      : 1000;

  const queueKey = `${counterCollection}/${counterDocId}::${usersCollection}`;

  return enqueueUserCounterOperation(queueKey, async () => {
    const counterRef = doc(targetDb, counterCollection, counterDocId);
    const emailDocRef = safeEmailDocId ? doc(targetDb, usersCollection, safeEmailDocId) : null;
    const uidDocRef =
      cleanUid && cleanUid !== safeEmailDocId && !cleanUid.startsWith('QK-USR-')
        ? doc(targetDb, usersCollection, cleanUid)
        : null;

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await runTransaction(targetDb, async (tx) => {
          const counterSnap = await tx.get(counterRef);
          const existingEmailSnap = emailDocRef ? await tx.get(emailDocRef) : null;
          const existingUidSnap = uidDocRef ? await tx.get(uidDocRef) : null;

          // Returning user check (UID document takes priority)
          if (existingUidSnap && existingUidSnap.exists()) {
            const d = existingUidSnap.data() as Record<string, unknown> | undefined;
            if (d && !d.isDeleted && d.status !== 'deleted') {
              const parsed = parseValidSequentialUserIdServer(d.customUserId ?? d.id, d.userNumber);
              if (parsed) {
                return { ...parsed, alreadyAssigned: true };
              }
            }
          }

          // Returning user check (email document)
          if (existingEmailSnap && existingEmailSnap.exists()) {
            const d = existingEmailSnap.data() as Record<string, unknown> | undefined;
            const docUid = typeof d?.uid === 'string' ? d.uid.trim() : '';
            const docEmail = typeof d?.email === 'string' ? d.email.trim().toLowerCase() : '';
            const isSameUser =
              !cleanUid ||
              !docUid ||
              docUid === cleanUid ||
              (cleanEmail && docEmail === cleanEmail);
            if (d && isSameUser && !d.isDeleted && d.status !== 'deleted') {
              const parsed = parseValidSequentialUserIdServer(d.customUserId ?? d.id, d.userNumber);
              if (parsed) {
                return { ...parsed, alreadyAssigned: true };
              }
            }
          }

          let storedCounter = 1000;
          if (counterSnap.exists()) {
            const data = counterSnap.data() as Record<string, unknown> | undefined;
            const rawNum = Number(data?.lastUserNumber ?? data?.count);
            if (Number.isFinite(rawNum) && rawNum >= 1000 && rawNum < 999999) {
              storedCounter = Math.floor(rawNum);
            }
          }

          const baseline = Math.max(1000, storedCounter, minFloorHint);
          const nextUserNumber = baseline + 1;
          const newCustomUserId = `QK-USR-${nextUserNumber}`;
          const nowIso = new Date().toISOString();

          tx.set(
            counterRef,
            {
              lastUserNumber: nextUserNumber,
              lastAssignedId: newCustomUserId,
              lastAssignedAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );

          const existingCreatedAt =
            (existingUidSnap?.exists() ? existingUidSnap.data()?.createdAt : undefined) ||
            (existingEmailSnap?.exists() ? existingEmailSnap.data()?.createdAt : undefined) ||
            nowIso;

          if (uidDocRef) {
            tx.set(
              uidDocRef,
              {
                customUserId: newCustomUserId,
                id: newCustomUserId,
                userNumber: nextUserNumber,
                ...(cleanEmail ? { email: cleanEmail } : {}),
                uid: cleanUid,
                createdAt: existingCreatedAt,
                updatedAt: nowIso
              },
              { merge: true }
            );
          }

          if (emailDocRef) {
            const existingEmailData = existingEmailSnap?.exists() ? existingEmailSnap.data() : null;
            const canWriteEmailDoc =
              !existingEmailData ||
              !existingEmailData.uid ||
              existingEmailData.uid === cleanUid ||
              !cleanUid;
            if (canWriteEmailDoc) {
              tx.set(
                emailDocRef,
                {
                  customUserId: newCustomUserId,
                  id: newCustomUserId,
                  userNumber: nextUserNumber,
                  ...(cleanEmail ? { email: cleanEmail } : {}),
                  uid: cleanUid || existingEmailData?.uid || safeEmailDocId || newCustomUserId,
                  createdAt: existingCreatedAt,
                  updatedAt: nowIso
                },
                { merge: true }
              );
            }
          }

          return {
            customUserId: newCustomUserId,
            userNumber: nextUserNumber,
            alreadyAssigned: false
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
          rawCode.includes('invalid-argument') ||
          rawMsg.includes('quota exceeded') ||
          rawMsg.includes('resource_exhausted');
        const isTransientRetryable =
          !isNonRetryable &&
          (rawCode.includes('aborted') ||
            rawCode.includes('failed-precondition') ||
            rawCode.includes('unavailable') ||
            rawCode.includes('deadline-exceeded') ||
            rawMsg.includes('aborted') ||
            rawMsg.includes('unavailable') ||
            rawMsg.includes('too much contention'));
        if (!isTransientRetryable) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('Failed to allocate global sequential user ID.');
  });
}
