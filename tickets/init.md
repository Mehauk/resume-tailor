Here is a complete technical plan for building your cross-browser (Chrome + Firefox), zero-backend AI resume generator extension tailored to your local **`halogen-flash-server`** (`Qwen3.8-Flash-Next`) setup.

---

### 1. High-Level Architecture & Cross-Browser Stack

Because you want to support both **Chrome and Firefox** with **no backend**, use **Manifest V3 (MV3)** built with a cross-browser bundler like **WXT** (recommended) or Vite + `webextension-polyfill`. WXT automatically handles Chrome vs. Firefox manifest quirks (such as Chrome's `service_worker` vs. Firefox's `background.scripts` compatibility and unified `browser.*` APIs).

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ BROWSER EXTENSION (Local Only - Chrome & Firefox)                       │
│                                                                         │
│  [1. Content Script] ◄──(messages)──► [2. Background Worker]            │
│   - Runs on job page                   - Owns all external fetch()      │
│   - Strips textContent                 - Talks to 10.0.0.68:8080        │
│   - Executes AI selectors              - Talks to api.github.com        │
│                                        - Orchestrates agent loops       │
│  [3. Popup (Left-Click)]                                                │
│   - "Generate Resume" button          [4. Storage Layer]                │
│   - Live agent step progress           - browser.storage.local (config, │
│   - Job text preview / PDF trigger       skills, work-log bullets, PAT) │
│                                        - IndexedDB (parsed resumes,     │
│  [5. Options Studio (Right-Click)]       cached GitHub trees/READMEs,   │
│   - Skills/Tech tag editor               generated resume history)      │
│   - Top-entry work-log list                                             │
│   - PDF/DOCX resume uploader          [6. Resume Preview / PDF Tab]     │
│   - GitHub sync & repo selector        - JSON -> Typographic Layout     │
│                                        - Inline edit + PDF export       │
└─────────────────────────────────────────────────────────────────────────┘
```

#### Critical Browser Gotchas to Design Around Early
1. **Right-Clicking the Extension Icon:** Browsers do not allow extensions to hijack the raw right-click event on the toolbar icon to jump straight to a tab without showing a menu. Instead, configure `"options_ui": { "page": "options.html", "open_in_tab": true }` in `manifest.json` (which natively puts **"Options"** in the right-click menu on both Chrome and Firefox), and optionally register a `contextMenus` item with `contexts: ["action"]` (e.g., *"Open Profile & Resume Data"*).
2. **Mixed Content & Private Network Access (PNA):** Never call `http://10.0.0.68:8080` from a content script injected into an `https://` job board—the browser will block it. **Route all `fetch()` calls to `halogen-flash-server` and GitHub through the background worker or extension pages**, with `host_permissions` declared for:
   - `"http://10.0.0.68:8080/*"`
   - `"https://api.github.com/*"`
   - `"https://raw.githubusercontent.com/*"`
3. **CORS on `halogen-flash-server`:** Extension requests include an `Origin: chrome-extension://...` or `moz-extension://...` header. If your server rejects unknown `Origin` headers, either enable CORS on the server/proxy or add a `declarativeNetRequest` rule in the extension to strip the `Origin` header on requests to `10.0.0.68:8080`.
4. **MV3 Content Security Policy (CSP):** Zero remote scripts are allowed. Bundle PDF/DOCX parsers (`pdfjs-dist` worker, `mammoth`) directly inside the extension package.

---

### 2. Talking to `halogen-flash-server` (`10.0.0.68:8080`)

`halogen-flash-server` exposes an OpenAI-compatible `/v1/chat/completions` endpoint (and Anthropic Messages API) backed by `Qwen3.8-Flash-Next` with a large context window and prompt caching.

