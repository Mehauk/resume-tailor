import '../../styles/ui.css';
import { browser } from 'wxt/browser';
import {
  clearRepoIndex,
  deleteResume,
  listRepoIndex,
  listResumes,
  newId,
  putResume,
} from '../../lib/db';
import {
  DEFAULT_CONFIG,
  DEFAULT_GITHUB,
  DEFAULT_PROFILE,
  DEFAULT_SKILLS,
  SKILL_CATEGORIES,
  loadConfig,
  loadGithubSettings,
  loadProfile,
  loadSkills,
  loadWorkLog,
  saveConfig,
  saveGithubSettings,
  saveProfile,
  saveSkills,
  saveWorkLog,
} from '../../lib/storage';
import {
  button,
  card,
  chip,
  describe,
  fill,
  formatTime,
  labelled,
  logProgress,
  make,
  progressLog,
  runJob,
} from '../../lib/ui';
import type {
  GithubSettings,
  Profile,
  RepoIndexEntry,
  ServerConfig,
  SkillCategory,
  Skills,
  UploadedResume,
  WorkLogEntry,
} from '../../lib/types';

type Store = 'config' | 'github' | 'profile';

const PROFILE_LABELS: Record<keyof Profile, string> = {
  fullName: 'Full name',
  headline: 'Headline',
  email: 'Email',
  phone: 'Phone',
  location: 'Location',
  linkedin: 'LinkedIn',
  githubUrl: 'GitHub URL',
  portfolio: 'Portfolio URL',
};

const PROFILE_ORDER: (keyof Profile)[] = [
  'fullName',
  'headline',
  'email',
  'phone',
  'location',
  'linkedin',
  'githubUrl',
  'portfolio',
];

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Options root element is missing');

let config: ServerConfig = DEFAULT_CONFIG;
let profile: Profile = DEFAULT_PROFILE;
let skills: Skills = DEFAULT_SKILLS;
let workLog: WorkLogEntry[] = [];
let github: GithubSettings = DEFAULT_GITHUB;

const savedHint = make('span', 'muted small', '');
const connectionLog = progressLog();
const identityLog = progressLog();
const identityInputs = new Map<keyof Profile, HTMLInputElement>();
const resumeLog = progressLog();
const githubLog = progressLog();
const identityGrid = make('div', 'grid-two');
const skillsStack = make('div', 'stack');
const workList = make('div', 'list');
const resumeList = make('div', 'list');
const repoList = make('div', 'list');
const syncStatus = make('div', 'muted small', '');

const serverUrlInput = textField('config', 'serverUrl', () => config.serverUrl, 'http://10.0.0.68:8080');
const modelInput = textField('config', 'model', () => config.model, 'halogen-qwen3.8-flash-next');
const maxTokensInput = numberField(() => config.maxTokens);
const patInput = textField(
  'github',
  'pat',
  () => github.pat,
  'github_pat_… with read-only Metadata + Contents',
);
const usernameInput = textField('github', 'username', () => github.username, 'used only when no token is set');

const workInput = make('textarea', 'text-input');
workInput.placeholder = 'What did you build, ship or fix? Enter saves, Shift+Enter adds a line';
workInput.rows = 1;
const workTagsInput = make('input', 'text-input');
workTagsInput.placeholder = 'tags, comma separated';

const fileInput = make('input', 'text-input');
fileInput.type = 'file';
fileInput.multiple = true;
fileInput.accept = '.pdf,.docx,.md,.txt';
fileInput.hidden = true;

fill(
  root,
  buildMasthead(),
  buildConnectionCard(),
  buildIdentityCard(),
  card('Skills & technologies', skillsStack),
  buildWorkLogCard(),
  buildResumesCard(),
  buildGithubCard(),
);

void init();

function buildMasthead(): HTMLElement {
  const masthead = make('header', 'masthead');
  fill(
    masthead,
    make('h1', '', 'Profile & Resume Data'),
    make('span', 'badge', 'stored on this device only'),
  );
  return masthead;
}

function buildConnectionCard(): HTMLElement {
  return card(
    'Model server',
    labelled('halogen-flash-server URL', serverUrlInput, 'Applied to every request as soon as you leave the field'),
    labelled('Model', modelInput),
    labelled('Max tokens per reply', maxTokensInput),
    fill(
      make('div', 'row'),
      button('Test connection', 'primary', () => void testConnection()),
      savedHint,
    ),
    connectionLog.root,
  );
}

function buildIdentityCard(): HTMLElement {
  return card(
    'Identity',
    identityGrid,
    fill(make('div', 'row'), button('Fill from latest resume', 'primary', () => void fillIdentity())),
    identityLog.root,
  );
}

