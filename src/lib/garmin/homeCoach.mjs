import { summariseHealthDoc } from './healthMetrics.mjs';

const METRICS = [
  ['sleep', 'Sleep', 'Recovery', 'duration'],
  ['sleepScore', 'Sleep score', 'Recovery', '/100'],
  ['deep', 'Deep sleep', 'Recovery', 'duration'],
  ['light', 'Light sleep', 'Recovery', 'duration'],
  ['rem', 'REM sleep', 'Recovery', 'duration'],
  ['awake', 'Awake during sleep', 'Recovery', 'duration'],
  ['hrv', 'HRV', 'Recovery', ' ms'],
  ['restingHr', 'Resting heart rate', 'Recovery', ' bpm'],
  ['bodyBattery', 'Body Battery', 'Recovery', '/100'],
  ['charged', 'Body Battery charged', 'Recovery', ' points'],
  ['drained', 'Body Battery drained', 'Recovery', ' points'],
  ['steps', 'Steps', 'Daily activity', ''],
  ['totalCalories', 'Total calories burned', 'Daily activity', ' kcal'],
  ['activeCalories', 'Active calories', 'Daily activity', ' kcal'],
  ['restingCalories', 'Resting calories', 'Daily activity', ' kcal'],
  ['intensityMinutes', 'Intensity minutes', 'Daily activity', ' min'],
  ['moderate', 'Moderate activity', 'Daily activity', ' min'],
  ['vigorous', 'Vigorous activity', 'Daily activity', ' min'],
  ['stress', 'Average stress', 'Stress', '/100'],
];
const KINDS = new Set(['dailies', 'sleeps', 'hrv', 'stressDetails']);
const BASELINE_KEYS = new Set(['sleep', 'sleepScore', 'deep', 'light', 'rem', 'awake', 'hrv', 'restingHr']);
const OVERVIEW_GROUPS = [
  {key: 'sleep', label: 'Sleep', keys: ['sleep', 'sleepScore', 'deep', 'light', 'rem', 'awake'], preferred: ['sleep', 'sleepScore', 'deep', 'rem', 'light', 'awake']},
  {key: 'recovery', label: 'Recovery', keys: ['hrv', 'restingHr', 'bodyBattery', 'charged', 'drained'], preferred: ['bodyBattery', 'hrv', 'restingHr', 'charged', 'drained']},
  {key: 'activity', label: 'Activity', keys: ['steps', 'totalCalories', 'activeCalories', 'restingCalories', 'intensityMinutes', 'moderate', 'vigorous'], preferred: ['steps', 'intensityMinutes', 'activeCalories', 'totalCalories', 'moderate', 'vigorous', 'restingCalories']},
  {key: 'stress', label: 'Stress', keys: ['stress'], preferred: ['stress']},
];
function validDay(day) {
  const parsed = new Date(`${day}T12:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(day || '') && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}
function receivedAt(record) {
  const stamp = record.updatedAt || record.fetchedAt;
  return stamp?.toMillis?.() || (stamp?.seconds || 0) * 1000 || record.fetchedAtMs || 0;
}
function sampleTime(record) {
  const payload = record.data || record.payload || {};
  const offsets = Object.entries(payload.timeOffsetBodyBatteryValues || {})
    .filter(([key, value]) => Number.isFinite(Number(key)) && Number.isFinite(value) && value >= 0 && value <= 100)
    .map(([key]) => Number(key));
  return offsets.length ? (payload.startTimeInSeconds || 0) + Math.max(...offsets) : 0;
}
function display(value, unit) {
  if (unit === 'duration') {
    const mins = Math.round(value);
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }
  return `${Math.round(value).toLocaleString()}${unit}`;
}

// Select each metric independently so today's partial daily summary cannot hide last night's sleep.
// Collapse repeated deliveries to one reading per day before calculating a personal baseline.
export function buildHealthCoachMetrics(records, today) {
  const useful = records.filter(record => KINDS.has(record.kind)).map(record => ({
    record, date: record.date || record.data?.calendarDate, summary: summariseHealthDoc(record),
  })).filter(item => validDay(item.date) && item.date <= today && item.summary.hasUsefulData);
  return METRICS.flatMap(([key, label, group, unit]) => {
    const candidates = useful.filter(item => item.summary[key] != null).sort((a, b) =>
      b.date.localeCompare(a.date) ||
      (key === 'bodyBattery' ? sampleTime(b.record) - sampleTime(a.record) : 0) ||
      receivedAt(b.record) - receivedAt(a.record));
    if (!candidates.length) return [];
    const latest = candidates[0];
    const previous = new Map();
    for (const item of candidates) {
      if (item.date < latest.date && !previous.has(item.date)) previous.set(item.date, item.summary[key]);
    }
    const values = [...previous.values()];
    const baseline = BASELINE_KEYS.has(key) && values.length >= 7
      ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : null;
    return [{key, label, group, unit, value: latest.summary[key], display: display(latest.summary[key], unit),
      date: latest.date, baseline, baselineDays: values.length}];
  });
}

// Keep the dashboard to one dated value per topic; retain every related reading for the detail page.
export function buildHealthOverview(metrics, today) {
  return OVERVIEW_GROUPS.flatMap(group => {
    const related = group.keys.flatMap(key => metrics.filter(metric => metric.key === key));
    if (!related.length) return [];
    const latestDate = related.reduce((latest, metric) => metric.date > latest ? metric.date : latest, '');
    const primary = group.preferred.map(key => related.find(metric => metric.key === key && metric.date === latestDate)).find(Boolean);
    if (!primary) return [];
    const sleepScore = group.key === 'sleep' && primary.key === 'sleep'
      ? related.find(metric => metric.key === 'sleepScore' && metric.date === latestDate) : null;
    const summary = group.key === 'sleep' && primary.key === 'sleep'
      ? `${primary.display}${sleepScore ? ` · ${sleepScore.display}` : ''}`
      : group.key === 'activity' && primary.key === 'steps' ? `${primary.display} steps`
      : group.key === 'stress' ? `${primary.display} average`
      : `${primary.label || METRICS.find(([key]) => key === primary.key)?.[1] || group.label} · ${primary.display}`;
    return [{key: group.key, label: group.label, summary, date: latestDate,
      dateLabel: latestDate === today ? 'Today' : latestDate, metrics: related}];
  });
}

// Garmin's dashboard topics, using only readings this integration actually receives.
export function buildHealthGlance(metrics) {
  const byKey = new Map(metrics.map(metric => [metric.key, metric]));
  const heart = byKey.get('restingHr');
  const battery = byKey.get('bodyBattery');
  const sleep = byKey.get('sleep');
  const sleepScore = byKey.get('sleepScore');
  const hrv = byKey.get('hrv');
  const tile = (key, label, icon, metric, groupKey, support = null, progress = null) => ({
    key, label, icon, groupKey, value: metric?.display || '—', date: metric?.date || null,
    support: metric ? support : 'No recent reading', hasReading: !!metric,
    progress: Number.isFinite(progress) && progress >= 0 && progress <= 100 ? progress : null,
  });
  return [
    tile('heart', 'Resting heart rate', 'heart', heart, 'recovery'),
    tile('battery', 'Body Battery', 'zap', battery, 'recovery', null, battery?.value),
    tile('sleep', 'Sleep', 'moon', sleep || sleepScore, 'sleep',
      sleep && sleepScore && sleep.date === sleepScore.date ? `Sleep score ${sleepScore.display}`
        : sleep ? 'Duration' : 'Sleep score', !sleep || sleep.date === sleepScore?.date ? sleepScore?.value : null),
    tile('hrv', 'HRV', 'activity', hrv, 'recovery'),
  ];
}

const HEALTH_TOPICS = [
  {key: 'sleep', label: 'Sleep', icon: 'moon', groupKey: 'sleep', keys: ['sleep', 'sleepScore', 'deep', 'light', 'rem', 'awake'],
    description: 'Sleep duration, score and stages are estimates from your Garmin device.'},
  {key: 'battery', label: 'Body Battery', icon: 'zap', groupKey: 'recovery', keys: ['bodyBattery', 'charged', 'drained'],
    description: 'Body Battery is shown out of 100. Charged and drained values are changes in points, not the current level.'},
  {key: 'heart', label: 'Resting heart rate', icon: 'heart', groupKey: 'recovery', keys: ['restingHr'],
    description: 'Resting heart rate is measured in beats per minute. Personal averages use earlier dated readings.'},
  {key: 'hrv', label: 'HRV', icon: 'activity', groupKey: 'recovery', keys: ['hrv'],
    description: 'Heart rate variability is measured in milliseconds. Personal averages use earlier dated readings.'},
  {key: 'stress', label: 'Stress', icon: 'wind', groupKey: 'recovery', keys: ['stress'],
    description: 'Average stress is shown out of 100. This is a partial-day Garmin reading.'},
  {key: 'steps', label: 'Steps', icon: 'activity', groupKey: 'activity', keys: ['steps'],
    description: 'Steps reflect the latest received daily reading and may change as your device syncs.'},
  {key: 'totalCalories', label: 'Calories burned', icon: 'zap', groupKey: 'activity', keys: ['totalCalories', 'activeCalories', 'restingCalories'],
    description: 'Garmin calorie values are wearable estimates. Total calories combine active and resting calories for the received day.'},
  {key: 'intensityMinutes', label: 'Intensity minutes', icon: 'clock', groupKey: 'activity', keys: ['intensityMinutes', 'moderate', 'vigorous'],
    description: 'Intensity minutes count vigorous activity twice. Moderate and vigorous values show the activity minutes received so far.'},
];

export function buildHealthMetricDetail(metrics, key) {
  const topic = HEALTH_TOPICS.find(item => item.key === key || item.keys.includes(key));
  if (!topic) return null;
  const related = topic.keys.flatMap(metricKey => metrics.filter(metric => metric.key === metricKey));
  return {...topic, metrics: related, primary: related[0] || null};
}

// Keep related breakdowns inside each topic, in Sleep / Recovery / Activity order.
export function buildHealthTiles(metrics) {
  const glance = buildHealthGlance(metrics);
  return HEALTH_TOPICS.flatMap(topic => {
    const detail = buildHealthMetricDetail(metrics, topic.key);
    const primary = detail.primary;
    if (!primary) return [];
    const homeTile = glance.find(tile => tile.key === topic.key && tile.hasReading);
    if (homeTile) return [{...homeTile, groupKey: topic.groupKey}];
    return [{key: topic.key, label: topic.label, icon: topic.icon, groupKey: topic.groupKey,
      value: primary.display, date: primary.date, hasReading: true,
      support: primary.key !== topic.keys[0] ? METRICS.find(([key]) => key === primary.key)?.[1] : null,
      progress: primary.key === 'stress' && primary.value >= 0 && primary.value <= 100 ? primary.value : null}];
  });
}

export function buildHealthMetricHistory(records, today) {
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 27);
  const firstDay = start.toISOString().slice(0, 10);
  const dates = new Map();
  for (const record of records) {
    const date = record.date || record.data?.calendarDate;
    if (!validDay(date) || date < firstDay || date > today || !KINDS.has(record.kind)) continue;
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(record);
  }
  const history = {};
  for (const date of [...dates.keys()].sort().reverse()) {
    for (const metric of buildHealthCoachMetrics(dates.get(date), today)) {
      if (!history[metric.key]) history[metric.key] = [];
      history[metric.key].push(metric);
    }
  }
  return history;
}

export {display as formatHealthValue};

export function healthCoachPrompt(metrics, today) {
  return `Write a Garmin health interpretation for a dashboard. Today is ${today}. Use only these measured readings and calculated personal baselines: ${JSON.stringify(metrics)}
In your normal response envelope, make the reply field a JSON-encoded string with exactly this shape: {"takeaway":"one brief practical takeaway","insights":{"metricKey":"one short sentence per supplied metric"}}. Include every supplied metric key once. No markdown fences. Set updatedPlan and nutritionDraft to null and coachActions to [].
Do not invent measurements, symptoms, trends, medical diagnoses or training plans. Do not call a single reading good/bad or normal/abnormal. If baseline is null, say a personal comparison is not available where relevant. Baselines need at least seven earlier distinct days; these are recent averages, not clinical reference ranges. Older dates are historical, not current readiness. Calories, steps, stress and activity are partial-day readings and have no daily-total baseline comparison. Calories are wearable estimates, not a prescription for food intake. Intensity minutes count vigorous minutes twice. Body Battery charged/drained are changes, not the current level. Sleep stages and scores are wearable estimates. Give gentle, conditional coaching, with no automatic plan changes. Keep each insight under 180 characters and takeaway under 300 characters.`;
}

export function parseHealthCoachAnalysis(response, metrics) {
  if (response?.responseStatus === 'limited' || /fallback|deterministic|action_card/.test(response?.responseSource || '')) {
    throw new Error('AI analysis unavailable');
  }
  const result = JSON.parse(String(response?.reply || '').replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  if (!text(result?.takeaway, 600)) throw new Error('Invalid Coach takeaway');
  const insights = {};
  for (const metric of metrics) {
    if (!text(result?.insights?.[metric.key], 400)) throw new Error('Incomplete Coach analysis');
    insights[metric.key] = result.insights[metric.key].trim();
  }
  return {takeaway: result.takeaway.trim(), insights};
}
