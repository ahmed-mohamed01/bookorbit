import { AiJobFailure, type AiRunContext, type AiUnit } from '../../ai-jobs/ai-feature';
import { upstreamDigest } from '../../ai-jobs/ai-fingerprint';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { plusTextResult } from './plus-mode';

const POLL_MS = 100;
export const STRANDS_IDLE_MS = 2 * 60 * 1000;
const failed = new WeakSet<AbortSignal>();
const activity = new WeakMap<AbortSignal, { inFlight: number; results: number; skipped: number; lastAt: number }>();

function strandsActivity(signal: AbortSignal) {
  let run = activity.get(signal);
  if (!run) activity.set(signal, (run = { inFlight: 0, results: 0, skipped: 0, lastAt: Date.now() }));
  return run;
}

export function startStrandsRequest(signal: AbortSignal): () => void {
  const run = strandsActivity(signal);
  run.inFlight++;
  run.lastAt = Date.now();
  return () => {
    run.inFlight--;
    run.lastAt = Date.now();
  };
}

export function strandChapter(unitId: string): number {
  return Number(unitId.slice(1).split('p', 1)[0]);
}

export function strandAnswersDigest(ctx: AiRunContext, through?: number): string {
  const prefix = <T>(entries: ReadonlyMap<string, T>) =>
    through === undefined ? entries : new Map([...entries].filter(([id]) => strandChapter(id) <= through));
  return upstreamDigest([{ id: 'strands', data: { results: prefix(ctx.results('strands')), skipped: prefix(ctx.skipped('strands')) } }]);
}

export function markStrandsFailure(signal: AbortSignal, error: unknown): void {
  const code = aiErrorCode(error);
  if (code !== 'invalid-json' && code !== 'too-long') failed.add(signal);
}

export async function waitForStrands(ctx: AiRunContext, unit?: AiUnit): Promise<void> {
  const text = plusTextResult(ctx);
  if (text.mode === 'nonfiction') return;
  const target = unit ? `c${strandChapter(unit.id)}` : undefined;
  const activity = strandsActivity(ctx.signal);
  while (true) {
    if (ctx.signal.aborted) throw new AiJobFailure('error', 'Strands wait aborted');
    if (failed.has(ctx.signal)) throw new AiJobFailure('error', 'Strands step failed');
    const results = ctx.results('strands');
    const skipped = ctx.skipped('strands');
    const count = results.size + skipped.size;
    if (results.size > activity.results || skipped.size > activity.skipped) {
      activity.results = results.size;
      activity.skipped = skipped.size;
      activity.lastAt = Date.now();
    }
    const present = (id: string) => results.has(id) || skipped.has(id);
    if (target ? present(target) : count >= text.chapters.length && text.chapters.every(({ number }) => present(`c${number}`))) return;
    if (activity.inFlight === 0 && Date.now() - activity.lastAt >= STRANDS_IDLE_MS) {
      throw new AiJobFailure('error', 'Strands step stalled for 2 minutes');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}
