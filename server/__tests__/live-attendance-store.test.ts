import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { createMysqlLiveAttendanceStore, readPresentWorkerIds } from '../live-attendance/mysql-store';

vi.mock('../db', () => ({ getDb: vi.fn() }));
vi.mock('../attendance-source-inbox/mysql-store', () => ({
  createMysqlAttendanceSourceInboxStore: () => ({ assertReady: vi.fn(async () => {}) }),
}));

describe('live attendance workday source query', () => {
  it('requires a new check-in for morning workers from 10 Riyadh through the workday end', async () => {
    vi.stubEnv('ATTENDANCE_SOURCE_DB_CONFIRMED_NAME', 'test_attendance');
    vi.stubEnv('BIOMETRIC_SOURCE_STREAM_ID', undefined);
    const event = (resolved_worker_id: number, time: string, event_type = 'check_in', source = 'biometric') =>
      ({ resolved_worker_id, event_iso: '2026-12-03T' + time + 'Z', event_type, source });
    const connection = {
      query: async () => [[{ db: 'test_attendance', directory: 1 }]],
      execute: async () => [[
        event(1, '05:00:00'), event(2, '05:00:00'), event(3, '05:00:00'),
        event(4, '06:59:59.999999'), event(5, '07:00:00'), event(6, '08:00:00', 'check_out'),
        event(1, '09:00:00', 'check_out'), event(2, '09:00:00', 'check_out'),
        event(1, '10:00:00', 'break_in'), event(2, '12:00:00', 'check_in', 'qr'),
        { ...event(1,'13:00:00'), summary_type:'check_out' },
        { ...event(1,'14:00:00'), summary_type:'ignored' },
        event(2, '18:00:00', 'check_out'), { ...event(3, '21:30:00','break_out'), summary_type:'check_in' },
      ]],
      release: vi.fn(),
    };
    try {
      const pool = { getConnection: async () => connection } as unknown as Pool;
      const period = (from: string, to: string) => readPresentWorkerIds(pool, '2026-12-03', { from, to });
      expect(await period('10:00', '04:40')).toEqual([5, 2, 3]);
      expect(await period('04:40', '10:00')).toEqual([1, 2, 3, 4]);
      expect(await period('14:00', '23:00')).toEqual([2]);
      expect(await period('15:00', '00:30')).toEqual([2]);
      expect(await period('00:30', '04:40')).toEqual([3]);
      expect(await readPresentWorkerIds(pool, '2026-12-03')).toEqual([1, 2, 3, 4, 5, 6]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns each resolved worker once for the operational summary without reading wages', async () => {
    vi.stubEnv('ATTENDANCE_SOURCE_DB_CONFIRMED_NAME', 'test_attendance');
    vi.stubEnv('BIOMETRIC_SOURCE_STREAM_ID', undefined);
    const connection = {
      query: vi.fn(async () => [[{ db: 'test_attendance', directory: 1 }]]),
      execute: vi.fn(async () => [[12, 12, null, 13, 12].map(resolved_worker_id => ({ resolved_worker_id }))]),
      release: vi.fn(),
    };
    try {
      const pool = { getConnection: async () => connection } as unknown as Pool;
      expect(await readPresentWorkerIds(pool, '2026-12-03')).toEqual([12, 13]);
      expect(connection.execute).toHaveBeenCalledOnce();
      expect(connection.execute).toHaveBeenCalledWith(expect.stringContaining('attendance_biometric_worker_links'),
        [null, '2026-12-03 01:40:00.000000', '2026-12-04 01:40:00.000000']);
      expect(connection.release).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['2026-12-03', '2026-12-03 01:40:00.000000', '2026-12-04 01:40:00.000000'],
    ['2026-09-15', '2026-09-15 02:00:00.000000', '2026-09-16 02:00:00.000000'],
    ['2026-09-16', '2026-09-16 02:00:00.000000', '2026-09-17 01:40:00.000000'],
  ])('queries source UTC timestamps for work date %s', async (date, lower, upper) => {
    const connection = {
      query: vi.fn(async (sql: string) => sql === 'SELECT DATABASE() AS database_name'
        ? [[{ database_name: 'test_attendance' }]] : [[]]),
      execute: vi.fn(async () => [[]]),
      beginTransaction: vi.fn(async () => {}),
      commit: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      release: vi.fn(),
    };
    const pool = { getConnection: vi.fn(async () => connection) } as unknown as Pool;
    const store = createMysqlLiveAttendanceStore(pool, 'test_attendance', null);
    await store.read(date);
    expect(connection.execute).toHaveBeenLastCalledWith(
      expect.stringContaining('FROM attendance_source_events WHERE event_time_utc>=? AND event_time_utc<?'),
      [null, lower, upper],
    );
    expect(connection.commit).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
  });
});
