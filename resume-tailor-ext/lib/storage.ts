import { browser } from 'wxt/browser';
import { DEFAULT_GITHUB_USERNAME, DEFAULT_MODEL, DEFAULT_PAT, DEFAULT_SERVER_URL } from './env';
import type { GithubSettings, Profile, ServerConfig, Skills, WorkLogEntry } from './types';

export const DEFAULT_CONFIG: ServerConfig = {
  serverUrl: DEFAULT_SERVER_URL,
  model: DEFAULT_MODEL,
  maxTokens: 8192,
  timeoutMs: 180000,
};

export const DEFAULT_PROFILE: Profile = {
  fullName: '',
  email: '',
  phone: '',
  location: '',
  linkedin: '',
  githubUrl: '',
  portfolio: '',
  headline: '',
};

export const SKILL_CATEGORIES = [
  'Languages',
  'Frameworks',
  'Cloud/Infra',
  'Databases/Tools',
  'Other',
] as const;

export const DEFAULT_SKILLS: Skills = {
  Languages: [],
  Frameworks: [],
  'Cloud/Infra': [],
  'Databases/Tools': [],
  Other: [],
};

export const DEFAULT_GITHUB: GithubSettings = {
  pat: DEFAULT_PAT,
  username: DEFAULT_GITHUB_USERNAME,
  excluded: [],
  lastSyncAt: null,
};

async function readKey<T>(key: string, fallback: T): Promise<T> {
  const stored = await browser.storage.local.get(key);
  const value = stored?.[key];
  if (value === undefined || value === null) return structuredClone(fallback);
  if (isMergeable(value) && isMergeable(fallback)) return { ...fallback, ...value };
  return value as T;
}

function isMergeable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function writeKey<T>(key: string, value: T): Promise<void> {
  await browser.storage.local.set({ [key]: value });
}

export const loadConfig = () => readKey<ServerConfig>('config', DEFAULT_CONFIG);
export const saveConfig = (value: ServerConfig) => writeKey('config', value);

export const loadProfile = () => readKey<Profile>('profile', DEFAULT_PROFILE);
export const saveProfile = (value: Profile) => writeKey('profile', value);

export const loadSkills = () => readKey<Skills>('skills', DEFAULT_SKILLS);
export const saveSkills = (value: Skills) => writeKey('skills', value);

export const loadWorkLog = () => readKey<WorkLogEntry[]>('workLog', []);
export const saveWorkLog = (value: WorkLogEntry[]) => writeKey('workLog', value);

export const loadGithubSettings = () => readKey<GithubSettings>('github', DEFAULT_GITHUB);
export const saveGithubSettings = (value: GithubSettings) => writeKey('github', value);

export interface PopupDraft {
  url: string;
  title: string;
  company: string;
  text: string;
  savedAt: number;
}

export const loadDraft = () => readKey<PopupDraft | null>('draft', null);
export const saveDraft = (value: PopupDraft) => writeKey('draft', value);
