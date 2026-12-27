/** The reader's day for Today's pick and the top-spot rotation: the server's own timezone, so it turns over near local midnight. */
export function discoverDay(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
