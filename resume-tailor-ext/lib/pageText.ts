import { collapseText } from './skeleton';

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'template']);

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const INLINE_TAGS = new Set([
  'span',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'a',
  'code',
  'sub',
  'sup',
  'small',
  'mark',
  'abbr',
  'time',
  'font',
  'wbr',
  'br',
]);

const STRUCTURAL_TAGS = new Set([
  'div',
  'section',
  'article',
  'main',
  'aside',
  'ul',
  'ol',
  'dl',
  'table',
  'tbody',
  'thead',
  'tfoot',
  'form',
  'figure',
  'hgroup',
]);

const BLOCK_SELECTOR = 'p, li, div, section, article, main, ul, ol, table, tr, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, dd, dt';

export function querySafe(selector: string, root: ParentNode = document): Element | null {
  try {
    return root.querySelector(selector);
  } catch {
    return null;
  }
}

export function queryAllSafe(selectors: string[], root: ParentNode = document): Element[] {
  const found: Element[] = [];
  for (const selector of selectors) {
    try {
      found.push(...Array.from(root.querySelectorAll(selector)));
    } catch {
      continue;
    }
  }
  return found;
}

export function extractBySelectors(
  selectors: string[],
  maxChars: number,
): { text: string; matched: string[] } {
  const matched: string[] = [];
  const kept: Element[] = [];
  for (const selector of selectors) {
    const elements = queryAllSafe([selector]);
    if (!elements.length) continue;
    matched.push(selector);
    for (const element of elements) {
      if (kept.some((other) => other.contains(element))) continue;
      for (let index = kept.length - 1; index >= 0; index -= 1) {
        const other = kept[index];
        if (other && element.contains(other)) kept.splice(index, 1);
      }
      kept.push(element);
    }
  }
  const blocks = kept.map((element) => extractCleanText(element, maxChars)).filter(Boolean);
  return { text: joinBlocks(blocks, maxChars), matched };
}

export function extractCleanText(root: Element, maxChars: number): string {
  if (!root.querySelector(BLOCK_SELECTOR) && !STRUCTURAL_TAGS.has(root.tagName.toLowerCase())) {
    return joinBlocks([inlineText(root)], maxChars);
  }
  const lines: string[] = [];
  const seen = new Set<string>();
  const push = (line: string) => {
    const value = line.trim();
    if (value.length < 2) return;
    const key = value.toLowerCase();
    if (value.length > 12 && seen.has(key)) return;
    seen.add(key);
    lines.push(value);
  };

  const consumed = new WeakSet<Element>();
  visit(root, (element) => {
    if (consumed.has(element)) return;
    const tag = element.tagName.toLowerCase();
    if (HEADING_TAGS.has(tag)) {
      push(`${'#'.repeat(Number(tag[1]))} ${inlineText(element)}`);
      return;
    }
    if (tag === 'li') {
      const text = inlineText(element);
      if (text) push(`- ${text}`);
      return;
    }
    if (tag === 'tr') {
      const cells = Array.from(element.children).filter((cell) =>
        ['td', 'th'].includes(cell.tagName.toLowerCase()),
      );
      const texts = cells.map((cell) => {
        consumed.add(cell);
        return inlineText(cell);
      });
      const row = texts.filter(Boolean).join(' | ');
      if (row) push(row);
      return;
    }
    if (tag === 'pre') {
      const raw = element.textContent ?? '';
      for (const line of raw.split('\n')) push(line);
      return;
    }
    if (tag === 'td' || tag === 'th' || tag === 'dt' || tag === 'dd' || tag === 'figcaption' || tag === 'blockquote' || tag === 'p') {
      push(inlineText(element));
      return;
    }
    if (STRUCTURAL_TAGS.has(tag)) {
      if (element.querySelector(BLOCK_SELECTOR)) return;
      push(inlineText(element));
    }
  });

  return joinBlocks(lines, maxChars);
}

function visit(root: Element, handle: (element: Element) => void): void {
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (SKIP_TAGS.has(element.tagName.toLowerCase())) continue;
    handle(element);
  }
}

function inlineText(element: Element): string {
  let text = '';
  for (const child of Array.from(element.childNodes)) {
    if (child instanceof Text) text += child.textContent ?? '';
    else if (child instanceof Element) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') text += ' ';
      else if (INLINE_TAGS.has(tag)) text += inlineText(child);
    }
  }
  return collapseText(text);
}

function joinBlocks(lines: string[], maxChars: number): string {
  const out: string[] = [];
  let total = 0;
  for (const line of lines) {
    total += line.length + 1;
    if (total > maxChars) {
      out.push('[content truncated]');
      break;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}

const JD_MARKERS = [
  '[itemprop="description"]',
  '[itemprop="articleBody"]',
  '#job-description',
  '.job-description',
  '#job-desc',
  '.job-description-text',
];

const PAGE_MARKERS = ['main', 'article', '[role="main"]', '#content', '#main-content'];

const MIN_BLOCK_CHARS = 400;

export function findMainBlock(root: Element): Element {
  return (
    densest(queryAllSafe(JD_MARKERS, root)) ??
    densest(queryAllSafe(PAGE_MARKERS, root)) ??
    densest(Array.from(root.querySelectorAll('div, section, article'))) ??
    root
  );
}

function densest(candidates: Element[]): Element | null {
  let best: Element | null = null;
  let bestScore = 0;
  for (const element of candidates) {
    const chars = (element.textContent ?? '').trim().length;
    if (chars < MIN_BLOCK_CHARS) continue;
    const blocks = element.querySelectorAll('p, li').length;
    const score = chars + blocks * 60;
    if (score > bestScore) {
      bestScore = score;
      best = element;
    }
  }
  return best;
}
