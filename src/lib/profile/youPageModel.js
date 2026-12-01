import { ModelDate as Date } from './modelDate.js';
const completedActivities = rows => (Array.isArray(rows) ? rows : []).filter(row => row.detailSource !== "garmin_workout_syncs");
const localDateKey = date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
function weekStart(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return date;
}

export function buildYouSummary(activities, now = new Date()) {
  const rows = completedActivities(activities).filter(row => !row.sortMs || row.sortMs <= now.getTime());
  const weeks = new Set(rows.filter(row => Number.isFinite(row.sortMs) && row.sortMs > 0).map(row => localDateKey(weekStart(row.sortMs))));
  const cursor = weekStart(now);
  if (!weeks.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 7);
  let weekStreak = 0;
  while (weeks.has(localDateKey(cursor))) {
    weekStreak += 1;
    cursor.setDate(cursor.getDate() - 7);
  }
  return {
    activityCount: rows.length,
    yearActivities: rows.filter(row => row.sortMs && new Date(row.sortMs).getFullYear() === now.getFullYear()).length,
    sportCount: new Set(rows.map(row => row.sportKey || row.activityTypeLabel).filter(Boolean)).size,
    weekStreak,
  };
}

export function buildYouGallery(activities) {
  const seen = new Set();
  return completedActivities(activities).flatMap(activity => {
    if (!activity.detailId || !activity.detailSource) return [];
    return (Array.isArray(activity.photoUrls) ? activity.photoUrls : []).flatMap(uri => {
      if (typeof uri !== "string" || !uri.trim() || seen.has(uri)) return [];
      seen.add(uri);
      return [{ key: `${activity.id}:${uri}`, uri, activity }];
    });
  });
}

export function filterYouActivities(activities, sport = "all", search = "", { period = "all", now = new Date() } = {}) {
  const start = period === "week" ? weekStart(now).getTime()
    : period === "month" ? new Date(now.getFullYear(), now.getMonth(), 1).getTime() : null;
  const normalise = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const terms = normalise(search).trim().split(/\s+/).filter(Boolean);
  return completedActivities(activities).filter(activity => {
    if (sport !== "all" && activity.sportKey !== sport) return false;
    if (start !== null && (!Number.isFinite(activity.sortMs) || activity.sortMs < start || activity.sortMs > now.getTime())) return false;
    const haystack = normalise([activity.title, activity.activityTypeLabel, activity.whenLabel, activity.note].join(" "));
    return terms.every(term => haystack.includes(term));
  });
}

// Use the same sport-specific measurements in cards and the import editor.
// Missing measurements are omitted, never replaced with a fabricated zero.
export function activitySummaryMetrics(activity = {}, selectedType) {
  const stats = (Array.isArray(activity.stats) ? activity.stats : []).filter(entry => Array.isArray(entry) && entry[1]);
  if (activity.detailSource === "garmin_workout_syncs") return [];
  const type = String(selectedType || activity.activityTypeLabel || activity.type || "").toLowerCase();
  const priority = activity.provider === "app" && /weight|strength|gym/.test(type)
    ? ["Time", "Weight lifted", "Sets"]
    : /run|treadmill/.test(type) ? ["Distance", "Time", "Pace", "Avg HR"]
    : /ride|cycling|bike|trainer/.test(type) ? ["Distance", "Time", "Speed", "Avg HR"]
    : /walk|hike|swim/.test(type) && !/stop.?watch/.test(type) ? ["Distance", "Time", "Avg HR", "Cal"]
    : ["Time", "Avg HR", "Cal"];
  return priority.map(label => stats.find(([key]) => key === label)).filter(Boolean).slice(0, 3);
}

export function activityCardMetrics(activity = {}) {
  const labels = { "Avg HR": "Avg heart rate", Pace: "Avg pace", Speed: "Avg speed", Cal: "Calories" };
  return activitySummaryMetrics(activity)
    .map(([label, value]) => [labels[label] || label, value]);
}

export function activityCardIdentity(activity = {}, profile = {}) {
  const clean = value => typeof value === "string" ? value.trim() : "";
  const name = clean(profile.name) || clean(profile.displayName) || "You";
  const nameParts = name.split(/\s+/).filter(Boolean);
  const initials = nameParts.slice(0, 2).map(part => part[0]).join("").toUpperCase() || "Y";
  return {
    name,
    initials,
    avatarUri: clean(profile.photoURL) || clean(profile.photoUrl) || clean(profile.avatarUrl),
    metadata: [clean(activity.whenLabel), clean(activity.deviceLabel)].filter(Boolean).join(" · "),
    locationLabel: clean(activity.locationLabel),
  };
}

export function activityCardMedia(activity = {}) {
  const coordinates = Array.isArray(activity.routeCoordinates) ? activity.routeCoordinates : [];
  if (coordinates.length > 1) return { kind: "route", coordinates };
  const uri = Array.isArray(activity.photoUrls) ? activity.photoUrls.find(value => typeof value === "string" && value.trim()) : "";
  return uri ? { kind: "photo", uri } : { kind: "none" };
}
