import { STAGING_PROJECT } from '../deployment/environment.mjs';
import { isRecentSignIn } from '../accountDeletion.js';

const localProject = 'demo-trainer-shared';
const projects = {
  staging: [STAGING_PROJECT, '970964575206'],
  production: ['be-app-5cdd1', '277867142631'],
};
const loopback = /^127\.0\.0\.1:[1-9]\d{1,4}$/;
const sessionDuration = 8 * 60 * 60 * 1000;

export function sharedAccessConfig(env) {
  if (!env.TRAINER_SHARED_ENABLED || env.TRAINER_SHARED_ENABLED === '0') return null;
  if (env.TRAINER_SHARED_ENABLED !== '1') throw new Error('Invalid shared Trainer feature flag');
  const local = env.APP_ENV === 'development';
  const project = local ? [localProject, undefined] : projects[env.APP_ENV];
  if (!project || env.FIREBASE_PROJECT_ID !== project[0] || env.TRAINER_SHARED_PROJECT_NUMBER !== project[1]) {
    throw new Error('Shared Trainer Firebase project mismatch');
  }
  const hosts = [env.FIREBASE_AUTH_EMULATOR_HOST, env.FIRESTORE_EMULATOR_HOST];
  if (local ? !hosts.every(host => loopback.test(host ?? '')) : hosts.some(Boolean)) {
    throw new Error('Shared Trainer emulator mismatch');
  }
  const origin = new URL(env.TRAINER_SHARED_ORIGIN);
  if (origin.origin !== env.TRAINER_SHARED_ORIGIN ||
    (local ? origin.protocol !== 'http:' || !loopback.test(origin.host) : origin.protocol !== 'https:')) {
    throw new Error('Invalid shared Trainer origin');
  }
  const audience = env.TRAINER_SHARED_WORKLOAD_AUDIENCE;
  const subject = env.TRAINER_SHARED_WORKLOAD_SUBJECT;
  if (!audience || !/^\d{20,30}$/.test(subject ?? '') || (!local && new URL(audience).protocol !== 'https:')) {
    throw new Error('Invalid shared Trainer workload configuration');
  }
  return { projectId: project[0], origin: origin.origin, audience, subject };
}

export function privateStagingUid(env) {
  const uid = env.TRAINER_SHARED_PRIVATE_UID;
  if (uid === undefined || uid === '') return null;
  if (env.APP_ENV !== 'staging' || env.TRAINER_SHARED_WEB_ONLY === '1' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
    [env.TRAINER_SHARED_OWNER_UID, env.TRAINER_SHARED_TEST_UID].includes(uid)) {
    throw new Error('Invalid private staging identity');
  }
  return uid;
}

export function verifiedStagingUid(env) {
  const uid = env.TRAINER_SHARED_VERIFIED_STAGING_UID;
  if (uid === undefined || uid === '') return null;
  if (env.APP_ENV !== 'staging' || env.FIREBASE_PROJECT_ID !== STAGING_PROJECT ||
    env.TRAINER_SHARED_WEB_ONLY === '1' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
    [env.TRAINER_SHARED_OWNER_UID, env.TRAINER_SHARED_TEST_UID, env.TRAINER_SHARED_PRIVATE_UID].includes(uid)) {
    throw new Error('Invalid verified staging identity');
  }
  return uid;
}

export class FitnessError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function sharedAccess({ config, auth, db, verifyWorkload, now = () => Math.floor(Date.now() / 1000) }) {
  const deny = () => new FitnessError(401, 'unauthorized');

  async function workload(token) {
    if (typeof token !== 'string' || !token) throw deny();
    let claims;
    try {
      claims = await verifyWorkload(token, config.audience);
    } catch {
      throw deny();
    }
    const current = now();
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims?.iss) ||
      claims.aud !== config.audience || claims.sub !== config.subject ||
      !Number.isFinite(claims.iat) || !Number.isFinite(claims.exp) || claims.exp <= current ||
      claims.iat > current + 30 || claims.exp - claims.iat > 3600) throw deny();
  }

  async function enrolled(uid, tx) {
    const ref = db.doc('trainerPilotUsers/' + uid);
    const row = tx ? await tx.get(ref) : await ref.get();
    if (row.data()?.enabled !== true) throw new FitnessError(403, 'not_enrolled');
    return row.data();
  }

  async function verifyUser(token, session, requireEnrollment = true, allowUnverifiedPasswordUser) {
    if (typeof token !== 'string' || !token) throw deny();
    let claims;
    try {
      claims = session ? await auth.verifySessionCookie(token, true) : await auth.verifyIdToken(token, true);
    } catch {
      throw deny();
    }
    const issuer = session ? 'https://session.firebase.google.com/' : 'https://securetoken.google.com/';
    if (claims?.aud !== config.projectId || claims.iss !== issuer + config.projectId ||
      typeof claims.uid !== 'string' || !claims.uid || claims.uid.includes('/') || claims.uid !== claims.sub ||
      !Number.isFinite(claims.exp) || claims.exp <= now() || !claims.firebase?.sign_in_provider ||
      claims.firebase.sign_in_provider === 'anonymous') throw deny();
    if (claims.firebase.sign_in_provider === 'password' && claims.email_verified !== true &&
      !(await allowUnverifiedPasswordUser?.(claims.uid))) throw deny();
    if (requireEnrollment) await enrolled(claims.uid);
    return claims;
  }

  return {
    workload,
    enrolled,
    async isEnrolled(uid) {
      return (await db.doc('trainerPilotUsers/' + uid).get()).data()?.enabled === true;
    },
    verify: token => verifyUser(token, false),
    verifiedUid: async (token, allowUnverifiedPasswordUser) =>
      (await verifyUser(token, false, false, allowUnverifiedPasswordUser)).uid,
    async user(token, { session = false } = {}) {
      return (await verifyUser(token, session)).uid;
    },
    async session(token, origin, authorizeUser) {
      if (origin !== config.origin) throw new FitnessError(403, 'invalid_origin');
      const claims = await verifyUser(token, false);
      if (!isRecentSignIn(claims, now())) throw deny();
      if (authorizeUser) authorizeUser(claims.uid);
      return auth.createSessionCookie(token, { expiresIn: sessionDuration });
    },
  };
}
