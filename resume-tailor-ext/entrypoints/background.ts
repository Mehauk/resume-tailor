import { defineBackground } from 'wxt/utils/define-background';
import { browser, type Browser } from 'wxt/browser';
import { JOB_PORT, failure, progress, type JobEvent, type JobRequest } from '../lib/messages';
import { extractJobFromTab } from '../lib/domLoop';
import { extractIdentity, generateResume, normalizeUploadedResume } from '../lib/generate';
import { listServerModels } from '../lib/llm';
import { indexRepository, listRepositories, mapWithLimit } from '../lib/github';
import { loadGithubSettings, saveGithubSettings } from '../lib/storage';
import { newId, putJob, putRepoIndex } from '../lib/db';
import { beginActivity, endActivity, heartbeat, noteActivity, outcomeOf, requestLabel } from '../lib/activity';
import type { JobPost } from '../lib/types';

type ExtensionPort = Browser.runtime.Port;

const OPTIONS_MENU_ID = 'resume-tailor-options';
const ANONYMOUS_REPO_LIMIT = 12;
const WORKER_KEEPALIVE_MS = 15000;
const MAX_FRAMES = 8;

interface FrameShape {
  frameId: number;
  parentFrameId: number;
}

const framesByTab = new Map<number, Set<number>>();

export default defineBackground(() => {
  const registerMenu = () =>
    browser.contextMenus
      .removeAll()
      .then(() =>
        browser.contextMenus.create({
          id: OPTIONS_MENU_ID,
          title: 'Open Profile & Resume Data',
          contexts: ['action'],
        }),
      )
      .catch(() => undefined);

  browser.runtime.onInstalled.addListener(registerMenu);
  browser.runtime.onStartup.addListener(registerMenu);

  browser.contextMenus.onClicked.addListener((info) => {
    if (info.menuItemId === OPTIONS_MENU_ID) browser.runtime.openOptionsPage();
  });

  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if ((message as { type?: string })?.type !== 'FRAME_READY') return false;
    const tabId = sender.tab?.id;
    if (tabId === undefined) return false;
    const frames = framesByTab.get(tabId) ?? new Set<number>();
    frames.add(sender.frameId ?? 0);
    framesByTab.set(tabId, frames);
    return false;
  });

  browser.tabs.onRemoved.addListener((tabId) => framesByTab.delete(tabId));

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== JOB_PORT) return;
    port.onMessage.addListener((request: JobRequest) => {
      void execute(port, request);
    });
  });
});

async function execute(port: ExtensionPort, request: JobRequest): Promise<void> {
  await beginActivity(request.type, requestLabel(request));
  const keepalive = setInterval(() => void heartbeat(), WORKER_KEEPALIVE_MS);
  let outcome = 'Finished';
  const emit = (event: JobEvent): void => {
    post(port, event);
    if (event.type === 'PROGRESS') {
      void noteActivity(event.message);
      outcome = event.message;
      return;
    }
    outcome = outcomeOf(event) ?? outcome;
  };
  try {
    await run(request, emit);
    await endActivity('done', outcome);
  } catch (error) {
    await endActivity('error', failure(error).message);
    post(port, failure(error));
  } finally {
    clearInterval(keepalive);
  }
}

