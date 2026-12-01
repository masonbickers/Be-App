import { isCompletedActivity, analyticalMeasurements } from '../activities/recordedActuals.mjs';
import { ModelDate as Date } from './modelDate.js';
import { activityStartMs, createActivityIndex } from "../activities/activityDedupe.js";
import { buildCurrentPrediction } from "../train/performancePrediction.js";

export const RACE_DISTANCES = [{ label: "5K", km: 5 }, { label: "10K", km: 10 }, { label: "Half marathon", km: 21.0975 }, { label: "Marathon", km: 42.195 }];
export const GOAL_FIELDS = [
  { key: "weeklyRuns", label: "Runs", unit: "per week", max: 99, integer: true },
  { key: "weeklySessions", label: "All activities", unit: "per week", max: 99, integer: true },
  { key: "weeklyRunKm", label: "Run distance", unit: "km per week", max: 1000 },
  { key: "weeklyMinutes", label: "Training time", unit: "minutes per week", max: 10080, integer: true },
  { key: "weeklyStrengthMinutes", label: "Strength time", unit: "minutes per week", max: 10080, integer: true },
];
const cleanDevice = value => /^(unknown|n\/a|none|null)$/i.test(String(value || "").trim()) ? "" : String(value || "").trim();
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
export const dateKey = value => { const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const moveDays = (date, count) => { const d = new Date(date); d.setDate(d.getDate() + count); return d; };
export function startOfWeek(date) { const d = new Date(date); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d; }
export function durationLabel(seconds) {
  const total = Math.round(positive(seconds));
  const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
export function trainingTimeLabel(seconds) { const minutes = Math.round(positive(seconds) / 60); return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`; }
export const shortDate = value => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const weekLabel = date => `${shortDate(date)} – ${shortDate(moveDays(date, 6))}`;

export function predictionPresentation(prediction = {}) {
  const distanceLabel = prediction.label === "Half marathon" ? "21K" : prediction.label === "Marathon" ? "42K" : String(prediction.label || "Distance");
  const available = prediction.available === true;
  const confidence = available && ["low", "medium", "high"].includes(prediction.confidence) ? prediction.confidence : "";
  const confidenceLabel = available
    ? confidence ? `${confidence.charAt(0).toUpperCase()}${confidence.slice(1)} confidence` : "Confidence building"
    : "More run data needed";
  const trend = available && ["improving", "stable", "declining"].includes(prediction.trend) ? prediction.trend : "unknown";
  const trendIcon = trend === "improving" ? "trending-up" : trend === "declining" ? "trending-down" : "activity";
  const trendLabel = trend === "improving" ? "Improving" : trend === "stable" ? "Stable" : trend === "declining" ? "Needs attention" : "Trend building";
  const accessibilityLabel = available
    ? `${distanceLabel} prediction, ${prediction.predictedTimeLabel || "time unavailable"}, ${confidenceLabel}, ${trendLabel}`
    : `${distanceLabel} prediction, unavailable, ${confidenceLabel}`;
  return { distanceLabel, confidenceLabel, trendIcon, trendLabel, accessibilityLabel };
}

function sportLabel(activity) {
  const raw = activity.rawGarminActivity || activity.raw || {};
  const candidates = [activity.type, activity.sport, activity.activityType, raw.activityType, raw.sportType, raw.type, raw.summary?.activityType]
    .map(value => typeof value === "object" && value ? value.typeKey || value.typeName || value.name : value)
    .filter(value => value && !/^(garmin activity|activity|workout|unknown|other)$/i.test(String(value)));
  const text = String(candidates[0] || "Activity").replace(/_/g, " ").toLowerCase();
  if (/treadmill/.test(text)) return "Treadmill run";
  if (/run/.test(text)) return "Run";
  if (/strength|weight|gym/.test(text)) return "Strength";
  if (/indoor.*cycl|indoor.*bik/.test(text)) return "Indoor ride";
  if (/ride|cycl|bik/.test(text)) return "Ride";
  if (/walk/.test(text)) return "Walk";
  if (/swim/.test(text)) return "Swim";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function mergeYouActivities(activities) {
  const source = (Array.isArray(activities) ? activities : []).filter(a => a && isCompletedActivity(a));
  const index = createActivityIndex(source);
  return index.dedupe().map(preferred => {
    const matches = index.matches(preferred);
    const efforts = matches.flatMap(a => Array.isArray(a.best_efforts || a.bestEfforts) ? (a.best_efforts || a.bestEfforts) : []);
    return efforts.length ? { ...preferred, best_efforts: efforts } : preferred;
  });
}

export function prepareProgressActivities(activities) {
  return mergeYouActivities(activities).filter(a => a && isCompletedActivity(a) &&
    a.detailSource !== "garmin_workout_syncs" && !["planned", "skipped", "cancelled", "in_progress"].includes(a.status))
    .map(a => {
      const ms = activityStartMs(a), actual=analyticalMeasurements(a);
      const km=actual.distanceKm ?? 0,seconds=actual.seconds ?? 0;
      const type = sportLabel(a);
      const run = /run|treadmill/i.test(type), strength = /strength|weight|gym/i.test(type);
      const rawRpe = a.effortRatingNumeric ?? a.rpe ?? a.perceivedEffort ?? a.effortRating;
      const rpe = Number(rawRpe) >= 1 && Number(rawRpe) <= 10 ? Number(rawRpe) : null;
      const provider = a.provider || (/garmin/i.test(a.detailSource || a.source || "") ? "garmin" : /strava/i.test(a.detailSource || a.source || "") ? "strava" : "app");
      const detailSource = a.detailSource || (provider === "strava" ? "stravaActivities" : provider === "garmin" ? "garminActivities" : "trainSessions");
      return { ...a, hasRecordedDistance:actual.distanceKm!==null,hasRecordedDuration:actual.seconds!==null, provider, detailSource, detailId: a.detailId || a.id, ms, startDateMs: ms, km, distanceKm: km,
        seconds, durationSeconds: seconds, type, run, strength, rpe, effort: rpe && seconds ? seconds / 60 * rpe : null,
        title: /^garmin activity$/i.test(a.title || a.name || "") ? type : a.title || a.name || type, device: cleanDevice(a.deviceName || a.device_name || a.deviceLabel || (typeof a.device === "string" ? a.device : a.device?.name) || a.rawGarminActivity?.deviceName) };
    }).filter(a => a.ms > 0).sort((a, b) => b.ms - a.ms);
}

export function progressActivities(activities, now = new Date()) {
  return prepareProgressActivities(activities).filter(a => a.ms <= now.getTime());
}

export function summarisePeriod(rows, start, end) {
  const activities = rows.filter(a => a.ms >= start.getTime() && a.ms < end.getTime());
  return { activities, count: activities.length, km: activities.reduce((n, a) => n + a.km, 0),
    runKm: activities.filter(a => a.run).reduce((n, a) => n + a.km, 0), runs: activities.filter(a => a.run).length,
    seconds: activities.reduce((n, a) => n + a.seconds, 0), strengthSeconds: activities.filter(a => a.strength).reduce((n, a) => n + a.seconds, 0),
    activeDays: new Set(activities.map(a => dateKey(a.ms))).size,
    effort: activities.reduce((n, a) => n + (a.effort || 0), 0), rated: activities.filter(a => a.effort != null).length };
}

export function buildTrainingWeek(rows, start) {
  const summary = summarisePeriod(rows, start, moveDays(start, 7));
  return { ...summary, start, days: Array.from({ length: 7 }, (_, i) => {
    const date = moveDays(start, i); return { ...summarisePeriod(rows, date, moveDays(date, 1)), date, key: dateKey(date) };
  }) };
}

export function buildMonthlySummary(rows, month) {
  const start = new Date(month.getFullYear(), month.getMonth(), 1);
  const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const result = summarisePeriod(rows, start, end);
  const sports = new Map();
  result.activities.forEach(a => { const key = a.type; sports.set(key, (sports.get(key) || 0) + 1); });
  return { ...result, start, end, label: start.toLocaleDateString("en-GB", { month: "long" }), year: start.getFullYear(),
    sports: [...sports].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    days: Array.from({ length: new Date(end.getFullYear(), end.getMonth(), 0).getDate() }, (_, i) => {
      const date = moveDays(start, i); return { date, key: dateKey(date), count: result.activities.filter(a => dateKey(a.ms) === dateKey(date)).length };
    }) };
}

export function buildBestEfforts(rows) {
  return RACE_DISTANCES.flatMap(race => {
    const efforts = rows.filter(a => a.run).flatMap(activity => {
      const records = activity.best_efforts || activity.bestEfforts || activity.rawGarminActivity?.best_efforts || [];
      const candidates = Array.isArray(records) ? records.filter(e => Math.abs(Number(e.distance ?? e.distanceMeters) / 1000 - race.km) < 0.005)
        .map(e => positive(e.elapsed_time ?? e.elapsedTimeSeconds ?? e.durationSeconds)).filter(Boolean) : [];
      // Whole-activity times are only comparable at the recorded race distance; never scale a longer run into a PR.
      const exactActivity = activity.km >= race.km && activity.km <= race.km * 1.01 && activity.seconds > 0;
      const seconds = candidates.length ? Math.min(...candidates) : exactActivity ? (positive(activity.elapsed_time || activity.elapsedTimeSeconds) || activity.seconds) : 0;
      return seconds > 0 ? [{ race, seconds, activity, kind: candidates.length ? "Recorded best effort" : "Recorded activity time" }] : [];
    }).sort((a, b) => a.seconds - b.seconds);
    return efforts.slice(0, 3).map((effort, index) => ({ ...effort, rank: index + 1, key: `${race.label}:${effort.activity.detailSource}:${effort.activity.detailId}` }));
  });
}

export function buildDataSources(rows, now = new Date()) {
  const since = moveDays(now, -30).getTime(), groups = new Map();
  rows.filter(a => a.ms >= since && a.ms <= now.getTime()).forEach(activity => {
    const providerLabel = activity.provider === "garmin" ? "Garmin" : activity.provider === "strava" ? "Strava" : "Be";
    const key = `${activity.provider}:${activity.device || providerLabel}`;
    if (!groups.has(key)) groups.set(key, { key, label: activity.device || providerLabel, providerLabel, latestMs: activity.ms, count: 0 });
    const group = groups.get(key); group.count += 1; group.latestMs = Math.max(group.latestMs, activity.ms);
  });
  return [...groups.values()].sort((a, b) => b.latestMs - a.latestMs);
}

export function buildGoalProgress(goals, week) {
  const actual = { weeklyRuns: week.runs, weeklySessions: week.count, weeklyRunKm: week.runKm, weeklyMinutes: week.seconds / 60, weeklyStrengthMinutes: week.strengthSeconds / 60 };
  return GOAL_FIELDS.filter(field => positive(goals?.[field.key]) > 0).map(field => ({ ...field, target: Number(goals[field.key]), actual: actual[field.key], ratio: Math.min(1, actual[field.key] / Number(goals[field.key])) }));
}
export function validateGoals(values) {
  const result = {};
  for (const field of GOAL_FIELDS) {
    const text = String(values[field.key] ?? "").trim();
    if (!text) { result[field.key] = 0; continue; }
    const value = Number(text);
    if (!/^\d+(\.\d+)?$/.test(text) || value < 0 || value > field.max || (field.integer && !Number.isInteger(value)))
      return { error: `${field.label}: enter ${field.integer ? "a whole number" : "a number"} from 0 to ${field.max}.` };
    result[field.key] = value;
  }
  return { values: result };
}
export function buildRacePredictions(rows, now = new Date()) {
  return RACE_DISTANCES.map(race => ({ ...race, ...buildCurrentPrediction({ plan: { targetDistanceKm: race.km }, externalActivities: rows.filter(a => a.run), now }) }));
}
