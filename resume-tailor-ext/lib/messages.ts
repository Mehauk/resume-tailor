import type { JobPost, Profile, ProgressPhase, TailoredResume } from './types';
import type { PageMeta } from './skeleton';

export const JOB_PORT = 'job';
export const WORKER_PORT = 'writer';

export type ContentRequest =
  | { type: 'SKELETON' }
  | { type: 'INSPECT'; selectors: string[]; maxChars: number }
  | { type: 'FALLBACK'; maxChars: number };

export interface ContentResponse {
  ok: boolean;
  handled?: string;
  error?: string;
  skeleton?: string;
  rootChars?: number;
  nodeCount?: number;
  meta?: PageMeta;
  text?: string;
  matched?: string[];
}

export type JobRequest =
  | { type: 'EXTRACT_JOB'; tabId: number }
  | {
      type: 'GENERATE';
      jobText: string;
      jobUrl: string;
      jobTitle: string;
      company: string;
    }
  | { type: 'TEST_CONNECTION'; serverUrl: string }
  | { type: 'NORMALIZE_RESUME'; resumeId: string }
  | { type: 'EXTRACT_IDENTITY' }
  | { type: 'GITHUB_SYNC' };

export type JobEvent =
  | { type: 'PROGRESS'; phase: ProgressPhase; message: string }
  | { type: 'STARTED' }
  | { type: 'JOB'; job: JobPost }
  | { type: 'RESUME'; historyId: string; resume: TailoredResume }
  | { type: 'MODELS'; models: string[] }
  | { type: 'IDENTITY'; profile: Partial<Profile> }
  | { type: 'REPO_INDEX'; count: number; failed: string[] }
  | { type: 'ERROR'; message: string };

export type JobFailure = Extract<JobEvent, { type: 'ERROR' }>;

export function progress(phase: ProgressPhase, message: string): JobEvent {
  return { type: 'PROGRESS', phase, message };
}

export function failure(error: unknown): JobFailure {
  return { type: 'ERROR', message: error instanceof Error ? error.message : String(error) };
}
