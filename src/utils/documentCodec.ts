import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { DetectionRules, MappingEntry } from '../types/anondesk';
import {
  depseudonymizeText,
  escapeRegExp,
  pseudonymizeText,
} from './pseudonymizer';

export type SupportedDocumentFormat = 'txt' | 'docx' | 'xlsx' | 'pdf';

export interface ExtractedDocument {
  text: string;
  format: SupportedDocumentFormat;
  fileName: string;
  rawBuffer?: ArrayBuffer;
}

export interface DocxTransformResult {
  blob: Blob;
  updatedEntries: MappingEntry[];
  newlyAdded: MappingEntry[];
  replacementCount: number;
  pseudonymIds: string[];
}

export interface ExcelTransformResult {
  blob: Blob;
  updatedEntries: MappingEntry[];
  newlyAdded: MappingEntry[];
  replacementCount: number;
  sheetCount: number;
  transformedCellCount: number;
  pseudonymIds: string[];
}

export interface BatchFileResult {
  inputName: string;
  outputName: string;
  format: SupportedDocumentFormat;
  layoutPreserved: boolean;
  replacementCount: number;
  error?: string;
}

export interface BatchZipResult {
  zipBlob: Blob;
  updatedEntries: MappingEntry[];
  newlyAdded: MappingEntry[];
  results: BatchFileResult[];
  totalReplacements: number;
  pseudonymIds: string[];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractParagraphsFromXml(xml: string): string[] {
  const paragraphs: string[] = [];
  const pMatches = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  for (const pBlock of pMatches) {
    const textRuns = pBlock.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g) ?? [];
    const line = textRuns
      .map((run) =>
        unescapeXml(run.replace(/^<w:t(?:\s[^>]*)?>/, '').replace(/<\/w:t>$/, ''))
      )
      .join('');
    paragraphs.push(line);
  }
  return paragraphs;
}

export async function extractTextFromDocxBuffer(buffer: ArrayBuffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) {
    throw new Error('Ungültige Word-Datei (.docx): word/document.xml fehlt.');
  }
  const xml = await docXmlFile.async('string');
  return extractParagraphsFromXml(xml).join('\n').trim();
}

interface TextRunSpan {
  matchStart: number;
  matchEnd: number;
  openTag: string;
  text: string;
  charStart: number;
  charEnd: number;
}

function computeReplacementSpans(
  sourceText: string,
  pairs: Map<string, string>
): { start: number; end: number; replacement: string }[] {
  const keys = Array.from(pairs.keys()).sort((a, b) => b.length - a.length);
  if (keys.length === 0) return [];
  const combined = new RegExp(keys.map((k) => escapeRegExp(k)).join('|'), 'g');
  const spans: { start: number; end: number; replacement: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = combined.exec(sourceText)) !== null) {
    const replacement = pairs.get(match[0]);
    if (replacement !== undefined && replacement !== match[0]) {
      spans.push({
        start: match.index,
        end: match.index + match[0].length,
        replacement,
      });
    }
    if (match[0] === '') combined.lastIndex++;
  }
  return spans;
}

