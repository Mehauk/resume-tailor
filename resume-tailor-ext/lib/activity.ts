import { browser } from 'wxt/browser';
import { RUN_TTL_MS } from './generation';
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
const HEARTBEAT_STALE_MS = 120000;
const ABANDONED = 'The background worker stopped mid-job. Reload the extension and try again.';
const INTERRUPTED = 'The background worker stopped mid-job. Retrying on its own.';
const RESUMABLE_KINDS: JobRequest['type'][] = ['GENERATE'];

const REQUEST_LABELS: Record<JobRequest['type'], string> = {
  EXTRACT_JOB: 'Reading the job page',
  GENERATE: 'Writing the tailored resume',
  TEST_CONNECTION: 'Testing the model server',
  NORMALIZE_RESUME: 'Normalizing an uploaded resume',
  EXTRACT_IDENTITY: 'Reading contact details from your resume',
  GITHUB_SYNC: 'Indexing GitHub repositories',
};

let queue: Promise<void> = Promise.resolve();

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function starting(kind: JobRequest['type'], detail: string): ActivityState {
  return {
    kind,
    status: 'running',
    detail,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    lines: [{ at: Date.now(), message: detail }],
  };
}

export function beginActivity(kind: JobRequest['type'], detail: string): Promise<void> {
  return serialized(() => write(starting(kind, detail)));
}

export function resumeActivity(kind: JobRequest['type'], detail: string): Promise<void> {
  return serialized(async () => {
    const stored = await read();
    if (!stored || stored.kind !== kind || stored.status === 'done') {
      await write(starting(kind, detail));
      return;
    }
    await write({ ...withLine(stored, detail), status: 'running' });
  });
}

export function noteActivity(message: string): Promise<void> {
  return serialized(async () => {
    const current = await read();
    if (!current || current.status !== 'running') return;
    await write(withLine(current, message));
  });
}

export function endActivity(status: 'done' | 'error', message: string): Promise<void> {
  return serialized(async () => {
    const current = await read();
    if (!current) return;
    await write({ ...withLine(current, message), status });
  });
}

export function failActivity(kind: JobRequest['type'], message: string): Promise<void> {
  return serialized(async () => {
    const stored = await read();
    if (!stored || stored.kind !== kind || stored.status !== 'running') return;
    await write({ ...withLine(stored, message), status: 'error' });
  });
}

export function heartbeat(): Promise<void> {
  return serialized(async () => {
    const current = await read();
    if (!current || current.status !== 'running') return;
    await write({ ...current, updatedAt: Date.now() });
  });
}

export function loadActivity(): Promise<ActivityState | null> {
  return serialized(async () => {
    const value = await read();
    if (!value || value.status !== 'running' || !stale(value)) return value;
    const message = resumable(value) && Date.now() - value.startedAt < RUN_TTL_MS ? INTERRUPTED : ABANDONED;
    if (value.lines.at(-1)?.message === message) return value;
    const next: ActivityState = {
      ...value,
      status: message === INTERRUPTED ? 'running' : 'error',
      lines: [...value.lines, { at: Date.now(), message }].slice(-MAX_LINES),
    };
    await write(next);
    return next;
  });
}

export function requestLabel(request: JobRequest): string {
  return REQUEST_LABELS[request.type];
}

export function isRunning(activity: ActivityState | null): boolean {
  return activity?.status === 'running';
}

export function loopAlive(activity: ActivityState | null): boolean {
  return activity?.status === 'running' && !stale(activity);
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

function stale(activity: ActivityState): boolean {
  return Date.now() - activity.updatedAt >= HEARTBEAT_STALE_MS;
}

function resumable(activity: ActivityState): boolean {
  return RESUMABLE_KINDS.includes(activity.kind);
}

function withLine(current: ActivityState, message: string): ActivityState {
  return {
    ...current,
    updatedAt: Date.now(),
    lines: [...current.lines, { at: Date.now(), message }].slice(-MAX_LINES),
  };
}

async function read(): Promise<ActivityState | null> {
  const stored = await browser.storage.local.get(ACTIVITY_KEY);
  return (stored?.[ACTIVITY_KEY] as ActivityState) ?? null;
}

async function write(next: ActivityState): Promise<void> {
  await browser.storage.local.set({ [ACTIVITY_KEY]: next });
}
