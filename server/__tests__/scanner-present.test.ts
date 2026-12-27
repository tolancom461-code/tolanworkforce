import { describe, expect, it, vi } from 'vitest';
import { scannerTimelines, newestFirst } from '../live-attendance/scanner-present';
import { liveMovementSql } from '../live-attendance/mysql-store';

vi.mock('../db/connection', () => ({ getDb: vi.fn() }));
vi.mock('../attendance-logic', () => ({ getAdministrativeWorkDate: vi.fn() }));

function punch(time: string, workerId = 187) {
  return { time: '2026-12-18T' + time + 'Z', workerId, type: 'check_in' as const,
    source: 'biometric' as const, approved: true };
}

describe('scanner display only', () => {
  it('moves a worker to the top on checkout, ignoring hidden repeats by other workers', () => {
    const timelines = scannerTimelines([
      punch('10:00:00.000000', 2), punch('10:03:45.000000', 1),
      { ...punch('10:04:00.000000', 2), type: 'check_out' }, { ...punch('10:04:01.000000', 1), approved:false },
    ]);
    expect(newestFirst([{ workerId: 1 }, { workerId: 2 }], timelines).map(w => w.workerId)).toEqual([2, 1]);
  });
  it('keeps the accepted checkout and hides a rejected punch 166 seconds later', () => {
    const result = scannerTimelines([
      { ...punch('11:39:20.000000'), type: 'check_out' },
      { ...punch('11:42:06.000000'), approved: false },
      punch('13:24:11.000000'),
    ]);
    expect(result.size).toBe(1);
    expect(result.get(187)?.map(p => [p.type, p.approved])).toEqual([
      ['check_out', true], ['check_in', true],
    ]);
  });

  it('uses the saved decisions instead of independently applying a display window', () => {
    const result = scannerTimelines([
      punch('10:00:00.000001'), { ...punch('10:00:20.000001'), approved:false },
      { ...punch('10:00:21.000000', 127), type: 'check_out' },
      { ...punch('10:02:59.999999'), approved:false },
      { ...punch('10:03:01.000001'), source: 'qr' },
      punch('10:06:02.000001'),
      punch('10:01:41.000001', 0),
    ]);
    expect(result.size).toBe(2);
    expect(result.get(127)?.map(p => p.type)).toEqual(['check_out']);
    expect(result.get(187)?.map(p => p.source)).toEqual(['biometric', 'qr', 'biometric']);
    expect(result.get(187)?.[1].time).toBe('2026-12-18T10:03:01.000001Z');
  });

  it('requires the approved attendance row and uses its applied phase', () => {
    const sql = liveMovementSql(true, true);
    expect(sql).toContain("s.status='accepted' AS approved");
    expect(sql).toContain('INNER JOIN attendance_events a ON a.id=s.attendance_event_id');
    expect(sql).toContain('a.event_type AS event_type');
    expect(sql).toContain('event_time_utc>=? AND event_time_utc<?)');
    expect(sql).toContain('ORDER BY s.event_time_utc,s.id');
    expect(liveMovementSql(true)).not.toContain('AS approved');
  });

  it.each([true, false])('isolates the ASCII summary CASE from the scanner, directory=%s', directory => {
    const scanner = liveMovementSql(directory, true);
    expect(scanner).not.toContain('AS summary_type');
    expect(scanner).not.toContain("'$.t'");
    const summary = liveMovementSql(directory);
    expect(summary).toContain("CAST(JSON_UNQUOTE(JSON_EXTRACT(s.journal,'$.t')) AS CHAR CHARACTER SET ascii) COLLATE ascii_bin");
    expect(summary).toContain("CAST('ignored' AS CHAR CHARACTER SET ascii) COLLATE ascii_bin");
    expect(summary).toContain('ELSE s.event_type END AS summary_type');
  });
});
