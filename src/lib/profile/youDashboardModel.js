import { ModelDate as Date } from './modelDate.js';
import { formatActivityDateLabel } from '../activities/activityDate.mjs';

export function decodePolyline(encoded) {
  if (!encoded || typeof encoded !== "string") return [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const points = [];

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte = null;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }

  return points;
}

export function formatChartValue(value, unit) {
  const n = toNum(value, 0);
  if (unit === "distance") return `${Number(n.toFixed(n >= 10 ? 0 : 1))} km`;
  if (unit === "time") return formatReadableMinutes(n);
  if (unit === "h") return formatReadableMinutes(n * 60);
  if (unit === "sessions") return `${Math.round(n)} ${Math.round(n) === 1 ? "session" : "sessions"}`;
  return `${Number(n.toFixed(n >= 10 ? 0 : 1))}`;
}

export function buildFilterInsights(activities, filterKey = "all") {
  const rows = (Array.isArray(activities) ? activities : []).filter((activity) =>
    filterKey === "all" ? true : filterKeyForActivity(activity) === filterKey
  );
  const now = new Date();
  const weekStart = startOfWeek(now);
  const weekEnd = addDateDays(weekStart, 7);
  const thisWeek = rows.filter((activity) => {
    const ms = readActivityMs(activity);
    return ms >= weekStart.getTime() && ms < weekEnd.getTime();
  });
  const weeklySummary = summarizeFilterActivities(thisWeek);
  const chartMetric = chartMetricForFilter(filterKey);
  const trendSeries = buildFilterTrendSeries(rows, now, filterKey, chartMetric);

  return {
    filterKey,
    hasThisWeek: thisWeek.length > 0,
    chartUnit: chartMetric,
    weeklySummary,
    weeklyStats: weeklyStatsForFilter(filterKey, weeklySummary),
    trendSeries,
    metricSeries: Object.fromEntries(["distance", "time", "sessions"].map(metric => [metric, buildFilterTrendSeries(rows, now, filterKey, metric)])),
  };
}

export function summarizeFilterActivities(activities) {
  const summary = {
    sessions: 0,
    distanceKm: 0,
    activeMinutes: 0,
    elevationMeters: 0,
    heartRateTotal: 0,
    heartRateCount: 0,
    calories: 0,
    sets: 0,
    volume: 0,
  };

  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const minutes = readMovingMinutes(activity);
    const hr = readAverageHeartRate(activity);
    summary.sessions += 1;
    summary.distanceKm += readDistanceKm(activity);
    summary.activeMinutes += minutes;
    summary.elevationMeters += readElevationMeters(activity);
    summary.calories += readCalories(activity);
    summary.sets += readSets(activity);
    summary.volume += readVolume(activity);
    if (hr > 0) {
      summary.heartRateTotal += hr;
      summary.heartRateCount += 1;
    }
  });

  return summary;
}

export function weeklyStatsForFilter(filterKey, summary) {
  const avgHr = summary.heartRateCount
    ? Math.round(summary.heartRateTotal / summary.heartRateCount)
    : 0;
  const timeValue = summary.activeMinutes > 0 ? formatReadableMinutes(summary.activeMinutes) : "";
  const statsByFilter = {
    run: [
      summary.distanceKm > 0 ? { label: "Distance", value: formatKm(summary.distanceKm) } : null,
      timeValue ? { label: "Time", value: timeValue } : null,
      summary.elevationMeters > 0
        ? { label: "Elev Gain", value: `${Math.round(summary.elevationMeters)} m` }
        : avgHr
        ? { label: "Avg HR", value: `${avgHr} bpm` }
        : null,
    ],
    ride: [
      summary.distanceKm > 0
        ? { label: "Distance", value: formatKm(summary.distanceKm) }
        : { label: "Duration", value: timeValue || "—" },
      timeValue ? { label: "Time", value: timeValue } : null,
      avgHr
        ? { label: "Avg HR", value: `${avgHr} bpm` }
        : summary.elevationMeters > 0
        ? { label: "Elev Gain", value: `${Math.round(summary.elevationMeters)} m` }
        : null,
    ],
    strength: [
      { label: "Hours", value: formatChartValue(summary.activeMinutes / 60, "h") },
      summary.sessions > 0 ? { label: "Workouts", value: `${summary.sessions}` } : null,
      summary.volume > 0
        ? { label: "Volume", value: formatLargeNumber(summary.volume) }
        : summary.sets > 0
        ? { label: "Sets", value: `${Math.round(summary.sets)}` }
        : summary.calories > 0
        ? { label: "Cal", value: `${Math.round(summary.calories)}` }
        : null,
    ],
    padel: [
      { label: "Sessions", value: `${summary.sessions}` },
      timeValue ? { label: "Time", value: timeValue } : null,
      avgHr
        ? { label: "Avg HR", value: `${avgHr} bpm` }
        : summary.calories > 0
        ? { label: "Cal", value: `${Math.round(summary.calories)}` }
        : null,
    ],
    tennis: [
      { label: "Sessions", value: `${summary.sessions}` },
      timeValue ? { label: "Time", value: timeValue } : null,
      avgHr
        ? { label: "Avg HR", value: `${avgHr} bpm` }
        : summary.calories > 0
        ? { label: "Cal", value: `${Math.round(summary.calories)}` }
        : null,
    ],
    all: [
      { label: "Activities", value: `${summary.sessions}` },
      timeValue ? { label: "Active Time", value: timeValue } : null,
      summary.distanceKm > 0
        ? { label: "Distance", value: formatKm(summary.distanceKm) }
        : avgHr
        ? { label: "Avg HR", value: `${avgHr} bpm` }
        : null,
    ],
  };

  const fallback = [
    { label: "Activities", value: `${summary.sessions}` },
    timeValue ? { label: "Time", value: timeValue } : null,
    summary.calories > 0 ? { label: "Cal", value: `${Math.round(summary.calories)}` } : null,
  ];

  const stats = (statsByFilter[filterKey] || fallback).filter(Boolean);
  while (stats.length < 3) stats.push({ label: "Metric", value: "—" });
  return stats.slice(0, 3);
}

export function buildFilterTrendSeries(activities, now, filterKey, metric) {
  const currentWeekStart = startOfWeek(now);
  const weekStarts = Array.from({ length: 12 }, (_, index) =>
    addDateDays(currentWeekStart, (index - 11) * 7)
  );
  const rows = weekStarts.map((weekStart, index) => {
    const month = weekStart.toLocaleDateString("en-GB", { month: "short" });
    const prevMonth = index > 0
      ? weekStarts[index - 1].toLocaleDateString("en-GB", { month: "short" })
      : "";
    return {
      label: formatWeekTick(weekStart),
      monthLabel: index === 0 || month !== prevMonth ? month : "",
      weekStartMs: weekStart.getTime(),
      weekEndMs: addDateDays(weekStart, 7).getTime(),
      value: 0,
    };
  });
  const indexByWeek = new Map(rows.map((row, index) => [dateKey(new Date(row.weekStartMs)), index]));

  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const ms = readActivityMs(activity);
    if (!ms) return;
    const weekKey = dateKey(startOfWeek(new Date(ms)));
    const index = indexByWeek.get(weekKey);
    if (index == null) return;
    rows[index].value += trendValueForActivity(activity, metric, filterKey);
  });

  return rows.map((row) => ({
    ...row,
    value: Number(row.value.toFixed(metric === "sessions" ? 0 : 1)),
  }));
}

export function chartMetricForFilter(filterKey) {
  if (filterKey === "run" || filterKey === "ride") return "distance";
  if (filterKey === "strength") return "h";
  if (filterKey === "padel" || filterKey === "tennis") return "sessions";
  return "time";
}

export function trendValueForActivity(activity, metric, filterKey) {
  if (metric === "distance") return readDistanceKm(activity);
  if (metric === "time") return readMovingMinutes(activity);
  if (metric === "h") return readMovingMinutes(activity) / 60;
  if (metric === "sessions") return 1;
  if (filterKey === "run" || filterKey === "ride") return readDistanceKm(activity);
  return 1;
}

