import { isRecord } from './ai-adapter-common';

type OpenRouterOverride = {
  provider?: Record<string, unknown>;
  reasoning?: Record<string, unknown>;
};

export type OpenRouterOverrides = Readonly<Record<string, OpenRouterOverride>>;

let overrides: OpenRouterOverrides | undefined;

export function setOpenRouterOverrides(map?: OpenRouterOverrides): void {
  overrides = map;
}

export function applyOpenRouterOverrides(body: Record<string, unknown>, omit: ReadonlySet<string>): void {
  if (!overrides || typeof body.model !== 'string') return;
  const model = body.model.split(':', 1)[0];
  if (!Object.hasOwn(overrides, model)) return;
  const { provider, reasoning } = overrides[model];
  if (provider && !omit.has('provider')) body.provider = { ...(isRecord(body.provider) ? body.provider : undefined), ...provider };
  if (reasoning && !omit.has('reasoning') && body.reasoning !== undefined) body.reasoning = reasoning;
}