async function fillIdentity(): Promise<void> {
  identityLog.add('Reading your most recent resume');
  try {
    const event = await runJob({ type: 'EXTRACT_IDENTITY' }, (update) => logProgress(identityLog, update));
    if (event.type !== 'IDENTITY') return;
    const next: Profile = { ...profile };
    const filled: string[] = [];
    const kept: string[] = [];
    for (const key of PROFILE_ORDER) {
      const input = identityInputs.get(key);
      const value = event.profile[key];
      if (!input || !value) continue;
      if (input.value.trim()) {
        if (input.value.trim() !== value) kept.push(PROFILE_LABELS[key]);
        continue;
      }
      input.value = value;
      next[key] = value;
      filled.push(PROFILE_LABELS[key]);
    }
    profile = next;
    await saveProfile(profile);
    flashSaved();
    identityLog.add(filled.length ? `Filled ${filled.join(', ')}` : 'Nothing new to fill');
    if (kept.length) identityLog.add(`Left as you typed it: ${kept.join(', ')}`);
  } catch (error) {
    identityLog.add(describe(error));
  }
}

function buildWorkLogCard(): HTMLElement {
  workInput.addEventListener('input', () => autoGrow(workInput));
  workInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void addWorkEntry();
    }
  });
  const adder = make('div', 'field');
  fill(
    adder,
    workInput,
    workTagsInput,
    fill(make('div', 'row'), button('Add entry', 'primary', () => void addWorkEntry())),
  );
  return card('Work & accomplishment log', adder, workList);
}

function buildResumesCard(): HTMLElement {
  const dropZone = make('div', 'drop');
  fill(
    dropZone,
    make('div', '', 'Drop past resumes here — .pdf, .docx, .md or .txt, parsed on this machine'),
    button('Choose files', 'primary', () => fileInput.click()),
  );
  dropZone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropZone.classList.add('over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropZone.classList.remove('over');
    const files = event.dataTransfer?.files;
    if (files?.length) void addFiles(Array.from(files));
  });
  fileInput.addEventListener('change', () => {
    const files = fileInput.files ? Array.from(fileInput.files) : [];
    fileInput.value = '';
    if (files.length) void addFiles(files);
  });
  return card('Past resumes', dropZone, fileInput, resumeLog.root, resumeList);
}

function buildGithubCard(): HTMLElement {
  return card(
    'GitHub',
    labelled('Personal access token', patInput, 'Fine-grained, read-only Metadata + Contents is enough'),
    labelled('Username', usernameInput),
    fill(
      make('div', 'row'),
      button('Sync & index', 'primary', () => void syncGithub()),
      button('Forget cached repos', 'ghost danger', () => void forgetRepos()),
      syncStatus,
    ),
    githubLog.root,
    repoList,
  );
}

async function init(): Promise<void> {
  [config, profile, skills, workLog, github] = await Promise.all([
    loadConfig(),
    loadProfile(),
    loadSkills(),
    loadWorkLog(),
    loadGithubSettings(),
  ]);
  fill(
    identityGrid,
    ...PROFILE_ORDER.map((key) => {
      const input = textField('profile', key, () => profile[key]);
      identityInputs.set(key, input);
      return labelled(PROFILE_LABELS[key], input);
    }),
  );
  fill(skillsStack, ...SKILL_CATEGORIES.map((category) => skillField(category)));
  renderWorkLog();
  await renderResumes();
  await renderRepos();
}

function textField(store: Store, key: string, read: () => string, placeholder = ''): HTMLInputElement {
  const node = make('input', 'text-input');
  node.value = read();
  node.placeholder = placeholder;
  node.addEventListener('change', () => void persist(store, key, node.value.trim()));
  return node;
}

function numberField(read: () => number): HTMLInputElement {
  const node = make('input', 'text-input');
  node.type = 'number';
  node.value = String(read());
  node.addEventListener('change', () => {
    const value = Number(node.value);
    if (Number.isFinite(value) && value > 0) void persist('config', 'maxTokens', value);
  });
  return node;
}

async function persist(store: Store, key: string, value: string | number): Promise<void> {
  if (store === 'config') {
    config = { ...config, [key]: value };
    await saveConfig(config);
  } else if (store === 'github') {
    github = { ...github, [key]: value };
    await saveGithubSettings(github);
  } else {
    profile = { ...profile, [key]: value };
    await saveProfile(profile);
  }
  flashSaved();
}

function flashSaved(): void {
  savedHint.textContent = 'Saved';
  savedHint.className = 'ok small';
  setTimeout(() => {
    savedHint.textContent = '';
    savedHint.className = 'muted small';
  }, 1800);
}

