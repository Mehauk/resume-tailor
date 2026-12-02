import { openDB, type IDBPDatabase } from 'idb';
import type { HistoryEntry, JobPost, RepoIndexEntry, UploadedResume } from './types';

const DATABASE_NAME = 'resume-tailor';
const DATABASE_VERSION = 1;

export const RESUMES_STORE = 'resumes';
export const REPOS_STORE = 'repos';
export const HISTORY_STORE = 'history';
export const JOBS_STORE = 'jobs';

let databasePromise: Promise<IDBPDatabase> | null = null;

function database(): Promise<IDBPDatabase> {
  databasePromise ??= openDB(DATABASE_NAME, DATABASE_VERSION, {
    upgrade(store) {
      if (!store.objectStoreNames.contains(RESUMES_STORE)) {
        store.createObjectStore(RESUMES_STORE, { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      }
      if (!store.objectStoreNames.contains(REPOS_STORE)) {
        store.createObjectStore(REPOS_STORE, { keyPath: 'fullName' });
      }
      if (!store.objectStoreNames.contains(HISTORY_STORE)) {
        store.createObjectStore(HISTORY_STORE, { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      }
      if (!store.objectStoreNames.contains(JOBS_STORE)) {
        store.createObjectStore(JOBS_STORE, { keyPath: 'id' }).createIndex('extractedAt', 'extractedAt');
      }
    },
  });
  return databasePromise;
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

export async function listResumes(): Promise<UploadedResume[]> {
  const all = await (await database()).getAll(RESUMES_STORE);
  return (all as UploadedResume[]).sort((a, b) => b.createdAt - a.createdAt);
}

export async function putResume(resume: UploadedResume): Promise<void> {
  await (await database()).put(RESUMES_STORE, resume);
}

export async function getResume(id: string): Promise<UploadedResume | undefined> {
  return (await database()).get(RESUMES_STORE, id) as Promise<UploadedResume | undefined>;
}

export async function deleteResume(id: string): Promise<void> {
  await (await database()).delete(RESUMES_STORE, id);
}

export async function listRepoIndex(): Promise<RepoIndexEntry[]> {
  const all = await (await database()).getAll(REPOS_STORE);
  return (all as RepoIndexEntry[]).sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
}

export async function getRepoIndex(fullName: string): Promise<RepoIndexEntry | undefined> {
  return (await database()).get(REPOS_STORE, fullName) as Promise<RepoIndexEntry | undefined>;
}

export async function putRepoIndex(entries: RepoIndexEntry[]): Promise<void> {
  const db = await database();
  const tx = db.transaction(REPOS_STORE, 'readwrite');
  await Promise.all(entries.map((entry) => tx.store.put(entry)));
  await tx.done;
}

export async function deleteRepoIndex(fullName: string): Promise<void> {
  await (await database()).delete(REPOS_STORE, fullName);
}

export async function clearRepoIndex(): Promise<void> {
  await (await database()).clear(REPOS_STORE);
}

export async function addHistory(entry: HistoryEntry): Promise<void> {
  await (await database()).put(HISTORY_STORE, entry);
}

export async function listHistory(limit = 25): Promise<HistoryEntry[]> {
  const db = await database();
  const all = await db.getAllFromIndex(HISTORY_STORE, 'createdAt');
  return (all as HistoryEntry[]).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
}

export async function getHistory(id: string): Promise<HistoryEntry | undefined> {
  return (await database()).get(HISTORY_STORE, id) as Promise<HistoryEntry | undefined>;
}

export async function deleteHistory(id: string): Promise<void> {
  await (await database()).delete(HISTORY_STORE, id);
}

export async function putJob(job: JobPost): Promise<void> {
  await (await database()).put(JOBS_STORE, job);
}

export async function listJobs(limit = 10): Promise<JobPost[]> {
  const db = await database();
  const all = await db.getAllFromIndex(JOBS_STORE, 'extractedAt');
  return (all as JobPost[]).sort((a, b) => b.extractedAt - a.extractedAt).slice(0, limit);
}

export async function getJob(id: string): Promise<JobPost | undefined> {
  return (await database()).get(JOBS_STORE, id) as Promise<JobPost | undefined>;
}
