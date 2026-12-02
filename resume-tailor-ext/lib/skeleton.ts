export interface PageMeta {
  url: string;
  title: string;
  siteName: string;
  headings: string[];
}

export interface SkeletonResult {
  skeleton: string;
  rootChars: number;
  nodeCount: number;
  dropped: DropCounts;
  meta: PageMeta;
}

export interface DropCounts {
  hidden: number;
  pruned: number;
}

interface SkeletonNode {
  element: Element;
  tag: string;
  id: string;
  classes: string[];
  role: string;
  label: string;
  itemprop: string;
  headingHint: string;
  chars: number;
  blocks: number;
  children: SkeletonNode[];
  xid: number;
}

const PRUNED_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'math',
  'img',
  'video',
  'audio',
  'source',
  'track',
  'picture',
  'canvas',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'map',
  'area',
  'head',
  'meta',
  'link',
  'title',
  'base',
  'br',
  'hr',
  'wbr',
  'input',
  'textarea',
  'select',
  'option',
  'optgroup',
  'button',
  'form',
  'label',
  'dialog',
  'header',
  'footer',
  'nav',
]);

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
  'label',
  'wbr',
]);

const TEXT_BLOCK_TAGS = new Set(['p', 'li', 'dd', 'figcaption', 'blockquote', 'pre', 'td', 'th']);

const UTILITY_HEADS = new Set([
  'sm',
  'md',
  'lg',
  'xl',
  '2xl',
  '3xl',
  'hover',
  'focus',
  'active',
  'group',
  'peer',
  'dark',
  'print',
  'first',
  'last',
  'odd',
  'even',
  'before',
  'after',
  'p',
  'px',
  'py',
  'pt',
  'pb',
  'pl',
  'pr',
  'm',
  'mx',
  'my',
  'mt',
  'mb',
  'ml',
  'mr',
  'w',
  'h',
  'max',
  'min',
  'text',
  'bg',
  'border',
  'rounded',
  'shadow',
  'ring',
  'outline',
  'opacity',
  'font',
  'leading',
  'tracking',
  'flex',
  'grid',
  'gap',
  'space',
  'items',
  'justify',
  'content',
  'order',
  'col',
  'row',
  'z',
  'top',
  'left',
  'right',
  'bottom',
  'inset',
  'overflow',
  'whitespace',
  'cursor',
  'transition',
  'duration',
  'transform',
  'scale',
  'rotate',
  'translate',
  'animate',
  'pointer',
  'select',
  'list',
  'table',
  'block',
  'inline',
  'absolute',
  'relative',
  'fixed',
  'sticky',
  'hidden',
  'sr',
  'divide',
  'backdrop',
  'appearance',
  'fill',
  'stroke',
  'underline',
  'object',
  'aspect',
  'line',
  'scroll',
  'snap',
  'touch',
  'resize',
  'float',
  'is',
  'has',
  'not',
  'data',
  'aria',
]);

const MAX_SKELETON_CHARS = 24000;

export function collectPageMeta(): PageMeta {
  const headings: string[] = [];
  for (const element of Array.from(document.querySelectorAll('h1, h2'))) {
    const text = collapseText(element.textContent ?? '');
    if (text.length > 2 && text.length < 160 && !headings.includes(text)) headings.push(text);
    if (headings.length >= 8) break;
  }
  return {
    url: location.href,
    title: collapseText(document.title),
    siteName: collapseText(
      metaContent('og:site_name') || metaContent('application-name') || metaContent('twitter:site'),
    ),
    headings,
  };
}

function metaContent(name: string): string {
  const selector = name.includes(':')
    ? `meta[property="${name}"], meta[name="${name}"]`
    : `meta[name="${name}"]`;
  return document.querySelector(selector)?.getAttribute('content') ?? '';
}

export function buildSkeleton(root: HTMLElement): SkeletonResult {
  const meta = collectPageMeta();
  const strict = renderSkeleton(root, false);
  if (strict.skeleton) return { ...strict, meta };
  const loose = renderSkeleton(root, true);
  return { ...loose, meta, dropped: strict.dropped };
}

function renderSkeleton(root: HTMLElement, allowHidden: boolean): Omit<SkeletonResult, 'meta'> {
  const dropped: DropCounts = { hidden: 0, pruned: 0 };
  const built = buildNode(root, 0, allowHidden, dropped);
  const rootChars = built?.chars ?? 0;
  let nodes = built ? [built] : [];
  let rendered = renderNodes(nodes);
  let floor = 0;
  while (rendered.length > MAX_SKELETON_CHARS && floor < rootChars / 2) {
    floor = Math.max(floor + 40, Math.round(rootChars * 0.02));
    nodes = nodes.map((node) => pruneBySize(node, floor)).filter((node): node is SkeletonNode => !!node);
    rendered = renderNodes(nodes);
  }
  let xid = 0;
  const counted = assignIds(nodes, () => (xid += 1));
  return {
    skeleton: renderNodes(counted),
    rootChars,
    nodeCount: xid,
    dropped,
  };
}

