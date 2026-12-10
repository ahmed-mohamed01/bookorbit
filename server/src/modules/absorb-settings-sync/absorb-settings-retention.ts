interface Version {
  id: number;
  createdAt: Date;
  bytes: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT = 20;
const DAILY_WINDOW = 30;
const MAX_BYTES = 10 * 1024 * 1024;

function utcDay(timestamp: number): number {
  return Math.floor(timestamp / DAY_MS);
}

export function selectAbsorbVersionsToDelete(versions: readonly Version[], now: Date): number[] {
  const newestFirst = versions.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  const nowMs = now.getTime();
  const recentCutoff = nowMs - DAY_MS;
  const today = utcDay(nowMs);
  const firstDay = today - DAILY_WINDOW + 1;
  const days = new Set<number>();
  let recent = 0;

  const kept = newestFirst.filter((version, index) => {
    const timestamp = version.createdAt.getTime();
    const day = utcDay(timestamp);
    const keepDaily = day >= firstDay && day <= today && !days.has(day);
    if (keepDaily) days.add(day);
    const keepRecent = timestamp >= recentCutoff && timestamp <= nowMs && recent < MAX_RECENT;
    if (keepRecent) recent++;
    return index === 0 || keepRecent || keepDaily;
  });

  let totalBytes = kept.reduce((total, version) => total + version.bytes, 0);
  while (kept.length > 1 && totalBytes > MAX_BYTES) {
    totalBytes -= kept.pop()!.bytes;
  }

  const keptIds = new Set(kept.map(({ id }) => id));
  return newestFirst.filter(({ id }) => !keptIds.has(id)).map(({ id }) => id);
}
