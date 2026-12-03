import { browser } from 'wxt/browser';
import { endActivity, failActivity, heartbeat, noteActivity } from './activity';
import { clearRun } from './generation';
import { advanceGeneration } from './generate';
import type { JobEvent } from './messages';

export const GENERATION_ALARM = 'generation-step';

const GENERATION_ALARM_PERIOD_MINUTES = 0.5;
const HEARTBEAT_MS = 10000;

export function armGenerationWatchdog(): Promise<void> {
  return browser.alarms.create(GENERATION_ALARM, { periodInMinutes: GENERATION_ALARM_PERIOD_MINUTES });
}

export function clearGenerationWatchdog(): Promise<boolean> {
  return browser.alarms.clear(GENERATION_ALARM).catch(() => false);
}

export function emitter(send?: (event: JobEvent) => void): (event: JobEvent) => void {
  return (event) => {
    send?.(event);
    if (event.type === 'PROGRESS') void noteActivity(event.message);
  };
}

export async function driveGeneration(emit: (event: JobEvent) => void): Promise<void> {
  for (;;) {
    const outcome = await advanceGeneration(emit);
    if (outcome.kind === 'idle') {
      await clearGenerationWatchdog();
      await failActivity('GENERATE', 'Generation stopped before the model returned a resume.');
      return;
    }
    if (outcome.kind === 'done') {
      await clearGenerationWatchdog();
      emit({ type: 'RESUME', historyId: outcome.entry.id, resume: outcome.entry.resume });
      await endActivity('done', 'Resume ready, preview opened');
      await browser.tabs.create({ url: `${browser.runtime.getURL('/preview.html')}?id=${outcome.entry.id}` });
      return;
    }
  }
}

export async function runGenerationLoop(onEvent?: (event: JobEvent) => void): Promise<void> {
  const keepalive = setInterval(() => void heartbeat(), HEARTBEAT_MS);
  try {
    await driveGeneration(emitter(onEvent));
  } catch (error) {
    await clearRun();
    await clearGenerationWatchdog();
    await endActivity('error', error instanceof Error ? error.message : String(error));
  } finally {
    clearInterval(keepalive);
  }
}