function buildNode(
  element: Element,
  depth: number,
  allowHidden: boolean,
  dropped: DropCounts,
): SkeletonNode | null {
  const tag = element.tagName.toLowerCase();
  if (PRUNED_TAGS.has(tag)) {
    dropped.pruned += 1;
    return null;
  }
  if (depth > 0 && !allowHidden && !isVisible(element)) {
    dropped.hidden += 1;
    return null;
  }

  const children: SkeletonNode[] = [];
  for (const child of Array.from(element.children)) {
    const built = buildNode(child, depth + 1, allowHidden, dropped);
    if (built) children.push(built);
  }

  const ownText = collapseText(ownTextOf(element));
  const chars = ownText.length + children.reduce((total, child) => total + child.chars, 0);
  const blocks =
    (TEXT_BLOCK_TAGS.has(tag) ? 1 : 0) + children.reduce((total, child) => total + child.blocks, 0);

  if (chars === 0 && children.length === 0) return null;

  const semantic = isSemanticTag(tag);
  const onlyChild = children[0];
  if (children.length === 1 && onlyChild && ownText.length === 0 && !semantic) {
    return { ...onlyChild, chars, blocks };
  }

  return {
    element,
    tag,
    id: element.id || '',
    classes: usefulClasses(element),
    role: element.getAttribute('role') ?? '',
    label: collapseText(element.getAttribute('aria-label') ?? '').slice(0, 60),
    itemprop: element.getAttribute('itemprop') ?? '',
    headingHint: /^h[1-6]$/.test(tag) ? ownText.slice(0, 70) : '',
    chars,
    blocks,
    children,
    xid: 0,
  };
}

function isSemanticTag(tag: string): boolean {
  return (
    tag === 'main' ||
    tag === 'article' ||
    tag === 'section' ||
    tag === 'aside' ||
    tag === 'li' ||
    tag === 'ul' ||
    tag === 'ol' ||
    tag === 'table' ||
    tag === 'tbody' ||
    tag === 'tr' ||
    tag === 'td' ||
    tag === 'th' ||
    tag === 'dl' ||
    tag === 'dt' ||
    tag === 'dd' ||
    /^h[1-6]$/.test(tag)
  );
}

function isVisible(element: Element): boolean {
  if (element.getAttribute('aria-hidden') === 'true') return false;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (style.position === 'absolute' && (style.width === '1px' || style.height === '1px')) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function ownTextOf(element: Element): string {
  let text = '';
  for (const child of Array.from(element.childNodes)) {
    if (child instanceof Text) text += child.textContent ?? '';
    else if (child instanceof Element && INLINE_TAGS.has(child.tagName.toLowerCase())) {
      text += ownTextOf(child);
    }
  }
  return text;
}

function usefulClasses(element: Element): string[] {
  const kept: string[] = [];
  for (const name of Array.from(element.classList)) {
    if (isUtilityClass(name)) continue;
    kept.push(name);
    if (kept.length >= 3) break;
  }
  return kept;
}

function isUtilityClass(name: string): boolean {
  if (!name || name.length > 24) return true;
  if (!/^[\w-]+$/.test(name)) return true;
  if (/^\d/.test(name)) return true;
  return UTILITY_HEADS.has(name.split('-')[0] ?? name);
}

function pruneBySize(node: SkeletonNode, floor: number): SkeletonNode | null {
  if (node.chars < floor && !node.id && !node.itemprop && !isSemanticTag(node.tag)) return null;
  const children = node.children
    .map((child) => pruneBySize(child, floor))
    .filter((child): child is SkeletonNode => !!child);
  return { ...node, children };
}

function assignIds(nodes: SkeletonNode[], next: () => number): SkeletonNode[] {
  return nodes.map((node) => {
    const xid = next();
    node.element.setAttribute('data-xid', String(xid));
    return { ...node, xid, children: assignIds(node.children, next) };
  });
}

function renderNodes(nodes: SkeletonNode[]): string {
  const lines: string[] = [];
  for (const node of nodes) renderNode(node, 0, lines);
  return lines.join('\n');
}

function renderNode(node: SkeletonNode, depth: number, lines: string[]): void {
  const attrs = [`data-xid="${node.xid}"`];
  if (node.id) attrs.push(`id="${node.id}"`);
  if (node.classes.length) attrs.push(`class="${node.classes.join(' ')}"`);
  if (node.role) attrs.push(`role="${node.role}"`);
  if (node.label) attrs.push(`aria-label="${node.label}"`);
  if (node.itemprop) attrs.push(`itemprop="${node.itemprop}"`);
  if (node.headingHint) attrs.push(`t="${node.headingHint}"`);
  attrs.push(`c="${node.chars}"`);
  if (node.blocks) attrs.push(`d="${node.blocks}"`);

  const indent = '  '.repeat(depth);
  if (!node.children.length) {
    lines.push(`${indent}<${node.tag} ${attrs.join(' ')}/>`);
    return;
  }
  lines.push(`${indent}<${node.tag} ${attrs.join(' ')}>`);
  for (const child of node.children) renderNode(child, depth + 1, lines);
  lines.push(`${indent}</${node.tag}>`);
}

export function collapseText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
