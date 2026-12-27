import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { getAdministrativeDayRange } from '../attendance-logic';
import { attendanceTimeToDatabase } from '../../shared/attendance-time';
import type { SourceEventRecord } from '../attendance-source-inbox/types';

type Phase = 'check_in' | 'check_out';
type Point = { id: string; time: string; fixed?: Phase; attendanceId?: number };
type Decision = Point & { phase: Phase | null };
const micros = (iso: string) => Date.parse(iso) * 1000 + Number(iso.slice(-4, -1));
const cooldown = 180_000_000;

// Immutable records (including manual edits and pre-deployment punches) are anchors.
// Replaying a day must consider previously suppressed punches too: an earlier
// arrival can shift the cooldown window and make one of them eligible again.
export function planDay(points: Point[]): Decision[] {
  const sorted = [...points].sort((a,b) => a.time.localeCompare(b.time)
    || Number(Boolean(b.fixed)) - Number(Boolean(a.fixed))
    || Number(Boolean(b.attendanceId)) - Number(Boolean(a.attendanceId)) || a.id.localeCompare(b.id));
  let previous = -Infinity;
  let next: Phase = 'check_in';
  return sorted.map(point => {
    const time = micros(point.time);
    const phase = point.fixed ?? (time - previous <= cooldown ? null : next);
    if (phase) {
      previous = time;
      next = phase === 'check_in' ? 'check_out' : 'check_in';
    }
    return { ...point, phase };
  });
}

const sqlTime = (date: Date) => date.toISOString().slice(0,19).replace('T',' ');
export function policy(event: SourceEventRecord): string | undefined {
  if (event.source !== 'biometric') return;
  const start = JSON.parse(event.decisionNote ?? '{}')?.b;
  if (typeof start === 'string' && start <= event.eventTimeUtc) return start;
}

type Context = {
  connection: PoolConnection;
  workerId: number;
  workDate: string;
  incoming: SourceEventRecord;
  linkId: string;
  stream: string;
  activation: string;
  create: (event: SourceEventRecord, phase: Phase) => Promise<number>;
  verify: (event: SourceEventRecord) => void;
  decode: (row: RowDataPacket) => SourceEventRecord;
  projection: string;
};