function transformParagraphXmlPreservingRuns(
  pBlock: string,
  mode: 'hide' | 'show',
  workingEntries: MappingEntry[],
  rules: DetectionRules,
  newlyAdded: MappingEntry[],
  pseudonymIdSet: Set<string>
): { xml: string; updatedEntries: MappingEntry[]; replacementCount: number } {
  const runRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  const runs: TextRunSpan[] = [];
  let fullText = '';
  let m: RegExpExecArray | null;

  while ((m = runRegex.exec(pBlock)) !== null) {
    const fullMatch = m[0];
    const openTagEnd = fullMatch.indexOf('>') + 1;
    const openTag = fullMatch.slice(0, openTagEnd);
    const decoded = unescapeXml(m[1]);
    runs.push({
      matchStart: m.index,
      matchEnd: m.index + fullMatch.length,
      openTag,
      text: decoded,
      charStart: fullText.length,
      charEnd: fullText.length + decoded.length,
    });
    fullText += decoded;
  }

  if (runs.length === 0 || !fullText.trim()) {
    return { xml: pBlock, updatedEntries: workingEntries, replacementCount: 0 };
  }

  const processed =
    mode === 'hide'
      ? pseudonymizeText(fullText, workingEntries, rules)
      : depseudonymizeText(fullText, workingEntries);

  if (processed.newlyAdded.length > 0) {
    newlyAdded.push(...processed.newlyAdded);
  }
  for (const rep of processed.replacements) {
    const token = mode === 'hide' ? rep.replacement : rep.original;
    if (/^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(token)) {
      pseudonymIdSet.add(token);
    }
  }

  if (processed.outputText === fullText || processed.replacements.length === 0) {
    return {
      xml: pBlock,
      updatedEntries: processed.updatedEntries,
      replacementCount: 0,
    };
  }

  // Build exact replacement pairs from processed.replacements to preserve unaffected runs
  const pairMap = new Map<string, string>();
  for (const rep of processed.replacements) {
    if (!pairMap.has(rep.original)) {
      pairMap.set(rep.original, rep.replacement);
    }
  }

  const spans = computeReplacementSpans(fullText, pairMap);
  if (spans.length === 0) {
    return {
      xml: pBlock,
      updatedEntries: processed.updatedEntries,
      replacementCount: 0,
    };
  }

  // Apply replacements from end to start so earlier run character indices stay valid
  const mutatedTexts = runs.map((r) => r.text);
  for (let s = spans.length - 1; s >= 0; s--) {
    const { start, end, replacement } = spans[s];
    let firstRunIdx = -1;
    let lastRunIdx = -1;

    for (let i = 0; i < runs.length; i++) {
      if (runs[i].charEnd > start && runs[i].charStart < end) {
        if (firstRunIdx === -1) firstRunIdx = i;
        lastRunIdx = i;
      }
    }
    if (firstRunIdx === -1 || lastRunIdx === -1) continue;

    if (firstRunIdx === lastRunIdx) {
      const localStart = start - runs[firstRunIdx].charStart;
      const localEnd = end - runs[firstRunIdx].charStart;
      mutatedTexts[firstRunIdx] =
        mutatedTexts[firstRunIdx].slice(0, localStart) +
        replacement +
        mutatedTexts[firstRunIdx].slice(localEnd);
    } else {
      const localStart = start - runs[firstRunIdx].charStart;
      const localEndLast = end - runs[lastRunIdx].charStart;
      mutatedTexts[firstRunIdx] =
        mutatedTexts[firstRunIdx].slice(0, localStart) + replacement;
      for (let k = firstRunIdx + 1; k < lastRunIdx; k++) {
        mutatedTexts[k] = '';
      }
      mutatedTexts[lastRunIdx] = mutatedTexts[lastRunIdx].slice(localEndLast);
    }
  }

  // Reconstruct the <w:p> block keeping every <w:rPr>, style, table cell, and attribute intact
  let rebuilt = '';
  let cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    rebuilt += pBlock.slice(cursor, runs[i].matchStart);
    const updatedText = mutatedTexts[i];
    const hasPreserve = runs[i].openTag.includes('xml:space="preserve"');
    const needsPreserve = /^\s|\s$/.test(updatedText);
    const openTag =
      needsPreserve && !hasPreserve
        ? runs[i].openTag.replace(/^<w:t\b/, '<w:t xml:space="preserve"')
        : runs[i].openTag;
    rebuilt += `${openTag}${escapeXml(updatedText)}</w:t>`;
    cursor = runs[i].matchEnd;
  }
  rebuilt += pBlock.slice(cursor);

  return {
    xml: rebuilt,
    updatedEntries: processed.updatedEntries,
    replacementCount: processed.replacements.length,
  };
}