* **Client wrapper (`src/lib/llm.ts`):**
  * Send standard `POST http://10.0.0.68:8080/v1/chat/completions` requests.
  * **Prompt Cache Optimization:** Keep your system prompt and static user profile context in the *prefix* of the `messages` array, and put the changing job description / DOM fragments at the *end*. This lets `halogen-flash-server`'s prompt cache reuse KV states across turns.
  * **Reasoning Tag Handling:** Since `Qwen3.8-Flash-Next` can emit `<think>...</think>` blocks, write a resilient JSON parser that strips `<think>[\s\S]*?</think>` (and markdown fences like ````json`) before `JSON.parse()`. Use `temperature: 0` (or `0.2`) for DOM extraction and `0.3–0.5` for resume writing.

---

### 3. Iterative DOM Extraction Loop (Minimized DOM → Selectors)

Your idea of sending a text-stripped DOM skeleton first and having the AI probe selectors saves massive tokens and avoids noise from navbars, cookie banners, and "similar jobs" sidebars.

#### Phase A: The DOM Skeletonizer (Content Script)
Write a non-mutating DOM walker on `document.body` (and check visible `<iframe>`s if `document.body` is tiny, since ATS tools like Greenhouse and iCIMS often embed job descriptions inside iframes—configure `all_frames: true` in the content script).

For each visible element:
1. **Prune completely:** `<script>`, `<style>`, `<noscript>`, `<svg>`, `<img>`, `<video>`, `<canvas>`, `<header>`, `<footer>`, `<nav>`, and elements with `display: none`, `visibility: hidden`, or `aria-hidden="true"`.
2. **Strip all `textContent`.**
3. **Assign a temporary attribute (`data-xid="1"`, `"2"`, …)** directly onto the live DOM nodes during the session. *(Why: Modern sites use Tailwind classes like `md:w-[calc(100%-2rem)]` which often cause LLMs to write invalid CSS selectors. Giving every remaining container a clean `data-xid` means the AI can reference either `[data-xid="42"]` or semantic `#job-description` / `.posting-page` selectors reliably.)*
4. **Add tiny structural hints without leaking text:**
   * `c="2450"` → character count of `innerText` inside that subtree.
   * `d="4"` → list/paragraph density (`p`, `li` count).
   * Keep only `id`, semantic `class` tokens (filter out noisy utility classes or cap class length), `role`, and `aria-label`.
5. **Collapse empty single-child wrappers** (`<div><div><main>...</main></div></div>` → `<main>`).

Example payload sent to the AI on **Turn 1**:
```html
<body data-xid="1" c="6120">
  <div data-xid="2" class="top-bar" c="140">...</div>
  <main data-xid="14" id="app-content" c="4820">
    <div data-xid="15" class="job-header" c="180" d="2"></div>
    <section data-xid="19" class="posting-body" c="3100" d="28"></section>
    <aside data-xid="45" class="related-jobs" c="1540" d="12"></aside>
  </main>
</body>
```

#### Phase B: Back-and-Forth Agent Loop (Max 4–5 Turns)
Give the AI a strict JSON action schema:
* `{ "action": "inspect", "selectors": ["[data-xid='15']", "[data-xid='19']"], "reason": "..." }`
  * Extension runs `querySelector`, extracts clean formatted text (preserving headings & bullet points, capped at e.g. 12,000 chars), and returns it to the AI.
* `{ "action": "done", "job_title_selector": "...", "company_selector": "...", "description_selectors": ["..."] }`
  * Extension extracts the final cleaned text and exits the loop.
* **Fallback:** If the AI exceeds 5 turns without `"done"`, run a Readability-style heuristic (highest `c` + `d` density block inside `<main>`/`<article>`) and let the user tweak the extracted text in the popup before generating.

---

### 4. Right-Click Options Studio (`options.html`)

Store structured configuration in `browser.storage.local` and heavy documents/caches in **IndexedDB** (e.g., using `idb`).

#### UI Sections
1. **Connection & Identity Header**
   * `halogen-flash-server` URL (default `http://10.0.0.68:8080`), model name, and a **"Test Connection"** button.
   * Contact details: Full Name, Email, Phone, Location, LinkedIn, GitHub URL, Portfolio URL.
2. **Skills & Technologies (Tag Input)**
   * Chip/tag input with optional categories (`Languages`, `Frameworks`, `Cloud/Infra`, `Databases/Tools`).
   * Typing + pressing `Enter` or `,` creates a tag pill; clicking `×` removes it.
3. **Work & Accomplishment Log (Top-Insertion List)**
   * Exactly matches your desired UX:
     * A prominent input box (auto-growing single-line `<textarea>`) pinned at the top.
     * Pressing `Enter` (with `Shift+Enter` reserved for newline if needed) prepends `{ id, text, tags: [], createdAt }` to index `0` of the array (`setItems(prev => [newEntry, ...prev])`), immediately appearing directly beneath the input box and pushing older items down.
     * Each row supports inline click-to-edit, optional project/skill tag pills, and delete.
4. **Past Resumes Uploader (Client-Side Parsing)**
   * Drag-and-drop zone for `.pdf`, `.docx`, `.md`, and `.txt`.
   * **Zero-Backend Parsing:**
     * **PDF:** Use `pdfjs-dist` (bundled locally) to extract page text with line/block grouping.
     * **DOCX:** Use `mammoth` (`mammoth.extractRawText`) to pull clean text in-browser.
   * On upload, save the raw extracted text in IndexedDB *and* run an optional one-click **"Normalize with AI"** pass against `halogen-flash-server` to parse it into structured JSON (`roles[]`, `education[]`, `certifications[]`) so the generator doesn't have to re-parse messy PDF spacing every time. Include an **"Active"** toggle per uploaded resume.
5. **GitHub Connection & Local Cache**
   * **Auth (Zero Backend):** Use a **GitHub Fine-Grained Personal Access Token (PAT)** with read-only scopes (`Metadata: Read-only`, `Contents: Read-only`). It takes 30 seconds to generate, works for both public and private repos, avoids OAuth client-secret issues, and raises your API limit from 60 to 5,000 requests/hour. *(Optionally support public-only username mode with no token).*
   * **How the AI "Peruses" GitHub (Two-Stage Index + On-Demand Drilldown):**
     * *Stage 1 (Sync Button in Options):* Fetch your repos (`GET /user/repos?sort=pushed&per_page=100`). Let you toggle/exclude forks or junk repos. For included repos, fetch and cache in IndexedDB: `README.md`, package manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, etc.), and a compact directory tree (`GET /git/trees/{default_branch}?recursive=1`, filtered to top 2–3 levels / source paths).
     * *Stage 2 (At Resume Generation Time):* Don't dump 40 full repos into the prompt. Give the AI the **repo index** (repo name, description, languages, topics, README summary). The AI can return a tool call `fetch_github_details(repos: [{ repo, paths }])` for the **2–4 most relevant projects** to read specific source files or recent commit messages before writing technical bullets.

