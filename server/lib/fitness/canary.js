// Never select a pilot from a supplied email, client body or OAuth scope.
export function productionCanary(env) {
  const owner = env.TRAINER_SHARED_OWNER_UID;
  return env.APP_ENV === 'production' && env.FIREBASE_PROJECT_ID === 'be-app-5cdd1' &&
    env.TRAINER_SHARED_ORIGIN === 'https://admin.train-r.com' &&
    env.TRAINER_PRODUCTION_PROGRAMMES === '1' && typeof owner === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(owner) && env.TRAINER_PROGRAMME_CANARY_UID === owner ? owner : null;
}
export function canUseProgrammes(owner, access) {
  return async (uid,client,tx) => {
    if (!owner || owner !== uid || client !== 'be-production-chatgpt') return false;
    const row = await access.enrolled(uid,tx);
    return row.enabled === true && row.programmeManagement === true && row.writesViaService === true;
  };
}
