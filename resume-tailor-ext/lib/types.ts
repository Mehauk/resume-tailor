export interface ServerConfig {
  serverUrl: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
}

export interface Profile {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  githubUrl: string;
  portfolio: string;
  headline: string;
}

export type SkillCategory =
  | 'Languages'
  | 'Frameworks'
  | 'Cloud/Infra'
  | 'Databases/Tools'
  | 'Other';

export type Skills = Record<SkillCategory, string[]>;

export interface WorkLogEntry {
  id: string;
  text: string;
  tags: string[];
  createdAt: number;
}

export interface GithubSettings {
  pat: string;
  username: string;
  excluded: string[];
  lastSyncAt: number | null;
}

export interface RepoSummary {
  fullName: string;
  description: string;
  language: string;
  topics: string[];
  pushedAt: string;
  fork: boolean;
  defaultBranch: string;
  size: number;
}

export interface RepoIndexEntry extends RepoSummary {
  readme: string;
  manifests: { path: string; content: string }[];
  tree: string[];
  syncedAt: number;
}

export interface NormalizedResume {
  roles: { company: string; role: string; location: string; dates: string; bullets: string[] }[];
  education: { school: string; degree: string; dates: string }[];
  certifications: string[];
  skills: string[];
}

export interface UploadedResume {
  id: string;
  filename: string;
  kind: 'pdf' | 'docx' | 'md' | 'txt';
  rawText: string;
  normalized: NormalizedResume | null;
  active: boolean;
  createdAt: number;
}

export interface JobPost {
  id: string;
  url: string;
  pageTitle: string;
  title: string;
  company: string;
  text: string;
  extractedAt: number;
  via: 'ai' | 'heuristic' | 'manual';
}

export interface TailoredResume {
  headline: string;
  summary: string;
  skillGroups: { category: string; items: string[] }[];
  experience: {
    company: string;
    role: string;
    location: string;
    dates: string;
    bullets: string[];
  }[];
  projects: { name: string; url?: string; techStack: string[]; bullets: string[] }[];
  education: { school: string; degree: string; dates: string }[];
}

export interface HistoryEntry {
  id: string;
  createdAt: number;
  jobUrl: string;
  jobTitle: string;
  company: string;
  resume: TailoredResume;
}

export type ProgressPhase =
  | 'skeleton'
  | 'turn'
  | 'inspect'
  | 'extract'
  | 'profile'
  | 'github'
  | 'generate'
  | 'done'
  | 'error';

export interface ProgressEvent {
  phase: ProgressPhase;
  message: string;
  turn?: number;
}