// Called inside the worker and payroll gate transaction. Never alter raw event content.
export async function applyDay(ctx: Context) {
  const { connection, workerId, workDate, incoming, stream, activation } = ctx;
  const {start,endExclusive} = getAdministrativeDayRange(workDate);
  const [recorded] = await connection.execute<RowDataPacket[]>(`
    SELECT id,event_type,method,device_info,note,verified_by,
      DATE_FORMAT(DATE_SUB(event_time, INTERVAL 3 HOUR),'%Y-%m-%dT%H:%i:%s.%fZ') AS instant
    FROM attendance_events WHERE worker_id=? AND work_date=? ORDER BY event_time,id FOR UPDATE`,
    [workerId,workDate]);
  const byId = new Map<number, SourceEventRecord>();
  const candidates = new Map<string,SourceEventRecord>([[incoming.id,incoming]]);
  const links = new Map([[incoming.id,ctx.linkId]]);
  // A current admission only needs its predecessor. On a late admission replay
  // the affected automatic suffix, not the worker's older or other-day history.
  const late = recorded.some(r => r.instant >= incoming.eventTimeUtc);
  if (late) {
    const [prior] = await connection.execute<RowDataPacket[]>(`
      SELECT ${ctx.projection} FROM attendance_source_events s
      WHERE s.source='biometric' AND s.received_at>=DATE_SUB(?, INTERVAL 60 SECOND)
        AND s.event_time_utc>=? AND s.event_time_utc<?
        AND (s.status='accepted' OR (s.status='rejected' AND s.decision_code='BIO_COOLDOWN'))
        AND CASE WHEN JSON_VALID(s.decision_note) THEN JSON_UNQUOTE(JSON_EXTRACT(s.decision_note,'$.w')) END=?
      FOR UPDATE`,[sqlTime(start),sqlTime(start),sqlTime(endExclusive),String(workerId)]);
    for (const row of prior) {
      const event = ctx.decode(row);
      if (!policy(event)) continue;
      const note = JSON.parse(event.decisionNote!);
      if (note.s !== stream || note.a !== activation || note.w !== workerId || !note.l) continue;
      ctx.verify(event);
      links.set(event.id,note.l);
      if (event.attendanceEventId) byId.set(event.attendanceEventId,event);
      else if (event.status === 'rejected' && event.eventTimeUtc > incoming.eventTimeUtc)
        candidates.set(event.id,event);
    }
  }
  const points: Point[] = [];
  for (const row of recorded) {
    const event = byId.get(Number(row.id));
    const auto = event && row.method === 'biometric' && row.note == null && row.verified_by == null
      && row.device_info === JSON.stringify({source:'biometric',receiptId:event.id})
      && row.instant.slice(0,19) === event.eventTimeUtc.slice(0,19)
      && JSON.parse(event.decisionNote!).t === row.event_type;
    if (auto && event.eventTimeUtc >= incoming.eventTimeUtc) {
      candidates.set(event.id,event);
    } else {
      if (row.instant > incoming.eventTimeUtc && !auto) return 'review';
      points.push({ id: String(row.id), fixed: row.event_type, time: auto ? event.eventTimeUtc : row.instant });
    }
  }
  for (const event of Array.from(candidates.values())) points.push({id:event.id,time:event.eventTimeUtc,
    attendanceId:event.attendanceEventId ?? undefined});
  const plan = planDay(points).filter(p => !p.fixed);
  if (!plan.find(p => p.id === incoming.id)?.phase) return 'cooldown';
  const displaced = plan.filter(p => !p.phase && p.attendanceId).map(p => p.attendanceId!);
  if (displaced.length > plan.filter(p => p.phase && !p.attendanceId).length) return 'review';
  let finance = false;
  for (const point of plan) {
    const event = candidates.get(point.id)!;
    const phase = point.phase;
    const note = JSON.parse(event.decisionNote!);
    if (event.id !== incoming.id && (phase ? note.t === phase : event.status === 'rejected')) continue;
    let id: number | null = null;
    if (phase) {
      // Reuse only displaced automatic slots. No manual or historical row is deleted.
      id = point.attendanceId ?? displaced.shift() ?? null;
      if (id) {
        const [changed] = await connection.execute<any>(`UPDATE attendance_events
          SET event_type=?,event_time=?,device_info=? WHERE id=? AND worker_id=? AND work_date=? AND method='biometric'`,
          [phase,attendanceTimeToDatabase(point.time).slice(0,19),
            JSON.stringify({source:'biometric',receiptId:event.id}),id,workerId,workDate]);
        if (changed.affectedRows !== 1) throw new Error('SOURCE_SEQUENCE_CONFLICT');
      } else id = await ctx.create(event,phase);
    }
    finance ||= phase === 'check_out' || note.t === 'check_out';
    const evidence = JSON.stringify({v:1,s:stream,a:activation,w:workerId,l:links.get(event.id),p:id,b:note.b,t:phase});
    const [changed] = await connection.execute<any>(`UPDATE attendance_source_events
      SET status=?,attendance_event_id=?,decision_code=?,decision_note=?,processed_at=UTC_TIMESTAMP(6)
      WHERE id=? AND content_sha256=? AND status=?`,
      [phase?'accepted':'rejected',id,phase?'SOURCE_ACCEPTED':'BIO_COOLDOWN',evidence,event.id,event.contentSha256,event.status]);
    if (changed.affectedRows !== 1) throw new Error('SOURCE_SEQUENCE_CONFLICT');
  }
  if (late) {
    await connection.execute(`UPDATE workers SET last_attendance_at=(SELECT MAX(event_time)
      FROM attendance_events WHERE worker_id=?) WHERE id=?`,[workerId,workerId]);
  }
  return finance ? 'finance' : 'saved';
}
