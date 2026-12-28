import { Clock, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatRiyadhAttendanceTime } from '@shared/attendance-time';
import { trpc } from '@/lib/trpc';

type GroupCall = { groupId: number | null; workDate: string; eventAt: string | null };

export function useDraftGroupTimes(filters: {
  startDate: string; endDate: string; costCenterId?: number; groupId?: number;
}, enabled: boolean) {
  const { startDate, endDate } = filters;
  const ready = !!startDate && !!endDate && startDate <= endDate;
  const options = { enabled: enabled && ready, refetchOnWindowFocus: true };
  const report = trpc.restaurants.operationalRecordsReport;
  const calls = report.useQuery({ ...filters, type: 'group_called' }, options);
  const departures = report.useQuery({ ...filters, type: 'group_departure_agreed' }, options);
  return { startDate, endDate, ready, calls, departures };
}

export function DraftGroupTimes({ groupId, groupName, times }: {
  groupId: number; groupName: string; times: ReturnType<typeof useDraftGroupTimes>;
}) {
  const { startDate, endDate, ready, calls, departures } = times;
  const common = { groupId, groupName, startDate, endDate, ready };
  return <div className="grid w-full max-w-[24rem] grid-cols-2 gap-2">
    <GroupCallTimeField {...common} title="وقت الاستدعاء" calls={calls.data ?? []}
      loading={calls.isFetching} failed={calls.isError} />
    <GroupCallTimeField {...common} title="وقت الخروج المتفق عليه" calls={departures.data ?? []}
      loading={departures.isFetching} failed={departures.isError} />
  </div>;
}

function GroupCallTimeField({ title, groupId, groupName, calls, startDate, endDate, ready, loading, failed }: {
  title: string;
  groupId: number;
  groupName: string;
  calls: readonly GroupCall[];
  startDate: string;
  endDate: string;
  ready: boolean;
  loading: boolean;
  failed: boolean;
}) {
  const groupCalls = calls.filter(call => call.groupId === groupId && call.workDate >= startDate && call.workDate <= endDate)
    .sort((a, b) => a.workDate.localeCompare(b.workDate));
  const formatTime = (value: string | null) => formatRiyadhAttendanceTime(value);
  const times = Array.from(new Set(groupCalls.map(call => formatTime(call.eventAt))));
  const status = !ready ? 'اختر الفترة أولًا' : loading ? 'جاري الجلب...' : failed ? `تعذر جلب ${title}`
    : groupCalls.length === 0 ? 'لم يُسجّل' : times.length === 1 ? times[0] : 'أوقات متعددة';
  const showDetails = ready && !loading && !failed && groupCalls.length > 0 && startDate !== endDate;

  return <div className="min-w-0 flex flex-col justify-end gap-1 font-normal" onClick={event => event.stopPropagation()}>
    <div className="text-xs text-muted-foreground">{title}</div>
    {showDetails ? <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-9 w-full justify-between text-xs"
          aria-label={`${title} — ${groupName} — عرض الأيام`}>
          <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />{status}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent dir="rtl" className="w-72 space-y-2">
        <p className="text-sm font-medium">{title} — {groupName}</p>
        <div className="max-h-60 space-y-2 overflow-y-auto text-xs">
          {groupCalls.map(call => <div key={call.workDate} className="flex items-center justify-between gap-4">
            <span dir="ltr">{call.workDate}</span><span>{formatTime(call.eventAt)}</span>
          </div>)}
        </div>
      </PopoverContent>
    </Popover> : <Input readOnly aria-label={`${title} — ${groupName}`} value={status}
      className="h-9 text-xs bg-background" />}
  </div>;
}