async function run(request: JobRequest, emit: (event: JobEvent) => void): Promise<void> {
  if (request.type === 'EXTRACT_JOB') {
    const job = await extractJobFromTab({
      tabId: request.tabId,
      frames: await framesFor(request.tabId),
      emit,
    });
    await putJob(job);
    emit({ type: 'JOB', job });
    return;
  }

  if (request.type === 'GENERATE') {
    const job: JobPost = {
      id: newId(),
      url: request.jobUrl,
      pageTitle: '',
      title: request.jobTitle,
      company: request.company,
      text: request.jobText,
      extractedAt: Date.now(),
      via: 'manual',
    };
    const entry = await generateResume({ job, emit });
    emit({ type: 'RESUME', historyId: entry.id, resume: entry.resume });
    await browser.tabs.create({ url: `${browser.runtime.getURL('/preview.html')}?id=${entry.id}` });
    return;
  }

  if (request.type === 'TEST_CONNECTION') {
    emit(progress('profile', `Contacting ${request.serverUrl}`));
    emit({ type: 'MODELS', models: await listServerModels(request.serverUrl) });
    return;
  }

  if (request.type === 'EXTRACT_IDENTITY') {
    emit(progress('profile', 'Reading the most recent uploaded resume'));
    emit({ type: 'IDENTITY', profile: await extractIdentity() });
    return;
  }

  if (request.type === 'NORMALIZE_RESUME') {
    emit(progress('profile', 'Normalizing the uploaded resume'));
    const resume = await normalizeUploadedResume(request.resumeId);
    emit(progress('done', `${resume.filename} parsed into ${resume.normalized?.roles.length ?? 0} role(s)`));
    return;
  }

  if (request.type === 'GITHUB_SYNC') {
    emit({ type: 'REPO_INDEX', ...(await syncGithub(emit)) });
    return;
  }
}

async function syncGithub(
  emit: (event: JobEvent) => void,
): Promise<{ count: number; failed: string[] }> {
  const settings = await loadGithubSettings();
  if (!settings.pat && !settings.username) {
    throw new Error('Add a GitHub token or a username before syncing.');
  }
  emit(progress('github', settings.pat ? 'Fetching your repositories' : `Fetching ${settings.username}'s repositories`));
  let summaries = await listRepositories(settings.pat, settings.username);
  if (!settings.pat && summaries.length > ANONYMOUS_REPO_LIMIT) {
    emit(
      progress(
        'github',
        `No token set, indexing only the ${ANONYMOUS_REPO_LIMIT} most recent repos. Add a token for full access.`,
      ),
    );
    summaries = summaries.slice(0, ANONYMOUS_REPO_LIMIT);
  }

  const excluded = new Set(settings.excluded);
  await putRepoIndex(
    summaries.map((summary) => ({ ...summary, readme: '', manifests: [], tree: [], syncedAt: 0 })),
  );

  const included = summaries.filter((summary) => !excluded.has(summary.fullName));
  const failed: string[] = [];
  let done = 0;
  emit(progress('github', `Indexing ${included.length} repositor${included.length === 1 ? 'y' : 'ies'}`));

  await mapWithLimit(included, 3, async (summary) => {
    try {
      if (summary.size === 0) {
        await putRepoIndex([{ ...summary, readme: '', manifests: [], tree: [], syncedAt: Date.now() }]);
      } else {
        await putRepoIndex([await indexRepository(summary, settings.pat)]);
      }
    } catch {
      failed.push(summary.fullName);
    }
    done += 1;
    if (done % 5 === 0 || done === included.length) {
      emit(progress('github', `Indexed ${done} of ${included.length}`));
    }
  });

  const owner = settings.username || summaries[0]?.fullName.split('/')[0] || '';
  await saveGithubSettings({ ...settings, username: owner, lastSyncAt: Date.now() });
  if (failed.length) emit(progress('github', `Skipped ${failed.length} repo(s) GitHub would not read`));
  return { count: included.length - failed.length, failed };
}

async function framesFor(tabId: number): Promise<number[]> {
  const result = await browser.webNavigation.getAllFrames({ tabId }).catch(() => null);
  return [...new Set([0, ...topLevelFrameIds(result), ...(framesByTab.get(tabId) ?? [])])];
}

function topLevelFrameIds(result: unknown): number[] {
  const list = Array.isArray(result)
    ? (result as FrameShape[])
    : ((result as { frames?: FrameShape[] } | null)?.frames ?? []);
  return list
    .filter((frame) => typeof frame?.frameId === 'number' && (frame.frameId === 0 || frame.parentFrameId === 0))
    .map((frame) => frame.frameId)
    .slice(0, MAX_FRAMES);
}

function post(port: ExtensionPort, event: JobEvent): void {
  try {
    port.postMessage(event);
  } catch {
    return;
  }
}