export function filterKeyForActivity(activity = {}) {
  const text = activitySearchText(activity);
  if (/padel|paddle tennis/.test(text)) return "padel";
  if (/tennis|pickleball|badminton|squash|racquet|racket/.test(text)) return "tennis";
  if (/strength|weight|gym|resistance|upper|lower|push|pull|legs|lift|squat|deadlift|press/.test(text)) {
    return "strength";
  }
  if (/ride|cycle|cycling|bike|biking|trainer/.test(text)) return "ride";
  if (/run|running|treadmill/.test(text)) return "run";
  const type = inferDisplayActivityType(activity).toLowerCase();
  if (/ride|cycle|bike/.test(type)) return "ride";
  if (/strength|weight|gym/.test(type)) return "strength";
  if (/padel/.test(type)) return "padel";
  if (/tennis|pickleball|badminton|squash|racquet|racket/.test(type)) return "tennis";
  if (/run|treadmill/.test(type) || readDistanceKm(activity) > 0) return "run";
  return "other";
}

export function readActivityMs(activity = {}) {
  return toMillis(
    activity.startDateMs ||
      activity.startDate ||
      activity.when ||
      activity.activityStartTimeMs ||
      activity.startedAt ||
      activity.createdAtMs
  );
}

export function readAverageHeartRate(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  return firstFiniteMetric(
    activity.average_heartrate,
    activity.averageHeartRate,
    activity.averageHeartRateInBeatsPerMinute,
    activity.avgHr,
    raw.average_heartrate,
    raw.averageHeartRate,
    raw.averageHeartRateInBeatsPerMinute,
    raw.avgHr
  );
}

export function readCalories(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  return firstFiniteMetric(
    activity.calories,
    activity.activeKilocalories,
    activity.kilocalories,
    raw.calories,
    raw.activeKilocalories,
    raw.kilocalories
  );
}

export function readSets(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  return firstFiniteMetric(
    activity.sets,
    activity.totalSets,
    activity.setCount,
    raw.sets,
    raw.totalSets,
    raw.setCount
  );
}

export function readVolume(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  return firstFiniteMetric(
    activity.volume,
    activity.totalVolume,
    activity.volumeKg,
    activity.trainingVolume,
    raw.volume,
    raw.totalVolume,
    raw.volumeKg,
    raw.trainingVolume
  );
}

export function formatReadableMinutes(minutes) {
  const mins = Math.round(toNum(minutes, 0));
  if (mins <= 0) return "";
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}

export function formatLargeNumber(value) {
  const n = toNum(value, 0);
  if (n >= 1000) return `${Number((n / 1000).toFixed(n >= 10000 ? 0 : 1))}k`;
  return `${Math.round(n)}`;
}

export function buildMetrics(progress, recentActivities, homeData = {}) {
  const weekly = progress?.weekly || {};
  const monthly = progress?.monthly || {};
  const activities = Array.isArray(recentActivities) ? recentActivities : [];
  const now = new Date();
  const currentWeekStart = startOfWeek(now);
  const currentWeekSummary = summarizeWeekActivities(activities, currentWeekStart, addDateDays(currentWeekStart, 7));
  const previousWeekSummary = summarizeWeekActivities(activities, addDateDays(currentWeekStart, -7), currentWeekStart);
  const activeDateCounts = buildActiveDateCounts(activities);
  const monthActiveDays = countActiveDaysInMonth(activeDateCounts, now);
  const currentStreak = computeCurrentStreak(activeDateCounts, now);
  const longestStreak = computeLongestStreak(activeDateCounts);
  const completedThisMonth = toNum(monthly.workouts);
  const weekDistance = toNum(weekly.distanceKm);
  const weekMinutes = toNum(weekly.timeMin);
  const monthDistance = toNum(monthly.distanceKm);
  const monthMinutes = toNum(monthly.timeMin);
  const monthActivities = Math.max(completedThisMonth, activities.length || 0);
  const activeDays14 = Math.max(toNum(progress?.activeDays14), countActiveDaysSince(activeDateCounts, addDateDays(now, -13)));
  const qualityDays = countQualityDays(homeData?.calendarDays);
  const longRunRemaining = countRemainingLongRuns(homeData?.calendarDays);
  const plannedWeekMinutes = sumPlannedWeekMinutes(homeData?.calendarDays);
  const plannedWeekDistance = parseDashboardKm(homeData?.metrics?.[0]?.value) || toNum(progress?.weeklyGoalKm, 0);
  const scheduledRunForecast = Array.isArray(homeData?.scheduledRunForecast)
    ? homeData.scheduledRunForecast
    : [];
  const scheduledStrengthForecast = Array.isArray(homeData?.scheduledStrengthForecast)
    ? homeData.scheduledStrengthForecast
    : [];
  const sessionCounts = parseDashboardSessionCount(homeData?.metrics?.[1]?.value);
  const sessionsCompleted = sessionCounts.completed ?? toNum(weekly.workouts);
  const sessionsPlanned = sessionCounts.planned ?? 0;
  const visibleWeeks = Math.max(1, toNum(homeData?.visibleWeeksCount, 1));
  const weekIndex = Math.max(0, toNum(homeData?.displayWeekIndex ?? homeData?.currentWeekIndex, 0));
  const hasPlan = Boolean(homeData?.hasPlan || homeData?.activePlanName);
  const goalName = hasPlan ? homeData?.activePlanName || "Active training build" : "Set your first build";
  const currentWeekWorkouts = Math.max(
    toNum(weekly.workouts),
    toNum(currentWeekSummary.activities, 0)
  );
  const currentWeekMinutes = Math.max(
    toNum(weekMinutes),
    toNum(currentWeekSummary.activeMinutes, 0)
  );
  const goalProgress = plannedWeekDistance
    ? weekDistance / plannedWeekDistance
    : sessionsPlanned
      ? sessionsCompleted / sessionsPlanned
      : 0;
  const calendarCells = buildCalendarCells({
    activeDateCounts,
    plannedDays: homeData?.calendarDays,
    now,
  });
  const bestEfforts = buildBestEfforts(activities, weekDistance);
  const hasVerifiedBest = bestEfforts.some((item) => !item.locked);
  const predicted5k = predictFiveK(weekDistance, weekMinutes);
  const weeklyTrend = buildWeeklyTrendMetrics(activities, now, {
    hasPlan,
    weekDistance,
    weekMinutes,
    plannedWeekMinutes,
    weekElevation: toNum(weekly.elevationGainM ?? weekly.elevationM ?? weekly.elevationGain, 0),
    scheduledRunForecast,
    scheduledStrengthForecast,
  });
  const longestRun = getLongestRunDistance(activities);
  const totalDistance = toNum(
    progress?.total?.distanceKm ??
      progress?.totals?.distanceKm ??
      progress?.allTime?.distanceKm ??
      progress?.distanceKmTotal,
    monthDistance || weekDistance
  );
  const totalActivities = Math.max(
    toNum(progress?.total?.workouts ?? progress?.totals?.workouts ?? progress?.allTime?.workouts, 0),
    monthActivities
  );
  const totalTrainingMinutes = toNum(
    progress?.total?.timeMin ??
      progress?.totals?.timeMin ??
      progress?.allTime?.timeMin ??
      progress?.timeMinTotal,
    monthMinutes || weekMinutes
  );
  const totalElevation = Math.max(
    toNum(progress?.total?.elevationGainM ?? progress?.totals?.elevationGainM ?? progress?.allTime?.elevationGainM, 0),
    sumActivityElevation(activities)
  );
  const bestWeeklyDistance = Math.max(
    weekDistance,
    toNum(progress?.bestWeeklyDistanceKm ?? progress?.weeklyBestKm ?? progress?.bestWeekKm, 0)
  );
  const avgWeeklyDistance = toNum(progress?.avgWeeklyDistanceKm, monthDistance ? monthDistance / 4 : weekDistance);
  const predictedHalfRange = predictHalfRange(activities, hasPlan);
  const estimatedVo2 = estimateVo2(predicted5k, weekDistance);
  const consistencyInsight =
    activeDays14 >= 8
      ? "Strong consistency over the last 14 days."
      : activeDays14 >= 4
        ? "Rhythm is building. Protect the next planned session."
        : "Build momentum by completing the next planned session.";
  const buildStatus =
    !hasPlan
      ? "Goal ready to set"
      : sessionsPlanned && sessionsCompleted >= sessionsPlanned
        ? "Week complete"
        : goalProgress >= 0.55
          ? "Building consistency"
          : sessionsCompleted > 0
            ? "Momentum started"
            : "Fresh week";
  const momentumLabel =
    !hasPlan
      ? "Ready"
      : goalProgress >= 0.55 || activeDays14 >= 8
        ? "Strong"
        : sessionsCompleted > 0 || activeDays14 >= 4
          ? "Building"
          : "Fresh";

  return {
    weekDistance,
    weekMinutes,
    monthDistance,
    monthMinutes,
    monthActivities,
    monthActiveDays,
    completedThisMonth,
    weekWorkouts: toNum(weekly.workouts),
    currentWeekWorkouts,
    currentWeekMinutes,
    currentWeekActiveDays: toNum(currentWeekSummary.activeDays, 0),
    hasPreviousWeekSummary: toNum(previousWeekSummary.activities, 0) > 0 || toNum(previousWeekSummary.activeMinutes, 0) > 0,
    weekActivitiesDelta: Math.round(currentWeekWorkouts - toNum(previousWeekSummary.activities, 0)),
    weekActiveMinutesDelta: Math.round(currentWeekMinutes - toNum(previousWeekSummary.activeMinutes, 0)),
    weekConsistencyDelta: Math.round(toNum(currentWeekSummary.activeDays, 0) - toNum(previousWeekSummary.activeDays, 0)),
    totalDistance,
    totalActivities,
    totalTrainingMinutes,
    totalElevation,
    bestWeeklyDistance,
    avgWeeklyDistance,
    longestRunLabel: longestRun ? formatKm(longestRun) : "Unlocking",
    predictedHalfRange,
    estimatedVo2,
    primaryActivityLabel: primaryActivityLabel(activities),
    monthName: now.toLocaleDateString("en-GB", { month: "long" }),
    yearLabel: String(now.getFullYear()),
    monthLabel: now.toLocaleDateString("en-GB", { month: "long", year: "numeric" }),
    streakLabel: activeDays14 ? `${activeDays14} days` : "0 days",
    currentStreakLabel: currentStreak ? `${currentStreak} day${currentStreak === 1 ? "" : "s"}` : "Ready",
    currentStreakDays: currentStreak,
    longestStreakLabel: longestStreak ? `${longestStreak} day${longestStreak === 1 ? "" : "s"}` : "Unlocking",
    consistencyInsight,
    qualityDays,
    longRunRemaining,
    momentumLabel,
    calendarCells,
    currentFocus: hasPlan ? goalName : "Set a goal to start tracking your build",
    goalName,
    hasPlan,
    weekLabel: hasPlan ? `Week ${weekIndex + 1} of ${visibleWeeks}` : "No active build yet",
    weekSummaryLabel: "This week",
    sessionsCompleted,
    sessionsPlanned,
    sessionsLabel: sessionsPlanned ? `${sessionsCompleted}/${sessionsPlanned}` : `${toNum(weekly.workouts)}`,
    plannedWeekDistance,
    scheduledRunForecast,
    scheduledStrengthForecast,
    buildStatus,
    weeklyTrend,
    performanceTrends: [
      {
        key: "distance",
        title: "Weekly distance rhythm",
        value: formatKm(weekDistance),
        text: plannedWeekDistance
          ? `Building toward ${formatKm(plannedWeekDistance)} target.`
          : "Set a weekly target to track rhythm.",
        progress: plannedWeekDistance ? weekDistance / plannedWeekDistance : 0,
        icon: "activity",
        path: "/progress",
      },
      {
        key: "consistency",
        title: "Consistency trend",
        value: activeDays14 ? `${activeDays14} active days` : "Ready to build",
        text: activeDays14 >= 7 ? "Strong recent rhythm." : "Log the next session to build rhythm.",
        progress: activeDays14 / 14,
        icon: "calendar",
        path: "/progress",
      },
      {
        key: "fitness",
        title: "Pace / fitness trend",
        value: predicted5k || "Unlock after 3 GPS runs",
        text: predicted5k
          ? "Estimated from recent running."
          : "Complete more runs to estimate pace progress.",
        progress: Math.min(1, countRunActivities(activities) / 3),
        icon: "trending-up",
        path: "/progress",
      },
    ],
    relativeEffort: weekMinutes > 0 ? Math.max(1, Math.round(weekMinutes / 3)) : "—",
    bestEfforts,
    hasVerifiedBest,
    goalProgress,
  };
}

