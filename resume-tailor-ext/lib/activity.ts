import { browser } from 'wxt/browser';
import type { JobEvent, JobRequest } from './messages';

export interface ActivityLine {
  at: number;
  message: string;
}

export interface ActivityState {
  kind: JobRequest['type'];
  status: 'running' | 'done' | 'error';
  detail: string;
  startedAt: number;
  updatedAt: number;
  lines: ActivityLine[];
}

const ACTIVITY_KEY = 'activity';
const MAX_LINES = 30;
const RUNNING_FRESH_MS = 90000;
const ABANDONED = 'The background worker stopped mid-job. Reload the extension and try again.';

const REQUEST_LABELS: Record<JobRequest['type'], string> = {
  EXTRACT_JOB: 'Reading the job page',
  GENERATE: 'Writing the tailored resume',
  TEST_CONNECTION: 'Testing the model server',
  NORMALIZE_RESUME: 'Normalizing an uploaded resume',
  EXTRACT_IDENTITY: 'Reading contact details from your resume',
  GITHUB_SYNC: 'Indexing GitHub repositories',
};

let state: ActivityState | null = null;

export async function beginActivity(kind: JobRequest['type'], detail: string): Promise<void> {
  state = {
    kind,
    status: 'running',
    detail,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    lines: [{ at: Date.now(), message: detail }],
  };
  await flush();
}

export async function noteActivity(message: string): Promise<void> {
  if (!state) return;
  state = withLine(state, message);
  await flush();
}

export async function endActivity(status: 'done' | 'error', message: string): Promise<void> {
  if (!state) return;
  state = { ...withLine(state, message), status };
  await flush();
}

export async function heartbeat(): Promise<void> {
  if (!state || state.status !== 'running') return;
  state = { ...state, updatedAt: Date.now() };
  await flush();
}

export async function loadActivity(): Promise<ActivityState | null> {
  const stored = await browser.storage.local.get(ACTIVITY_KEY);
  const value = (stored?.[ACTIVITY_KEY] as ActivityState) ?? null;
  if (!value || value.status !== 'running' || Date.now() - value.updatedAt < RUNNING_FRESH_MS) {
    return value;
  }
  const abandoned: ActivityState = {
    ...value,
    status: 'error',
    updatedAt: Date.now(),
    lines: [...value.lines, { at: Date.now(), message: ABANDONED }].slice(-MAX_LINES),
  };
  await browser.storage.local.set({ [ACTIVITY_KEY]: abandoned });
  return abandoned;
}

export function requestLabel(request: JobRequest): string {
  return REQUEST_LABELS[request.type];
}

export function isRunning(activity: ActivityState | null): boolean {
  return activity?.status === 'running' && Date.now() - activity.updatedAt < RUNNING_FRESH_MS;
}

export function outcomeOf(event: JobEvent): string | null {
  switch (event.type) {
    case 'JOB':
      return `Job text ready (${event.job.text.length.toLocaleString()} chars)`;
    case 'RESUME':
      return 'Resume ready, preview opened';
    case 'MODELS':
      return `Server reachable: ${event.models.join(', ')}`;
    case 'IDENTITY':
      return `Read ${Object.keys(event.profile).length} field(s) from your resume`;
    case 'REPO_INDEX':
      return `Indexed ${event.count} repositor${event.count === 1 ? 'y' : 'ies'}`;
    default:
      return null;
  }
}

function withLine(current: ActivityState, message: string): ActivityState {
  return {
    ...current,
    updatedAt: Date.now(),
    lines: [...current.lines, { at: Date.now(), message }].slice(-MAX_LINES),
  };
}

async function flush(): Promise<void> {
  if (!state) return;
  await browser.storage.local.set({ [ACTIVITY_KEY]: state });
}