async function testConnection(): Promise<void> {
  const url = serverUrlInput.value.trim();
  const origin = originOf(url);
  if (origin && !(await requestHostPermission(origin))) {
    connectionLog.add(`The browser did not grant ${origin}. Requests to it will be blocked.`);
  }
  connectionLog.add(`Contacting ${url}`);
  try {
    const event = await runJob({ type: 'TEST_CONNECTION', serverUrl: serverUrlInput.value.trim() }, (update) =>
      logProgress(connectionLog, update),
    );
    if (event.type === 'MODELS') {
      connectionLog.add(`Available models: ${event.models.join(', ') || 'none'}`);
      const first = event.models[0];
      if (first && !event.models.includes(modelInput.value.trim())) {
        modelInput.value = first;
        await persist('config', 'model', first);
      }
    }
  } catch (error) {
    connectionLog.add(describe(error));
  }
}

function originOf(url: string): string | null {
  try {
    return `${new URL(url).origin}/*`;
  } catch {
    return null;
  }
}

function requestHostPermission(origin: string): Promise<boolean> {
  try {
    return browser.permissions.request({ origins: [origin] });
  } catch {
    return Promise.resolve(false);
  }
}

function skillField(category: SkillCategory): HTMLElement {
  const chips = make('div', 'chips');
  const entry = make('input', 'text-input');
  entry.placeholder = `Add ${category.toLowerCase()} and press Enter`;
  const render = () =>
    fill(
      chips,
      ...skills[category].map((item, index) =>
        chip(item, () => {
          skills = { ...skills, [category]: skills[category].filter((_, position) => position !== index) };
          void saveSkills(skills);
          render();
        }),
      ),
    );
  entry.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ',') return;
    event.preventDefault();
    const value = entry.value.replace(/,/g, '').trim();
    entry.value = '';
    if (!value || skills[category].some((item) => item.toLowerCase() === value.toLowerCase())) return;
    skills = { ...skills, [category]: [...skills[category], value] };
    void saveSkills(skills);
    render();
  });
  render();
  const field = make('div', 'field');
  fill(field, make('span', 'field-label', category), chips, entry);
  return field;
}

function autoGrow(node: HTMLTextAreaElement): void {
  node.style.height = 'auto';
  node.style.height = `${node.scrollHeight}px`;
}

async function addWorkEntry(): Promise<void> {
  const text = workInput.value.trim();
  if (!text) return;
  workLog = [{ id: newId(), text, tags: splitTags(workTagsInput.value), createdAt: Date.now() }, ...workLog];
  workInput.value = '';
  workTagsInput.value = '';
  autoGrow(workInput);
  await saveWorkLog(workLog);
  renderWorkLog();
}

async function removeWorkEntry(id: string): Promise<void> {
  workLog = workLog.filter((entry) => entry.id !== id);
  await saveWorkLog(workLog);
  renderWorkLog();
}

function renderWorkLog(): void {
  fill(
    workList,
    ...(workLog.length
      ? workLog.map(workRow)
      : [make('div', 'muted small', 'Nothing logged yet. Newest entries appear at the top.')]),
  );
}

function workRow(entry: WorkLogEntry): HTMLElement {
  const row = make('div', 'list-item work-entry');
  const body = make('div', 'list-item-body');
  body.append(make('div', 'work-text', entry.text));
  if (entry.tags.length) {
    const chips = make('div', 'chips');
    fill(
      chips,
      ...entry.tags.map((tag) => chip(tag)),
    );
    body.append(chips);
  }
  body.append(make('div', 'muted small', formatTime(entry.createdAt)));
  const actions = make('div', 'row tight');
  fill(
    actions,
    button('Edit', 'ghost', () => fill(row, workRowEditor(entry))),
    button('Delete', 'ghost danger', () => void removeWorkEntry(entry.id)),
  );
  row.append(body, actions);
  return row;
}

function workRowEditor(entry: WorkLogEntry): DocumentFragment {
  const textInput = make('textarea', 'text-input');
  textInput.value = entry.text;
  const tagInput = make('input', 'text-input');
  tagInput.value = entry.tags.join(', ');
  const fragment = document.createDocumentFragment();
  fragment.append(
    textInput,
    tagInput,
    fill(
      make('div', 'row'),
      button('Save', 'primary', () => {
        entry.text = textInput.value.trim() || entry.text;
        entry.tags = splitTags(tagInput.value);
        void saveWorkLog(workLog).then(renderWorkLog);
      }),
      button('Cancel', 'ghost', renderWorkLog),
    ),
  );
  return fragment;
}

