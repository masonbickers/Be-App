// Keep destinations distinct: standalone activities are not plan trainSessions.
export function localWorkoutRows(items = [], serverRows = [], destination = 'trainSessions') {
  const confirmed = new Set(serverRows.flatMap(row => [row.clientDraftId, row.id]).filter(Boolean));
  return items.filter(item => (item.destination === 'manual-activity' ? 'activities' : 'trainSessions') === destination)
    .filter(item => !confirmed.has(item.draftId) && !(item.cloudId && confirmed.has(item.cloudId)))
    .map(item => ({ ...item.activity, id:item.cloudId || `local:${item.draftId}`, clientDraftId:item.draftId,
      historySource:destination, detailSource:destination, status:'completed',
      sessionKey:item.sessionKey || null, linkedSessionId:item.separate || ['conflict','blocked'].includes(item.status) ? null : item.sessionKey || null,
      completedAt:new Date(item.completedAtMs), createdAt:new Date(item.completedAtMs), syncStatus:item.status }));
}
