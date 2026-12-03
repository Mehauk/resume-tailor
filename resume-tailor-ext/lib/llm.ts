import { loadConfig } from './storage';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onDelta?: (chars: number) => void;
}

const MAX_TURN_MS = 20 * 60 * 1000;

export function endpointUrl(serverUrl: string, path: string): string {
  return `${serverUrl.replace(/\/+$/, '')}${path}`;
}

export async function chat(request: ChatRequest): Promise<string> {
  const config = await loadConfig();
  const controller = new AbortController();
  let expired = 'silence' as 'silence' | 'turn';
  let silence: ReturnType<typeof setTimeout> | undefined;
  const armSilence = (): void => {
    clearTimeout(silence);
    expired = 'silence';
    silence = setTimeout(() => controller.abort(), config.timeoutMs);
  };
  const turn = setTimeout(() => {
    expired = 'turn';
    controller.abort();
  }, MAX_TURN_MS);
  const abort = () => controller.abort();
  request.signal?.addEventListener('abort', abort, { once: true });
  armSilence();
  let content = '';
  try {
    const response = await fetch(endpointUrl(config.serverUrl, '/v1/chat/completions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        messages: request.messages,
        temperature: request.temperature ?? 0.2,
        max_tokens: request.maxTokens ?? config.maxTokens,
        stream: true,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Model server returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    if (!response.body) throw new Error('Model server returned no response body');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let held = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      armSilence();
      held += decoder.decode(next.value, { stream: true });
      const lines = held.split(/\r?\n/);
      held = lines.pop() ?? '';
      for (const line of lines) content += deltaOf(line);
      request.onDelta?.(content.length);
    }
    const answer = stripReasoning(content);
    if (!answer.trim()) throw new Error('Model server returned an empty completion');
    return answer;
  } catch (error) {
    if (controller.signal.aborted) {
      if (expired === 'turn') {
        throw new Error(`Model server kept answering for ${MAX_TURN_MS / 60000} minutes without finishing`);
      }
      throw new Error(
        content
          ? `Model server went silent after ${content.length.toLocaleString()} characters of reply`
          : `Model server did not answer within ${config.timeoutMs.toLocaleString()} ms`,
      );
    }
    throw unreachable(error, endpointUrl(config.serverUrl, '/v1/chat/completions'));
  } finally {
    clearTimeout(silence);
    clearTimeout(turn);
    request.signal?.removeEventListener('abort', abort);
  }
}

function deltaOf(line: string): string {
  const text = line.trim();
  if (!text.startsWith('data:')) return '';
  const payload = text.slice(5).trim();
  if (!payload || payload === '[DONE]') return '';
  try {
    const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
    return chunk.choices?.[0]?.delta?.content ?? '';
  } catch {
    return '';
  }
}

function unreachable(error: unknown, url: string): Error {
  if (error instanceof TypeError) {
    return new Error(
      `Could not reach ${url}. The server is unreachable, or the browser blocked the request: it sends no CORS headers, so the extension must hold the host permission for ${new URL(url).origin}.`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

export async function chatJson<T>(request: ChatRequest): Promise<T> {
  return parseJsonLoose<T>(await chat(request));
}

export async function listServerModels(serverUrl: string): Promise<string[]> {
  const url = endpointUrl(serverUrl, '/v1/models');
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw unreachable(error, url);
  }
  if (!response.ok) {
    throw new Error(`Model server returned ${response.status} for /v1/models`);
  }
  const payload = (await response.json()) as { data?: { id: string }[] };
  return (payload.data ?? []).map((model) => model.id);
}

export function stripReasoning(text: string): string {
  return text
    .replace(/<think(?:\s[^>]*)?>[\s\S]*?<\/think\s*>/gi, '')
    .replace(/<think(?:\s[^>]*)?>[\s\S]*$/gi, '')
    .trim();
}

export function parseJsonLoose<T>(raw: string): T {
  const text = stripReasoning(raw);
  const lastError: { reason: string } = { reason: 'no JSON candidate found' };
  for (const candidate of jsonCandidates(text)) {
    for (const variant of [candidate, removeTrailingCommas(candidate)]) {
      try {
        return JSON.parse(variant) as T;
      } catch (error) {
        lastError.reason = error instanceof Error ? error.message : String(error);
      }
    }
  }
  throw new Error(`Model output was not valid JSON (${lastError.reason}): ${text.slice(0, 240)}`);
}

function jsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const trimmed = text.trim();
  if (trimmed) candidates.push(trimmed);
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ] as const) {
    const start = trimmed.indexOf(open);
    if (start === -1) continue;
    const slice = balancedSlice(trimmed, start, open, close);
    if (slice) candidates.push(slice);
  }
  return [...new Set(candidates)];
}

function balancedSlice(text: string, start: number, open: string, close: string): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function removeTrailingCommas(text: string): string {
  return text.replace(/,(\s*[}\]])/g, '$1');
}
