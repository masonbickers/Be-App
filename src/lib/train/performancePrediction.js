import {
  activityDistanceMeters,
  activityDurationSeconds,
  activityStartMs,
} from "../activities/activityDedupe.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 60;
const RECENT_WINDOW_DAYS = 14;

const GOAL_DISTANCES = [
  { key: "5k", label: "5K", km: 5 },
  { key: "10k", label: "10K", km: 10 },
  { key: "half", label: "Half Marathon", km: 21.0975 },
  { key: "marathon", label: "Marathon", km: 42.195 },
];

const QUALITY_WEIGHTS = {
  race: 1,
  time_trial: 0.95,
  threshold: 0.9,
  tempo: 0.85,
  interval: 0.8,
  progression: 0.75,
  long_run: 0.65,
  steady: 0.55,
  unknown: 0.45,
  easy: 0.25,
  recovery: 0.15,
};

const QUALITY_EXPONENTS = {
  race: 1.04,
  time_trial: 1.04,
  threshold: 1.05,
  tempo: 1.05,
  interval: 1.06,
  progression: 1.06,
  long_run: 1.06,
  steady: 1.065,
  unknown: 1.07,
  easy: 1.08,
  recovery: 1.08,
};

function safeArray(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function safeDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value?.toDate === "function") {
    try {
      const next = value.toDate();
      return next instanceof Date && !Number.isNaN(next.getTime()) ? next : null;
    } catch {}
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function textBlob(...parts) {
  return parts
    .filter(Boolean)
    .join(" ")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
}

function formatDuration(seconds) {
  const total = Math.max(1, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function formatPace(secondsPerKm) {
  const seconds = Math.max(1, Math.round(Number(secondsPerKm) || 0));
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}/km`;
}

function formatUpdated(ms, now) {
  if (!ms) return null;
  const diffDays = Math.max(0, Math.round((now.getTime() - ms) / DAY_MS));
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return `${diffDays} days ago`;
}

function formatRunDate(ms) {
  const date = safeDate(ms);
  if (!date) return null;
  return date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function inferGoalDistance(plan = {}) {
  const sourcePlan = plan && typeof plan === "object" ? plan : {};
  const goal =
    sourcePlan.athleteProfile?.goal ||
    sourcePlan.profile?.goal ||
    sourcePlan.userProfile?.goal ||
    sourcePlan.goal ||
    sourcePlan.raceGoal ||
    {};
  const explicitKm = toNumber(
    goal.distanceKm ||
      goal.targetDistanceKm ||
      goal.raceDistanceKm ||
      sourcePlan.targetDistanceKm ||
      sourcePlan.distanceKm
  );
  if (explicitKm && explicitKm > 0) {
    const closest = GOAL_DISTANCES.reduce((best, item) =>
      Math.abs(item.km - explicitKm) < Math.abs(best.km - explicitKm) ? item : best
    );
    return { ...closest, km: explicitKm };
  }

  const text = textBlob(
    goal.distance,
    goal.goalDistance,
    goal.raceDistance,
    goal.event,
    goal.race,
    goal.name,
    sourcePlan.name,
    sourcePlan.title,
    sourcePlan.goalDistance
  );

  if (/\bmarathon\b/.test(text) && !/\bhalf\b/.test(text)) return GOAL_DISTANCES[3];
  if (/\bhalf\b|\bhm\b|21\.1/.test(text)) return GOAL_DISTANCES[2];
  if (/\b10k\b|10 km|10000/.test(text)) return GOAL_DISTANCES[1];
  if (/\b5k\b|5 km|5000/.test(text)) return GOAL_DISTANCES[0];

  return GOAL_DISTANCES[2];
}

function distanceFromText(value) {
  const text = String(value || "").toLowerCase();
  if (!text) return null;
  if (/\bhalf\b|\bhm\b/.test(text)) return 21.0975;
  if (/\bmarathon\b/.test(text)) return 42.195;
  const km = text.match(/(\d+(?:\.\d+)?)\s*k(?:m)?\b/);
  if (km) return Number(km[1]);
  const metres = text.match(/\b(5000|10000|21097|42195)\b/);
  if (metres) return Number(metres[1]) / 1000;
  return null;
}

function secondsFromTime(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1000 ? value : value * 60;
  }
  const text = String(value).trim();
  if (!text) return null;
  const parts = text.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function isRunLikeText(text) {
  if (/\b(walk|ride|cycle|bike|strength|gym|upper|lower|mobility|yoga)\b/.test(text)) return false;
  return /\b(run|running|jog|tempo|threshold|interval|long|race|speed|trail|treadmill|marathon|5k|10k|half)\b/.test(text);
}

function classifyRunQuality(text, distanceKm, paceSecPerKm, averageHeartRate) {
  if (/\b(race|event|parkrun)\b/.test(text)) return "race";
  if (/\b(time trial|time-trial|\btt\b|test effort|benchmark)\b/.test(text)) return "time_trial";
  if (/\b(threshold|lt|lactate)\b/.test(text)) return "threshold";
  if (/\b(tempo|cruise)\b/.test(text)) return "tempo";
  if (/\b(interval|intervals|vo2|speed|repetition|rep|800m|1k|400m|hill)\b/.test(text)) return "interval";
  if (/\b(progression|progressive|fast finish|finish fast)\b/.test(text)) return "progression";
  if (/\b(long run|longrun)\b/.test(text) || distanceKm >= 14) return "long_run";
  if (/\b(recovery|shakeout|very easy|rest day)\b/.test(text)) return "recovery";
  if (/\b(easy|aerobic|base|zone 2|z2)\b/.test(text)) return "easy";
  if (averageHeartRate && averageHeartRate < 145 && paceSecPerKm > 300) return "easy";
  if (distanceKm >= 8) return "steady";
  return "unknown";
}

function hasExplicitEasyLabel(text) {
  return /\b(easy|recovery|shakeout|very easy|rest day|zone 2|z2)\b/.test(text);
}

function hasExplicitQualityLabel(text) {
  return /\b(race|event|parkrun|time trial|time-trial|\btt\b|threshold|tempo|interval|intervals|vo2|speed|hill|progression|progressive)\b/.test(text);
}

function normaliseHeartRate(...values) {
  const hr = values.map(toNumber).find((value) => value && value > 40 && value < 230);
  return hr || null;
}

function runFromTrainSession(session = {}) {
  const live = session.live || {};
  const linked = session.linkedActivity || {};
  const workout = session.workout || {};
  const text = textBlob(
    session.title,
    session.name,
    session.sessionTitle,
    session.primaryActivity,
    session.sessionType,
    session.type,
    session.category,
    workout.sport,
    workout.kind,
    linked.type,
    linked.name,
    linked.title
  );
  if (!isRunLikeText(text)) return null;

  const distanceKm =
    toNumber(session.actualDistanceKm) ||
    toNumber(live.distanceKm) ||
    toNumber(linked.distanceKm) ||
    toNumber(workout.totalDistanceKm) ||
    toNumber(session.distanceKm) ||
    0;
  const durationSeconds =
    toNumber(session.durationSeconds) ||
    toNumber(session.durationSec) ||
    toNumber(live.durationSec) ||
    toNumber(live.movingDurationSec) ||
    toNumber(linked.movingTimeSec) ||
    toNumber(linked.movingTimeMin) * 60 ||
    toNumber(session.actualDurationMin) * 60 ||
    toNumber(workout.totalDurationSec) ||
    0;
  const date =
    safeDate(session.completedAt) ||
    safeDate(session.startedAt) ||
    safeDate(session.date) ||
    safeDate(session.createdAt);
  if (!date || distanceKm < 1 || durationSeconds <= 0) return null;

  const averageHeartRate = normaliseHeartRate(
    session.averageHeartRate,
    session.avgHeartRate,
    live.averageHeartRate,
    linked.averageHeartRate
  );
  const paceSecPerKm = durationSeconds / distanceKm;

  return {
    source: "completed session",
    title: session.title || session.name || linked.title || linked.name || "Completed run",
    distanceKm,
    durationSeconds,
    dateMs: date.getTime(),
    averageHeartRate,
    quality: classifyRunQuality(text, distanceKm, paceSecPerKm, averageHeartRate),
    qualityLocked: hasExplicitEasyLabel(text) || hasExplicitQualityLabel(text),
  };
}

function runFromExternalActivity(activity = {}) {
  const text = textBlob(
    activity.type,
    activity.sport,
    activity.activityType,
    activity.title,
    activity.name,
    activity.provider,
    activity.source
  );
  if (!isRunLikeText(text)) return null;

  const meters = activityDistanceMeters(activity);
  const distanceKm = meters > 0 ? meters / 1000 : toNumber(activity.distanceKm) || 0;
  const durationSeconds = activityDurationSeconds(activity);
  const startMs = activityStartMs(activity);
  if (!startMs || distanceKm < 1 || durationSeconds <= 0) return null;

  const averageHeartRate = normaliseHeartRate(
    activity.averageHeartRate,
    activity.average_heartrate,
    activity.avgHeartRate
  );
  const paceSecPerKm = durationSeconds / distanceKm;

  return {
    source: activity.provider || activity.source || "activity",
    title: activity.title || activity.name || "Run activity",
    distanceKm,
    durationSeconds,
    dateMs: startMs,
    averageHeartRate,
    quality: classifyRunQuality(text, distanceKm, paceSecPerKm, averageHeartRate),
    qualityLocked: hasExplicitEasyLabel(text) || hasExplicitQualityLabel(text),
  };
}

function enhanceRunQualities(runs = []) {
  const rows = safeArray(runs);
  const eligible = rows
    .filter((run) => run.distanceKm >= 3 && run.durationSeconds > 0)
    .map((run) => run.durationSeconds / run.distanceKm)
    .sort((a, b) => a - b);
  if (eligible.length < 4) return rows;

  const at = (pct) => eligible[Math.min(eligible.length - 1, Math.max(0, Math.floor((eligible.length - 1) * pct)))];
  const fastCutoff = at(0.18);
  const strongCutoff = at(0.32);

  return rows.map((run) => {
    if (run.qualityLocked) return run;
    const pace = run.durationSeconds / run.distanceKm;
    if (pace <= fastCutoff && run.distanceKm >= 6) {
      return { ...run, quality: run.distanceKm >= 10 ? "threshold" : "tempo", inferredQuality: true };
    }
    if (pace <= fastCutoff && run.distanceKm >= 3) {
      return { ...run, quality: "interval", inferredQuality: true };
    }
    if (pace <= strongCutoff && run.distanceKm >= 7) {
      return { ...run, quality: "tempo", inferredQuality: true };
    }
    if (pace <= strongCutoff) {
      return { ...run, quality: "steady", inferredQuality: true };
    }
    return run;
  });
}

function distanceRelevanceScore(run, goalKm) {
  const ratio = run.distanceKm / goalKm;
  const quality = run.quality;
  if (ratio >= 0.7 && ratio <= 1.2) return 1;
  if (goalKm >= 20 && ["threshold", "tempo"].includes(quality) && run.distanceKm >= 8 && run.distanceKm <= 14) {
    return 0.95;
  }
  if (goalKm >= 20 && ["race", "time_trial", "interval"].includes(quality) && run.distanceKm >= 5) {
    return 0.78;
  }
  if (ratio >= 0.45) return 0.82;
  if (ratio >= 0.28) return ["race", "time_trial", "threshold", "tempo", "interval"].includes(quality) ? 0.72 : 0.55;
  if (ratio >= 0.15) return ["race", "time_trial", "threshold", "tempo", "interval"].includes(quality) ? 0.52 : 0.32;
  return 0.18;
}

function recencyWeight(run, now) {
  const ageDays = Math.max(0, (now.getTime() - run.dateMs) / DAY_MS);
  if (ageDays <= 14) return 1;
  if (ageDays <= 30) return 0.75;
  if (ageDays <= 60) return 0.5;
  return 0.25;
}

function heartRateWeight(run) {
  const hr = run.averageHeartRate;
  if (!hr) return 1;
  if (["tempo", "threshold", "race", "time_trial", "interval"].includes(run.quality) && hr <= 168) {
    return 1.05;
  }
  if (["easy", "recovery"].includes(run.quality) && hr >= 168) return 0.85;
  return 1;
}

function heartRateTimeFactor(run) {
  const hr = run.averageHeartRate;
  if (!hr) return 1;
  const pace = run.durationSeconds / run.distanceKm;
  if (["tempo", "threshold", "race", "time_trial"].includes(run.quality) && hr <= 165 && pace <= 270) {
    return 0.99;
  }
  if (["easy", "recovery"].includes(run.quality) && hr >= 170) return 1.015;
  return 1;
}

function predictedSecondsFor(run, goalKm) {
  const exponent = QUALITY_EXPONENTS[run.quality] || QUALITY_EXPONENTS.unknown;
  return run.durationSeconds * Math.pow(goalKm / run.distanceKm, exponent) * heartRateTimeFactor(run);
}

function candidateForRun(run, goalKm, now) {
  const pace = run.durationSeconds / run.distanceKm;
  if (pace < 120 || pace > 900 || run.distanceKm < 1) return null;
  const qualityWeight = QUALITY_WEIGHTS[run.quality] || QUALITY_WEIGHTS.unknown;
  const distanceWeight = distanceRelevanceScore(run, goalKm);
  const recency = recencyWeight(run, now);
  const dataConfidence = heartRateWeight(run);
  const weight = qualityWeight * distanceWeight * recency * dataConfidence;
  return {
    ...run,
    predictedSeconds: predictedSecondsFor(run, goalKm),
    weight,
    qualityWeight,
    distanceRelevanceScore: distanceWeight,
    recencyWeight: recency,
    dataConfidence,
  };
}

function collectObjects(value) {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(collectObjects);
  return [
    value,
    ...Object.values(value)
      .filter((item) => item && typeof item === "object")
      .flatMap(collectObjects),
  ];
}

function anchorCandidatesFromPlan(plan = {}, goalKm, now) {
  const sourcePlan = plan && typeof plan === "object" ? plan : {};
  const goal = sourcePlan.goal || sourcePlan.athleteProfile?.goal || sourcePlan.profile?.goal || sourcePlan.userProfile?.goal || {};
  const roots = [
    sourcePlan.personalBests,
    sourcePlan.recentPerformance,
    sourcePlan.athleteProfile?.personalBests,
    sourcePlan.athleteProfile?.recentPerformance,
    sourcePlan.profile?.personalBests,
    sourcePlan.profile?.recentPerformance,
    sourcePlan.userProfile?.personalBests,
    sourcePlan.userProfile?.recentPerformance,
    sourcePlan.goal?.personalBest,
    sourcePlan.goal?.recentPerformance,
  ];
  const anchors = [];

  roots.flatMap(collectObjects).forEach((item) => {
    const label = textBlob(item.label, item.name, item.distance, item.event, item.race, item.type, item.key);
    const distanceKm =
      toNumber(item.distanceKm) ||
      toNumber(item.raceDistanceKm) ||
      distanceFromText(label) ||
      distanceFromText(item.distance) ||
      distanceFromText(item.event);
    const seconds =
      secondsFromTime(item.time) ||
      secondsFromTime(item.targetTime) ||
      secondsFromTime(item.duration) ||
      toNumber(item.durationSeconds);
    if (!distanceKm || distanceKm < 1 || !seconds || seconds <= 0) return;
    const date = safeDate(item.date || item.recordedAt || item.updatedAt || item.createdAt);
    const ageDays = date ? Math.max(0, (now.getTime() - date.getTime()) / DAY_MS) : null;
    const recency = ageDays == null ? 0.45 : ageDays <= 90 ? 0.8 : ageDays <= 365 ? 0.55 : 0.35;
    const base = {
      source: "performance profile",
      title: item.label || item.name || `${distanceKm.toFixed(1)} km performance`,
      distanceKm,
      durationSeconds: seconds,
      dateMs: date?.getTime() || now.getTime() - 45 * DAY_MS,
      averageHeartRate: null,
      quality: "race",
    };
    anchors.push({
      ...base,
      predictedSeconds: seconds * Math.pow(goalKm / distanceKm, 1.04),
      weight: 0.42 * distanceRelevanceScore(base, goalKm) * recency,
      qualityWeight: 0.42,
      distanceRelevanceScore: distanceRelevanceScore(base, goalKm),
      recencyWeight: recency,
      dataConfidence: 1,
      isAnchor: true,
    });
  });

  const targetSeconds =
    secondsFromTime(goal.currentPrediction) ||
    secondsFromTime(goal.predictedTime) ||
    secondsFromTime(goal.estimatedRaceTime) ||
    secondsFromTime(goal.targetTime) ||
    secondsFromTime(sourcePlan.targetTime);
  const targetDistance =
    toNumber(goal.distanceKm) ||
    toNumber(goal.targetDistanceKm) ||
    distanceFromText(goal.distance) ||
    distanceFromText(goal.goalDistance) ||
    distanceFromText(goal.event) ||
    goalKm;
  if (targetSeconds && targetDistance) {
    const base = {
      source: "goal profile",
      title: "Goal performance reference",
      distanceKm: targetDistance,
      durationSeconds: targetSeconds,
      dateMs: now.getTime() - 21 * DAY_MS,
      averageHeartRate: null,
      quality: "time_trial",
    };
    anchors.push({
      ...base,
      predictedSeconds: targetSeconds * Math.pow(goalKm / targetDistance, 1.04),
      weight: 0.24 * distanceRelevanceScore(base, goalKm),
      qualityWeight: 0.24,
      distanceRelevanceScore: distanceRelevanceScore(base, goalKm),
      recencyWeight: 0.7,
      dataConfidence: 1,
      isAnchor: true,
    });
  }

  return anchors;
}

function weightedMedian(candidates) {
  const rows = safeArray(candidates).sort((a, b) => a.predictedSeconds - b.predictedSeconds);
  const total = rows.reduce((sum, row) => sum + row.weight, 0);
  if (!rows.length || total <= 0) return null;
  let cumulative = 0;
  for (const row of rows) {
    cumulative += row.weight;
    if (cumulative >= total / 2) return row.predictedSeconds;
  }
  return rows[rows.length - 1].predictedSeconds;
}

function predictionFromSelectedCandidates(candidates) {
  const rows = safeArray(candidates);
  if (!rows.length) return null;
  const qualityRows = rows
    .filter((item) => QUALITY_WEIGHTS[item.quality] >= 0.55)
    .sort((a, b) => a.predictedSeconds - b.predictedSeconds)
    .slice(0, 4);
  const sourceRows = qualityRows.length >= 2 ? qualityRows : rows.slice(0, 5);
  const totalWeight = sourceRows.reduce((sum, row) => sum + row.weight, 0);
  if (totalWeight <= 0) return weightedMedian(rows);
  const weightedAverage =
    sourceRows.reduce((sum, row) => sum + row.predictedSeconds * row.weight, 0) / totalWeight;
  const median = weightedMedian(sourceRows) || weightedAverage;
  return weightedAverage * 0.65 + median * 0.35;
}

function qualitySignalCount(candidates) {
  return candidates.filter((item) =>
    ["race", "time_trial", "threshold", "tempo", "interval", "progression", "long_run"].includes(item.quality)
  ).length;
}

function confidenceFor({ runs, candidates, selectedCandidates }) {
  const qualitySignals = qualitySignalCount(candidates);
  const hasRelevantDistance = candidates.some((item) => item.distanceRelevanceScore >= 0.82);
  const hrSignals = candidates.filter((item) => item.averageHeartRate).length;
  const mostlyEasy = qualitySignals === 0;
  if (mostlyEasy) return "low";
  if (runs.length >= 6 && qualitySignals >= 2 && hasRelevantDistance) return "high";
  if (runs.length >= 3 && (qualitySignals >= 1 || hasRelevantDistance)) return "medium";
  if (selectedCandidates.length >= 3 && qualitySignals >= 1 && hrSignals >= 1) return "medium";
  return "low";
}

function trendFor(candidates, goalKm, now) {
  const recent = candidates.filter((run) => now.getTime() - run.dateMs <= RECENT_WINDOW_DAYS * DAY_MS);
  const previous = candidates.filter((run) => {
    const age = now.getTime() - run.dateMs;
    return age > RECENT_WINDOW_DAYS * DAY_MS && age <= 45 * DAY_MS;
  });
  if (recent.length < 2 || previous.length < 2) return "unknown";
  const avg = (rows) => rows.reduce((sum, run) => sum + predictedSecondsFor(run, goalKm), 0) / rows.length;
  const delta = (avg(recent) - avg(previous)) / avg(previous);
  if (delta < -0.025) return "improving";
  if (delta > 0.025) return "declining";
  return "stable";
}

function candidateLabel(candidate) {
  return `${candidate.title || "Run"} · ${candidate.distanceKm.toFixed(1)} km · ${formatPace(candidate.durationSeconds / candidate.distanceKm)}`;
}

function sourceRunDetails(candidate) {
  return {
    label: candidate.title || "Recent run",
    dateLabel: candidate.isAnchor ? "Performance profile" : formatRunDate(candidate.dateMs),
    quality: candidate.quality,
    distanceLabel: `${candidate.distanceKm.toFixed(1)} km`,
    paceLabel: formatPace(candidate.durationSeconds / candidate.distanceKm),
    predictedTimeLabel: formatDuration(candidate.predictedSeconds),
    weight: Math.round(candidate.weight * 100) / 100,
    inferred: candidate.inferredQuality === true,
  };
}

function confidenceReasonsFor({ runs, candidates, selectedCandidates, confidence }) {
  const reasons = [];
  const qualitySignals = qualitySignalCount(candidates);
  if (runs.length >= 6) reasons.push("Six or more recent runs were available.");
  else if (runs.length >= 3) reasons.push("Three to five recent runs were available.");
  else reasons.push("Only one or two recent runs were available.");

  if (qualitySignals >= 2) reasons.push("Multiple quality sessions contributed to the estimate.");
  else if (qualitySignals === 1) reasons.push("One quality session carried most of the performance signal.");
  else reasons.push("Recent runs were mostly easy, so the prediction is lower confidence.");

  if (selectedCandidates.some((item) => item.distanceRelevanceScore >= 0.9)) {
    reasons.push("At least one signal was close to the goal distance or strongly relevant.");
  }

  if (confidence === "high") reasons.push("Confidence is high because volume, effort quality, and distance relevance are all strong.");
  if (confidence === "low") reasons.push("Confidence is low until more quality run data is available.");
  return reasons.slice(0, 4);
}

function cautionNotesFor({ candidates, selectedCandidates }) {
  const notes = [];
  if (!qualitySignalCount(candidates)) {
    notes.push("Easy runs support consistency, but they are intentionally weighted lightly for race prediction.");
  }
  if (selectedCandidates.some((item) => item.distanceKm < 3)) {
    notes.push("Very short runs were treated as weak signals.");
  }
  if (selectedCandidates.some((item) => item.isAnchor)) {
    notes.push("Known performance data was used as a soft anchor, not as the only answer.");
  }
  return notes.slice(0, 3);
}

export function buildCurrentPrediction({
  plan = {},
  trainSessions = [],
  externalActivities = [],
  now = new Date(),
} = {}) {
  const currentDate = safeDate(now) || new Date();
  const cutoff = currentDate.getTime() - LOOKBACK_DAYS * DAY_MS;
  const goal = inferGoalDistance(plan);
  const runs = enhanceRunQualities([
    ...safeArray(trainSessions).map(runFromTrainSession),
    ...safeArray(externalActivities).map(runFromExternalActivity),
  ]
    .filter(Boolean)
    .filter((run) => run.dateMs >= cutoff && run.dateMs <= currentDate.getTime())
    .filter((run) => run.durationSeconds / run.distanceKm >= 120 && run.durationSeconds / run.distanceKm <= 900)
    .sort((a, b) => b.dateMs - a.dateMs));

  const candidates = [
    ...runs.map((run) => candidateForRun(run, goal.km, currentDate)),
    ...anchorCandidatesFromPlan(plan, goal.km, currentDate),
  ]
    .filter(Boolean)
    .filter((candidate) => candidate.weight > 0.02)
    .sort((a, b) => b.weight - a.weight);

  if (!candidates.length) {
    return {
      available: false,
      method: "performance_signal_v2",
      goalDistanceLabel: goal.label,
      predictedTimeLabel: null,
      confidence: null,
      trend: "unknown",
      summary: "Complete a few runs to unlock performance predictions.",
      signals: {
        recentRuns: 0,
        bestRecentEffort: null,
        averagePaceLabel: null,
        lastUpdatedLabel: null,
      },
      details: {
        sourceRunLabel: null,
        sourceRunDateLabel: null,
        sourceRunDistanceLabel: null,
        sourceRunPaceLabel: null,
        formulaLabel: "Performance signal estimate",
        confidenceReasons: [],
        cautionNotes: [],
        sourceRuns: [],
      },
    };
  }

  const byWeight = candidates.slice(0, 6);
  const byPerformance = [...candidates]
    .filter((candidate) => QUALITY_WEIGHTS[candidate.quality] >= 0.55)
    .sort((a, b) => a.predictedSeconds - b.predictedSeconds)
    .slice(0, 4);
  const selectedCandidates = [...byPerformance, ...byWeight]
    .filter((candidate, index, list) =>
      list.findIndex((item) => item.title === candidate.title && item.dateMs === candidate.dateMs) === index
    )
    .slice(0, 6);
  const predictionSeconds =
    predictionFromSelectedCandidates(selectedCandidates) ||
    weightedMedian(selectedCandidates) ||
    selectedCandidates[0].predictedSeconds;
  const bestSignal = selectedCandidates[0];
  const averagePace = runs.length
    ? runs.reduce((sum, run) => sum + run.durationSeconds / run.distanceKm, 0) / runs.length
    : null;
  const confidence = confidenceFor({ runs, candidates, selectedCandidates });
  const trend = trendFor(candidates.filter((item) => !item.isAnchor), goal.km, currentDate);

  return {
    available: true,
    method: "performance_signal_v2",
    goalDistanceLabel: goal.label,
    predictedTimeLabel: formatDuration(predictionSeconds),
    confidence,
    trend,
    summary: "Based on recent quality runs, distance relevance, recency, and known performance signals.",
    signals: {
      recentRuns: runs.length,
      bestRecentEffort: candidateLabel(bestSignal),
      averagePaceLabel: averagePace ? formatPace(averagePace) : null,
      lastUpdatedLabel: formatUpdated(runs[0]?.dateMs || bestSignal.dateMs, currentDate),
    },
    details: {
      sourceRunLabel: bestSignal.title || "Recent run",
      sourceRunDateLabel: bestSignal.isAnchor ? "Performance profile" : formatRunDate(bestSignal.dateMs),
      sourceRunDistanceLabel: `${bestSignal.distanceKm.toFixed(1)} km`,
      sourceRunPaceLabel: formatPace(bestSignal.durationSeconds / bestSignal.distanceKm),
      formulaLabel: "Performance signal estimate",
      sourceRuns: selectedCandidates.map(sourceRunDetails),
      confidenceReasons: confidenceReasonsFor({ runs, candidates, selectedCandidates, confidence }),
      cautionNotes: cautionNotesFor({ candidates, selectedCandidates }),
    },
  };
}

export default buildCurrentPrediction;
