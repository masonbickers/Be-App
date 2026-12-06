import express from 'express';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { STAGING_PROJECT, deploymentMetadata } from './lib/deployment/environment.mjs';
import { createReadiness, firebaseReadinessProbes } from './lib/deployment/readiness.mjs';
import { privateStagingUid, sharedAccess, sharedAccessConfig, verifiedStagingUid } from './lib/fitness/access.js';
import { nativeFitnessRouter } from './routes/native-fitness.js';
import { trainerSharedGateway } from './routes/trainer-shared.js';

import { sharedFitnessStore } from './lib/fitness/store.js';
import { createNutritionWidget, nutritionWidgetSnapshot } from './lib/fitness/nutritionWidget.js';
import { loadStagingWidgetPushKey, stagingWidgetPush } from './lib/fitness/widgetPush.js';
import { nutritionWidgetRouter } from './routes/nutrition-widget.js';

const mealOperations = new Set(['mcp:create_meal', 'mcp:correct_meal', 'mcp:delete_meal', 'mcp:restore_meal']);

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
  const push = exposeStagingMcp ? stagingWidgetPush(env) : null;
  let afterFitnessCommit;
  if (push) {
    const access = sharedAccess({ config: sharedAccessConfig(env), auth, db });
    const stores = sharedFitnessStore(db, access);
    const allowed = new Set([
      env.TRAINER_SHARED_OWNER_UID, env.TRAINER_SHARED_TEST_UID, privateStagingUid(env), verifiedStagingUid(env),
    ].filter(Boolean));
    const widget = createNutritionWidget({
      db,
      push,
      account: uid => auth.getUser(uid),
      enabled: async uid => allowed.has(uid) && await access.isEnrolled(uid),
      snapshot: async uid => {
        const { timezone } = await access.enrolled(uid);
        const now = Date.now();
        const day = new Intl.DateTimeFormat('en-CA', {
          timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now);
        return nutritionWidgetSnapshot(await (await stores(uid)).daily(day), day, now);
      },
    });
    app.use('/nutrition-widget/v1', nutritionWidgetRouter(widget, access.verify));
    afterFitnessCommit = (uid, operation) => mealOperations.has(operation) ? widget.notify(uid) : undefined;
  }
  const selfServeAssistants = exposeStagingMcp && env.TRAINER_STAGING_SELF_SERVE_ASSISTANTS === '1';
  const trainer = trainerSharedGateway({ env, auth, db, exposeStagingMcp, afterFitnessCommit, selfServeAssistants });
  app.use(trainer);
  if (env.TRAINER_SHARED_WEB_ONLY !== '1') {
    app.use('/native-fitness/v1', nativeFitnessRouter({ env, auth, db, fieldValue, getAiConnections: trainer.aiConnections, selfServeAssistants }));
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
    TRAINER_STAGING_PROGRAMMES: process.env.TRAINER_STAGING_PROGRAMMES ?? '1',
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
  await loadStagingWidgetPushKey(env, credential);
  const firebase = initializeApp({ projectId: STAGING_PROJECT, credential: cert(credential) });
  const db = getFirestore(firebase);
  db.settings({ ignoreUndefinedProperties: true });
  const app = createSharedStagingApp({ env, credential, auth: getAuth(firebase), db, fieldValue: FieldValue, exposeStagingMcp: true });
  app.listen(Number(env.PORT || 3001), '0.0.0.0');
}