/**
 * Transforms an existing .docx file in-place across document.xml, headers, and footers,
 * preserving all Word formatting, tables, headings, styles, images, and unaffected bold/italic runs.
 */
export async function transformDocxBuffer(
  buffer: ArrayBuffer,
  mode: 'hide' | 'show',
  entries: MappingEntry[],
  rules: DetectionRules
): Promise<DocxTransformResult> {
  const zip = await JSZip.loadAsync(buffer);
  const xmlPaths = Object.keys(zip.files).filter(
    (p) =>
      p === 'word/document.xml' ||
      /^word\/header\d+\.xml$/.test(p) ||
      /^word\/footer\d+\.xml$/.test(p)
  );

  if (!xmlPaths.includes('word/document.xml')) {
    throw new Error('Ungültige Word-Datei (.docx): word/document.xml fehlt.');
  }

  let workingEntries = [...entries];
  const newlyAdded: MappingEntry[] = [];
  const pseudonymIdSet = new Set<string>();
  let replacementCount = 0;

  for (const xmlPath of xmlPaths) {
    const fileObj = zip.file(xmlPath);
    if (!fileObj) continue;
    const xml = await fileObj.async('string');

    let changed = false;
    const nextXml = xml.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (pBlock) => {
      const res = transformParagraphXmlPreservingRuns(
        pBlock,
        mode,
        workingEntries,
        rules,
        newlyAdded,
        pseudonymIdSet
      );
      workingEntries = res.updatedEntries;
      if (res.replacementCount > 0) {
        replacementCount += res.replacementCount;
        changed = true;
      }
      return res.xml;
    });

    if (changed) {
      zip.file(xmlPath, nextXml);
    }
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  return {
    blob,
    updatedEntries: workingEntries,
    newlyAdded,
    replacementCount,
    pseudonymIds: Array.from(pseudonymIdSet).sort(),
  };
}

/**
 * Extracts a readable text preview from all worksheets of an Excel (.xlsx / .xls) file.
 */
export function extractPreviewFromExcelBuffer(buffer: ArrayBuffer): {
  text: string;
  sheetCount: number;
  cellCount: number;
} {
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sections: string[] = [];
  let cellCount = 0;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<(string | number | boolean | null | undefined)[]>(
      sheet,
      { header: 1, raw: false }
    );
    const lines: string[] = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const formatted = row.map((v) => String(v ?? '').trim());
      if (formatted.some(Boolean)) {
        cellCount += formatted.filter(Boolean).length;
        lines.push(formatted.join('\t').replace(/\t+$/, ''));
      }
    }
    if (lines.length > 0) {
      sections.push(
        workbook.SheetNames.length > 1 ? `=== ${sheetName} ===\n${lines.join('\n')}` : lines.join('\n')
      );
    }
  }

  return {
    text: sections.join('\n\n').trim(),
    sheetCount: workbook.SheetNames.length,
    cellCount,
  };
}

/**
 * Transforms an Excel (.xlsx / .xls) workbook cell-by-cell across all worksheets.
 * Preserves worksheet names, column widths, merged ranges, numeric/date cells, and formulas.
 */
