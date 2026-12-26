/** Franja horaria semanal: horario silencioso del hogar y No molestar de cada miembro. */
export interface Schedule {
  enabled: boolean;
  tz: string;
  /** Días ISO (1 = lunes) en que empieza la franja; puede cruzar la medianoche. */
  ranges: { days: number[]; start: string; end: string }[];
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function inSchedule(s: Schedule | null, at: Date): boolean {
  if (!s?.enabled) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: s.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const day = WEEKDAYS[get('weekday')]!;
  const now = Number(get('hour')) * 60 + Number(get('minute'));
  const yesterday = day === 1 ? 7 : day - 1;
  return s.ranges.some((r) => {
    const start = minutes(r.start);
    const end = minutes(r.end);
    if (start < end) return r.days.includes(day) && now >= start && now < end;
    return (r.days.includes(day) && now >= start) || (r.days.includes(yesterday) && now < end);
  });
}
