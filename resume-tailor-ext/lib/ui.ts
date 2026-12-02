import { browser } from 'wxt/browser';
import { JOB_PORT, type JobEvent, type JobRequest } from './messages';

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function fill(node: HTMLElement, ...children: (Node | string | null | undefined)[]): HTMLElement {
  node.replaceChildren();
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = make('button', className);
  node.type = 'button';
  node.textContent = label;
  node.addEventListener('click', onClick);
  return node;
}

export function group(className: string, ...children: (Node | string | null | undefined)[]): HTMLElement {
  return fill(make('div', className), ...children);
}

export function requireRoot(id = 'app'): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} container`);
  return node;
}

export function labelled(label: string, control: HTMLElement, hint = ''): HTMLElement {
  const wrapper = make('label', 'field');
  wrapper.append(make('span', 'field-label', label));
  wrapper.append(control);
  if (hint) wrapper.append(make('span', 'field-hint', hint));
  return wrapper;
}

export function input(type: string, value: string, placeholder = ''): HTMLInputElement {
  const node = make('input', 'text-input');
  node.type = type;
  node.value = value;
  node.placeholder = placeholder;
  return node;
}

export function card(title: string, ...body: (Node | string | null | undefined)[]): HTMLElement {
  const section = make('section', 'card');
  section.append(make('h2', 'card-title', title));
  const content = make('div', 'card-body');
  fill(content, ...body);
  section.append(content);
  return section;
}

export function chip(text: string, onRemove?: () => void): HTMLElement {
  const chip = make('span', 'chip');
  chip.append(make('span', 'chip-text', text));
  if (onRemove) {
    const remove = make('button', 'chip-remove', '×');
    remove.type = 'button';
    remove.addEventListener('click', onRemove);
    chip.append(remove);
  }
  return chip;
}

export function progressLog(): { root: HTMLElement; add: (message: string) => void } {
  const root = make('div', 'log');
  return {
    root,
    add(message: string) {
      const line = make('div', 'log-line', message);
      root.append(line);
      root.scrollTop = root.scrollHeight;
      while (root.childElementCount > 40) root.firstElementChild?.remove();
    },
  };
}

export function runJob(request: JobRequest, onEvent: (event: JobEvent) => void): Promise<JobEvent>;
export function runJob(
  request: JobRequest,
  onEvent: (event: JobEvent) => void,
  options: { tolerateDisconnect: true },
): Promise<JobEvent | null>;
export function runJob(
  request: JobRequest,
  onEvent: (event: JobEvent) => void,
  options: { tolerateDisconnect?: boolean } = {},
): Promise<JobEvent | null> {
  return new Promise((resolve, reject) => {
    const port = browser.runtime.connect({ name: JOB_PORT });
    let settled = false;
    port.onMessage.addListener((event: JobEvent) => {
      onEvent(event);
      if (event.type === 'ERROR') {
        settled = true;
        reject(new Error(event.message));
        port.disconnect();
      } else if (event.type !== 'PROGRESS') {
        settled = true;
        resolve(event);
        port.disconnect();
      }
    });
    port.onDisconnect.addListener(() => {
      if (settled) return;
      if (options.tolerateDisconnect) resolve(null);
      else reject(new Error('The background worker stopped before finishing.'));
    });
    port.postMessage(request);
  });
}

export function logProgress(log: { add: (message: string) => void }, event: JobEvent): void {
  if (event.type === 'PROGRESS') log.add(event.message);
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatTime(millis: number): string {
  return new Date(millis).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function bytes(size: number): string {
  return size > 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.round(size / 1024)} KB`;
}
