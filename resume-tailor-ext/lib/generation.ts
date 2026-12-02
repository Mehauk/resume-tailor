import { browser } from 'wxt/browser';
import type { ChatMessage } from './llm';
import type { HistoryEntry, JobPost } from './types';

const RUN_KEY = 'generation';
const RUN_TTL_MS = 20 * 60 * 1000;

export const MAX_TURNS = 4;
export const MAX_RESUMES = 3;

export interface GenerationRun {
  job: JobPost;
  messages: ChatMessage[];
  turn: number;
  resumes: number;
  startedAt: number;
}

export type GenerationOutcome =
  | { kind: 'done'; entry: HistoryEntry }
  | { kind: 'again' }
  | { kind: 'idle' };

export async function saveRun(run: GenerationRun): Promise<void> {
  await browser.storage.local.set({ [RUN_KEY]: run });
}

export async function loadRun(): Promise<GenerationRun | null> {
  const stored = await browser.storage.local.get(RUN_KEY);
  const run = (stored?.[RUN_KEY] as GenerationRun | undefined) ?? null;
  if (!run || Date.now() - run.startedAt > RUN_TTL_MS) return null;
  return run;
}

export async function clearRun(): Promise<void> {
  await browser.storage.local.remove(RUN_KEY);
}
