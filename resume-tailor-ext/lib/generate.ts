import { chat, chatJson, parseJsonLoose } from './llm';
import { clearRun, loadRun, MAX_FETCH_TURNS, MAX_RETRIES, saveRun, type GenerationOutcome } from './generation';
import { IDENTITY_SYSTEM, NORMALIZE_SYSTEM, RESUME_SYSTEM, identityUser, normalizeUser, resumeUser } from './prompts';
import { addHistory, getResume, listRepoIndex, listResumes, newId, putResume } from './db';
import { loadGithubSettings, loadProfile, loadSkills, loadWorkLog } from './storage';
import { fetchRepositoryFiles } from './github';
import { progress, type JobEvent } from './messages';
import type {
  HistoryEntry,
  JobPost,
  NormalizedResume,
  Profile,
  Skills,
  TailoredResume,
  UploadedResume,
  WorkLogEntry,
} from './types';

const BUDGET = {
  job: 14000,
  workLog: 12000,
  resumes: 40000,
  github: 22000,
  repoFiles: 40000,
};

const PROGRESS_EVERY_MS = 20000;

interface GithubToolCall {
  action: string;
  repos?: { repo: string; paths?: string[] }[];
}

export async function startGeneration(
  job: JobPost,
  emit: (event: JobEvent) => void,
): Promise<void> {
  emit(progress('profile', 'Assembling your profile packet'));
  const packet = await buildPacket(job, emit);
  emit(progress('profile', `Packet assembled: ${packet.length.toLocaleString()} characters`));
  await saveRun({
    job,
    messages: [
      { role: 'system', content: RESUME_SYSTEM },
      { role: 'user', content: resumeUser(packet) },
    ],
    turn: 0,
    retries: 0,
    startedAt: Date.now(),
  });
}

export async function advanceGeneration(emit: (event: JobEvent) => void): Promise<GenerationOutcome> {
  const run = await loadRun();
  if (!run) return { kind: 'idle' };
  const retries = run.retries ?? 0;
  if (retries >= MAX_RETRIES) {
    await clearRun();
    throw new Error(
      `The model sent ${retries} replies that were not the resume JSON. The last one is in the log above.`,
    );
  }
  if (run.turn >= MAX_FETCH_TURNS) {
    await clearRun();
    throw new Error(`The model kept asking for repository files for ${MAX_FETCH_TURNS} turns without writing the resume.`);
  }
  emit(progress('generate', run.turn === 0 ? 'Writing the tailored resume' : `Model turn ${run.turn + 1}`));
  const raw = await chat({ messages: run.messages, temperature: 0.4, onDelta: writing(emit) });
  const parsed = tryParseRecord(raw);

  if (parsed?.action === 'fetch_github_details') {
    const call = parsed as unknown as GithubToolCall;
    const wanted = (call.repos ?? []).filter((repo) => repo?.repo);
    emit(progress('github', `Reading files from ${wanted.map((repo) => repo.repo).join(', ') || 'no repos'}`));
    const detail = await collectRepoDetails(wanted, (await loadGithubSettings()).pat);
    run.messages.push({ role: 'assistant', content: raw });
    run.messages.push({
      role: 'user',
      content: detail || 'Those files could not be read. Write the resume from the packet.',
    });
    run.turn += 1;
    await saveRun(run);
    return { kind: 'again' };
  }

  if (parsed && (Array.isArray(parsed.experience) || typeof parsed.summary === 'string')) {
    const entry: HistoryEntry = {
      id: newId(),
      createdAt: Date.now(),
      jobUrl: run.job.url,
      jobTitle: run.job.title,
      company: run.job.company,
      resume: sanitizeResume(parsed),
    };
    await addHistory(entry);
    await clearRun();
    emit(progress('done', 'Resume ready'));
    return { kind: 'done', entry };
  }

  emit(progress('generate', `Rejected reply, ${parsed ? 'wrong shape' : 'no JSON object'}: ${snippet(raw)}`));
  run.messages.push({ role: 'assistant', content: raw });
  run.messages.push({
    role: 'user',
    content: 'That reply was not the resume JSON object. Reply with the resume JSON only, no prose.',
  });
  run.turn += 1;
  run.retries = retries + 1;
  await saveRun(run);
  return { kind: 'again' };
}

