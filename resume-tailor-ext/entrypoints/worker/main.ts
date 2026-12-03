import '../../styles/ui.css';
import './style.css';
import { browser, type Browser } from 'wxt/browser';
import { endActivity, resumeActivity } from '../../lib/activity';
import { clearGenerationWatchdog, runGenerationLoop } from '../../lib/driver';
import { clearRun, loadRun } from '../../lib/generation';
import { WORKER_PORT, type JobEvent } from '../../lib/messages';
import { button, fill, make, progressLog } from '../../lib/ui';

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Worker root element is missing');

const log = progressLog();
const statusLine = make('div', 'status', 'Starting the writer…');
const stopButton = button('Stop and close', 'ghost', () => void stop());

fill(root, make('h1', '', 'Writing your tailored resume'), log.root, statusLine, stopButton);

const workerPort: Browser.runtime.Port = browser.runtime.connect({ name: WORKER_PORT });

void run();

async function run(): Promise<void> {
  if (!(await loadRun())) {
    statusLine.textContent = 'Nothing left to write.';
    window.close();
    return;
  }
  await resumeActivity('GENERATE', 'Writing in a background window');
  await runGenerationLoop(render);
  window.close();
}

async function stop(): Promise<void> {
  statusLine.textContent = 'Stopped.';
  await clearRun();
  await clearGenerationWatchdog();
  await endActivity('error', 'Generation stopped.');
  workerPort.disconnect();
  window.close();
}

function render(event: JobEvent): void {
  if (event.type === 'PROGRESS') log.add(event.message);
  if (event.type === 'RESUME') statusLine.textContent = 'Resume ready, opening the preview…';
}
