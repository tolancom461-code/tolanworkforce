export const reportClosings = ['rides_closed', 'main_gate_closed', 'restaurants_closed'] as const;
export const reportEvents = [
  'group_called', 'emergency_called', 'group_departure_agreed', ...reportClosings,
] as const;

type RecordRow = { eventType: string; workDate: string; costCenterId: number | null; groupId: number | null };

export function organizeOperationalReport<T extends RecordRow>(records: T[]) {
  const dates = new Map<string, { workDate: string; rides_closed: T[]; main_gate_closed: T[]; restaurants_closed: T[] }>();
  const key = (row: T) => [row.workDate, row.costCenterId, row.groupId].join('/');
  const departures = new Map<string, T>();
  const called = new Set<string>();
  for (const row of records) {
    const type = row.eventType;
    if (row.groupId != null && row.costCenterId != null) {
      if (type === 'group_departure_agreed') departures.set(key(row), row);
      if (type === 'group_called') called.add(key(row));
    }
    if (type === 'rides_closed' || type === 'main_gate_closed' || type === 'restaurants_closed') {
      if (!dates.has(row.workDate)) {
        dates.set(row.workDate, { workDate: row.workDate, rides_closed: [], main_gate_closed: [], restaurants_closed: [] });
      }
      dates.get(row.workDate)![type].push(row);
    }
  }
  const calls = records.filter(row => row.eventType === 'group_called' || row.eventType === 'emergency_called'
    || (row.eventType === 'group_departure_agreed' && !called.has(key(row))))
    .map(row => ({ row, departure: row.eventType === 'group_departure_agreed' ? row
      : row.eventType === 'group_called' ? departures.get(key(row)) : undefined }));
  return { calls, closings: Array.from(dates.values()).sort((a, b) => b.workDate.localeCompare(a.workDate)) };
}