export function summarizeWeekActivities(activities, weekStart, weekEnd) {
  const startMs = toMillis(weekStart);
  const endMs = toMillis(weekEnd);
  let activitiesCount = 0;
  let activeMinutes = 0;
  const activeDateKeys = new Set();

  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const ms = toMillis(activity.startDateMs || activity.startDate || activity.when);
    if (!ms || ms < startMs || ms >= endMs) return;
    activitiesCount += 1;
    activeMinutes += readMovingMinutes(activity);
    activeDateKeys.add(dateKey(new Date(ms)));
  });

  return { activities: activitiesCount, activeMinutes, activeDays: activeDateKeys.size };
}

export function buildActiveDateCounts(activities) {
  const counts = new Map();
  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const ms = toMillis(activity.startDateMs || activity.startDate || activity.when);
    if (!ms) return;
    const key = dateKey(new Date(ms));
    const current = counts.get(key) || { count: 0, types: [] };
    const type = activityTypeCategory(activity);
    counts.set(key, {
      count: current.count + 1,
      types: uniqueActivityTypes([...current.types, type]),
    });
  });
  return counts;
}

export function buildCalendarCells({ activeDateCounts, plannedDays, now }) {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const gridStart = startOfCalendarGrid(monthStart);
  const plannedMap = new Map();
  (Array.isArray(plannedDays) ? plannedDays : []).forEach((day) => {
    if (!day?.isoDate) return;
    plannedMap.set(day.isoDate, Array.isArray(day.sessions) ? day.sessions.length : 1);
  });

  const monthDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const gridDays = Math.ceil(((monthStart.getDay() + 6) % 7 + monthDays) / 7) * 7;
  return Array.from({ length: gridDays }, (_, index) => {
    const date = addDateDays(gridStart, index);
    const key = dateKey(date);
    const activeMeta = activeDateCounts.get(key) || { count: 0, types: [] };
    const activeCount = toNum(activeMeta.count, 0);
    const plannedCount = plannedMap.get(key) || 0;
    return {
      key,
      day: date.getDate(),
      inMonth: date.getMonth() === now.getMonth(),
      active: activeCount > 0,
      activityTypes: activeMeta.types || [],
      planned: plannedCount > 0,
      double: activeCount > 1 || plannedCount > 1,
      isToday: key === dateKey(now),
    };
  });
}

export function uniqueActivityTypes(types) {
  const priority = ["run", "strength", "recovery", "cycle", "walk", "other"];
  return Array.from(new Set((Array.isArray(types) ? types : []).filter(Boolean))).sort(
    (a, b) => priority.indexOf(a) - priority.indexOf(b)
  );
}

