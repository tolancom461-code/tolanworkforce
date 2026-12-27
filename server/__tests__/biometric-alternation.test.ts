import { describe, expect, it, vi } from 'vitest';
import { createSourceAttendancePromotion } from '../attendance-source-promotion/coordinator';
import { getAdministrativeWorkDate } from '../attendance-logic';
import { MOVEMENT_TYPES } from '../attendance-source-inbox/types';

vi.mock('../db', () => ({ getDb: vi.fn() }));
vi.mock('../attendance-source-inbox/mysql-store', () => ({
  createMysqlAttendanceSourceInboxStore: () => ({ assertReady: async () => {} }),
}));
vi.mock('../biometric-directory/mysql-store', () => ({
  createMysqlBiometricDirectoryStore: () => ({ assertReady: async () => {} }),
}));
vi.mock('../attendance-source-promotion/activation', () => ({
  createSourcePromotionActivation: () => ({ read: async () => ({
    streamId:'123e4567-e89b-42d3-a456-426614174098',startedAtUtc:'2026-01-01T00:00:00.000000Z',
  }) }),
}));

const stamp = (hm:string) => '2030-12-27T'+hm+'.000000Z';
function fixture() {
  const receipts: any[] = [], events: any[] = [];
  const finance = vi.fn(async () => {});
  const locked = vi.fn(async () => false);
  const connection = {
    beginTransaction:vi.fn(), commit:vi.fn(), rollback:vi.fn(), release:vi.fn(),
    query:async () => [[{latest_allowed_utc:'2031-01-01T00:00:00.000000Z'}]],
    execute:async (sql:string, v:any[]) => {
      if (sql.includes('AS boundary')) return [[]];
      if (sql.includes('s.source_event_id=?')) return [receipts.filter(r=>r.source_event_id===v[v.length-1])];
      if (sql.startsWith('INSERT INTO')) {
        const [id,source,source_event_id,content_sha256,worker_id,source_person_code,source_device_id,
          source_device_user_id,source_identity_id,source_user_name,event_type,raw_state,time,status,decision_note]=v;
        receipts.push({id,source,source_event_id,content_sha256,worker_id,source_person_code,source_device_id,
          source_device_user_id,source_identity_id,source_user_name,event_type,raw_state,status,decision_note,
          event_iso:time.replace(' ','T')+'Z',received_iso:stamp('23:00:00'),resolved_link_id:'link'});
        return [{affectedRows:1}];
      }
      if (sql.includes('WHERE s.id=?')) return [receipts.filter(r=>r.id===v[0])];
      if (sql.includes('AS resolved_worker_id')) return [[{resolved_worker_id:7}]];
      if (sql.includes('FROM workers WHERE')) return [[{id:7,status:'active'}]];
      if (sql.includes('AS resolved_link_id')) return [receipts.filter(r=>r.status==='unmapped')];
      if (sql.includes('FROM attendance_events WHERE worker_id=? AND work_date=?')) return [events.filter(e=>e.day===v[1])];
      if (sql.includes('FROM attendance_source_events s')) return [receipts.filter(r=>['accepted','rejected'].includes(r.status))];
      if (sql.startsWith('UPDATE attendance_events')) {
        const e=events.find(e=>e.id===v[3]);
        Object.assign(e,{event_type:v[0],instant:new Date(v[1].replace(' ','T')+'+03:00').toISOString().replace('Z','000Z'),device_info:v[2]});
      } else if (sql.includes('SET status=?')) {
        const [status,attendance_event_id,decision_code,decision_note,id]=v;
        Object.assign(receipts.find(r=>r.id===id),{status,attendance_event_id,decision_code,decision_note});
      } else if (!sql.startsWith('UPDATE workers')) throw Error(sql);
      return [{affectedRows:1}];
    },
  };
  const app=createSourceAttendancePromotion({
    config:{database:'test_fake',streamId:'123e4567-e89b-42d3-a456-426614174098',intervalMs:2000,batchSize:20},
    pool:{execute:connection.execute,getConnection:async()=>connection} as any,processFinance:finance,isPeriodLocked:locked,
    async applyAttendance(e,workerId,execution) {
      const timestamp=execution.eventTime!,workDate=getAdministrativeWorkDate(timestamp),eventId=events.length+1;
      expect(execution.plannedBiometric).toBe(true);
      events.push({id:eventId,event_type:e.eventType,instant:e.eventTimeUtc,method:'biometric',day:workDate,
        device_info:JSON.stringify({source:'biometric',receiptId:e.id})});
      return {success:true,workerId,eventId,workDate,timestamp,eventType:e.eventType as 'check_in'|'check_out'};
    },
  });
  const add=async(time:string,index=1,iso=stamp(time))=>{
    await app.captureBiometric({source:'biometric',sourceEventId:time,sourceIdentityId:'1',sourceDeviceId:'1',
      sourceDeviceUserId:'7',eventType:MOVEMENT_TYPES[index],rawState:String(index),eventTimeUtc:iso});
    await app.runOnce();
  };
  const phases=()=>events.slice().sort((a,b)=>a.instant.localeCompare(b.instant)).map(e=>e.event_type);
  return {receipts,events,add,phases,finance,locked};
}

