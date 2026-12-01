import { FitnessError } from '../fitness/access.js';
import { garminConnections } from './connectionStore.js';
import { createActivityService } from '../activities/activityService.mjs';
import { firestoreActivityHistory } from '../activities/firestoreActivityHistory.mjs';
import { startTrainerGarminActivity, trainerGarminActivityAvailable } from '../../routes/garmin.js';
import { syncTrainerGarminActivity } from '../../routes/garmin-activities.js';

export function trainerGarminWeb(db, access) {
  if (!trainerGarminActivityAvailable()) return null;
  const activity = createActivityService(firestoreActivityHistory(db));
  const connections = garminConnections(db);
  return {
    start: startTrainerGarminActivity,
    async sync(uid) {
      const result = await syncTrainerGarminActivity(uid);
      if (result.status >= 400) throw new FitnessError(result.status, 'garmin_sync_unavailable');
      return { historicalImportAvailable: result.historicalImportAvailable };
    },
    async day(uid, day) {
      const { timezone } = await access.enrolled(uid);
      const [connection, items] = await Promise.all([
        connections.read(uid, ['garminActivity', 'garmin']),
        activity.garminDay(uid, day, timezone),
      ]);
      return { items, linked: connection?.integration.connected === true,
        reconnectRequired: connection?.integration.reconnectRequired === true };
    },
  };
}