---

### 5. Resume Generation Pipeline & PDF Formatting

To get a **consistently well-formatted, ATS-friendly PDF**, **never let the LLM output raw HTML or raw PDF bytes**. Have the LLM output **strict structured JSON**, then render that JSON through a deterministic template you control.

#### Step 1: Prompting & Grounding Guardrails
Send the **Job Description** + **User Profile** (Skills + Work Log + Normalized Past Resumes + Selected GitHub Repo Details) to `halogen-flash-server` and require a JSON resume object:
```ts
interface TailoredResume {
  headline: string;
  summary: string;
  skillGroups: { category: string; items: string[] }[];
  experience: {
    company: string;
    role: string;
    location: string;
    dates: string;
    bullets: string[];
  }[];
  projects: {
    name: string;
    url?: string;
    techStack: string[];
    bullets: string[];
  }[];
  education: { school: string; degree: string; dates: string }[];
}
```
Include strict prompt rules:
* *Never invent employers, job titles, dates, degrees, or metrics not present in the provided resumes, work log, or GitHub repos.*
* *Reorder and emphasize skills/bullets that match the target JD; aim for 1 page (max 3–4 bullets per role, 2–3 relevant projects).*

#### Step 2: Rendering to a Crisp PDF (Two Best Zero-Backend Options)
* **Option A (Recommended — Fastest & Easiest to Perfect): Dedicated Preview Tab (`preview.html`) + `@media print`**
  * When generation finishes, open `preview.html?id=...` in a new tab.
  * Render the JSON into a clean, modern, single-column ATS-friendly HTML/CSS template with `@page { size: letter; margin: 0.45in; }` and `@media print` rules (`break-inside: avoid` on job entries).
  * **Bonus UX:** Make bullets `contenteditable` on that preview page so you can fix a word or trim a wrapping line in 5 seconds, show a subtle dashed line at the `11in` 1-page mark, and click **"Save PDF"**:
    * On Firefox: `browser.tabs.saveAsPDF()` can save directly without a dialog.
    * On both Chrome & Firefox: `window.print()` opens the native "Save as PDF" print preview with selectable, crisp vector text.
