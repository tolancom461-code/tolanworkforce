import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { RIYADH_TIME_ZONE } from '@shared/attendance-time';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { trpc } from '@/lib/trpc';
import type { GroupCallRoleCenter } from '@shared/groupCallCenterScope';

type Row = { id: number; name: string; count: number; callTime: string | null; departureTime: string | null };
const brands = {
  tolan: { ink: '#392a49', accent: '#267968', shade: '#f1eef5', rule: '#39877b' },
  malqa: { ink: '#a2242b', accent: '#507716', shade: '#f5f5f4', rule: '#95c749' },
};

const tolanOrder = ['سودانيين', 'بنات', 'سليمانالعاب', 'مامونالعاب',
  'سليماننظافة', 'ماموننظافة', 'فاستنظافةرجال', 'فاستنظافةبنات'];

function tolanRank(row: Row) {
  const name = row.name.replace(/[أإآ]/g, 'ا').replace(/[ـ\u064b-\u065f\s–—-]/g, '')
    .replace(/^مجموعة/, '').replace(/^ال/, '').replace('نظافه', 'نظافة');
  const index = tolanOrder.indexOf(name);
  return index < 0 ? tolanOrder.length : index;
}

function presentRows(rows: Row[]) {
  return rows.filter(row => row.count > 0);
}

function orderTolanRows(rows: Row[]) {
  return presentRows(rows).sort((a, b) => tolanRank(a) - tolanRank(b));
}

function groupCallCategories(brand: GroupCallRoleCenter, rows: Row[]) {
  if (brand !== 'tolan') return [];
  const categories = [{ name: 'ألعاب', count: 0 }, { name: 'نظافة', count: 0 }];
  for (const row of rows) {
    const rank = tolanRank(row);
    if (rank < tolanOrder.length) categories[rank < 4 ? 0 : 1].count += row.count;
  }
  return categories;
}

