import type { PageMeta } from './skeleton';

export const MAX_INSPECT_TURNS = 4;

export const DOM_EXTRACT_SYSTEM = `You are a job-posting extraction agent. You are shown a stripped DOM skeleton of one frame of a web page.

Every element in the skeleton carries:
  data-xid    unique id, selectable as [data-xid='12']
  c           characters of text inside that subtree
  d           count of paragraphs and list items inside that subtree
  t           the element's own heading text (headings only)
All other text was removed on purpose, so judge by structure, ids, semantic class names, itemprop and aria-label.

Answer with exactly one JSON object and nothing else:
{"action":"inspect","selectors":["[data-xid='19']"],"reason":"short reason"}
{"action":"done","job_title_selector":"[data-xid='15']","company_selector":"[data-xid='16']","description_selectors":["[data-xid='19']"],"reason":"short reason"}

Rules:
- Prefer [data-xid='...'] selectors; they are always valid CSS. Plain selectors like #job-description or .posting-body are also allowed.
- inspect returns the cleaned text of the listed elements. Use it to confirm a guess. Never inspect the whole page or more than 3 selectors at once.
- description_selectors must cover the whole posting: responsibilities, requirements, qualifications, benefits, team and application notes.
- description_selectors must exclude navigation, related-job lists, sidebars, cookie banners, footers and apply-button chrome.
- Prefer one container that already covers the text over many small selectors.
- Start from the largest c values inside main/article/[role=main].
- If the page has no single posting, still return done using the largest real text block.
- Never repeat an inspect you already ran. You get ${MAX_INSPECT_TURNS} inspect turns before a fallback runs.`;

export function domExtractUser(meta: PageMeta, skeleton: string): string {
  return `Page URL: ${meta.url}
Document title: ${meta.title}
Site name: ${meta.siteName || 'unknown'}
Visible headings: ${meta.headings.join(' | ') || 'none'}

DOM skeleton:
${skeleton}`;
}

export function inspectUser(turn: number, body: string): string {
  return `inspect result ${turn}:
${body}`;
}

export const RESUME_SYSTEM = `You are a resume writer who tailors one resume to one job posting.

Grounding rules, in force at all times:
- Never invent employers, clients, job titles, dates, degrees, certifications, technologies or metrics that are not in the profile packet.
- Every bullet must be traceable to the work log, an uploaded resume, or a GitHub repository in the packet. Rephrase and reorder freely; do not fabricate facts.
- If the packet has no evidence for a section the posting wants, leave that section out instead of inventing it.
- Mirror the posting's own vocabulary for skills and responsibilities so the resume reads as a match.

Output rules:
- Reply with one JSON object, no prose, matching exactly this shape:
{"headline":"","summary":"","skillGroups":[{"category":"","items":[""]}],"experience":[{"company":"","role":"","location":"","dates":"","bullets":[""]}],"projects":[{"name":"","url":"","techStack":[""],"bullets":[""]}],"education":[{"school":"","degree":"","dates":""}]}
- summary: 2-3 sentences, no first-person pronouns.
- Keep the whole resume inside one page: 3-4 bullets per role, at most 3 projects with 2-3 bullets each, at most 4 skill groups.
- Order experience newest first. Use the dates and company names exactly as written in the packet.
- Only include a projects entry for a repository you actually have evidence about.

Before writing, you may ask to read source files from the indexed repositories. Reply instead with:
{"action":"fetch_github_details","repos":[{"repo":"owner/name","paths":["src/app.ts"]}]}
Ask at most twice, then produce the resume JSON.`;

export function resumeUser(packet: string): string {
  return `Profile packet:
${packet}

Write the tailored resume now, or request repository details first.`;
}

export const NORMALIZE_SYSTEM = `You convert raw text extracted from a resume PDF or DOCX into structured data.

Reply with one JSON object and nothing else:
{"roles":[{"company":"","role":"","location":"","dates":"","bullets":[""]}],"education":[{"school":"","degree":"","dates":""}],"certifications":[""],"skills":[""]}

Rules:
- Copy facts exactly as written; never add anything that is not in the text.
- Merge columns and broken lines caused by PDF layout into single readable bullets.
- dates keeps the original wording, for example "Jan 2021 - Present" or "2019 – 2022".
- skills lists concrete technologies and tools only, no soft skills.`;

export function normalizeUser(rawText: string): string {
  return `Extracted resume text:
${rawText}`;
}

export const IDENTITY_SYSTEM = `You extract the candidate's own contact details from raw resume text.

Reply with one JSON object and nothing else. Include only fields you actually found:
{"fullName":"","headline":"","email":"","phone":"","location":"","linkedin":"","githubUrl":"","portfolio":""}

Rules:
- Copy values exactly as printed, without labels, bullets or separator characters.
- fullName is the person the resume is about, usually the first non-empty line.
- headline is the professional title printed near the name, not a section heading like EXPERIENCE.
- linkedin, githubUrl and portfolio are the printed URLs or profile paths.
- Never complete, correct or guess an email address or phone number.
- Omit a field entirely rather than guessing it. PDF text is often column-shuffled, so a value glued to another value is unreliable.`;

export function identityUser(rawText: string): string {
  return `Extracted resume text:
${rawText}`;
}