export function activityTypeCategory(activity = {}) {
  const text = [
    activity.type,
    activity.sport_type,
    activity.activityTypeLabel,
    activity.typeLabel,
    activity.name,
    activity.title,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (/strength|weight|gym|resistance|upper|lower|lift/.test(text)) return "strength";
  if (/recovery|mobility|stretch|yoga|rest/.test(text)) return "recovery";
  if (/padel|paddle tennis|tennis|pickleball|badminton|squash|racquet|racket/.test(text)) return "racket";
  if (/cycle|cycling|bike|ride|trainer/.test(text)) return "cycle";
  if (/walk|hike/.test(text)) return "walk";
  if (/run|running|treadmill/.test(text) || readDistanceKm(activity) > 0) return "run";
  return "other";
}

export function countQualityDays(plannedDays) {
  const days = new Set();
  (Array.isArray(plannedDays) ? plannedDays : []).forEach((day) => {
    const sessions = Array.isArray(day?.sessions) ? day.sessions : [];
    const hasQuality = sessions.some((session) =>
      /speed|tempo|threshold|interval|race|hm pace|quality/i.test(sessionSearchText(session))
    );
    if (hasQuality && day?.isoDate) days.add(day.isoDate);
  });
  return days.size;
}

export function countRemainingLongRuns(plannedDays) {
  return (Array.isArray(plannedDays) ? plannedDays : []).reduce((count, day) => {
    const sessions = Array.isArray(day?.sessions) ? day.sessions : [];
    const remainingLongRuns = sessions.filter((session) => {
      const text = sessionSearchText(session);
      const status = String(session?.status || session?.completionStatus || "").toLowerCase();
      return /long run|longrun|endurance/i.test(text) && !/complete|done|logged/.test(status);
    }).length;
    return count + remainingLongRuns;
  }, 0);
}

export function sumPlannedWeekMinutes(plannedDays) {
  return (Array.isArray(plannedDays) ? plannedDays : []).reduce((sum, day) => {
    const sessions = Array.isArray(day?.sessions) ? day.sessions : [];
    const cards = Array.isArray(day?.cards) ? day.cards.map((card) => card?.sess) : [];
    const source = cards.length ? cards : sessions;
    return (
      sum +
      source.reduce(
        (inner, session) =>
          inner +
          toNum(
            session?.targetDurationMin ??
              session?.durationMin ??
              session?.estimatedDurationMin ??
              session?.duration,
            0
          ),
        0
      )
    );
  }, 0);
}

export function sessionSearchText(session = {}) {
  return [
    session.title,
    session.name,
    session.type,
    session.category,
    session.sessionType,
    session.focus,
    session.description,
  ]
    .filter(Boolean)
    .join(" ");
}

export function buildWeeklyTrendMetrics(activities, now, currentWeek = {}) {
  const weekStart = startOfWeek(now);
  const hasActivePlan = Boolean(currentWeek.hasPlan);
  const strengthForecast = hasActivePlan && Array.isArray(currentWeek.scheduledStrengthForecast)
    ? currentWeek.scheduledStrengthForecast
    : [];
  const currentWeekStartMs = weekStart.getTime();
  const currentStrengthScheduled = strengthForecast.find(
    (item) => toNum(item?.weekStartMs, 0) === currentWeekStartMs
  );
  const futureStrengthForecast = strengthForecast
    .filter((item) => toNum(item?.weekStartMs, 0) > currentWeekStartMs)
    .slice(0, 4);
  const futureWeekCount = futureStrengthForecast.length;
  const visibleWeekCount = 12;
  const pastVisibleWeekCount = visibleWeekCount - futureWeekCount;
  const movingAverageWindow = 12;
  const currentWeekVisibleIndex = pastVisibleWeekCount - 1;
  const historyWeekCount = pastVisibleWeekCount + movingAverageWindow - 1;
  const weekStarts = Array.from({ length: historyWeekCount }, (_, index) =>
    addDateDays(weekStart, (index - (historyWeekCount - 1)) * 7)
  );
  const templates = {
    all: makeTrendTemplate("Weekly Activity", "Completed", "sessions", weekStarts, "all"),
    workouts: makeTrendTemplate("Structured Workouts", "Completed", "sessions", weekStarts, "workouts"),
    cardio: makeTrendTemplate("Cardio", "Active Time", "h", weekStarts, "cardio"),
    strength: makeTrendTemplate("Strength", "Active Time", "h", weekStarts, "strength"),
    recovery: makeTrendTemplate("Recovery", "Active Time", "h", weekStarts, "recovery"),
  };
  const weekIndexByKey = new Map(weekStarts.map((date, index) => [dateKey(date), index]));

  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const ms = toMillis(activity.startDateMs || activity.startDate || activity.when);
    if (!ms) return;
    const index = weekIndexByKey.get(dateKey(startOfWeek(new Date(ms))));
    if (index == null) return;
    const minutes = readMovingMinutes(activity);
    const elevation = readElevationMeters(activity);
    const dayIndex = (new Date(ms).getDay() + 6) % 7;
    const category = trendMetricForActivity(activity);
    const keys = ["all"];
    if (isStructuredWorkoutActivity(activity)) keys.push("workouts");
    if (templates[category]) keys.push(category);

    Array.from(new Set(keys)).forEach((key) => {
      const trend = templates[key];
      const point = trend?.series?.[index];
      if (!point) return;
      const fallbackHours = key === "strength" || key === "recovery" ? 0.5 : 0;
      const activeHours = minutes > 0 ? minutes / 60 : fallbackHours;
      const activityValue = trend.unit === "h" ? activeHours : 1;
      const dayPoint = point.days?.[dayIndex];

      point.value += activityValue;
      point.timeMin += minutes;
      point.elevation += elevation;
      point.sessions += 1;
      if (dayPoint) {
        dayPoint.value += activityValue;
        dayPoint.timeMin += minutes;
        dayPoint.elevation += elevation;
        dayPoint.sessions += 1;
      }
    });
  });

  const currentStrength = templates.strength.series[templates.strength.series.length - 1];
  currentStrength.plannedValue = toNum(currentStrengthScheduled?.value, 0) || null;
  currentStrength.plannedDays = normaliseScheduledDays(currentStrengthScheduled?.days);

  const currentAll = templates.all.series[templates.all.series.length - 1];
  currentAll.timeMin = Math.max(currentAll.timeMin, toNum(currentWeek.weekMinutes, 0));
  currentAll.elevation = Math.max(currentAll.elevation, toNum(currentWeek.weekElevation, 0));

  Object.values(templates).forEach((trend) => {
    const hasRecordedValue = trend.series.some((point) => toNum(point.value, 0) > 0);
    const trendForecast = trend.key === "strength" ? strengthForecast : [];
    const hasPlannedValue = trendForecast.some((point) => toNum(point?.value, 0) > 0);
    if (!hasRecordedValue && !hasPlannedValue) {
      trend.series = fallbackTrendSeries(
        trend.unit,
        trend.series,
        0
      );
      const fallbackLast = trend.series[trend.series.length - 1] || {};
      trend.currentValue = toNum(fallbackLast.value, 0);
      trend.timeMin = 0;
      trend.elevation = 0;
    }
    trend.series = addMovingAverageToSeries(trend.series, movingAverageWindow).slice(
      -pastVisibleWeekCount
    );
    if (trend.key === "strength") {
      const plannedFuture = futureStrengthForecast
        .map((item) => ({
          label: item?.label || "Next",
          value: toNum(item?.value, 0),
          plannedValue: toNum(item?.value, 0),
          weekStartMs: toNum(item?.weekStartMs, 0),
          weekEndMs: toNum(item?.weekEndMs, 0),
          weekIndex: toNum(item?.weekIndex, 0),
          isPlanned: true,
          timeMin: 0,
          elevation: 0,
          sessions: 0,
          days: makeWeekDayRows(),
          plannedDays: normaliseScheduledDays(item?.days),
        }))
        .filter((item) => item.value > 0)
        .slice(0, 4);
      trend.series = [...trend.series, ...plannedFuture];
      trend.currentWeekSeriesIndex = currentWeekVisibleIndex;
    } else {
      trend.currentWeekSeriesIndex = Math.max(0, trend.series.length - 1);
    }
    const last = trend.series[trend.currentWeekSeriesIndex] || trend.series[trend.series.length - 1] || {};
    trend.currentValue = toNum(last.value, 0);
    trend.timeMin = toNum(last.timeMin, 0);
    trend.elevation = toNum(last.elevation, 0);
  });

  return templates;
}

export function makeTrendTemplate(title, primaryLabel, unit, weekStarts, keyOverride = "") {
  const key = keyOverride || title.toLowerCase().split(" ")[0];
  return {
    key,
    title,
    primaryLabel,
    unit,
    currentValue: 0,
    timeMin: 0,
    elevation: 0,
    series: weekStarts.map((weekStart) => {
      const weekEnd = addDateDays(weekStart, 6);
      return {
        label: formatWeekTick(weekStart),
        weekStartMs: weekStart.getTime(),
        weekEndMs: weekEnd.getTime(),
        value: 0,
        timeMin: 0,
        elevation: 0,
        sessions: 0,
        days: makeWeekDayRows(),
      };
    }),
  };
}

export function fallbackTrendSeries(unit, baseSeries, currentValue) {
  const current = Math.max(0, toNum(currentValue, 0));
  const base = current > 0 ? current : 0;
  const multipliers = [0.55, 0.68, 0.62, 0.78, 0.72, 0.88, 0.82, 1];
  return (Array.isArray(baseSeries) ? baseSeries : []).map((point, index) => ({
    ...point,
    value: unit === "sessions" ? 0 : Number((base * multipliers[index]).toFixed(1)),
    timeMin: 0,
    elevation: 0,
    sessions: 0,
    days: makeWeekDayRows(),
  }));
}

export function makeWeekDayRows() {
  return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => ({
    label,
    value: 0,
    timeMin: 0,
    elevation: 0,
    sessions: 0,
  }));
}

export function normaliseScheduledDays(days) {
  const rows = Array.isArray(days) ? days : [];
  return makeWeekDayRows().map((fallback, index) => {
    const incoming = rows[index] || rows.find((day) => day?.label === fallback.label) || {};
    return {
      ...fallback,
      ...incoming,
      label: incoming?.label || fallback.label,
      value: toNum(incoming?.value, 0),
    };
  });
}