function clock(value: string | null) {
  if (!value) return '—';
  const [h, m] = value.split(':');
  return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`;
}

const issueFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: RIYADH_TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true,
});

function issueLabel(timestamp: number) {
  const parts = issueFormatter.formatToParts(timestamp);
  const part = (type: string) => parts.find(item => item.type === type)?.value;
  return `${part('day')}/${part('month')}/${part('year')} – ${part('hour')}:${part('minute')} ${part('dayPeriod')?.toUpperCase()}`;
}

// Measure elapsed time since the server response independently of the device's wall clock.
const syncClock = (timestamp: number) => ({ timestamp, received: performance.now() });

export async function summaryImage(brand: GroupCallRoleCenter, date: string, rows: Row[], issued: string, ridesTime = '', gateTime = '', shopsTime = '') {
  const logo = new Image();
  logo.src = `/call-${brand}.jpg`;
  await Promise.all([logo.decode(), document.fonts.ready]);
  const palette = brands[brand];
  const canvas = document.createElement('canvas');
  const rowHeight = 48;
  const tableEnd = 220 + rows.length * rowHeight;
  const stripTop = tableEnd + 20;
  const categories = groupCallCategories(brand, rows);
  const bottom = categories.length ? stripTop + 58 : tableEnd;
  const footer = bottom + 176;
  const height = footer + 50;
  const scale = Math.min(2, 8192 / height);
  canvas.width = Math.ceil(1200 * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  function rect(x: number, y: number, w: number, h: number, color: string) {
    ctx!.fillStyle = color;
    ctx!.fillRect(x, y, w, h);
  }
  function label(text: string, x: number, y: number, width: number, size: number,
    color = '#171920', bold = false) {
    ctx!.font = `${bold ? 700 : 400} ${size}px Arial, sans-serif`;
    ctx!.direction = /[\u0600-\u06ff]/.test(text) ? 'rtl' : 'ltr';
    ctx!.fillStyle = color;
    ctx!.fillText(text, x, y, width);
  }

  rect(0, 0, 1200, height, '#fff');
  rect(32, 24, 1136, 3, palette.ink);
  const logoWidth = 264;
  const logoHeight = logoWidth * logo.height / logo.width;
  ctx.drawImage(logo, 600 - logoWidth / 2, 86 - logoHeight / 2, logoWidth, logoHeight);
  label(date.split('-').reverse().join('/'), 1042, 86, 225, 32, palette.ink, true);
  rect(32, 145, 1136, 4, palette.rule);
  rect(32, 165, 1136, 55, palette.ink);
  label('المجموعة', 968, 192, 380, 24, '#fff', true);
  label('عدد الحاضرين', 666, 192, 188, 24, '#fff', true);
  label('وقت الاستدعاء', 450, 192, 212, 24, '#fff', true);
  label('وقت الخروج المتفق عليه', 184, 192, 284, 24, '#fff', true);
  const grid = '#c9ced6';
  let total = 0;
  rows.forEach((row, index) => {
    const y = 220 + index * rowHeight;
    if (index % 2) rect(32, y, 1136, rowHeight, palette.shade);
    label(row.name, 968, y + 24, 380, 24);
    label(String(row.count), 666, y + 24, 188, 27, palette.accent, true);
    label(clock(row.callTime), 450, y + 24, 212, 23);
    label(clock(row.departureTime), 184, y + 24, 284, 23);
    rect(32, y + rowHeight - 1, 1136, 1, grid);
    total += row.count;
  });
  for (const x of [32, 336, 564, 768, 1167]) rect(x, 165, 1, tableEnd - 165, grid);

  categories.forEach(({ name, count }, index) => {
    const cellWidth = 1136 / categories.length;
    const right = 1168 - index * cellWidth;
    const left = Math.round(right - cellWidth);
    const width = Math.round(right) - left;
    rect(left, stripTop, width, 58, palette.ink);
    rect(left + 1, stripTop + 1, width - (index ? 1 : 2), 56, palette.shade);
    const number = '(' + count + ')';
    ctx.font = '700 25px Arial, sans-serif';
    const numberWidth = ctx.measureText(number).width;
    const nameWidth = Math.min(ctx.measureText(name).width, cellWidth - numberWidth - 34);
    const center = right - cellWidth / 2;
    label(name, center + (numberWidth + 10) / 2, stripTop + 29, nameWidth, 25, palette.ink, true);
    label(number, center - (nameWidth + 10) / 2, stripTop + 29, numberWidth, 25, palette.accent, true);
  });
  label('إجمالي العمال', 676, bottom + 51, 180, 24, palette.ink, true);
  label(String(total), 490, bottom + 51, 145, 31, palette.accent, true);
  for (const offset of [18, 23, 82]) rect(414, bottom + offset, 152, 2, '#212121');
  const y = bottom + 100;
  rect(32, y, 1136, 58, palette.ink);
  if (brand === 'tolan') {
    for (const [left, title, value] of [
      [600, 'وقت إغلاق الألعاب', ridesTime],
      [32, 'وقت إغلاق البوابة الرئيسية', gateTime],
    ] as const) {
      rect(left + 1, y + 1, 567, 56, palette.shade);
      label(title, left + 390, y + 29, 330, 24, palette.ink, true);
      label(clock(value), left + 110, y + 29, 190, 27, palette.accent, true);
    }
  } else {
    rect(33, y + 1, 1134, 56, palette.shade);
    label('وقت إغلاق المحلات', 720, y + 29, 270, 24, palette.ink, true);
    label(clock(shopsTime), 490, y + 29, 180, 27, palette.accent, true);
  }
  rect(32, footer, 1136, 1, palette.rule + '66');
  const gray = '#666974';
  const baseline = footer + 22;
  ctx.textAlign = 'right';
  const issuer = 'صادر عن';
  label(issuer, 1168, baseline, 130, 15, gray);
  const brandX = 1168 - ctx.measureText(issuer).width - 7;
  label('TolanDailyWorkers', brandX, baseline, 180, 15, palette.ink);
  ctx.textAlign = 'left';
  label(issued, 32, baseline, 230, 15, gray);
  label('تاريخ الإصدار:', 32 + ctx.measureText(issued).width + 7, baseline, 125, 15, gray);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png'));
}

export function GroupCallSummary({ workDate, costCenterId, brand, ridesTime, gateTime, shopsTime }: {
  workDate: string; costCenterId: number; brand: GroupCallRoleCenter;
  ridesTime?: string; gateTime?: string; shopsTime?: string;
}) {
  const { t } = useLanguage();
  const copy = t.groupCallTimesPage;
  const query = trpc.restaurants.groupCallSummary.useQuery({ workDate, costCenterId },
    { retry: false, refetchOnMount: 'always', refetchInterval: 30000, gcTime: 0,
      select: brand === 'tolan' ? orderTolanRows : presentRows });
  // A different supervisor may have viewed this center and date on the same device.
  const rows = query.isFetchedAfterMount ? query.data : undefined;
  const serverClock = trpc.restaurants.groupCallSummaryClock.useQuery(undefined, {
    select: syncClock, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
    refetchInterval: 60000, gcTime: 0, retry: 1,
  });
  const clockSample = serverClock.isFetchedAfterMount ? serverClock.data : undefined;
  const previewTime = clockSample && issueLabel(clockSample.timestamp);
  const [downloading, setDownloading] = useState(false);
  const [preview, setPreview] = useState<{ rows: Row[]; url: string; ridesTime?: string; gateTime?: string; shopsTime?: string }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!rows?.length || !previewTime) return;
    let active = true;
    let url: string | undefined;
    setFailed(false);
    summaryImage(brand, workDate, rows, previewTime, ridesTime, gateTime, shopsTime).then(blob => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setPreview({ rows, url, ridesTime, gateTime, shopsTime });
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [brand, workDate, rows, ridesTime, gateTime, shopsTime, previewTime, attempt]);
  async function download() {
    if (!clockSample || !rows || downloading) return;
    const issued = issueLabel(clockSample.timestamp + (performance.now() - clockSample.received));
    setDownloading(true);
    try {
      const blob = await summaryImage(brand, workDate, rows, issued, ridesTime, gateTime, shopsTime);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${brand}-${workDate}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      toast.error(copy.summaryError);
    } finally {
      setDownloading(false);
    }
  }
  if (query.isError || serverClock.isError || failed) return <div className="space-y-3 text-center">
    <p role="alert">{copy.summaryError}</p>
    <Button variant="outline" onClick={() => {
      if (query.isError) void query.refetch();
      if (serverClock.isError) void serverClock.refetch();
      setAttempt(n => n + 1);
    }}>{copy.retry}</Button>
  </div>;
  if (rows && !rows.length) return <p className="text-center">{copy.emptySummary}</p>;
  if (!preview || preview.rows !== rows || preview.ridesTime !== ridesTime || preview.gateTime !== gateTime || preview.shopsTime !== shopsTime)
    return <p role="status">{copy.loadingGroups}</p>;
  return <div className="space-y-3">
    <div className="flex justify-end">
      <Button onClick={download} disabled={downloading || !clockSample}><Download />{copy.downloadSummary}</Button>
    </div>
    <div className="overflow-x-auto rounded-xl border bg-white shadow-sm">
      <img className="w-full min-w-[620px]" src={preview.url} alt={`${copy.summary} · ${copy[brand]} · ${workDate}`} />
    </div>
    <table className="sr-only" dir="rtl" lang="ar">
      <thead><tr><th>المجموعة</th><th>عدد الحاضرين</th><th>وقت الاستدعاء</th><th>وقت الخروج المتفق عليه</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}><td>{row.name}</td><td>{row.count}</td><td>{clock(row.callTime)}</td><td>{clock(row.departureTime)}</td></tr>)}</tbody>
      <tfoot>
        {groupCallCategories(brand, rows).map(({ name, count }) =>
          <tr key={name}><th>{name}</th><td>{count}</td><td colSpan={2} /></tr>)}
        <tr><th>إجمالي العمال</th><td>{rows.reduce((sum, row) => sum + row.count, 0)}</td><td colSpan={2} /></tr>
        {brand === 'tolan' ? <>
          <tr><th>وقت إغلاق الألعاب</th><td colSpan={3}>{clock(ridesTime || null)}</td></tr>
          <tr><th>وقت إغلاق البوابة الرئيسية</th><td colSpan={3}>{clock(gateTime || null)}</td></tr>
        </> : <tr><th>وقت إغلاق المحلات</th><td colSpan={3}>{clock(shopsTime || null)}</td></tr>}
      </tfoot>
    </table>
  </div>;
}
