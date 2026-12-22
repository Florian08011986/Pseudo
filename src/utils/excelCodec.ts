import * as XLSX from 'xlsx';
import type { MappingCategory, MappingEntry, WindowsConfig } from '../types/anondesk';
import { getNextPseudonym } from './pseudonymizer';

/**
 * Generates an Excel workbook (.xlsx) matching the user's exact layout:
 * - Sheet name: config.sheetName (default "Mapping")
 * - Header metadata rows above startRow (row 16 headers by default)
 * - Data rows starting at config.startRow (default 17):
 *   - Col A (0), B (1), C (2): Klartext_Patient, Pseudonym_Patient, Status
 *   - Col E (4), F (5), G (6): Klartext_Datum, Pseudonym_Datum, Status
 *   - Col I (8), J (9), K (10): Klartext_Uhrzeit, Pseudonym_Uhrzeit, Status
 *   - Col M (12), N (13), O (14): Klartext_Begriff, Pseudonym_Begriff, Status
 */
export function buildMappingWorkbookArray(
  entries: MappingEntry[],
  config: WindowsConfig
): Uint8Array {
  const startRow = Math.max(2, config.startRow);
  const headerRowIndex = startRow - 2; // 0-indexed row right above startRow (Row 16 when startRow=17)

  const patients = entries.filter((e) => e.category === 'patient');
  const dates = entries.filter((e) => e.category === 'date');
  const times = entries.filter((e) => e.category === 'time');
  const customs = entries.filter((e) => e.category === 'custom');

  const maxLen = Math.max(patients.length, dates.length, times.length, customs.length, 1);
  const totalRows = startRow - 1 + maxLen;

  const grid: string[][] = Array.from({ length: totalRows }, () => Array(15).fill(''));

  // Info block at top if there is room (matches the user's Excel template layout)
  if (headerRowIndex >= 3) {
    grid[0][0] = "Florian's Pseudonymisierer — Lokale Pseudonymisierungs-Datenbank";
    grid[1][0] = 'Wichtig: Diese Datei strikt lokal speichern (nicht in Cloud-Ordnern wie OneDrive oder Google Drive).';
    grid[2][0] = `Tabellenblatt: ${config.sheetName} | Datenbeginn: Zeile ${startRow}`;
  }

  grid[headerRowIndex][0] = 'Klartext_Patient';
  grid[headerRowIndex][1] = 'Pseudonym_Patient';
  grid[headerRowIndex][2] = 'Status';

  grid[headerRowIndex][4] = 'Klartext_Datum';
  grid[headerRowIndex][5] = 'Pseudonym_Datum';
  grid[headerRowIndex][6] = 'Status';

  grid[headerRowIndex][8] = 'Klartext_Uhrzeit';
  grid[headerRowIndex][9] = 'Pseudonym_Uhrzeit';
  grid[headerRowIndex][10] = 'Status';

  grid[headerRowIndex][12] = 'Klartext_Begriff';
  grid[headerRowIndex][13] = 'Pseudonym_Begriff';
  grid[headerRowIndex][14] = 'Status';

  for (let i = 0; i < maxLen; i++) {
    const r = grid[startRow - 1 + i];
    if (patients[i]) {
      r[0] = patients[i].clearText;
      r[1] = patients[i].pseudonym;
      r[2] = patients[i].status;
    }
    if (dates[i]) {
      r[4] = dates[i].clearText;
      r[5] = dates[i].pseudonym;
      r[6] = dates[i].status;
    }
    if (times[i]) {
      r[8] = times[i].clearText;
      r[9] = times[i].pseudonym;
      r[10] = times[i].status;
    }
    if (customs[i]) {
      r[12] = customs[i].clearText;
      r[13] = customs[i].pseudonym;
      r[14] = customs[i].status;
    }
  }

  const ws = XLSX.utils.aoa_to_sheet(grid);
  ws['!cols'] = [
    { wch: 26 }, { wch: 18 }, { wch: 10 }, { wch: 4 },
    { wch: 16 }, { wch: 16 }, { wch: 10 }, { wch: 4 },
    { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 4 },
    { wch: 28 }, { wch: 18 }, { wch: 10 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, config.sheetName || 'Mapping');

  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

export function parseUploadedMappingFile(
  buffer: ArrayBuffer,
  config: WindowsConfig
): { entries: MappingEntry[]; sheetUsed: string } {
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetName = workbook.SheetNames.includes(config.sheetName)
    ? config.sheetName
    : workbook.SheetNames[0];

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<(string | number | null | undefined)[]>(sheet, {
    header: 1,
    raw: false,
  });

  // Detect start row: if configured startRow-1 has data, start there; otherwise scan for header
  let startIdx = Math.max(0, config.startRow - 1);
  const headerIdx = rows.findIndex(
    (r) =>
      Array.isArray(r) &&
      r.some((cell) => typeof cell === 'string' && cell.toLowerCase().includes('klartext_patient'))
  );
  if (headerIdx >= 0) {
    startIdx = headerIdx + 1;
  } else if (rows.length < startIdx && rows.length > 0) {
    startIdx = 0;
  }

  const imported: MappingEntry[] = [];
  const today = new Date().toISOString().slice(0, 10);

  const pushEntry = (
    category: MappingCategory,
    clearRaw: unknown,
    pseudoRaw: unknown,
    statusRaw: unknown,
    rowIndex: number
  ) => {
    const clearText = String(clearRaw ?? '').trim();
    if (!clearText) return;
    const pseudoCandidate = String(pseudoRaw ?? '').trim();
    const pseudonym = pseudoCandidate || getNextPseudonym(imported, category);
    const statusStr = String(statusRaw ?? '').trim().toLowerCase();
    const status: 'Aktiv' | 'Inaktiv' = statusStr === 'inaktiv' ? 'Inaktiv' : 'Aktiv';

    if (imported.some((e) => e.clearText === clearText && e.category === category)) return;

    imported.push({
      id: `imp-${category}-${rowIndex}-${imported.length}`,
      category,
      clearText,
      pseudonym,
      status,
      source: 'import',
      createdAt: today,
    });
  };

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;

    pushEntry('patient', row[0], row[1], row[2], i);
    pushEntry('date', row[4], row[5], row[6], i);
    pushEntry('time', row[8], row[9], row[10], i);
    pushEntry('custom', row[12], row[13], row[14], i);
  }

  return { entries: imported, sheetUsed: sheetName };
}

function normalizeBulkCategory(raw: string | undefined, fallback: MappingCategory): MappingCategory {
  const val = (raw ?? '').trim().toLowerCase();
  if (val === 'patient' || val === 'patienten' || val === 'a/b') return 'patient';
  if (val === 'date' || val === 'datum' || val === 'daten' || val === 'e/f') return 'date';
  if (val === 'time' || val === 'uhrzeit' || val === 'zeit' || val === 'i/j') return 'time';
  if (val === 'custom' || val === 'begriff' || val === 'begriffe' || val === 'm/n') return 'custom';
  return fallback;
}

export interface BulkExcelParseResult {
  newEntries: MappingEntry[];
  duplicateCount: number;
  skippedCount: number;
}

/**
 * Parses rows copied straight from Microsoft Excel (tab-separated) or CSV (semicolon-separated)
 * into MappingEntry items ready to merge into the active database.
 * Supported column orders per row:
 *   - 1 col:  Klartext
 *   - 2 cols: Klartext | Pseudonym
 *   - 3 cols: Klartext | Pseudonym | Kategorie (or Status if Aktiv/Inaktiv)
 *   - 4 cols: Klartext | Pseudonym | Kategorie | Status
 */
export function parseBulkExcelRows(
  rawText: string,
  defaultCategory: MappingCategory,
  existingEntries: MappingEntry[],
  todayIso = new Date().toISOString().slice(0, 10)
): BulkExcelParseResult {
  const lines = rawText.split(/\r?\n/);
  const working: MappingEntry[] = [...existingEntries];
  const newEntries: MappingEntry[] = [];
  let duplicateCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    const delimiter = rawLine.includes('\t') ? '\t' : rawLine.includes(';') ? ';' : null;
    const cols = delimiter
      ? rawLine.split(delimiter).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim())
      : [rawLine];

    const clearText = cols[0] ?? '';
    const lowerClear = clearText.toLowerCase();
    if (
      !clearText ||
      lowerClear === 'klartext' ||
      lowerClear.startsWith('klartext_') ||
      lowerClear === 'kategorie'
    ) {
      skippedCount++;
      continue;
    }

    let category = defaultCategory;
    let status: 'Aktiv' | 'Inaktiv' = 'Aktiv';
    const rawPseudo = cols[1] ?? '';

    if (cols[2]) {
      const col2Lower = cols[2].toLowerCase();
      if (col2Lower === 'aktiv' || col2Lower === 'inaktiv') {
        status = col2Lower === 'inaktiv' ? 'Inaktiv' : 'Aktiv';
      } else {
        category = normalizeBulkCategory(cols[2], defaultCategory);
      }
    }
    if (cols[3]) {
      status = cols[3].toLowerCase() === 'inaktiv' ? 'Inaktiv' : 'Aktiv';
    }

    const exists = working.some(
      (e) => e.clearText.toLowerCase() === clearText.toLowerCase() && e.category === category
    );
    if (exists) {
      duplicateCount++;
      continue;
    }

    const pseudonym = rawPseudo || getNextPseudonym(working, category);
    const entry: MappingEntry = {
      id: `bulk-${category}-${i}-${Date.now()}-${newEntries.length}`,
      category,
      clearText,
      pseudonym,
      status,
      source: 'import',
      createdAt: todayIso,
    };
    working.push(entry);
    newEntries.push(entry);
  }

  return { newEntries, duplicateCount, skippedCount };
}

