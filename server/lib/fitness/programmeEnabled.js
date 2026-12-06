export function programmeEnabled(env) {
  return (env.APP_ENV === 'development' && env.TRAINER_PROGRAMME_TESTING === '1') ||
    (env.APP_ENV === 'staging' && env.FIREBASE_PROJECT_ID === 'be-app-staging-277867142631' &&
     env.TRAINER_STAGING_PROGRAMMES === '1');
}
