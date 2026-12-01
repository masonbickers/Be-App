import { dateKey, moveDays, progressActivities, prepareProgressActivities } from './youProgressModel.js';
import { ModelDate as Date } from './modelDate.js';
import { toNum } from '../activities/activityFeedModel.js';

export function formatKm(value) {
  return `${toNum(value, 0).toFixed(1)} km`;
}

export function formatMinutes(value) {
  const mins = Math.round(toNum(value, 0));
  if (!mins) return "0 min";
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}

export function formatShortDate(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
    });
  } catch {
    return "";
  }
}

export function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function startOfWeek(ms) {
  const date = new Date(ms);
  const mondayOffset = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - mondayOffset);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function startOfMonth(ms) {
  const date = new Date(ms);
  date.setDate(1);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function isRunType(type) {
  return String(type || "").toLowerCase() === "run";
}

export function deriveProgress(activities, now = new Date()) {
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const todayStart = today.getTime();
  const weekStart = startOfWeek(todayStart);
  const monthStartMs = startOfMonth(todayStart);

  const weekly = {
    workouts: 0,
    runs: 0,
    distanceKm: 0,
    timeMin: 0,
  };
  const monthly = {
    workouts: 0,
    distanceKm: 0,
    timeMin: 0,
  };
  const activeDays = new Set();

  progressActivities(activities, now).forEach((row) => {
    const startMs = row.ms;
    const type = row.type;
    const distanceKm = row.km;
    const movingTimeMin = row.seconds / 60;

    if (startMs >= weekStart) {
      weekly.workouts += 1;
      weekly.distanceKm += distanceKm;
      weekly.timeMin += movingTimeMin;
      if (isRunType(type)) weekly.runs += 1;
    }

    if (startMs >= monthStartMs) {
      monthly.workouts += 1;
      monthly.distanceKm += distanceKm;
      monthly.timeMin += movingTimeMin;
    }

    if (startMs >= moveDays(today, -13).getTime()) {
      activeDays.add(dateKey(startMs));
    }
  });

  return {
    weekly,
    monthly,
    activeDays14: activeDays.size,
    summaryMetrics: [
      { key: "week", label: "This week", value: `${weekly.workouts}` },
      { key: "distance", label: "Distance", value: formatKm(weekly.distanceKm) },
      { key: "month", label: "This month", value: `${monthly.workouts}` },
      { key: "consistency", label: "Consistency", value: `${activeDays.size}/14` },
    ],
  };
}

export function deriveRecentActivities(activities) {
  return prepareProgressActivities(activities).map((activity) => {
    const whenMs = activity.ms;
    const distanceKm = activity.km;
    const movingTimeMin = activity.seconds / 60;

    return {
      ...activity,
      whenLabel: formatShortDate(whenMs),
      meta: [
        activity.type || "Workout",
        distanceKm > 0 ? formatKm(distanceKm) : null,
        movingTimeMin > 0 ? formatMinutes(movingTimeMin) : null,
      ]
        .filter(Boolean)
        .join(" • "),
    };
  });
}
