import { recordingTimeFields } from "../activities/garminSessionLink.js";

/** Commit the activity and its completion marker together. The caller keeps the
 * same draft ID across retries; a linked session also has a deterministic ID. */
export async function saveCompletedActivity({ db, uid, sessionKey, draftId, activity, completion, api, strictDraft = false, completedAtMs, timeFields = recordingTimeFields }) {
  const { doc, runTransaction, serverTimestamp } = api;
  const logRef = sessionKey ? doc(db, 'users', uid, 'sessionLogs', sessionKey) : null;
  return runTransaction(db, async (transaction) => {
    const log = logRef ? await transaction.get(logRef) : null;
    const existingId = log?.exists() ? log.data()?.lastTrainSessionId : null;
    const id = existingId || (sessionKey ? `session_${sessionKey}` : draftId);
    if (!id) throw new Error('Missing activity draft. Please reopen the save screen.');
    const activityRef = doc(db, 'users', uid, 'trainSessions', id);
    const saved = await transaction.get(activityRef);
    if (strictDraft && saved.exists() && saved.data()?.clientDraftId !== draftId) {
      throw Object.assign(new Error("This session was completed by another workout."), { code: "workout-conflict" });
    }
    const completedAt = completedAtMs ? new Date(completedAtMs) : serverTimestamp();
    // A successful commit with a lost response must be safe to retry unchanged.
    if (saved.exists() && (!logRef || existingId === id)) return activityRef;
    if (!saved.exists()) {
      transaction.set(activityRef, {
        ...activity,
        ...(log?.exists() && log.data()?.garminSync ? { garminSync: log.data().garminSync } : {}),
        ...timeFields(activity),
        linkedSessionId: sessionKey || null,
        ...(strictDraft ? { clientDraftId: draftId, uploadedAt: serverTimestamp() } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        completedAt,
      });
    }
    if (logRef) transaction.set(logRef, {
      ...completion,
      ...timeFields(activity),
      lastTrainSessionId: id,
      updatedAt: serverTimestamp(),
      statusAt: serverTimestamp(),
      completedAt,
    }, { merge: true });
    return activityRef;
  });
}