const IDENTITY_KEYS: (keyof Profile)[] = [
  'fullName',
  'headline',
  'email',
  'phone',
  'location',
  'linkedin',
  'githubUrl',
  'portfolio',
];

const EMAIL_PATTERN = /[\w.+-]+@[\w-]+\.[\w-]+(?:\.[\w-]+)+/;

export async function extractIdentity(): Promise<Partial<Profile>> {
  const [resume] = await listResumes();
  if (!resume) throw new Error('Upload a resume first — there is nothing to read contact details from.');
  const found = await chatJson<Record<string, unknown>>({
    messages: [
      { role: 'system', content: IDENTITY_SYSTEM },
      { role: 'user', content: identityUser(clip(resume.rawText, 6000)) },
    ],
    temperature: 0,
  });
  const identity: Partial<Profile> = {};
  for (const key of IDENTITY_KEYS) {
    const value = found?.[key];
    if (typeof value === 'string' && value.trim()) identity[key] = value.trim().slice(0, 160);
  }
  const email = resume.rawText.match(EMAIL_PATTERN)?.[0];
  if (email) identity.email = email;
  if (!Object.keys(identity).length) {
    throw new Error(`No contact details could be read from ${resume.filename}.`);
  }
  return identity;
}

export async function normalizeUploadedResume(resumeId: string): Promise<UploadedResume> {
  const resume = await getResume(resumeId);
  if (!resume) throw new Error('That uploaded resume no longer exists.');
  const normalized = await chatJson<NormalizedResume>({
    messages: [
      { role: 'system', content: NORMALIZE_SYSTEM },
      { role: 'user', content: normalizeUser(clip(resume.rawText, 30000)) },
    ],
    temperature: 0.1,
  });
  const merged: UploadedResume = { ...resume, normalized: sanitizeNormalized(normalized) };
  await putResume(merged);
  return merged;
}

