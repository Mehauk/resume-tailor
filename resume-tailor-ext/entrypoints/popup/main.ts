import '../../styles/ui.css';
import { browser } from 'wxt/browser';
import { listHistory, listJobs } from '../../lib/db';
import { loadConfig, loadDraft, saveDraft, type PopupDraft } from '../../lib/storage';
import {
  button,
  card,
  describe,
  fill,
  formatTime,
  labelled,
  make,
  progressLog,
  runJob,
} from '../../lib/ui';
import { isRunning, loadActivity, type ActivityState } from '../../lib/activity';
import type { JobPost } from '../../lib/types';

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Popup root element is missing');

const DRAFT_DEBOUNCE_MS = 250;
const POPUP_KINDS = new Set(['EXTRACT_JOB', 'GENERATE']);
const WATCH_INTERVAL_MS = 10000;

const modelBadge = make('span', 'badge', 'connecting');
const hostLine = make('div', 'muted small truncate', 'Reading the active tab…');
const titleInput = make('input', 'text-input');
const companyInput = make('input', 'text-input');
const jobText = make('textarea', 'job-text');
const statusLine = make('div', 'status');
const historyList = make('div', 'list');
const extractLog = progressLog();
const generateLog = progressLog();
const extractButton = button('Extract job from this tab', 'primary', () => void extract());
const generateButton = button('Generate tailored resume', 'primary', () => void generate());
const optionsButton = button('Profile & resume data', 'ghost', () => void browser.runtime.openOptionsPage());

let jobUrl = '';
let jobExtractedAt = 0;
let draftSavedAt = 0;
let activityKind = '';
let activityStartedAt = 0;
let shownLines = 0;
let lastActivity: ActivityState | null = null;
let draftTimer: ReturnType<typeof setTimeout> | undefined;

const masthead = make('header', 'masthead');
fill(masthead, make('h1', '', 'Resume Tailor'), modelBadge);

for (const field of [titleInput, companyInput, jobText]) {
  field.addEventListener('input', scheduleDraft);
  field.addEventListener('change', () => void persistDraft());
}
window.addEventListener('pagehide', () => void persistDraft());

fill(
  root,
  masthead,
  card(
    'Job posting',
    hostLine,
    extractButton,
    extractLog.root,
    labelled('Title', titleInput),
    labelled('Company', companyInput),
    labelled('Description', jobText, 'Edit anything here before generating'),
  ),
  card('Tailored resume', generateButton, generateLog.root, statusLine),
  card('Recent resumes', historyList),
  fill(make('footer', 'row'), optionsButton),
);

void init();

async function init(): Promise<void> {
  const config = await loadConfig().catch(() => null);
  modelBadge.textContent = config?.model ?? 'offline';
  const tab = await activeTab();
  if (tab?.url) hostLine.textContent = hostOf(tab.url) ?? tab.url;

  const draft = await loadDraft();
  const [latestJob] = await listJobs(1);
  if (draft && (!latestJob || draft.savedAt > latestJob.extractedAt)) {
    applyDraft(draft);
    if (latestJob && draft.text !== latestJob.text) setStatus('Restored your last edit of this posting.');
  } else if (latestJob) {
    applyJob(latestJob);
  }

  await renderHistory();
  const activity = await loadActivity();
  if (activity) applyActivity(activity);
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const update = changes.activity?.newValue as ActivityState | undefined;
    if (!update) return;
    applyActivity(update);
    if (update.status !== 'running') void refreshFromStore();
  });
  setInterval(() => {
    if (!isRunning(lastActivity)) return;
    void loadActivity().then((latest) => latest && applyActivity(latest));
  }, WATCH_INTERVAL_MS);
}

async function extract(): Promise<void> {
  const tab = await activeTab();
  if (!tab?.id) return setStatus('Open the job page in this window first.', true);
  setBusy(true);
  try {
    const event = await runJob({ type: 'EXTRACT_JOB', tabId: tab.id }, () => undefined);
    if (event.type === 'JOB') {
      applyJob(event.job);
      setStatus(
        event.job.via === 'heuristic'
          ? 'Extracted with the density fallback. Check the text before generating.'
          : `Extracted ${event.job.text.length.toLocaleString()} characters.`,
      );
    }
  } catch (error) {
    setStatus(describe(error), true);
  } finally {
    setBusy(false);
  }
}