describe('biometric attendance alternation',()=>{
  it('preserves all six originals, alternates without a session limit and ignores replays',async()=>{
    const f=fixture();
    for(let i=0;i<6;i++) await f.add('1'+i+':00:00',i);
    await f.add('15:00:00',5);
    expect(f.phases()).toEqual(['check_in','check_out','check_in','check_out','check_in','check_out']);
    expect(f.receipts.map(r=>r.event_type)).toEqual(MOVEMENT_TYPES);
    expect(f.finance).toHaveBeenCalledTimes(3);
  });
  it('ignores repeats through exactly three minutes without extending the cooldown',async()=>{
    const f=fixture();
    for(const t of ['10:00:00','10:02:30','10:03:00','10:03:01']) await f.add(t);
    expect(f.phases()).toEqual(['check_in','check_out']);
    expect(f.receipts.map(r=>r.status)).toEqual(['accepted','rejected','rejected','accepted']);
  });
  it('uses the Riyadh 04:40 boundary even one second after an incomplete day',async()=>{
    const f=fixture();
    await f.add('01:39:59'); await f.add('01:40:00');
    expect(f.phases()).toEqual(['check_in','check_in']);
  });
  it('pairs after midnight even after more than fifteen hours in the same workday',async()=>{
    const f=fixture();
    await f.add('02:00:00',4);
    await f.add('22:30:00',4);
    expect(f.phases()).toEqual(['check_in','check_out']);
    expect(f.finance).toHaveBeenCalledWith(7,'2030-12-27');
  });
  it('starts with the last phase from before deployment and leaves it untouched',async()=>{
    const f=fixture();
    const before={id:10,method:'biometric',instant:stamp('12:00:00'),day:'2030-12-27',event_type:'check_in'};
    f.events.push({...before});
    await f.add('18:00:00',0);
    await f.add('15:00:00',3);
    expect(f.phases()).toEqual(['check_in','check_out','check_in']);
    expect(f.events[0]).toEqual(before);
  });
  it('gives the same result for reversed delivery including suppressed repeats',async()=>{
    const times=['08:00:00','08:01:00','08:03:00','08:04:00','08:06:00','08:08:00','08:12:00'];
    const f=fixture();
    for(const t of times.reverse()) await f.add(t);
    expect(f.phases()).toEqual(['check_in','check_out','check_in','check_out']);
    expect(f.events.map(x=>x.instant).sort()).toEqual(['08:00:00','08:04:00','08:08:00','08:12:00'].map(stamp));
  });
  it('continues from the existing daily record without changing it',async()=>{
    const f=fixture();
    f.events.push({id:20,method:'manual',instant:stamp('10:00:00'),day:'2030-12-27',event_type:'check_in'});
    await f.add('12:00:00',0);
    expect(f.phases()).toEqual(['check_in','check_out']);
    await f.add('09:00:00',2);
    expect(f.receipts[1].status).toBe('manual_review');
    expect(f.events[0].method).toBe('manual');
  });
  it('repairs a late arrival and recalculates affected checkout',async()=>{
    const f=fixture();
    await f.add('12:00:00'); await f.add('19:00:00'); await f.add('15:00:00');
    expect(f.phases()).toEqual(['check_in','check_out','check_in']);
    expect(f.finance).toHaveBeenCalledTimes(2);
  });
  it('reconsiders a suppressed punch when an earlier arrival shifts the window',async()=>{
    const f=fixture();
    await f.add('12:02:00'); await f.add('12:04:00'); await f.add('12:00:00');
    expect(f.phases()).toEqual(['check_in','check_out']);
    expect(f.receipts.map(r=>r.status)).toEqual(['rejected','accepted','accepted']);
    expect(f.events.map(e=>e.instant)).toEqual([stamp('12:00:00'),stamp('12:04:00')]);
  });
  it('does not alter a payroll-locked day',async()=>{
    const f=fixture(); await f.add('12:00:00'); f.locked.mockResolvedValue(true);
    await f.add('10:00:00');
    expect(f.receipts[1].decision_code).toBe('SOURCE_PERIOD_LOCKED');
    expect(f.phases()).toEqual(['check_in']);
    expect(f.finance).not.toHaveBeenCalled();
  });
  it('keeps past break events outside the new policy',async()=>{
    const f=fixture();
    await f.add('11:00:00',2,'2020-12-27T11:00:00.000000Z');
    expect(f.receipts[0].status).toBe('review_only');
    expect(f.events).toHaveLength(0);
  });
});
