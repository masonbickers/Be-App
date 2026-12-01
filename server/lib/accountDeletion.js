const MAX_SIGN_IN_AGE_SECONDS = 5 * 60;

export function isRecentSignIn(decoded, nowSeconds = Math.floor(Date.now() / 1000)) {
  const signedInAt = Number(decoded?.auth_time);
  return Number.isFinite(signedInAt) && signedInAt > 0 &&
    nowSeconds >= signedInAt && nowSeconds - signedInAt <= MAX_SIGN_IN_AGE_SECONDS;
}

const OWNED_QUERIES = [
  ['usernames', 'uid'],
  ['activities', 'uid'],
  ['runPlans', 'userId'],
  ['runPlans', 'uid'],
  ['garmin_oauth_states', 'uid'],
  ['trainerFitnessReceipts', 'uid'],
  ['trainerMcpCodes', 'uid'],
  ['trainerMcpGrants', 'uid'],
  ['coachUsers', 'coachUid'],
  ['coachUsers', 'athleteUid'],
];

const OWNED_FILE_PREFIXES = [
  (uid) => `avatars/${uid}.jpg`,
  (uid) => `activity_photos/${uid}/`,
  (uid) => `train_session_photos/${uid}/`,
  (uid) => `coachChatAttachments/${uid}/`,
  (uid) => `users/${uid}/coachAttachments/`,
  (uid) => `feed-photos/${uid}_`,
  (uid) => `feed-thumbnails/${uid}_`,
  (uid) => `manual-activity-photos/${uid}_`,
];

function isOwnedFile(name, prefix) {
  if (!name.startsWith(prefix)) return false;
  if (prefix.startsWith('avatars/')) return name === prefix;
  if (prefix.endsWith('/')) return true;
  // Feed file names add a millisecond timestamp after the UID separator.
  return /^\d{13}(?:_|\.)/.test(name.slice(prefix.length));
}

export async function deleteAccountData({ uid, email, db, bucket, auth, cleanGarmin }) {
  if (!uid || uid.includes('/')) throw new Error('Invalid account ID');

  // Resolve everything before deleting anything, so a failed lookup is harmless.
  const filesToDelete = [];
  for (const prefixForUser of OWNED_FILE_PREFIXES) {
    const prefix = prefixForUser(uid);
    const [files] = await bucket.getFiles({ prefix });
    for (const file of files) {
      if (isOwnedFile(file.name, prefix)) filesToDelete.push(file);
    }
  }

  const refs = new Map();
  for (const [collectionName, field] of OWNED_QUERIES) {
    const snapshot = await db.collection(collectionName).where(field, '==', uid).get();
    for (const document of snapshot.docs) refs.set(document.ref.path, document.ref);
  }
  if (email) {
    for (const field of ['athleteEmail', 'coachEmail']) {
      const snapshot = await db.collection('coachUsers').where(field, '==', email).get();
      for (const document of snapshot.docs) refs.set(document.ref.path, document.ref);
    }
  }
  // A like document stores only its UID as the document ID, with no queryable owner field.
  const activityRefs = await db.collection('activities').listDocuments();
  for (let index = 0; index < activityRefs.length; index += 200) {
    const likeRefs = activityRefs.slice(index, index + 200).map((activity) => activity.collection('likes').doc(uid));
    const snapshots = await db.getAll(...likeRefs);
    for (const snapshot of snapshots) {
      if (snapshot.exists) refs.set(snapshot.ref.path, snapshot.ref);
    }
  }
  for (const name of ['public_profiles', 'userRoles', 'coaches', 'trainerPilotUsers', 'garminRefreshLeases', 'garminLinkEpochs']) {
    const ref = db.collection(name).doc(uid);
    refs.set(ref.path, ref);
  }
  // Auth is last: a failed cleanup leaves a sign-in that can retry.
  for (const file of filesToDelete) await file.delete();
  for (const ref of refs.values()) await db.recursiveDelete(ref);
  await db.recursiveDelete(db.collection('users').doc(uid));
  if (cleanGarmin) await cleanGarmin(uid);
  await auth.deleteUser(uid);
}
