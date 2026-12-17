import { recordedMetrics, isCompletedSession } from "../../../src/lib/activities/garminSessionLink.js";

export function coachingHistory(db, uid, timeZone) {
  const calendar = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return async (start, end) => {
    const rows = await db
      .collection("users/" + uid + "/trainSessions")
      .orderBy("completedAt", "desc")
      .limit(50)
      .get();
    return rows.docs.flatMap((doc) => {
      const row = doc.data();
      const date = row.completedAt?.toDate?.() ?? new Date(row.completedAt);
      if (!isCompletedSession(row) || !row.completedAt || !Number.isFinite(+date)) return [];
      const day = calendar.format(date);
      if (day < start || day > end) return [];
      const { distanceKm, durationSeconds } = recordedMetrics(row);
      const exercises = (Array.isArray(row.strengthLog?.entries) ? row.strengthLog.entries : [])
        .filter((entry) => entry && entry.isLoggable !== false && !entry.performed?.notDone)
        .slice(0, 16)
        .map((entry) => ({
          title: String(entry.title || entry.name || "").slice(0, 120),
          sets: (Array.isArray(entry.performed?.setLogs) ? entry.performed.setLogs : [])
            .filter((set) => set?.completed === true || set?.done === true)
            .slice(0, 20)
            .map((set) => ({
              reps: Number.isFinite(set.reps) ? set.reps : null,
              loadKg: Number.isFinite(set.loadKg ?? set.weightKg) ? (set.loadKg ?? set.weightKg) : null,
            })),
        }));
      return [
        {
          day,
          title: String(row.title || row.name || row.type || "Workout").slice(0, 120),
          distanceKm,
          durationSeconds,
          exercises,
        },
      ];
    });
  };
}
