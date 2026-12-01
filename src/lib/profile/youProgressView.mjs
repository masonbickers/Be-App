import { ModelDate } from './modelDate.js';
import { deriveProgress, deriveRecentActivities } from './youProfileModel.js';
import { buildMetrics, buildFilterInsights, buildActivityFeed } from './youDashboardModel.js';
import { buildYouSummary } from './youPageModel.js';
import { progressActivities, buildRacePredictions, buildBestEfforts, buildDataSources, buildTrainingWeek, buildMonthlySummary, startOfWeek, moveDays } from './youProgressModel.js';

export function buildYouProgressView(history, { now = Date.now(), homeData = {}, weekOffset = 0, monthOffset = -1, revision } = {}) {
  const date = new ModelDate(now);
  const recent = deriveRecentActivities(progressActivities(history, date));
  const profile = deriveProgress(history, date);
  const rows = progressActivities(history, date);
  const thisWeek = buildTrainingWeek(rows, startOfWeek(date));
  return { revision: revision, profile,
        metrics: buildMetrics(profile, recent, homeData),
        summary: buildYouSummary(buildActivityFeed(recent, []), date),
        filterInsights: Object.fromEntries(['all','run','ride','swim','strength','walk','hike','padel','tennis','other'].map(filter => [filter, buildFilterInsights(recent, filter)])),
        sections: { annualBestEfforts: buildBestEfforts(rows.filter(row => new ModelDate(row.ms).getFullYear() === date.getFullYear())), predictions: buildRacePredictions(rows, date), bestEfforts: buildBestEfforts(rows), sources: buildDataSources(rows, date),
          recentRuns: rows.filter(row => row.run).slice(0, 8), thisWeek,
          lastWeek: buildTrainingWeek(rows, moveDays(thisWeek.start, -7)),
          logWeek: buildTrainingWeek(rows, moveDays(thisWeek.start, weekOffset * 7)),
          month: buildMonthlySummary(rows, new ModelDate(date.getFullYear(), date.getMonth() + monthOffset, 1)),
          previewMonth: buildMonthlySummary(rows, new ModelDate(date.getFullYear(), date.getMonth() - 1, 1)) },
      };
}