export function trendMetricForActivity(activity) {
  const text = activitySearchText(activity);
  if (/strength|weight|gym|resistance|upper|lower|push|pull|legs|lift|squat|deadlift|press/.test(text)) {
    return "strength";
  }
  if (/recovery|mobility|stretch|yoga|pilates|rest|movement flow|breath/.test(text)) {
    return "recovery";
  }
  if (/run|running|treadmill|walk|walking|hike|cycle|cycling|bike|ride|trainer|row|rowing|interval|conditioning|hyrox|circuit|cardio|swim|padel|tennis/.test(text) || readDistanceKm(activity) > 0) {
    return "cardio";
  }
  return "workouts";
}

export function isStructuredWorkoutActivity(activity) {
  const source = String(activity?.source || activity?.detailSource || activity?.provider || "").toLowerCase();
  if (/train|session|app/.test(source)) return true;
  const text = activitySearchText(activity);
  return /workout|session|strength|gym|circuit|conditioning|hyrox|mobility|yoga|pilates|recovery/.test(text);
}

export function activitySearchText(activity = {}) {
  return [
    activity.type,
    activity.sport_type,
    activity.activityTypeLabel,
    activity.typeLabel,
    activity.name,
    activity.title,
    activity.category,
    activity.sessionType,
    activity.primaryActivity,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function primaryActivityLabel(activities) {
  const counts = new Map();
  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    const key = trendMetricForActivity(activity);
    if (!key || key === "workouts") return;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  if (top === "cardio") return "Cardio";
  if (top === "strength") return "Strength";
  if (top === "recovery") return "Recovery";
  return "Building";
}

export function formatWeekTick(date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function startOfWeek(date) {
  const next = new Date(date);
  const mondayOffset = (next.getDay() + 6) % 7;
  next.setDate(next.getDate() - mondayOffset);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function addMovingAverageToSeries(series, windowSize = 12) {
  const rows = Array.isArray(series) ? series : [];
  const window = Math.max(1, Math.round(toNum(windowSize, 12)));
  return rows.map((point, index) => {
    if (index < window - 1) return { ...point, movingAverageValue: null };
    const values = rows
      .slice(index - window + 1, index + 1)
      .map((row) => toNum(row.value, 0));
    const average = values.reduce((sum, value) => sum + value, 0) / window;
    return { ...point, movingAverageValue: average };
  });
}

export function buildBestEfforts(activities, currentWeekDistance) {
  const runs = (Array.isArray(activities) ? activities : [])
    .filter((activity) => /run|running|treadmill/i.test(String(activity.type || activity.sport_type || "")))
    .map((activity) => ({
      distanceKm: readDistanceKm(activity),
      minutes: readMovingMinutes(activity),
    }))
    .filter((activity) => activity.distanceKm > 0 && activity.minutes > 0);

  const best5k = bestProjectedTime(runs, 5);
  const best10k = bestProjectedTime(runs, 10);
  const bestHalf = bestProjectedTime(runs, 21.0975);
  const longestRun = runs.reduce((max, item) => Math.max(max, item.distanceKm), 0);

  return [
    {
      key: "5k",
      label: "5K",
      value: best5k ? formatRaceTime(best5k) : "Unlocking",
      meta: best5k ? "Verified from synced runs" : "Complete GPS runs to unlock",
      locked: !best5k,
    },
    {
      key: "10k",
      label: "10K",
      value: best10k ? formatRaceTime(best10k) : "Unlocking",
      meta: best10k ? "Best recent effort" : "Run data building",
      locked: !best10k,
    },
    {
      key: "half",
      label: "Half Marathon",
      value: bestHalf ? formatRaceTime(bestHalf) : "Unlocking",
      meta: bestHalf ? "Half marathon marker" : "Longer runs will unlock this",
      locked: !bestHalf,
    },
    {
      key: "longest",
      label: "Longest run",
      value: longestRun ? formatKm(longestRun) : "Unlocking",
      meta: longestRun ? "Longest synced run" : "Complete one GPS run",
      locked: !longestRun,
    },
    {
      key: "week",
      label: "Best weekly distance",
      value: currentWeekDistance ? formatKm(currentWeekDistance) : "Unlocking",
      meta: currentWeekDistance ? "Current build marker" : "Build a logged week",
      locked: !currentWeekDistance,
    },
  ];
}

export function bestProjectedTime(runs, targetKm) {
  const candidates = runs
    .filter((run) => run.distanceKm >= targetKm * 0.95)
    .map((run) => (run.minutes / run.distanceKm) * targetKm);
  if (!candidates.length) return 0;
  return Math.min(...candidates);
}

export function countRunActivities(activities) {
  return (Array.isArray(activities) ? activities : []).filter((activity) =>
    /run|running|treadmill/i.test(String(activity.type || activity.sport_type || ""))
  ).length;
}

export function countActiveDaysInMonth(activeDateCounts, now) {
  let count = 0;
  activeDateCounts.forEach((_, key) => {
    const d = new Date(`${key}T00:00:00`);
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) {
      count += 1;
    }
  });
  return count;
}

export function countActiveDaysSince(activeDateCounts, since) {
  let count = 0;
  activeDateCounts.forEach((_, key) => {
    const d = new Date(`${key}T00:00:00`);
    if (d >= since) count += 1;
  });
  return count;
}

export function computeCurrentStreak(activeDateCounts, now) {
  let count = 0;
  for (let offset = 0; offset < 90; offset += 1) {
    const key = dateKey(addDateDays(now, -offset));
    if (!activeDateCounts.has(key)) {
      if (offset === 0) continue;
      break;
    }
    count += 1;
  }
  return count;
}

export function computeLongestStreak(activeDateCounts) {
  const keys = Array.from(activeDateCounts.keys()).sort();
  let longest = 0;
  let current = 0;
  let prev = null;
  keys.forEach((key) => {
    const day = new Date(`${key}T00:00:00`);
    const expected = prev ? addDateDays(prev, 1) : null;
    current = expected && dateKey(expected) === key ? current + 1 : 1;
    longest = Math.max(longest, current);
    prev = day;
  });
  return longest;
}

export function parseDashboardKm(value) {
  const match = String(value || "").match(/([\d.]+)/);
  return match ? toNum(match[1], 0) : 0;
}

export function parseDashboardSessionCount(value) {
  const match = String(value || "").match(/(\d+)\s*\/\s*(\d+)/);
  if (!match) return {};
  return {
    completed: toNum(match[1], 0),
    planned: toNum(match[2], 0),
  };
}

export function startOfCalendarGrid(monthStart) {
  const date = new Date(monthStart);
  const mondayOffset = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - mondayOffset);
  date.setHours(0, 0, 0, 0);
  return date;
}

export function addDateDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function dateKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function logSportKey(type) {
  const text = String(type || "").toLowerCase();
  if (/strength|weight|gym|resistance/.test(text)) return "strength";
  if (/run|treadmill/.test(text)) return "run";
  if (/ride|cycling|cycle|bike|biking/.test(text)) return "ride";
  if (/walk/.test(text) && !/stop.?watch/.test(text)) return "walk";
  if (/hike|hiking/.test(text)) return "hike";
  if (/swim/.test(text)) return "swim";
  if (/padel/.test(text)) return "padel";
  if (/tennis/.test(text)) return "tennis";
  return "other";
}

export function buildActivityFeed(recentActivities, garminWorkoutSyncs) {
  const source = recentActivities?.length ? recentActivities : [];
  const mappedActivities = source.map((activity, index) => {
    const provider = String(activity.provider || "").toLowerCase();
    const type = inferDisplayActivityType(activity);
    const distanceKm = readDistanceKm(activity);
    const minutes = readMovingMinutes(activity);
    const durationSeconds = readMovingSeconds(activity);
    const paceSec = normalizePaceSeconds(
      activity,
      distanceKm,
      distanceKm > 0 && minutes > 0 ? (minutes / distanceKm) * 60 : 0
    );
    const pace = paceSec > 0 ? formatPace(paceSec / 60) : distanceKm > 0 && minutes > 0 ? formatPace(minutes / distanceKm) : "";
    const isRun = /run|running|treadmill/i.test(type);
    const isStrength = /weight|strength|gym/i.test(type);
    const summaryKind = inferGarminActivitySummaryKind(type);
    const isGarmin = provider === "garmin" || (activity.detailSource || "").includes("garmin");
    const inferredTitle = isGarmin
      ? type === "Run"
        ? "Run"
        : type === "Treadmill run"
        ? "Treadmill run"
        : type === "Walk"
        ? "Walk"
        : type === "Ride"
        ? "Ride"
        : type === "Strength"
        ? "Strength"
        : type
      : type;
    const activityName = String(activity?.title || activity?.name || "").trim();
    const isGenericGarminName = activityName.toLowerCase() === "garmin activity";
    const title =
      activityName && !(isGarmin && isGenericGarminName)
      ? activityName
      : isGarmin
      ? inferredTitle
      : activityName ||
      activity.title ||
      (isStrength
        ? "Strength session"
        : type === "Walk"
        ? "Walk"
        : `${type} session`);
    const averageHr = toNum(
      activity.average_heartrate,
      activity.averageHeartRate,
      activity.averageHeartRateInBeatsPerMinute,
      activity.avgHr,
      activity.rawHeartRate,
      activity?.rawGarminActivity?.averageHeartRateInBeatsPerMinute,
      activity?.rawGarminActivity?.averageHeartRate
    );
    const calories = readCalories(activity);
    const averageSpeedMetersPerSecond = toNum(
      activity.averageSpeedMetersPerSecond,
      activity.averageSpeedInMetersPerSecond,
      activity.average_speed,
      activity.maxSpeedMetersPerSecond,
      activity?.rawGarminActivity?.averageSpeedInMetersPerSecond
    );
    const elevationMeters = readElevationMeters(activity);
    const deviceLabel =
      activity.deviceName ||
      activity.device_name ||
      activity.rawGarminActivity?.deviceName ||
      activity.rawGarminActivity?.device_name ||
      activity.rawGarminActivity?.device?.name ||
      (provider === "garmin" ? "Garmin" : "");
    const locationLabel =
      activity.location ||
      activity.locationName ||
      activity.startLocation ||
      activity.startLocationName ||
      activity.rawGarminActivity?.location ||
      activity.rawGarminActivity?.startLocation ||
      activity.rawGarminActivity?.locationName ||
      activity.rawGarminActivity?.startLocationName ||
      "";
    const stats = buildActivityStats({
      averageHr,
      calories,
      isGarmin,
      durationSeconds,
      distanceKm,
      elevationMeters,
      isStrength,
      minutes,
      pace,
      averagePaceSecPerKm: paceSec,
      averageSpeedMetersPerSecond,
      summaryKind,
      type,
    });
    if (isStrength && provider === "app") {
      const sets = Number(activity?.strengthSummary?.sets);
      const volumeKg = Number(activity?.strengthSummary?.volumeKg);
      if (Number.isFinite(volumeKg) && volumeKg > 0) {
        stats.push(["Weight lifted", `${Math.round(volumeKg).toLocaleString("en-GB")} kg`]);
      }
      if (Number.isFinite(sets) && sets > 0) stats.push(["Sets", String(sets)]);
    }
    const activityTime =
      activity.startDateMs ||
      activity.startDate ||
      activity.when;
    const routeCoordinates = pickActivityRouteCoordinates(activity);

    const detailSource = String(activity.detailSource || activity.source || "").trim();

    return {
      sportKey: logSportKey(type),
      id: activity.id || `activity-${index}`,
      detailId: activity.id || activity.activityId || "",
      detailSource:
        detailSource ||
        (activity.provider === "garmin"
          ? activity.source || "garmin_activities"
          : "stravaActivities"),
      icon: provider === "garmin" ? "watch" : isStrength ? "zap" : type === "Walk" ? "map-pin" : "activity",
      typeLabel: isGarmin ? "Garmin" : isStrength ? "Strength" : type,
      activityTypeLabel: inferDisplayActivityType(activity),
      activityTypeIcon: iconForActivityType(type, isStrength),
      note: activity.description || activity.note || "",
      provider,
      customizedAt: activity.customizedAt || null,
      customizedAtMs: toMillis(activity.customizedAtMs || activity.customizedAt),
      photoUrls: normalizePhotoUrls(activity.photoUrls || activity.photos || activity.imageUrl),
      stats: stats.length ? stats : [["Type", isStrength ? "Strength" : type]],
      title,
      deviceLabel,
      locationLabel,
      locationIcon: isStrength ? "dumbbell" : "map-pin",
      routeCoordinates,
      isRun,
      summaryMaxStats: isGarmin ? 4 : 3,
      whenLabel: formatActivityDate(activityTime) || activity.whenLabel || "",
      sortMs: toMillis(
        activityTime ||
          activity.createdAtMs
      ),
    };
  });

  const mappedGarmin = (Array.isArray(garminWorkoutSyncs) ? garminWorkoutSyncs : []).map(
    (sync, index) => {
      const uploadedMs = toMillis(sync.uploadedAtMs || sync.uploadedAt || sync.syncedAt);
      const workoutId = sync.garminWorkoutId || sync.createdWorkoutId || "";
      const responseStatus = sync.responseStatus ? String(sync.responseStatus) : "";
      const stats = [
        ["Provider", "Garmin"],
        workoutId ? ["Workout ID", String(workoutId)] : null,
        responseStatus ? ["Status", responseStatus] : null,
      ].filter(Boolean);

      return {
        id: `garmin-sync-${sync.id || workoutId || index}`,
        detailId: sync.id || workoutId || "",
        detailSource: "garmin_workout_syncs",
        icon: "watch",
        typeLabel: "Garmin",
        note: "Sent to Garmin via Training API",
        stats,
        title: sync.title || "Workout sent to Garmin",
        whenLabel: formatActivityDate(uploadedMs),
        sortMs: uploadedMs,
      };
    }
  );

  return [...mappedActivities, ...mappedGarmin]
    .sort((a, b) => toNum(b.sortMs) - toNum(a.sortMs));
}

export function buildActivityStats({
  averageHr,
  calories,
  durationSeconds,
  distanceKm,
  elevationMeters,
  isGarmin,
  isStrength,
  summaryKind,
  minutes,
  pace,
  averagePaceSecPerKm,
  averageSpeedMetersPerSecond,
  type,
}) {
  const isGarminRun = isGarmin && (summaryKind === "run" || summaryKind === "walk");
  const isGarminCycling = isGarmin && summaryKind === "cycling";

  if (isGarmin && isStrength) {
    return [
      minutes > 0 ? ["Time", formatLongDuration(minutes)] : null,
      averageHr > 0 ? ["Avg HR", `${Math.round(averageHr)} bpm`] : null,
      calories > 0 ? ["Cal", `${Math.round(calories)} Cal`] : null,
    ].filter(Boolean);
  }

  if (isGarminRun) {
    const formattedPace = averagePaceSecPerKm > 0
      ? formatPace(averagePaceSecPerKm / 60)
      : pace;
    const formattedDuration = Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0
      ? formatClockDuration(Number(durationSeconds))
      : minutes > 0
      ? formatClockDuration(Math.round(minutes * 60))
      : null;
    return [
      distanceKm > 0 ? ["Distance", formatActivityDistance(distanceKm)] : null,
      formattedDuration ? ["Time", formattedDuration] : null,
      formattedPace ? ["Pace", formattedPace] : null,
      averageHr > 0 ? ["Avg HR", `${Math.round(averageHr)} bpm`] : null,
    ].filter(Boolean);
  }

  if (isGarminCycling) {
    const speed = averageSpeedMetersPerSecond > 0
      ? `${(averageSpeedMetersPerSecond * 3.6).toFixed(1)} km/h`
      : pace;
    return [
      distanceKm > 0 ? ["Distance", formatActivityDistance(distanceKm)] : null,
      minutes > 0 ? ["Time", formatLongDuration(minutes)] : null,
      speed ? ["Speed", speed] : null,
      averageHr > 0 ? ["Avg HR", `${Math.round(averageHr)} bpm`] : null,
    ].filter(Boolean);
  }

  if (isStrength) {
    return [
      minutes > 0 ? ["Time", formatLongDuration(minutes)] : null,
      averageHr > 0 ? ["Avg HR", `${Math.round(averageHr)} bpm`] : null,
      calories > 0 ? ["Cal", `${Math.round(calories)} Cal`] : null,
    ].filter(Boolean);
  }

  return [
    distanceKm > 0 ? ["Distance", formatActivityDistance(distanceKm)] : null,
    pace ? ["Pace", pace] : null,
    minutes > 0 ? ["Time", formatLongDuration(minutes)] : null,
    averageHr > 0 ? ["Avg HR", `${Math.round(averageHr)} bpm`] : null,
    calories > 0 ? ["Cal", `${Math.round(calories)} Cal`] : null,
    elevationMeters > 0 ? ["Elevation", `${Math.round(elevationMeters)}m`] : null,
    !distanceKm && !minutes ? ["Type", type || "Workout"] : null,
  ].filter(Boolean);
}

export function normalizePhotoUrls(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item : item?.url || item?.uri || ""))
      .filter(Boolean);
  }
  if (typeof value === "string") return [value].filter(Boolean);
  if (typeof value === "object") return [value.url || value.uri].filter(Boolean);
  return [];
}

