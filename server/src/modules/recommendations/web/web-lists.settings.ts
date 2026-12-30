import { parseAndNormalizeSelfHostedUrl } from '../../../common/utils/self-hosted-service-url.utils';
import {
  WEB_DEFAULT_INTERVAL_HOURS,
  WEB_DEFAULT_LOCAL_TIMEOUT_SECONDS,
  WEB_DEFAULT_MODEL,
  WEB_DEFAULT_QUERIES,
  WEB_MAX_INTERVAL_HOURS,
  WEB_MAX_LOCAL_TIMEOUT_SECONDS,
  WEB_MAX_QUERIES,
  WEB_MIN_INTERVAL_HOURS,
  WEB_MIN_LOCAL_TIMEOUT_SECONDS,
} from './web-lists.config';

export const WEB_SETTINGS_KEY = ['web-lists', 'settings', 'v1'] as const;

/** What Discover asks an AI to do: sum up reviews, read web lists, read Reddit threads, and place a book's feel. */
export const DISCOVER_AI_JOBS = ['reviews', 'lists', 'threads', 'feel'] as const;
export type DiscoverAiJob = (typeof DISCOVER_AI_JOBS)[number];

/** Instance-wide: one admin turns web lists on for everyone, and every reader's Latest ranks them by their own taste. */
export interface WebListsSettings {
  enabled: boolean;
  /** A SearXNG server with JSON output on. */
  searchUrl: string | null;
  /** An Ollama server, asked first for `localJobs`. Without one, or when it fails, the Fast model in AI settings does the job. */
  modelUrl: string | null;
  model: string;
  localJobs: DiscoverAiJob[];
  /** Past this Ollama is given up on and the job goes to the Fast model. */
  localTimeoutSeconds: number;
  intervalHours: number;
  queriesPerRun: number;
  /** Reads Collider's own page of book lists on each run. */
  collider: boolean;
}

const DEFAULT_WEB_LISTS_SETTINGS: WebListsSettings = {
  enabled: false,
  searchUrl: null,
  modelUrl: null,
  model: WEB_DEFAULT_MODEL,
  // In tests an 8B model misplaced a book's tone (feel) and made up authors (threads), so those start on the Fast model.
  localJobs: ['reviews', 'lists'],
  localTimeoutSeconds: WEB_DEFAULT_LOCAL_TIMEOUT_SECONDS,
  intervalHours: WEB_DEFAULT_INTERVAL_HOURS,
  queriesPerRun: WEB_DEFAULT_QUERIES,
  collider: false,
};

const PROTOCOLS = new Set(['http:', 'https:']);
const MODEL_NAME = /^[\w.:/-]{1,100}$/;

export function serviceUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? parseAndNormalizeSelfHostedUrl(value.trim(), { allowedProtocols: PROTOCOLS }) : null;
}

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

export function normalizeWebSettings(raw: Partial<Record<keyof WebListsSettings, unknown>> | null | undefined): WebListsSettings {
  const saved = raw ?? {};
  const jobs = Array.isArray(saved.localJobs) ? (saved.localJobs as unknown[]) : null;
  const defaults = DEFAULT_WEB_LISTS_SETTINGS;
  const model = typeof saved.model === 'string' && MODEL_NAME.test(saved.model.trim()) ? saved.model.trim() : defaults.model;
  return {
    enabled: saved.enabled === true,
    searchUrl: serviceUrl(saved.searchUrl),
    modelUrl: serviceUrl(saved.modelUrl),
    model,
    localJobs: jobs ? DISCOVER_AI_JOBS.filter((job) => jobs.includes(job)) : defaults.localJobs,
    localTimeoutSeconds: bounded(
      saved.localTimeoutSeconds,
      WEB_MIN_LOCAL_TIMEOUT_SECONDS,
      WEB_MAX_LOCAL_TIMEOUT_SECONDS,
      defaults.localTimeoutSeconds,
    ),
    intervalHours: bounded(saved.intervalHours, WEB_MIN_INTERVAL_HOURS, WEB_MAX_INTERVAL_HOURS, defaults.intervalHours),
    queriesPerRun: bounded(saved.queriesPerRun, 1, WEB_MAX_QUERIES, defaults.queriesPerRun),
    collider: saved.collider === true,
  };
}

/** A run needs a search server, and a model checked when it starts; without them the feature stays off whatever `enabled` says. */
export function canRun(settings: WebListsSettings): settings is WebListsSettings & { searchUrl: string } {
  return settings.enabled && !!settings.searchUrl;
}