export function transformExcelBuffer(
  buffer: ArrayBuffer,
  mode: 'hide' | 'show',
  entries: MappingEntry[],
  rules: DetectionRules
): ExcelTransformResult {
  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellFormula: true,
    cellStyles: true,
  });

  let workingEntries = [...entries];
  const newlyAdded: MappingEntry[] = [];
  const pseudonymIdSet = new Set<string>();
  let replacementCount = 0;
  let transformedCellCount = 0;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    for (const cellAddress of Object.keys(sheet)) {
      if (cellAddress.startsWith('!')) continue;
      const cell = sheet[cellAddress] as XLSX.CellObject | undefined;
      if (!cell) continue;
      // Preserve formulas and non-string numeric/boolean/date cells untouched
      if (cell.f || cell.t !== 's' || typeof cell.v !== 'string') continue;
      if (!cell.v.trim()) continue;

      const processed =
        mode === 'hide'
          ? pseudonymizeText(cell.v, workingEntries, rules)
          : depseudonymizeText(cell.v, workingEntries);

      workingEntries = processed.updatedEntries;
      if (processed.newlyAdded.length > 0) {
        newlyAdded.push(...processed.newlyAdded);
      }

      if (processed.outputText !== cell.v && processed.replacements.length > 0) {
        cell.v = processed.outputText;
        cell.w = processed.outputText;
        delete cell.h;
        delete cell.r;
        transformedCellCount++;
        replacementCount += processed.replacements.length;
        for (const rep of processed.replacements) {
          const token = mode === 'hide' ? rep.replacement : rep.original;
          if (/^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(token)) {
            pseudonymIdSet.add(token);
          }
        }
      }
    }
  }

  const out = XLSX.write(workbook, {
    bookType: 'xlsx',
    type: 'array',
  }) as ArrayBuffer;

  const blob = new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  return {
    blob,
    updatedEntries: workingEntries,
    newlyAdded,
    replacementCount,
    sheetCount: workbook.SheetNames.length,
    transformedCellCount,
    pseudonymIds: Array.from(pseudonymIdSet).sort(),
  };
}

export async function extractTextFromPdfBuffer(buffer: ArrayBuffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
  }

  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let currentLine = '';

    for (const item of content.items) {
      if ('str' in item) {
        currentLine += item.str;
        if ('hasEOL' in item && item.hasEOL) {
          lines.push(currentLine.trimEnd());
          currentLine = '';
        } else {
          currentLine += ' ';
        }
      }
    }
    if (currentLine.trim()) {
      lines.push(currentLine.trimEnd());
    }
    pages.push(lines.join('\n').replace(/ {2,}/g, ' ').trim());
  }

  return pages.filter(Boolean).join('\n\n');
}

export async function extractTextFromDocument(file: File): Promise<ExtractedDocument> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.docx')) {
    const buffer = await file.arrayBuffer();
    const text = await extractTextFromDocxBuffer(buffer);
    return { text, format: 'docx', fileName: file.name, rawBuffer: buffer };
  }

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const buffer = await file.arrayBuffer();
    const { text } = extractPreviewFromExcelBuffer(buffer);
    return { text, format: 'xlsx', fileName: file.name, rawBuffer: buffer };
  }

  if (lower.endsWith('.pdf')) {
    const buffer = await file.arrayBuffer();
    const text = await extractTextFromPdfBuffer(buffer);
    return { text, format: 'pdf', fileName: file.name };
  }

  const text = await file.text();
  return { text, format: 'txt', fileName: file.name };
}

