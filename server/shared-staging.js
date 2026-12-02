import express from 'express';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { STAGING_PROJECT, deploymentMetadata } from './lib/deployment/environment.mjs';
import { createReadiness, firebaseReadinessProbes } from './lib/deployment/readiness.mjs';
import { sharedAccessConfig } from './lib/fitness/access.js';
import { nativeFitnessRouter } from './routes/native-fitness.js';
import { trainerSharedGateway } from './routes/trainer-shared.js';

const runtimeEmail = 'be-coach-staging@' + STAGING_PROJECT + '.iam.gserviceaccount.com';

export function validateSharedStaging(env, credential) {
  if (env.APP_ENV !== 'staging' || env.FIREBASE_PROJECT_ID !== STAGING_PROJECT) {
    throw new Error('Shared preview requires the Be staging project');
  }
  if (env.OPENAI_API_KEY) throw new Error('Shared staging inference must remain unconfigured');
  if (credential?.project_id !== STAGING_PROJECT || credential?.client_email !== runtimeEmail) {
    throw new Error('Shared staging requires its dedicated Firebase runtime credential');
  }
  if (!sharedAccessConfig(env)) throw new Error('Shared Trainer gateway must be enabled');
}

export function createSharedStagingApp({ env, credential, auth, db, fieldValue, exposeStagingMcp = false }) {
  validateSharedStaging(env, credential);
  const app = express();
  app.disable('x-powered-by');
  const trainer = trainerSharedGateway({ env, auth, db, exposeStagingMcp });
  app.use(trainer);
  if (env.TRAINER_SHARED_WEB_ONLY !== '1') {
    app.use('/native-fitness/v1', nativeFitnessRouter({ env, auth, db, fieldValue, getAiConnections: trainer.aiConnections }));
  }

  const ready = createReadiness({
    validate: () => validateSharedStaging(env, credential),
    probes: firebaseReadinessProbes({ db, v2Enabled: false }),
  });
  app.get('/health', (_req, res) => res.json({ ...deploymentMetadata(env), ok: true }));
  app.get('/ready', async (_req, res) => {
    const result = await ready();
    res.status(result.ok ? 200 : 503).json({ ...deploymentMetadata(env), ...result });
  });
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = {
    ...process.env,
    TRAINER_SHARED_NUTRITION_COMMANDS: process.env.TRAINER_SHARED_NUTRITION_COMMANDS ?? '1',
    TRAINER_SHARED_GARMIN_RECOVERY_ENABLED: process.env.TRAINER_SHARED_GARMIN_RECOVERY_ENABLED ?? '1',
  };
  let credential;
  try {
    credential = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '');
  } catch {
    throw new Error('Supply the dedicated staging Firebase JSON in Render environment variables');
  }
  validateSharedStaging(env, credential);
  const firebase = initializeApp({ projectId: STAGING_PROJECT, credential: cert(credential) });
  const db = getFirestore(firebase);
  db.settings({ ignoreUndefinedProperties: true });
  const app = createSharedStagingApp({ env, credential, auth: getAuth(firebase), db, fieldValue: FieldValue, exposeStagingMcp: true });
  app.listen(Number(env.PORT || 3001), '0.0.0.0');
}
