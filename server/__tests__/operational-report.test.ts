import { describe, expect, it } from 'vitest';
import { organizeOperationalReport, reportEvents } from '../../shared/operationalReport';

const call = { eventType: 'group_called', workDate: '2026-12-20', costCenterId: 1, groupId: 2 };
const exit = { ...call, eventType: 'group_departure_agreed', eventAt: '2026-12-21 00:30:00' };

describe('daily operational report', () => {
  it('keeps all three closings separate and excludes legacy park records', () => {
    const [rides, gate, shops, park] = ['rides_closed', 'main_gate_closed', 'restaurants_closed', 'games_closed']
      .map(eventType => ({ ...call, eventType, groupId: null }));
    expect(reportEvents).not.toContain('games_closed');
    expect(organizeOperationalReport([park, rides, gate, shops])).toEqual({
      calls: [], closings: [{ workDate: call.workDate, rides_closed: [rides],
        main_gate_closed: [gate], restaurants_closed: [shops] }],
    });
  });

  it('pairs a post-midnight departure by work date, never with an emergency', () => {
    const emergency = { ...call, eventType: 'emergency_called' };
    expect(organizeOperationalReport([exit, emergency, call]).calls).toEqual([
      { row: emergency, departure: undefined }, { row: call, departure: exit },
    ]);
  });

  it.each([{ workDate: '2026-12-19' }, { costCenterId: 3 }, { groupId: 8 }])(
    'preserves standalone departures with different scope %o', change => {
      const other = { ...exit, ...change };
      expect(organizeOperationalReport([call, other]).calls).toEqual([
        { row: call, departure: undefined }, { row: other, departure: other },
      ]);
    });
});
