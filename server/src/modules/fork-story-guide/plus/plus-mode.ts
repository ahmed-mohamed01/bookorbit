import type { BookKnowledgeXrayMode } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { AiRunContext, AiStep } from '../../ai-jobs/ai-feature';
import { deltaDecode } from '../../book-knowledge/core/artifact';
import { readEpubMetadata } from '../../book-knowledge/core/epub-metadata';
import type { Sentence } from '../../book-knowledge/core/model';
import { extractTerms } from '../../book-knowledge/core/term-extractor';
import { termKey } from '../../book-knowledge/core/text-utils';
import { modeFromSubjects } from '../../book-knowledge/xray/xray-mode';
import { textResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryPassage, TextStepResult } from '../../story-guides/pipeline/text-step';

type Mode = BookKnowledgeXrayMode;
export type ReadBookKnowledgeMode = (textKey: string) => Promise<Mode | null>;
type PlusText = TextStepResult & { mode?: Mode; termHints?: Record<string, string[]>; definedTerms?: string[] };

const EXPLICIT_NONFICTION =
  /\b(?:this (?:book|volume|work) (?:argues|examines|surveys|explains|investigates)|(?:this|a) (?:non[- ]?fiction (?:book|work)|factual account|textbook))\b/iu;
const EXPOSITION =
  /\b(?:we (?:define|distinguish|consider|examine)|the (?:evidence|data|results) (?:suggests?|shows?|indicates?)|(?:refers to|is defined as)|(?:as shown|as illustrated) in (?:figure|table))\b/giu;

export function decidePlusMode(saved: Mode | null, subjects: readonly string[], passages: readonly Pick<StoryPassage, 'text'>[]): Mode {
  if (saved) return saved;
  if (modeFromSubjects(subjects) === 'nonfiction') return 'nonfiction';
  // A known nonfiction subject distinguishes an explicit fiction subject from BK's default.
  if (modeFromSubjects([...subjects, 'nonfiction']) === 'fiction') return 'fiction';
  const opening = passages
    .slice(0, 3)
    .map(({ text }) => text.slice(0, 4000))
    .join('\n');
  if (/\bthis (?:novel|work of fiction)\b/iu.test(opening)) return 'fiction';
  const cues = new Set(Array.from(opening.matchAll(EXPOSITION), ([cue]) => cue.toLowerCase()));
  return EXPLICIT_NONFICTION.test(opening) || cues.size >= 2 ? 'nonfiction' : 'fiction';
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function indexTerms(passages: readonly StoryPassage[]) {
  const termHints: Record<string, string[]> = {};
  const defined = new Set<string>();
  for (let start = 0; start < passages.length; start += 16) {
    const batch = passages.slice(start, start + 16);
    const owners: string[] = [];
    const input: Sentence[] = [];
    for (const passage of batch) {
      for (const line of passage.text.split('\n')) {
        for (const { segment } of sentences.segment(line)) {
          owners.push(passage.id);
          input.push({
            ordinal: owners.length,
            spineIndex: passage.s,
            paragraphIndex: 0,
            href: '',
            text: segment.trim(),
            structure: 'body',
            heading: false,
            emphasis: [],
          });
        }
      }
    }
    const candidates = new Map<string, Map<string, { alias: string; score: number }>>();
    for (const term of extractTerms(input)) {
      deltaDecode(term.deltas).forEach((ordinal, index) => {
        const mention = term.features[index];
        if (mention.definition || mention.explicitDefinition) {
          defined.add(term.key);
          defined.add(termKey(mention.alias));
        }
        if (mention.structural || mention.nested || (!mention.definition && term.wordCount < 2)) return;
        const id = owners[ordinal - 1];
        let local = candidates.get(id);
        if (!local) candidates.set(id, (local = new Map()));
        const score = (mention.explicitDefinition ? 10 : mention.definition ? 5 : 0) + term.rarity;
        if ((local.get(term.key)?.score ?? -1) < score) local.set(term.key, { alias: mention.alias, score });
      });
    }
    for (const [id, local] of candidates) {
      termHints[id] = [...local.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, 24)
        .map(({ alias }) => alias);
    }
  }
  return { termHints, definedTerms: [...defined] };
}

export function plusTextStep(step: AiStep<StoryGuideSubject>, readSavedMode?: ReadBookKnowledgeMode): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePlus');
  return {
    ...step,
    version: step.version + 2,
    async run(ctx, unit): Promise<PlusText> {
      const text = (await step.run(ctx, unit)) as TextStepResult;
      const started = Date.now();
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId}`;
      logger.log(`[story_guide.plus_mode] [start] ${ids} - deciding book mode`);
      try {
        const saved = (await readSavedMode?.(ctx.subject.key)) ?? null;
        const file = ctx.subject.file;
        let subjects: string[] = [];
        if (!saved && (file?.format === 'epub' || file?.format === 'kepub')) {
          try {
            subjects = (await readEpubMetadata(file.absolutePath)).subjects ?? [];
          } catch (error) {
            logger.warn(
              `[story_guide.plus_mode] [fail] ${ids} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - using text after metadata read failed`,
            );
          }
        }
        const mode = decidePlusMode(saved, subjects, text.passages);
        const language = ctx.subject.text.language?.split('-')[0];
        const terms = mode === 'nonfiction' && (!language || language === 'en') ? indexTerms(text.passages) : undefined;
        logger.log(
          `[story_guide.plus_mode] [end] ${ids} durationMs=${Date.now() - started} mode=${mode} subjects=${subjects.length} indexedPassages=${Object.keys(terms?.termHints ?? {}).length} - book mode decided`,
        );
        return { ...text, mode, ...terms };
      } catch (error) {
        logger.warn(
          `[story_guide.plus_mode] [fail] ${ids} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - book mode step failed`,
        );
        throw error;
      }
    },
  };
}

export function plusTextResult(ctx: Pick<AiRunContext, 'results'>): PlusText {
  return textResult(ctx);
}