async function addFiles(files: File[]): Promise<void> {
  const { extractDocumentText } = await import('../../lib/parsers');
  for (const file of files) {
    try {
      resumeLog.add(`Parsing ${file.name}`);
      const { kind, rawText } = await extractDocumentText(file);
      await putResume({
        id: newId(),
        filename: file.name,
        kind,
        rawText,
        normalized: null,
        active: true,
        createdAt: Date.now(),
      });
      resumeLog.add(`${file.name}: ${rawText.length.toLocaleString()} characters`);
    } catch (error) {
      resumeLog.add(describe(error));
    }
  }
  await renderResumes();
}

async function renderResumes(): Promise<void> {
  const resumes = await listResumes();
  fill(
    resumeList,
    ...(resumes.length ? resumes.map(resumeRow) : [make('div', 'muted small', 'No resumes uploaded yet.')]),
  );
}

function resumeRow(resume: UploadedResume): HTMLElement {
  const row = make('div', 'list-item work-entry');
  const body = make('div', 'list-item-body');
  const heading = make('div', 'row tight');
  fill(
    heading,
    make('strong', 'truncate', resume.filename),
    make('span', 'badge', resume.kind),
    resume.normalized ? make('span', 'badge on', 'normalized') : make('span', 'badge', 'raw text'),
  );
  body.append(
    heading,
    make(
      'div',
      'muted small',
      `${resume.rawText.length.toLocaleString()} chars · ${formatTime(resume.createdAt)}`,
    ),
  );

  const details = make('details', 'raw');
  details.append(make('summary', 'muted small', 'Show extracted text'));
  details.append(make('pre', '', resume.rawText.slice(0, 4000)));
  body.append(details);

  const activeToggle = make('input', 'check');
  activeToggle.type = 'checkbox';
  activeToggle.checked = resume.active;
  activeToggle.addEventListener('change', async () => {
    await putResume({ ...resume, active: activeToggle.checked });
    await renderResumes();
  });
  const activeLabel = make('label', 'row tight');
  activeLabel.append(activeToggle, make('span', 'small', 'Active'));

  const normalizeButton = button('Normalize with AI', 'ghost', () => {
    normalizeButton.disabled = true;
    void runJob({ type: 'NORMALIZE_RESUME', resumeId: resume.id }, (update) => logProgress(resumeLog, update))
      .then(renderResumes)
      .catch((error) => {
        resumeLog.add(describe(error));
        normalizeButton.disabled = false;
      });
  });

  row.append(
    body,
    fill(
      make('div', 'row tight'),
      activeLabel,
      normalizeButton,
      button('Remove', 'ghost danger', async () => {
        await deleteResume(resume.id);
        await renderResumes();
      }),
    ),
  );
  return row;
}

async function syncGithub(): Promise<void> {
  githubLog.add('Sync started');
  try {
    const event = await runJob({ type: 'GITHUB_SYNC' }, (update) => logProgress(githubLog, update));
    if (event.type === 'REPO_INDEX') {
      githubLog.add(
        `Indexed ${event.count} repositor${event.count === 1 ? 'y' : 'ies'}${
          event.failed.length ? `, skipped ${event.failed.length}` : ''
        }`,
      );
    }
    github = await loadGithubSettings();
    await renderRepos();
  } catch (error) {
    githubLog.add(describe(error));
  }
}

async function forgetRepos(): Promise<void> {
  await clearRepoIndex();
  await renderRepos();
}

async function renderRepos(): Promise<void> {
  const repos = await listRepoIndex();
  syncStatus.textContent = github.lastSyncAt
    ? `Last sync ${formatTime(github.lastSyncAt)} · ${repos.length} repos known`
    : 'Never synced';
  fill(
    repoList,
    ...(repos.length
      ? repos.map(repoRow)
      : [make('div', 'muted small', 'No repositories cached yet. Sync to build the index the model reads from.')]),
  );
}

function repoRow(repo: RepoIndexEntry): HTMLElement {
  const check = make('input', 'check');
  check.type = 'checkbox';
  check.checked = !github.excluded.includes(repo.fullName);
  check.addEventListener('change', async () => {
    const excluded = new Set(github.excluded);
    if (check.checked) excluded.delete(repo.fullName);
    else excluded.add(repo.fullName);
    github = { ...github, excluded: [...excluded] };
    await saveGithubSettings(github);
  });
  const body = make('div', 'list-item-body');
  body.append(
    make('div', 'repo-name truncate', repo.fullName),
    make('div', 'muted small truncate', repo.description || repo.language || 'no description'),
  );
  return fill(
    make('div', 'list-item repo-row'),
    check,
    body,
    repo.syncedAt ? make('span', 'badge on', 'indexed') : make('span', 'badge', 'not indexed'),
  );
}

function splitTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}