async function generate(): Promise<void> {
  const text = jobText.value.trim();
  if (text.length < 120) return setStatus('Extract or paste a job description first.', true);
  setBusy(true);
  try {
    const event = await runJob(
      {
        type: 'GENERATE',
        jobText: text,
        jobUrl,
        jobTitle: titleInput.value.trim(),
        company: companyInput.value.trim(),
      },
      () => undefined,
      { tolerateDisconnect: true },
    );
    if (!event) return setStatus('Still running in the background. The preview opens on its own.');
    if (event.type === 'STARTED') {
      setStatus('Writing in a background window. The preview opens when it is ready.');
      return;
    }
    setBusy(false);
    if (event.type === 'RESUME') {
      setStatus('Preview opened in a new tab.');
      await renderHistory();
    }
  } catch (error) {
    setStatus(describe(error), true);
    setBusy(false);
  }
}

function applyJob(job: JobPost): void {
  jobUrl = job.url;
  jobExtractedAt = job.extractedAt;
  titleInput.value = job.title;
  companyInput.value = job.company;
  jobText.value = job.text;
  if (job.url) hostLine.textContent = hostOf(job.url) ?? job.url;
  void persistDraft();
}

function applyDraft(draft: PopupDraft): void {
  draftSavedAt = draft.savedAt;
  jobUrl = draft.url;
  titleInput.value = draft.title;
  companyInput.value = draft.company;
  jobText.value = draft.text;
  if (draft.url) hostLine.textContent = hostOf(draft.url) ?? draft.url;
}

function scheduleDraft(): void {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => void persistDraft(), DRAFT_DEBOUNCE_MS);
}

async function persistDraft(): Promise<void> {
  clearTimeout(draftTimer);
  draftSavedAt = Date.now();
  await saveDraft({
    url: jobUrl,
    title: titleInput.value,
    company: companyInput.value,
    text: jobText.value,
    savedAt: draftSavedAt,
  });
}

function applyActivity(activity: ActivityState): void {
  if (!POPUP_KINDS.has(activity.kind)) return;
  lastActivity = activity;
  if (activity.startedAt !== activityStartedAt || activity.kind !== activityKind) {
    activityKind = activity.kind;
    activityStartedAt = activity.startedAt;
    shownLines = 0;
    extractLog.root.replaceChildren();
    generateLog.root.replaceChildren();
  }
  const log = activity.kind === 'GENERATE' ? generateLog : extractLog;
  for (const line of activity.lines.slice(shownLines)) log.add(line.message);
  shownLines = activity.lines.length;

  const running = isRunning(activity);
  const last = activity.lines.at(-1)?.message ?? activity.detail;
  setBusy(running);
  if (activity.status === 'error') setStatus(last, true);
  else if (running) setStatus(`${last} — closing this popup will not stop it.`);
  else setStatus(last);
}

async function refreshFromStore(): Promise<void> {
  const [latestJob] = await listJobs(1);
  if (latestJob && latestJob.extractedAt > jobExtractedAt && latestJob.extractedAt >= draftSavedAt) {
    applyJob(latestJob);
  }
  await renderHistory();
}

async function renderHistory(): Promise<void> {
  const entries = await listHistory(6);
  if (!entries.length) {
    fill(historyList, make('div', 'muted small', 'Nothing generated yet.'));
    return;
  }
  fill(
    historyList,
    ...entries.map((entry) => {
      const item = make('div', 'list-item history-item');
      const body = make('div', 'list-item-body');
      body.append(
        make('div', 'truncate', entry.jobTitle || entry.resume.headline || 'Untitled resume'),
        make('div', 'muted small truncate', `${entry.company || 'unknown'} · ${formatTime(entry.createdAt)}`),
      );
      item.append(body, make('span', 'badge', 'open'));
      item.addEventListener('click', () => {
        void browser.tabs.create({ url: `${browser.runtime.getURL('/preview.html')}?id=${entry.id}` });
      });
      return item;
    }),
  );
}

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function setBusy(busy: boolean): void {
  extractButton.disabled = busy;
  generateButton.disabled = busy;
}

function setStatus(text: string, bad = false): void {
  statusLine.textContent = text;
  statusLine.className = `status ${bad ? 'bad' : 'ok'}`;
}