* **Option B (Instant Silent `.pdf` File Download): `pdfmake` or Typst WASM (`@myriaddreamin/typst.ts`)**
  * If you want a direct `chrome.downloads.download()` `.pdf` blob with zero print dialog:
    * **`pdfmake`** (~1.5 MB pure JS, no WASM CSP flags needed) gives reliable programmatic pagination, tables, and vector fonts.
    * **Typst WASM** produces LaTeX-caliber typography cleanly inside the browser, though it increases bundle size (~5–8 MB) and requires `'wasm-unsafe-eval'` in MV3 `content_security_policy.extension_pages`.
  * *Best combo:* Build Option A first (super fast to iterate on styling), and optionally add `pdfmake` or Typst WASM later if you want one-click silent downloads.

---

### 6. Suggested Project Structure & Build Phases

```text
resume-tailor-ext/
├── wxt.config.ts                # Cross-browser MV3 config (Chrome + Firefox)
├── entrypoints/
│   ├── background.ts            # LLM client, GitHub API, DOM-loop orchestration
│   ├── content.ts               # DOM skeletonizer + selector executor
│   ├── popup/                   # Left-click UI: trigger, progress, JD preview
│   ├── options/                 # Right-click Studio: skills, work log, uploads, GitHub
│   └── preview/                 # Generated resume template, inline edit, PDF export
├── lib/
│   ├── db.ts                    # IndexedDB wrapper (resumes, github cache, history)
│   ├── storage.ts               # browser.storage.local typed helpers
│   ├── llm.ts                   # halogen-flash-server OpenAI API + <think> stripper
│   ├── github.ts                # GitHub REST fetcher & repo tree/README indexer
│   ├── parsers.ts               # Client-side PDF (pdfjs-dist) & DOCX (mammoth)
│   └── prompts.ts               # DOM selector prompt, GitHub picker, Resume JSON prompt
```

#### Phased Implementation Roadmap
1. **Phase 1 — Skeleton & Server Ping:** Initialize WXT project (`npx wxt@latest init`), configure permissions for `10.0.0.68:8080`, verify background-to-Halogen `fetch` works on both Chrome and Firefox without CORS/Mixed Content errors.
2. **Phase 2 — Options Studio & Local Storage:** Build the `storage.local` + `idb` schemas, the tag input, the top-inserting work-log list, and client-side PDF/DOCX text extraction.
3. **Phase 3 — GitHub Indexer:** Add PAT input, repo list sync, selective tree/manifest/`README.md` caching into IndexedDB, and a quick UI showing what is indexed.
4. **Phase 4 — Iterative DOM Extractor:** Implement the content script skeletonizer (`data-xid` + char-count hints, no textContent) and the 4-turn background agent loop with a Readability fallback. Test on Greenhouse, Lever, LinkedIn, and Workday.
5. **Phase 5 — Tailoring Engine & PDF Preview:** Wire the full pipeline (JD + Profile + Stage-2 GitHub file fetch → `TailoredResume` JSON → `preview.html` print/PDF template), then tune prompts and CSS margins until 1-page outputs look sharp.