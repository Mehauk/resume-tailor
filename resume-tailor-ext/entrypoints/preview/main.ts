import { addHistory, getHistory } from '../../lib/db';
import { loadProfile } from '../../lib/storage';
import { button, fill, make, requireRoot } from '../../lib/ui';
import type { HistoryEntry, Profile, TailoredResume } from '../../lib/types';

const root = requireRoot();

void init();

async function init(): Promise<void> {
  const entryId = new URLSearchParams(location.search).get('id');
  if (!entryId) return renderMessage('No resume was requested. Open one from the popup list.');
  const entry = await getHistory(entryId);
  if (!entry) return renderMessage('That resume is no longer stored in this browser.');
  document.title = entry.jobTitle || 'Resume preview';
  render(entry, await loadProfile());
}

function renderMessage(text: string): void {
  root.replaceChildren(make('div', 'rv-plain', text));
}

function render(entry: HistoryEntry, profile: Profile): void {
  const resume = entry.resume;
  const stage = make('div', 'stage');
  const sheet = make('div', 'sheet');
  sheet.append(
    headSection(profile),
    section('Summary', editable(make('div', 'rv-summary'), resume.summary, 'summary')),
    skillsSection(resume),
    experienceSection(resume),
    projectsSection(resume),
    educationSection(resume),
    make('div', 'page-marker', 'end of page 1'),
  );

  const note = make('span', 'note', 'Click any text to edit it');
  const saveButton = button('Save edits', '', () => {
    applyEdits(resume);
    void addHistory(entry).then(() => {
      document.body.classList.remove('dirty');
      note.textContent = 'Saved';
    });
  });
  const toolbar = fill(
    make('header', 'toolbar'),
    button('Save PDF', 'primary', () => window.print()),
    saveButton,
    make('h1', '', entry.jobTitle || resume.headline || 'Tailored resume'),
    note,
  );
  if (entry.jobUrl) {
    const link = make('a', '', 'Job posting');
    link.href = entry.jobUrl;
    link.target = '_blank';
    link.rel = 'noreferrer';
    toolbar.append(link);
  }

  root.append(toolbar, stage);
  stage.append(sheet);
}

function headSection(profile: Profile): HTMLElement {
  const head = make('header', 'rv-head');
  head.append(make('div', 'rv-name', profile.fullName || 'Your name'));
  if (profile.headline) head.append(make('div', 'rv-headline', profile.headline));
  const contact = [
    profile.email,
    profile.phone,
    profile.location,
    profile.linkedin,
    profile.githubUrl,
    profile.portfolio,
  ]
    .filter(Boolean)
    .join('  ·  ');
  if (contact) head.append(make('div', 'rv-contact', contact));
  return head;
}

function section(title: string, ...body: HTMLElement[]): HTMLElement {
  const wrapper = make('section', 'rv-section');
  wrapper.append(make('h2', '', title), ...body);
  return wrapper;
}

function editable<T extends HTMLElement>(node: T, text: string, field: string): T {
  node.textContent = text;
  node.dataset.field = field;
  node.contentEditable = 'true';
  node.spellcheck = false;
  node.addEventListener('input', markDirty);
  return node;
}

function editableList(items: string[], field: string): HTMLUListElement {
  const list = make('ul');
  list.dataset.listField = field;
  for (const item of items) {
    const bullet = make('li', '', item);
    bullet.contentEditable = 'true';
    bullet.spellcheck = false;
    bullet.addEventListener('input', markDirty);
    list.append(bullet);
  }
  return list;
}

function skillsSection(resume: TailoredResume): HTMLElement {
  if (!resume.skillGroups.length) return make('div');
  const grid = make('div', 'rv-skills');
  resume.skillGroups.forEach((group, groupIndex) => {
    grid.append(make('div', 'rv-skill-group', group.category));
    grid.append(
      editable(
        make('div', 'rv-skill-items'),
        group.items.join(', '),
        `__skill.${groupIndex}`,
      ),
    );
  });
  return section('Skills', grid);
}

function experienceSection(resume: TailoredResume): HTMLElement {
  const entries = resume.experience.map((role, index) => {
    const entry = make('article', 'rv-entry');
    const head = make('div', 'rv-entry-head');
    head.append(
      editable(make('div', 'rv-role', role.role), role.role, `experience.${index}.role`),
      make('span', 'rv-dates', [role.dates, role.location].filter(Boolean).join(' · ')),
    );
    entry.append(
      head,
      editable(make('div', 'rv-org', role.company), role.company, `experience.${index}.company`),
      editableList(role.bullets, `experience.${index}.bullets`),
    );
    return entry;
  });
  return section('Experience', ...entries);
}

function projectsSection(resume: TailoredResume): HTMLElement {
  if (!resume.projects.length) return make('div');
  const entries = resume.projects.map((project, index) => {
    const entry = make('article', 'rv-entry');
    const head = make('div', 'rv-project-head');
    head.append(editable(make('strong', 'rv-role', project.name), project.name, `projects.${index}.name`));
    if (project.techStack.length) head.append(make('span', 'rv-tech', project.techStack.join(', ')));
    entry.append(head);
    if (project.url) entry.append(make('div', 'rv-tech', project.url));
    entry.append(editableList(project.bullets, `projects.${index}.bullets`));
    return entry;
  });
  return section('Projects', ...entries);
}

function educationSection(resume: TailoredResume): HTMLElement {
  if (!resume.education.length) return make('div');
  const entries = resume.education.map((study, index) => {
    const entry = make('article', 'rv-entry');
    const head = make('div', 'rv-entry-head');
    head.append(
      editable(make('div', 'rv-role', study.school), study.school, `education.${index}.school`),
      make('span', 'rv-dates', study.dates),
    );
    entry.append(head, editable(make('div', 'rv-org', study.degree), study.degree, `education.${index}.degree`));
    return entry;
  });
  return section('Education', ...entries);
}

function applyEdits(resume: TailoredResume): void {
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('[data-field]'))) {
    const field = node.dataset.field;
    if (!field) continue;
    const value = node.innerText.replace(/\s+/g, ' ').trim();
    if (field.startsWith('__skill.')) {
      const group = resume.skillGroups[Number(field.split('.')[1])];
      if (group) group.items = value.split(',').map((item) => item.trim()).filter(Boolean);
      continue;
    }
    assign(resume, field.split('.'), value);
  }
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('[data-list-field]'))) {
    const field = node.dataset.listField;
    if (!field) continue;
    assign(
      resume,
      field.split('.'),
      node
        .innerText.split('\n')
        .map((line) => line.replace(/^[-•*\s]+/, '').trim())
        .filter(Boolean),
    );
  }
}

function assign(target: unknown, path: string[], value: unknown): void {
  const key = path.pop();
  if (!key) return;
  let cursor = target as Record<string, unknown>;
  for (const step of path) cursor = cursor[step] as Record<string, unknown>;
  cursor[key] = value;
}

function markDirty(): void {
  document.body.classList.add('dirty');
}