async function buildPacket(job: JobPost, emit: (event: JobEvent) => void): Promise<string> {
  const [profile, skills, workLog, resumes, repos, settings] = await Promise.all([
    loadProfile(),
    loadSkills(),
    loadWorkLog(),
    listResumes(),
    listRepoIndex(),
    loadGithubSettings(),
  ]);
  const active = resumes.filter((resume) => resume.active);
  const indexed = repos.filter((repo) => !settings.excluded.includes(repo.fullName));
  emit(progress('profile', `${active.length} uploaded resume(s), ${indexed.length} indexed repo(s)`));

  return [
    section('CANDIDATE', contactLines(profile)),
    section('SKILLS', skillLines(skills)),
    section('WORK LOG, NEWEST FIRST', clip(workLogLines(workLog), BUDGET.workLog)),
    section('UPLOADED RESUMES', clip(resumeLines(active), BUDGET.resumes)),
    section('GITHUB REPOSITORY INDEX', clip(repoLines(indexed), BUDGET.github)),
    section(
      'TARGET JOB',
      `Title: ${job.title || 'unknown'}\nCompany: ${job.company || 'unknown'}\nURL: ${job.url}\n\n${clip(job.text, BUDGET.job)}`,
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function section(title: string, body: string): string {
  return body.trim() ? `=== ${title} ===\n${body.trim()}` : '';
}

function contactLines(profile: Awaited<ReturnType<typeof loadProfile>>): string {
  return [
    profile.fullName,
    profile.headline,
    profile.email,
    profile.phone,
    profile.location,
    profile.linkedin && `LinkedIn: ${profile.linkedin}`,
    profile.githubUrl && `GitHub: ${profile.githubUrl}`,
    profile.portfolio && `Portfolio: ${profile.portfolio}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function skillLines(skills: Skills): string {
  return Object.entries(skills)
    .filter(([, items]) => items.length)
    .map(([category, items]) => `${category}: ${items.join(', ')}`)
    .join('\n');
}

function workLogLines(entries: WorkLogEntry[]): string {
  return entries
    .map((entry) => `- ${entry.text}${entry.tags.length ? ` [${entry.tags.join(', ')}]` : ''}`)
    .join('\n');
}

function resumeLines(resumes: UploadedResume[]): string {
  return resumes
    .map((resume) => {
      const body = resume.normalized
        ? JSON.stringify(resume.normalized)
        : resume.rawText;
      return `--- ${resume.filename} (${resume.kind}) ---\n${body}`;
    })
    .join('\n\n');
}

function repoLines(repos: Awaited<ReturnType<typeof listRepoIndex>>): string {
  return repos
    .map((repo) => {
      const lines = [
        `${repo.fullName} | ${repo.language || 'unknown'} | pushed ${repo.pushedAt.slice(0, 10)}`,
        repo.description && `about: ${repo.description}`,
        repo.topics.length && `topics: ${repo.topics.join(', ')}`,
        repo.readme && `readme: ${oneLine(repo.readme).slice(0, 700)}`,
        repo.manifests.length &&
          `manifests: ${repo.manifests.map((manifest) => manifest.path).join(', ')}`,
        repo.tree.length && `files: ${repo.tree.slice(0, 25).join(', ')}`,
      ].filter(Boolean);
      return lines.join('\n');
    })
    .join('\n\n');
}

async function collectRepoDetails(
  requested: { repo: string; paths?: string[] }[],
  pat: string,
): Promise<string> {
  const chunks: string[] = [];
  for (const item of requested.slice(0, 4)) {
    const files = await fetchRepositoryFiles(item.repo, item.paths ?? [], pat).catch(() => []);
    for (const file of files) chunks.push(`--- ${item.repo}:${file.path} ---\n${file.content}`);
  }
  return chunks.join('\n\n').slice(0, BUDGET.repoFiles);
}

function tryParseRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed = parseJsonLoose<unknown>(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function sanitizeResume(value: Record<string, unknown>): TailoredResume {
  return {
    headline: text(value.headline),
    summary: text(value.summary),
    skillGroups: objects(value.skillGroups)
      .slice(0, 5)
      .map((group) => ({ category: text(group.category), items: strings(group.items) }))
      .filter((group) => group.category || group.items.length),
    experience: objects(value.experience)
      .slice(0, 8)
      .map((role) => ({
        company: text(role.company),
        role: text(role.role),
        location: text(role.location),
        dates: text(role.dates),
        bullets: strings(role.bullets).slice(0, 5),
      })),
    projects: objects(value.projects)
      .slice(0, 4)
      .map((project) => ({
        name: text(project.name),
        url: text(project.url) || undefined,
        techStack: strings(project.techStack).slice(0, 8),
        bullets: strings(project.bullets).slice(0, 4),
      }))
      .filter((project) => project.name),
    education: objects(value.education)
      .slice(0, 4)
      .map((entry) => ({ school: text(entry.school), degree: text(entry.degree), dates: text(entry.dates) })),
  };
}

function sanitizeNormalized(value: NormalizedResume): NormalizedResume {
  return {
    roles: objects(value?.roles).map((role) => ({
      company: text(role.company),
      role: text(role.role),
      location: text(role.location),
      dates: text(role.dates),
      bullets: strings(role.bullets),
    })),
    education: objects(value?.education).map((entry) => ({
      school: text(entry.school),
      degree: text(entry.degree),
      dates: text(entry.dates),
    })),
    certifications: strings(value?.certifications),
    skills: strings(value?.skills),
  };
}

function objects(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => text(item)).filter(Boolean)
    : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function oneLine(value: string): string {
  return value.replace(/[#*`>|-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n[truncated]` : value;
}

function snippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  if (!flat) return 'empty reply';
  return flat.length > 220 ? `${flat.slice(0, 220)}…` : flat;
}

function writing(emit: (event: JobEvent) => void): (chars: number) => void {
  let lastAt = Date.now();
  return (chars) => {
    if (Date.now() - lastAt < PROGRESS_EVERY_MS) return;
    lastAt = Date.now();
    emit(progress('generate', `Model is writing — ${chars.toLocaleString()} characters so far`));
  };
}
