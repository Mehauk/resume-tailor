import { browser } from 'wxt/browser';
import { chat, parseJsonLoose, type ChatMessage } from './llm';
import { DOM_EXTRACT_SYSTEM, MAX_INSPECT_TURNS, domExtractUser, inspectUser } from './prompts';
import { newId } from './db';
import { collapseText, type PageMeta } from './skeleton';
import { progress } from './messages';
import type { ContentRequest, ContentResponse, JobEvent } from './messages';
import type { JobPost } from './types';

type DomAction =
  | { action: 'inspect'; selectors?: string[]; reason?: string }
  | {
      action: 'done';
      job_title_selector?: string;
      company_selector?: string;
      description_selectors?: string[];
      reason?: string;
    };

interface FrameSkeleton {
  frameId: number;
  skeleton: string;
  rootChars: number;
  meta: PageMeta;
}

const INSPECT_BUDGET = 12000;
const DESCRIPTION_BUDGET = 20000;
const MIN_DESCRIPTION_CHARS = 200;

export async function extractJobFromTab(options: {
  tabId: number;
  frames: number[];
  emit: (event: JobEvent) => void;
}): Promise<JobPost> {
  const { tabId, emit } = options;
  emit(progress('skeleton', 'Reading the page structure'));
  const { frames, failures, rootFailure } = await collectSkeletons(tabId, options.frames);
  const frame = frames[0];
  if (!frame) {
    throw new Error(unreadablePage(rootFailure, failures));
  }
  emit(
    progress(
      'skeleton',
      `Skeleton: ${frame.rootChars.toLocaleString()} chars across ${frames.length} frame${frames.length === 1 ? '' : 's'}`,
    ),
  );

  const messages: ChatMessage[] = [
    { role: 'system', content: DOM_EXTRACT_SYSTEM },
    { role: 'user', content: domExtractUser(frame.meta, frame.skeleton) },
  ];

  for (let turn = 1; turn <= MAX_INSPECT_TURNS + 1; turn += 1) {
    emit(progress('turn', `Model turn ${turn}`));
    if (turn === MAX_INSPECT_TURNS + 1) {
      messages.push({
        role: 'user',
        content:
          'This is your last turn. Do not inspect anything else. Reply with the done action now, choosing the largest container that holds the job description.',
      });
    }
    const raw = await chat({ messages, temperature: 0 });
    const action = readAction(raw);
    if (!action) {
      emit(progress('turn', `Turn ${turn} reply was not an action: ${raw.replace(/\s+/g, ' ').slice(0, 160)}`));
      messages.push({
        role: 'user',
        content: 'That reply was not one of the two JSON actions. Reply with a single JSON object only.',
      });
      continue;
    }
    messages.push({ role: 'assistant', content: raw });

    if (action.action === 'inspect') {
      const selectors = (action.selectors ?? []).filter(Boolean).slice(0, 3);
      if (!selectors.length) continue;
      emit(progress('inspect', `Inspecting ${selectors.join(', ')}`));
      const observed = await inspect(tabId, frame.frameId, selectors, INSPECT_BUDGET);
      messages.push({
        role: 'user',
        content: inspectUser(turn, observed || '[no text matched those selectors]'),
      });
      continue;
    }

    const description = await inspect(
      tabId,
      frame.frameId,
      (action.description_selectors ?? []).filter(Boolean),
      DESCRIPTION_BUDGET,
    );
    emit(
      progress(
        'extract',
        `Done proposed [${(action.description_selectors ?? []).join(' | ') || 'none'}] matched ${description.length} chars`,
      ),
    );
    if (description.length >= MIN_DESCRIPTION_CHARS) {
      const title = action.job_title_selector
        ? firstLine(await inspect(tabId, frame.frameId, [action.job_title_selector], 300))
        : '';
      const company = action.company_selector
        ? firstLine(await inspect(tabId, frame.frameId, [action.company_selector], 300))
        : '';
      emit(progress('extract', `Extracted ${description.length.toLocaleString()} characters`));
      return {
        id: newId(),
        url: frame.meta.url,
        pageTitle: frame.meta.title,
        title: title || firstLine(frame.meta.headings.join('\n')),
        company: company || frame.meta.siteName,
        text: description,
        extractedAt: Date.now(),
        via: 'ai',
      };
    }
    messages.push({
      role: 'user',
      content:
        'Those description selectors returned almost no text. Pick a larger container, or inspect again to confirm.',
    });
  }

  emit(progress('extract', 'Agent loop ended without a result, using the density heuristic'));
  const fallback = await send(tabId, frame.frameId, { type: 'FALLBACK', maxChars: DESCRIPTION_BUDGET });
  const text = fallback.text ?? '';
  if (text.length < MIN_DESCRIPTION_CHARS) {
    throw new Error('No readable job description was found on this page.');
  }
  return {
    id: newId(),
    url: frame.meta.url,
    pageTitle: frame.meta.title,
    title: firstLine(frame.meta.headings.join('\n')),
    company: frame.meta.siteName,
    text,
    extractedAt: Date.now(),
    via: 'heuristic',
  };
}

async function collectSkeletons(
  tabId: number,
  frames: number[],
): Promise<{ frames: FrameSkeleton[]; failures: string[]; rootFailure: string | null }> {
  const collected: FrameSkeleton[] = [];
  const failures: string[] = [];
  let rootFailure: string | null = null;
  for (const frameId of frames) {
    let failure = '';
    try {
      const response = await send(tabId, frameId, { type: 'SKELETON' });
      if (response.ok && response.skeleton && response.meta) {
        collected.push({
          frameId,
          skeleton: response.skeleton,
          rootChars: response.rootChars ?? 0,
          meta: response.meta,
        });
        continue;
      }
      failure =
        response.error ??
        `handled=${response.handled ?? 'none'} keys=${Object.keys(response).join('/')}`;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    failures.push(`frame ${frameId}: ${failure}`);
    if (frameId === 0) rootFailure = failure;
  }
  return { frames: collected.sort((a, b) => b.rootChars - a.rootChars), failures, rootFailure };
}

function unreadablePage(rootFailure: string | null, failures: string[]): string {
  const detail = rootFailure ?? failures.join('; ') ?? '';
  if (!detail) return 'No frame was available to read.';
  if (/receiving end|not ready|no receiver|Could not establish|disconnected/i.test(detail)) {
    return `The extension is not running in this tab (${detail}). Reload the job tab, then try again.`;
  }
  return `The page did not answer: ${detail}`;
}

async function inspect(tabId: number, frameId: number, selectors: string[], maxChars: number): Promise<string> {
  if (!selectors.length) return '';
  const response = await send(tabId, frameId, { type: 'INSPECT', selectors, maxChars }).catch(() => null);
  return response?.text ?? '';
}

async function send(
  tabId: number,
  frameId: number,
  request: ContentRequest,
): Promise<ContentResponse> {
  const response = (await browser.tabs.sendMessage(tabId, request, { frameId })) as ContentResponse;
  if (!response?.ok) throw new Error(response?.error ?? 'The page did not answer');
  return response;
}

function readAction(raw: string): DomAction | null {
  try {
    const parsed = parseJsonLoose<DomAction>(raw);
    return parsed && (parsed.action === 'inspect' || parsed.action === 'done') ? parsed : null;
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return collapseText(
    text
      .split('\n')
      .map((line) => line.replace(/^[-#*\s]+/, ''))
      .find((line) => line.trim().length > 2) ?? '',
  ).slice(0, 120);
}
