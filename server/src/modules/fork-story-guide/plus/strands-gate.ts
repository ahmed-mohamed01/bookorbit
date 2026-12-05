import { AiJobFailure, type AiRunContext, type AiUnit } from '../../ai-jobs/ai-feature';
import { upstreamDigest } from '../../ai-jobs/ai-fingerprint';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { plusTextResult } from './plus-mode';

const POLL_MS = 100;
const STALL_MS = 20 * 60 * 1000;
const failed = new WeakSet<AbortSignal>();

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
  let completed = 0;
  let advancedAt = Date.now();
  while (true) {
    if (ctx.signal.aborted) throw new AiJobFailure('error', 'Strands wait aborted');
    if (failed.has(ctx.signal)) throw new AiJobFailure('error', 'Strands step failed');
    const results = ctx.results('strands');
    const skipped = ctx.skipped('strands');
    const count = results.size + skipped.size;
    const present = (id: string) => results.has(id) || skipped.has(id);
    if (target ? present(target) : count >= text.chapters.length && text.chapters.every(({ number }) => present(`c${number}`))) return;
    if (count > completed) {
      completed = count;
      advancedAt = Date.now();
    }
    if (Date.now() - advancedAt >= STALL_MS) throw new AiJobFailure('error', 'Strands step stalled for 20 minutes');
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}