export function pickActivityRouteCoordinates(activity = {}) {
  const stored = activity.storedData || {};
  const raw = activity.rawGarminActivity || stored.rawGarminActivity || {};
  const candidates = [
    activity.routeCoordinates,
    activity.coordinates,
    activity.trackPoints,
    activity.samples,
    activity.activitySamples,
    activity.samplePoints,
    activity.activityDetail?.samples,
    activity.activityDetails?.samples,
    stored.routeCoordinates,
    stored.coordinates,
    stored.trackPoints,
    stored.samples,
    stored.activitySamples,
    stored.samplePoints,
    stored.activityDetail?.samples,
    stored.activityDetails?.samples,
    raw.routeCoordinates,
    raw.coordinates,
    raw.trackPoints,
    raw.samples,
    raw.activitySamples,
    raw.samplePoints,
    raw.activityDetail?.samples,
    raw.activityDetails?.samples,
  ];

  for (const candidate of candidates) {
    const points = (Array.isArray(candidate) ? candidate : [])
      .map(normaliseRoutePoint)
      .filter(Boolean);
    if (points.length > 1) return points;
  }

  const polyline = String(
    activity.summaryPolyline ||
      activity.polyline ||
      activity.map?.summary_polyline ||
      activity.map?.polyline ||
      stored.summaryPolyline ||
      stored.polyline ||
      stored.map?.summary_polyline ||
      stored.map?.polyline ||
      raw.summaryPolyline ||
      raw.polyline ||
      raw.map?.summary_polyline ||
      raw.map?.polyline ||
      ""
  ).trim();

  return decodePolyline(polyline);
}

