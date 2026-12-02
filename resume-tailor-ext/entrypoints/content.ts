import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { buildSkeleton } from '../lib/skeleton';
import { extractBySelectors, extractCleanText, findMainBlock } from '../lib/pageText';
import type { ContentRequest, ContentResponse } from '../lib/messages';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    browser.runtime.onMessage.addListener((request: ContentRequest) => respond(request));
    browser.runtime.sendMessage({ type: 'FRAME_READY' }).catch(() => undefined);
  },
});

async function respond(request: ContentRequest): Promise<ContentResponse> {
  const body = document.body;
  if (!body) return { ok: false, error: 'Frame has no body yet' };
  try {
    if (request.type === 'SKELETON') {
      const result = buildSkeleton(body);
      if (!result.skeleton) {
        return {
          ok: false,
          handled: request.type,
          error: `empty skeleton: ${result.rootChars} chars, ${result.nodeCount} nodes, ${
            body.children.length
          } body children (${result.dropped.pruned} tag-pruned, ${
            result.dropped.hidden
          } hidden), readyState ${document.readyState}`,
        };
      }
      return {
        ok: true,
        handled: request.type,
        skeleton: result.skeleton,
        rootChars: result.rootChars,
        nodeCount: result.nodeCount,
        meta: result.meta,
      };
    }
    if (request.type === 'INSPECT') {
      const { text, matched } = extractBySelectors(request.selectors, request.maxChars);
      return { ok: true, handled: request.type, text, matched };
    }
    if (request.type === 'FALLBACK') {
      const block = findMainBlock(body);
      return {
        ok: true,
        handled: request.type,
        text: extractCleanText(block, request.maxChars),
        matched: [describe(block)],
      };
    }
    return {
      ok: false,
      handled: String((request as { type?: unknown }).type ?? 'missing'),
      error: 'no handler for this request type',
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function describe(element: Element): string {
  const id = element.id ? `#${element.id}` : '';
  const classes = Array.from(element.classList).slice(0, 2).map((name) => `.${name}`).join('');
  return `${element.tagName.toLowerCase()}${id}${classes}`;
}
