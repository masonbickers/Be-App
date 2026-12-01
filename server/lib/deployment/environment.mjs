export const STAGING_PROJECT = 'be-app-staging-277867142631';
export function validateServerEnvironment(env = process.env, credential) {
  const environment = env.APP_ENV || (env.NODE_ENV === 'production' ? 'production' : 'development');
  if (!['staging', 'production', 'development'].includes(environment)) throw new Error('Invalid APP_ENV');
  const projectId = env.FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || credential?.project_id || 'local-dev';
  const bucket = env.COACH_STORAGE_BUCKET;
  if (credential?.project_id && credential.project_id !== projectId) throw new Error('Firebase credential project mismatch');
  if (bucket && ![`${projectId}.firebasestorage.app`, `${projectId}.appspot.com`].includes(bucket)) throw new Error('Coach bucket project mismatch');
  if (environment === 'staging') {
    if (!env.FIREBASE_PROJECT_ID) throw new Error('Explicit staging Firebase project required');
    if (projectId !== STAGING_PROJECT) throw new Error('Staging Firebase project required');
    if (!credential?.project_id) throw new Error('Staging Firebase credentials required');
    if (!bucket || !env.OPENAI_API_KEY) throw new Error('Missing staging bucket or OpenAI configuration');
  }
  return { environment, projectId, bucket };
}

export function deploymentMetadata(env = process.env) {
  return { service: 'be-api', environment: env.APP_ENV || (env.NODE_ENV === 'production' ? 'production' : 'development'), releaseSha: env.RENDER_GIT_COMMIT || env.RELEASE_SHA || 'unversioned', supportedCoachProtocols: [1, 2] };
}

export function validateWorkerEnvironment(env = process.env) {
  if (!['staging', 'production'].includes(env.APP_ENV)) throw new Error('Coach worker APP_ENV required');
  const projectId = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT;
  if (!projectId || !env.COACH_STORAGE_BUCKET) throw new Error('Coach worker project and bucket required');
  return validateServerEnvironment({ ...env, FIREBASE_PROJECT_ID: projectId }, { project_id: projectId });
}