export function formatActivityTypeLabel(type) {
  const raw = String(type || "").trim();
  if (!raw) return "Workout";
  const compact = raw
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  if (/strength|weight|gym|resistance/.test(compact)) return "Weight training";
  if (/treadmill/.test(compact)) return "Treadmill run";
  if (/indoor.*bike|trainer|virtual ride/.test(compact)) return "Trainer";
  if (/run|running/.test(compact)) return "Run";
  if (/walk|walking/.test(compact)) return "Walk";
  if (/ride|cycling|bike|biking/.test(compact)) return "Ride";
  if (/padel|paddle tennis/.test(compact)) return "Padel";
  if (/tennis|pickleball|badminton|squash|racquet|racket/.test(compact)) return "Tennis";
  if (/swim/.test(compact)) return "Swim";
  if (/hike/.test(compact)) return "Hike";

  return compact.charAt(0).toUpperCase() + compact.slice(1);
}

export function iconForActivityType(type, isStrength) {
  const compact = String(type || "").toLowerCase();
  if (isStrength || /strength|weight|gym|resistance/.test(compact)) return "dumbbell";
  if (/padel|paddle tennis|tennis|pickleball|badminton|squash|racquet|racket/.test(compact)) return "racket";
  if (/trainer|bike|cycling|ride/.test(compact)) return "bike";
  if (/walk|hike/.test(compact)) return "map-pin";
  if (/swim/.test(compact)) return "waves";
  if (/run|treadmill/.test(compact)) return "sport-shoe";
  return "circle-dot";
}

export function canonicalGarminActivityType(value) {
  const normalized = String(value || "")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/[\s\-_/]+/g, " ")
    .trim();

  if (!normalized || normalized === "garmin" || normalized === "garmin activity") {
    return "Workout";
  }

  if (/\b(treadmill\s*running|treadmill\s*run|treadmill)\b/.test(normalized)) return "Treadmill run";
  if (/\b(outdoor\s*running|street\s*running|run|running)\b/.test(normalized)) return "Run";
  if (/\b(cycling|biking|bike|road\s*biking|road\s*bike|ride|trainer)\b/.test(normalized)) return "Ride";
  if (/\b(walking|walk)\b/.test(normalized)) return "Walk";
  if (/\b(strength\s*training|strength)\b/.test(normalized)) return "Strength";
  if (/\bcardio\b/.test(normalized)) return "Cardio";

  return normalized
    .split(" ")
    .filter(Boolean)
    .map((value) => value.charAt(0).toUpperCase() + value.slice(1))
    .join(" ");
}

export function inferDisplayActivityType(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  const provider = String(activity.provider || "").toLowerCase();

  const candidate = firstStringValue(...[
    activity.type,
    activity.sport_type,
    activity.activityType,
    activity.sport,
    activity.activity_type,
    raw.activityType,
    raw.sport,
    raw.sportType,
    raw.type,
    raw.summary?.activityType,
    raw.summary?.sportType,
    raw.activity?.activityType,
    raw.activity?.type,
    raw.activitySummary?.activityType,
    raw.activitySummary?.sportType,
    raw.activityTypeName,
    raw.sportType?.typeName,
    raw.activityType?.name,
    raw.activityType?.typeName,
    raw.sportType?.name,
    activity.name,
    activity.activityName,
    activity.activity_name,
    raw.activityName,
  ].filter(value => !/^(garmin activity|garmin|workout|activity)$/i.test(firstStringValue(value))));

  if (provider === "garmin") {
    const mapped = canonicalGarminActivityType(candidate);
    if (mapped !== "Workout") return /stop.?watch/i.test(mapped) ? "Timed activity" : mapped;
    const inferredFromMetrics = inferGarminActivityTypeFromMetrics(activity);
    if (inferredFromMetrics) return inferredFromMetrics;
  }

  return /stop.?watch/i.test(candidate) ? "Timed activity" : formatActivityTypeLabel(candidate, readDistanceKm(activity) * 1000);
}

export function inferGarminActivityTypeFromMetrics(activity = {}) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  const distanceKm = readDistanceKm(activity);
  const durationSeconds = readMovingSeconds(activity);
  const cadence = firstFiniteMetric(
    activity.averageRunCadenceInStepsPerMinute,
    activity.averageCadence,
    activity.average_cadence,
    raw.averageRunCadenceInStepsPerMinute,
    raw.averageCadence,
    raw.average_cadence
  );
  const averageSpeedMetersPerSecond = firstFiniteMetric(
    activity.averageSpeedMetersPerSecond,
    activity.averageSpeedInMetersPerSecond,
    activity.average_speed,
    raw.averageSpeedMetersPerSecond,
    raw.averageSpeedInMetersPerSecond,
    raw.average_speed
  );
  const paceSecPerKm =
    distanceKm > 0 && durationSeconds > 0 ? durationSeconds / distanceKm : 0;
  const hasRunCadence = cadence >= 130;
  const hasRunPace = paceSecPerKm >= 150 && paceSecPerKm <= 600;
  const hasRunSpeed = averageSpeedMetersPerSecond >= 2.2;

  if (distanceKm >= 1 && durationSeconds >= 300 && (hasRunCadence || hasRunPace || hasRunSpeed)) {
    return "Run";
  }

  return "";
}

export function firstFiniteMetric(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

export function firstStringValue(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      const text = String(value).trim();
      if (text) return text;
      continue;
    }
    if (typeof value === "object") {
      const objectText = [
        value?.typeKey,
        value?.typeName,
        value?.name,
        value?.displayName,
        value?.activityType,
        value?.sportType,
        value?.sport,
      ]
        .map((item) => (item === undefined || item === null || item === "" ? "" : String(item).trim()))
        .find((item) => item);
      if (objectText) return objectText;
    }
  }
  return "";
}

export function normalizePaceSeconds(activity, distanceKm, defaultSeconds = null) {
  const paceSecPerKm = toNum(
    activity.paceSecPerKm,
    activity.averagePaceSecPerKm,
    activity?.rawGarminActivity?.paceSecPerKm,
    activity?.rawGarminActivity?.averagePaceInSecondsPerKilometer,
    activity?.rawGarminActivity?.averagePaceSecPerKm,
    0
  );

  if (paceSecPerKm > 0) return paceSecPerKm;

  const paceMinutes = toNum(
    activity.averagePaceInMinutesPerKilometer,
    activity?.rawGarminActivity?.averagePaceInMinutesPerKilometer,
    0
  );
  if (paceMinutes > 0) return paceMinutes * 60;

  return toNum(defaultSeconds, null);
}

