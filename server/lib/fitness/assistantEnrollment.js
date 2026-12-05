import { FitnessError } from './access.js';

export async function enrollAssistantAccount(db, uid, body) {
  const { sharedSavesVersion, timezone } = body ?? {};
  if (sharedSavesVersion !== 1 || typeof timezone !== 'string' || timezone.length > 64 ||
      !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timezone) ||
      Object.keys(body).some(key => !['sharedSavesVersion', 'timezone'].includes(key))) {
    throw new FitnessError(400, 'invalid_assistant_setup');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw new FitnessError(400, 'invalid_assistant_timezone');
  }
  const ref = db.doc('trainerPilotUsers/' + uid);
  return db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current && current.enabled !== true) throw new FitnessError(403, 'not_enrolled');
    if (current?.selfService === true && current.writesViaService === true) return { shared: true };
    tx.set(ref, {
      ...current,
      enabled: true,
      selfService: true,
      writesViaService: true,
      timezone: current?.timezone ?? timezone,
    });
    return { shared: true };
  });
}
