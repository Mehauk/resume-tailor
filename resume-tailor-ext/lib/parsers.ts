import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth/mammoth.browser';
import type { UploadedResume } from './types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type DocumentKind = UploadedResume['kind'];

interface PdfTextItem {
  str: string;
  transform: number[];
  height: number;
  hasEOL?: boolean;
}

export async function extractDocumentText(file: File): Promise<{ kind: DocumentKind; rawText: string }> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return { kind: 'pdf', rawText: await extractPdfText(await file.arrayBuffer()) };
  if (name.endsWith('.docx')) return { kind: 'docx', rawText: await extractDocxText(await file.arrayBuffer()) };
  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    return { kind: 'md', rawText: collapseBlankLines(await file.text()) };
  }
  if (name.endsWith('.txt')) return { kind: 'txt', rawText: collapseBlankLines(await file.text()) };
  throw new Error(`${file.name}: supported types are .pdf, .docx, .md and .txt`);
}

export async function extractPdfText(data: ArrayBuffer): Promise<string> {
  const pdfDocument = await pdfjs.getDocument({ data, disableFontFace: true }).promise;
  const pages: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      const page = await pdfDocument.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(itemsToLines(content.items as PdfTextItem[]));
    }
  } finally {
    await pdfDocument.cleanup();
  }
  return collapseBlankLines(pages.join('\n\n'));
}

function itemsToLines(items: PdfTextItem[]): string {
  const lines: string[] = [];
  let current = '';
  let baseline: number | null = null;

  const flush = () => {
    const text = current.replace(/\s+/g, ' ').trim();
    if (text) lines.push(text);
    current = '';
  };

  for (const item of items) {
    const y = item.transform?.[5] ?? 0;
    const size = item.height || Math.abs(item.transform?.[3] ?? 12) || 12;
    if (baseline !== null && Math.abs(baseline - y) > size * 0.5) {
      if (Math.abs(baseline - y) > size * 1.9) lines.push('');
      flush();
    }
    current += item.str;
    baseline = y;
    if (item.hasEOL) flush();
  }
  flush();
  return lines.join('\n');
}

export async function extractDocxText(data: ArrayBuffer): Promise<string> {
  const { value } = await mammoth.extractRawText({ arrayBuffer: data });
  return collapseBlankLines(value);
}

function collapseBlankLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