export function inferGarminActivitySummaryKind(typeLabel) {
  const normalized = String(typeLabel || "").toLowerCase();
  if (/\btreadmill run|run/.test(normalized)) return "run";
  if (/\bcycle|cycling|bike|ride/.test(normalized)) return "cycling";
  if (/\bwalk|walking/.test(normalized)) return "walk";
  if (/\bstep|strength|strength training|cardio/.test(normalized)) return "strength";
  return "other";
}

export function readDistanceKm(activity) {
  return toNum(
    activity.distanceKm ??
      (toNum(activity.distance, 0) > 1000 ? activity.distance / 1000 : activity.distance),
    0
  );
}

export function readElevationMeters(activity) {
  const stored = activity?.storedData || {};
  const raw = activity?.rawGarminActivity || stored.rawGarminActivity || {};
  return toNum(
    activity.elevationGainM ??
      activity.elevationGainInMeters ??
      activity.totalElevationGain ??
      activity.totalElevationGainInMeters ??
      activity.total_elevation_gain ??
      activity.elevationGain ??
      activity.ascent ??
      activity.totalAscent ??
      stored.elevationGainM ??
      stored.elevationGainInMeters ??
      stored.totalElevationGain ??
      stored.totalElevationGainInMeters ??
      stored.total_elevation_gain ??
      stored.elevationGain ??
      stored.ascent ??
      stored.totalAscent ??
      raw.elevationGain ??
      raw.elevationGainInMeters ??
      raw.totalElevationGain ??
      raw.totalElevationGainInMeters ??
      raw.total_elevation_gain ??
      raw.ascent ??
      raw.totalAscent,
    0
  );
}

export function readMovingMinutes(activity) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  const seconds =
    toNum(activity?.durationSeconds, 0) ||
    toNum(activity?.durationInSeconds, 0) ||
    toNum(activity?.durationSec, 0) ||
    toNum(activity?.movingTimeSec, 0) ||
    toNum(activity?.moving_time, 0) ||
    toNum(activity?.movingTime, 0) ||
    toNum(activity?.elapsedTime, 0) ||
    toNum(activity?.elapsedDurationInSeconds, 0) ||
    toNum(activity?.movingDurationInSeconds, 0) ||
    toNum(raw.durationSeconds, 0) ||
    toNum(raw.durationInSeconds, 0) ||
    toNum(raw.durationSec, 0) ||
    toNum(raw.movingTimeSec, 0) ||
    toNum(raw.moving_time, 0) ||
    toNum(raw.movingTime, 0) ||
    toNum(raw.elapsedTime, 0) ||
    toNum(raw.elapsedDurationInSeconds, 0) ||
    toNum(raw.movingDurationInSeconds, 0);
  if (seconds > 0) return Math.round(seconds / 60);

  return Math.round(
    toNum(
      activity?.movingTimeMin ??
        activity?.movingTimeMinutes ??
        activity?.durationMin ??
        activity?.durationMinutes ??
        raw.movingTimeMin ??
        raw.movingTimeMinutes ??
        raw.durationMin ??
        raw.durationMinutes,
      0
    )
  );
}

export function readMovingSeconds(activity) {
  const raw = activity?.rawGarminActivity || activity?.raw || {};
  const seconds =
    toNum(activity?.durationSeconds, 0) ||
    toNum(activity?.durationInSeconds, 0) ||
    toNum(activity?.durationSec, 0) ||
    toNum(activity?.movingTimeSec, 0) ||
    toNum(activity?.moving_time, 0) ||
    toNum(activity?.movingTime, 0) ||
    toNum(activity?.elapsedTime, 0) ||
    toNum(activity?.elapsedDurationInSeconds, 0) ||
    toNum(activity?.movingDurationInSeconds, 0) ||
    toNum(raw.durationSeconds, 0) ||
    toNum(raw.durationInSeconds, 0) ||
    toNum(raw.durationSec, 0) ||
    toNum(raw.movingTimeSec, 0) ||
    toNum(raw.moving_time, 0) ||
    toNum(raw.movingTime, 0) ||
    toNum(raw.elapsedTime, 0) ||
    toNum(raw.elapsedDurationInSeconds, 0) ||
    toNum(raw.movingDurationInSeconds, 0);
  if (seconds > 0) return seconds;

  const minutesFallback =
    toNum(
      activity?.movingTimeMin ??
        activity?.movingTimeMinutes ??
        activity?.durationMin ??
        activity?.durationMinutes ??
        raw.movingTimeMin ??
        raw.movingTimeMinutes ??
        raw.durationMin ??
        raw.durationMinutes,
      0
    );
  return minutesFallback > 0 ? minutesFallback * 60 : 0;
}

export function getLongestRunDistance(activities) {
  return (Array.isArray(activities) ? activities : [])
    .filter((activity) => /run|running|treadmill/i.test(String(activity.type || activity.sport_type || "")))
    .reduce((max, activity) => Math.max(max, readDistanceKm(activity)), 0);
}

export function sumActivityElevation(activities) {
  return (Array.isArray(activities) ? activities : []).reduce(
    (sum, activity) => sum + readElevationMeters(activity),
    0
  );
}

export function predictFiveK(distance, minutes) {
  if (distance > 0 && minutes > 0) {
    const pace = minutes / distance;
    const total = Math.max(15, Math.round(pace * 5));
    return `${total}:00`;
  }
  return "";
}

export function predictHalfRange(activities, hasPlan) {
  const runs = (Array.isArray(activities) ? activities : [])
    .filter((activity) => /run|running|treadmill/i.test(String(activity.type || activity.sport_type || "")))
    .map((activity) => ({
      distanceKm: readDistanceKm(activity),
      minutes: readMovingMinutes(activity),
    }))
    .filter((activity) => activity.distanceKm > 0 && activity.minutes > 0);
  const best5k = bestProjectedTime(runs, 5);
  if (!best5k) return hasPlan ? "Building" : "Unlock after 3 GPS runs";
  const projected = best5k * Math.pow(21.0975 / 5, 1.06);
  return `${formatRaceTime(projected - 2)}–${formatRaceTime(projected + 2)}`;
}

export function estimateVo2(predicted5k, weekDistance) {
  const minutes = parseRaceTimeMinutes(predicted5k);
  if (!minutes) return weekDistance >= 25 ? "Building" : "Unlocking";
  const velocity = 5000 / minutes;
  const vo2 = -4.6 + 0.182258 * velocity + 0.000104 * velocity * velocity;
  const effortFraction =
    0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);
  const vdot = vo2 / Math.max(0.5, effortFraction);
  return `~${Math.round(vdot)}`;
}

export function parseRaceTimeMinutes(value) {
  const parts = String(value || "")
    .split(":")
    .map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return parts[0] * 60 + parts[1] + parts[2] / 60;
  if (parts.length === 2) return parts[0] + parts[1] / 60;
  return 0;
}

export function normaliseRoutePoint(point) {
  if (!point) return null;
  if (Array.isArray(point) && point.length >= 2) {
    const lat = Number(point[0]);
    const lon = Number(point[1]);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  }
  const lat = toNum(
    point.lat ??
      point.latitude ??
      point.latitudeInDegree ??
      point.latitudeInDegrees ??
      point.positionLat ??
      point.startLatitude,
    NaN
  );
  const lon = toNum(
    point.lon ??
      point.lng ??
      point.longitude ??
      point.longitudeInDegree ??
      point.longitudeInDegrees ??
      point.positionLong ??
      point.positionLng ??
      point.startLongitude,
    NaN
  );

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

export function formatKm(value) {
  return `${toNum(value).toFixed(1)} km`;
}

export function formatActivityDistance(value) {
  const n = toNum(value);
  if (n >= 10) return `${n.toFixed(2)} km`;
  return `${n.toFixed(1)} km`;
}

export function formatRaceTime(minutesValue) {
  const totalSeconds = Math.round(toNum(minutesValue) * 60);
  if (!totalSeconds) return "Unlocking";
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatLongDuration(minutes) {
  const mins = Math.round(toNum(minutes));
  if (mins <= 0) return "0 min";
  return formatReadableMinutes(mins);
}

export function formatClockDuration(totalSecondsInput) {
  const totalSeconds = Math.max(0, Math.round(toNum(totalSecondsInput, 0)));
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${mins}:${String(seconds).padStart(2, "0")}`;
}

export function formatPace(minutesPerKm) {
  const totalSeconds = Math.round(toNum(minutesPerKm) * 60);
  if (!totalSeconds) return "";
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}/km`;
}

export function formatActivityDate(value) {
  return formatActivityDateLabel(toMillis(value));
}

export function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value?.seconds != null) return Number(value.seconds) * 1000;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

export function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
