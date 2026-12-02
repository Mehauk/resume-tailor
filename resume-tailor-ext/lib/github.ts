import type { RepoIndexEntry, RepoSummary } from './types';

const API = 'https://api.github.com';

const MANIFEST_NAMES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'Pipfile',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'deno.json',
  'mix.exs',
  'CMakeLists.txt',
]);

const SOURCE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'py',
  'rs',
  'go',
  'java',
  'kt',
  'rb',
  'php',
  'cs',
  'c',
  'h',
  'cpp',
  'swift',
  'sql',
  'sh',
  'proto',
  'tf',
  'json',
  'yaml',
  'yml',
  'toml',
  'md',
]);

const IGNORED_PATH_PARTS = ['node_modules/', 'dist/', 'build/', 'vendor/', '.git/', 'coverage/', '__snapshots__/'];

export class GithubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function headers(pat: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const values: Record<string, string> = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
  if (pat) values.Authorization = `Bearer ${pat}`;
  return values;
}

async function request(path: string, pat: string, accept: string): Promise<Response> {
  const response = await fetch(`${API}${path}`, { headers: headers(pat, accept) });
  if (response.status === 401) throw new GithubError('GitHub rejected the token. Check the PAT.', 401);
  if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
    throw new GithubError('GitHub API rate limit reached. Add a token or wait an hour.', 403);
  }
  if (!response.ok) throw new GithubError(`GitHub returned ${response.status} for ${path}`, response.status);
  return response;
}

async function getJson<T>(path: string, pat: string): Promise<T> {
  return (await request(path, pat, 'application/vnd.github+json')).json() as Promise<T>;
}

async function getRaw(path: string, pat: string): Promise<string> {
  return (await request(path, pat, 'application/vnd.github.raw+json')).text();
}

interface RawRepo {
  full_name: string;
  description: string | null;
  language: string | null;
  topics?: string[];
  pushed_at: string;
  fork: boolean;
  default_branch: string;
  size: number;
}

export async function listRepositories(pat: string, username: string): Promise<RepoSummary[]> {
  const base = pat ? '/user/repos?affiliation=owner' : `/users/${encodeURIComponent(username)}/repos?type=owner`;
  const collected: RawRepo[] = [];
  for (let page = 1; page <= 5; page += 1) {
    const separator = base.includes('?') ? '&' : '?';
    const batch = await getJson<RawRepo[]>(`${base}${separator}sort=pushed&per_page=100&page=${page}`, pat);
    collected.push(...batch);
    if (batch.length < 100) break;
  }
  return collected.map(toSummary);
}

function toSummary(repo: RawRepo): RepoSummary {
  return {
    fullName: repo.full_name,
    description: repo.description ?? '',
    language: repo.language ?? '',
    topics: repo.topics ?? [],
    pushedAt: repo.pushed_at,
    fork: repo.fork,
    defaultBranch: repo.default_branch,
    size: repo.size,
  };
}

interface TreeEntry {
  path: string;
  type: string;
}

export async function indexRepository(summary: RepoSummary, pat: string): Promise<RepoIndexEntry> {
  const readme = await getRaw(`/repos/${summary.fullName}/readme`, pat).catch(() => '');
  const tree = await getJson<{ tree: TreeEntry[]; truncated: boolean }>(
    `/repos/${summary.fullName}/git/trees/${encodeURIComponent(summary.defaultBranch)}?recursive=1`,
    pat,
  ).catch(() => ({ tree: [] as TreeEntry[], truncated: false }));

  const files = tree.tree.filter((entry) => entry.type === 'blob' && isIndexPath(entry.path));
  const manifests = files
    .filter((entry) => MANIFEST_NAMES.has(entry.path.split('/').pop() ?? ''))
    .slice(0, 4);

  const contents: { path: string; content: string }[] = [];
  for (const entry of manifests) {
    const content = await getRaw(`/repos/${summary.fullName}/contents/${encodeURI(entry.path)}`, pat).catch(
      () => '',
    );
    if (content) contents.push({ path: entry.path, content: content.slice(0, 4000) });
  }

  return {
    ...summary,
    readme: readme.slice(0, 6000),
    manifests: contents,
    tree: files.slice(0, 250).map((entry) => entry.path),
    syncedAt: Date.now(),
  };
}

function isIndexPath(path: string): boolean {
  if (IGNORED_PATH_PARTS.some((part) => path.includes(part))) return false;
  if (path.split('/').length > 3) return false;
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  return SOURCE_EXTENSIONS.has(extension) || MANIFEST_NAMES.has(path.split('/').pop() ?? '');
}

export async function fetchRepositoryFiles(
  fullName: string,
  paths: string[],
  pat: string,
  maxCharsPerFile = 6000,
): Promise<{ path: string; content: string }[]> {
  const out: { path: string; content: string }[] = [];
  for (const path of paths.slice(0, 8)) {
    const content = await getRaw(
      `/repos/${fullName}/contents/${encodeURI(path)}`,
      pat,
    ).catch(() => '');
    if (content) out.push({ path, content: content.slice(0, maxCharsPerFile) });
  }
  return out;
}

export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const tasks = items.map(
    (item, index) =>
      async () => {
        results[index] = await worker(item);
      },
  );
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor];
      cursor += 1;
      await task?.();
    }
  });
  await Promise.all(runners);
  return results;
}