export async function buildDocxBlobFromText(text: string): Promise<Blob> {
  const zip = new JSZip();
  const paragraphsXml = text
    .split(/\r?\n/)
    .map(
      (line) =>
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphsXml}</w:body>
</w:document>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

function buildOutputFilename(inputName: string, mode: 'hide' | 'show', forceExt?: string): string {
  const suffix = mode === 'hide' ? '_pseudonymisiert' : '_klartext';
  const dotIdx = inputName.lastIndexOf('.');
  if (dotIdx <= 0) {
    return `${inputName}${suffix}${forceExt ? `.${forceExt}` : '.txt'}`;
  }
  const base = inputName.slice(0, dotIdx);
  const ext = forceExt || inputName.slice(dotIdx + 1);
  return `${base}${suffix}.${ext}`;
}

/**
 * Processes multiple Word (.docx, layout-preserving), Excel (.xlsx/.xls, cell-preserving),
 * PDF, or text files in one pass with shared consistent pseudonyms and bundles all
 * transformed files into a single ZIP.
 */
export async function processBatchFilesToZip(
  files: File[],
  mode: 'hide' | 'show',
  entries: MappingEntry[],
  rules: DetectionRules
): Promise<BatchZipResult> {
  const outZip = new JSZip();
  let workingEntries = [...entries];
  const newlyAdded: MappingEntry[] = [];
  const pseudonymIdSet = new Set<string>();
  const results: BatchFileResult[] = [];
  let totalReplacements = 0;

  const collectIds = (reps: { original: string; replacement: string }[]) => {
    for (const rep of reps) {
      const token = mode === 'hide' ? rep.replacement : rep.original;
      if (/^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(token)) {
        pseudonymIdSet.add(token);
      }
    }
  };

  for (const file of files) {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.docx')) {
        const buffer = await file.arrayBuffer();
        const res = await transformDocxBuffer(buffer, mode, workingEntries, rules);
        workingEntries = res.updatedEntries;
        newlyAdded.push(...res.newlyAdded);
        res.pseudonymIds.forEach((id) => pseudonymIdSet.add(id));
        totalReplacements += res.replacementCount;
        const outputName = buildOutputFilename(file.name, mode, 'docx');
        outZip.file(outputName, await res.blob.arrayBuffer());
        results.push({
          inputName: file.name,
          outputName,
          format: 'docx',
          layoutPreserved: true,
          replacementCount: res.replacementCount,
        });
      } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const res = transformExcelBuffer(buffer, mode, workingEntries, rules);
        workingEntries = res.updatedEntries;
        newlyAdded.push(...res.newlyAdded);
        res.pseudonymIds.forEach((id) => pseudonymIdSet.add(id));
        totalReplacements += res.replacementCount;
        const outputName = buildOutputFilename(file.name, mode, 'xlsx');
        outZip.file(outputName, await res.blob.arrayBuffer());
        results.push({
          inputName: file.name,
          outputName,
          format: 'xlsx',
          layoutPreserved: true,
          replacementCount: res.replacementCount,
        });
      } else if (lower.endsWith('.pdf')) {
        const buffer = await file.arrayBuffer();
        const extracted = await extractTextFromPdfBuffer(buffer);
        const res =
          mode === 'hide'
            ? pseudonymizeText(extracted, workingEntries, rules)
            : depseudonymizeText(extracted, workingEntries);
        workingEntries = res.updatedEntries;
        newlyAdded.push(...res.newlyAdded);
        collectIds(res.replacements);
        totalReplacements += res.replacements.length;
        const outputName = buildOutputFilename(file.name, mode, 'txt');
        outZip.file(outputName, res.outputText);
        results.push({
          inputName: file.name,
          outputName,
          format: 'pdf',
          layoutPreserved: false,
          replacementCount: res.replacements.length,
        });
      } else {
        const rawText = await file.text();
        const res =
          mode === 'hide'
            ? pseudonymizeText(rawText, workingEntries, rules)
            : depseudonymizeText(rawText, workingEntries);
        workingEntries = res.updatedEntries;
        newlyAdded.push(...res.newlyAdded);
        collectIds(res.replacements);
        totalReplacements += res.replacements.length;
        const outputName = buildOutputFilename(file.name, mode);
        outZip.file(outputName, res.outputText);
        results.push({
          inputName: file.name,
          outputName,
          format: 'txt',
          layoutPreserved: true,
          replacementCount: res.replacements.length,
        });
      }
    } catch (err) {
      results.push({
        inputName: file.name,
        outputName: '',
        format: lower.endsWith('.docx')
          ? 'docx'
          : lower.endsWith('.xlsx') || lower.endsWith('.xls')
          ? 'xlsx'
          : lower.endsWith('.pdf')
          ? 'pdf'
          : 'txt',
        layoutPreserved: false,
        replacementCount: 0,
        error: err instanceof Error ? err.message : 'Datei konnte nicht verarbeitet werden.',
      });
    }
  }

  const zipBlob = await outZip.generateAsync({ type: 'blob' });
  return {
    zipBlob,
    updatedEntries: workingEntries,
    newlyAdded,
    results,
    totalReplacements,
    pseudonymIds: Array.from(pseudonymIdSet).sort(),
  };
}
