import type {
  AuditEventType,
  MappingCategory,
  ReplacementStats,
  SessionAuditEvent,
} from '../types/anondesk';

const SAFE_PSEUDONYM_ID_RE = /^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/;

const EVENT_TYPE_LABEL: Record<AuditEventType, string> = {
  pseudonymize: 'Pseudonymisierung',
  depseudonymize: 'Ent-Pseudonymisierung',
  manual_selection: '1-Klick-Markierung',
  export_docx: 'Word-Export (.docx)',
  export_xlsx: 'Excel-Export (.xlsx)',
  export_txt: 'Text-Export (.txt)',
  copy: 'Zwischenablage (Kopiert)',
  batch: 'Stapelverarbeitung (ZIP)',
  leak_override: 'Leck-Warnung bestätigt',
  maintenance: 'Datenbank-Wartung',
};

export interface AuditReportContext {
  databaseName: string;
  stats: ReplacementStats;
  rulesActiveCount: number;
  whitelistCount: number;
  pinProtected: boolean;
  privateMode: boolean;
}

export function getAuditEventLabel(type: AuditEventType): string {
  return EVENT_TYPE_LABEL[type] ?? type;
}

/**
 * Guarantees that pseudonymIds contains exclusively bracketed placeholder IDs
 * so clear text can never accidentally leak into audit logs or GDPR reports.
 */
export function sanitizePseudonymIds(ids: string[]): string[] {
  const unique = new Set<string>();
  for (const raw of ids) {
    const clean = raw.trim();
    if (SAFE_PSEUDONYM_ID_RE.test(clean)) {
      unique.add(clean);
    }
  }
  return Array.from(unique).sort();
}

export function createAuditEvent(params: {
  type: AuditEventType;
  mode?: 'hide' | 'show';
  databaseName: string;
  replacementCount?: number;
  newEntriesCount?: number;
  leakCount?: number;
  byCategory?: Partial<Record<MappingCategory, number>>;
  pseudonymIds?: string[];
  fileFormat?: 'txt' | 'docx' | 'xlsx' | 'pdf' | 'zip';
  layoutPreserved?: boolean;
  note?: string;
  timestamp?: string;
}): SessionAuditEvent {
  return {
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: params.timestamp ?? new Date().toISOString(),
    type: params.type,
    mode: params.mode,
    databaseName: params.databaseName,
    replacementCount: params.replacementCount ?? 0,
    newEntriesCount: params.newEntriesCount ?? 0,
    leakCount: params.leakCount ?? 0,
    byCategory: {
      patient: params.byCategory?.patient ?? 0,
      date: params.byCategory?.date ?? 0,
      time: params.byCategory?.time ?? 0,
      custom: params.byCategory?.custom ?? 0,
    },
    pseudonymIds: sanitizePseudonymIds(params.pseudonymIds ?? []),
    fileFormat: params.fileFormat,
    layoutPreserved: params.layoutPreserved,
    note: params.note,
  };
}

function formatGermanTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatCategorySummary(byCategory: Record<MappingCategory, number>): string {
  return `Patienten: ${byCategory.patient} | Daten: ${byCategory.date} | Uhrzeiten: ${byCategory.time} | Begriffe/Regex: ${byCategory.custom}`;
}

export function buildSingleOperationReportText(
  event: SessionAuditEvent,
  context: Omit<AuditReportContext, 'stats'>
): string {
  const safeIds = sanitizePseudonymIds(event.pseudonymIds);
  const lines = [
    '====================================================================',
    "FLORIAN'S PSEUDONYMISIERER — DSGVO-PRÜFBERICHT (EINZELVORGANG)",
    '====================================================================',
    'Datenschutz-Garantie: Dieser Bericht enthält KEINE Klartexte.',
    'Es werden ausschließlich Zeitstempel, Zählwerte und Pseudonym-IDs',
    'dokumentiert.',
    '',
    `Vorgang:              ${getAuditEventLabel(event.type)}`,
    `Zeitstempel:          ${formatGermanTimestamp(event.timestamp)}`,
    `Datenbank-Profil:     ${event.databaseName}`,
    `Modus:                ${event.mode === 'show' ? 'Ent-Pseudonymisierung' : 'Pseudonymisierung'}`,
    `Dateiformat:          ${event.fileFormat ? event.fileFormat.toUpperCase() : 'Texteditor'}${
      event.layoutPreserved ? ' (Original-Layout erhalten)' : ''
    }`,
    '',
    '--- SCHUTZSTATUS ---',
    `Aktive Erkennungsregeln: ${context.rulesActiveCount}`,
    `Ausschlussliste-Einträge: ${context.whitelistCount}`,
    `PIN-Sperre aktiv:         ${context.pinProtected ? 'Ja (PBKDF2-SHA256)' : 'Nein'}`,
    `Privatmodus aktiv:        ${context.privateMode ? 'Ja (keine Browser-Speicherung)' : 'Nein'}`,
    '',
    '--- ERGEBNIS-KENNZAHLEN ---',
    `Ersetzungen gesamt:       ${event.replacementCount}`,
    `Neu angelegte Einträge:   ${event.newEntriesCount}`,
    `Erkannte Leck-Warnungen:  ${event.leakCount}`,
    `Aufschlüsselung:          ${formatCategorySummary(event.byCategory)}`,
    '',
    '--- VERWENDETE PSEUDONYM-IDS (OHNE KLARTEXT) ---',
    safeIds.length > 0 ? safeIds.join(', ') : '(keine Pseudonym-IDs in diesem Vorgang)',
    '',
    event.note ? `Hinweis: ${event.note}` : '',
    '====================================================================',
  ];
  return lines.filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\r\n');
}

export function buildGdprReportText(
  events: SessionAuditEvent[],
  context: AuditReportContext
): string {
  const header = [
    '====================================================================',
    "FLORIAN'S PSEUDONYMISIERER — DSGVO-PRÜFBERICHT & SITZUNGS-PROTOKOLL",
    '====================================================================',
    `Erstellt am:              ${formatGermanTimestamp(new Date().toISOString())}`,
    `Aktive Datenbank:         ${context.databaseName}`,
    'Datenschutz-Garantie:     Dieser Bericht enthält KEINE Klartexte.',
    '                          Nur Metadaten, Zählwerte & Pseudonym-IDs.',
    '',
    '--- SYSTEM- & SCHUTZSTATUS ---',
    `Aktive Erkennungsregeln:  ${context.rulesActiveCount}`,
    `Ausschlussliste-Einträge: ${context.whitelistCount}`,
    `PIN-Sperre aktiv:         ${context.pinProtected ? 'Ja (PBKDF2-SHA256)' : 'Nein'}`,
    `Privatmodus aktiv:        ${context.privateMode ? 'Ja (keine Browser-Speicherung)' : 'Nein'}`,
    '',
    '--- KUMULIERTE ERSETZUNGSSTATISTIK ---',
    `Durchläufe gesamt:        ${context.stats.totalRuns}`,
    `Pseudonymisiert:          ${context.stats.totalPseudonymized}`,
    `Wiederhergestellt:        ${context.stats.totalRestored}`,
    `Automatisch erkannt:      ${context.stats.totalAutoDetected}`,
    `Nach Kategorien:          ${formatCategorySummary(context.stats.byCategory)}`,
    '',
    `--- SITZUNGS-PROTOKOLL (${events.length} EINTRÄGE) ---`,
  ];

  if (events.length === 0) {
    header.push('(Noch keine protokollierten Vorgänge in dieser Sitzung.)');
  } else {
    for (const ev of events) {
      const safeIds = sanitizePseudonymIds(ev.pseudonymIds);
      header.push(
        `[${formatGermanTimestamp(ev.timestamp)}] ${getAuditEventLabel(ev.type)} | DB: ${
          ev.databaseName
        } | Ersetzungen: ${ev.replacementCount} | Neu: ${ev.newEntriesCount} | Lecks: ${
          ev.leakCount
        }${ev.fileFormat ? ` | Format: ${ev.fileFormat.toUpperCase()}` : ''}`
      );
      if (safeIds.length > 0) {
        header.push(`   IDs: ${safeIds.join(', ')}`);
      }
      if (ev.note) {
        header.push(`   Hinweis: ${ev.note}`);
      }
    }
  }

  header.push('====================================================================');
  return header.join('\r\n');
}

export function buildAuditReportJson(
  events: SessionAuditEvent[],
  context: AuditReportContext
): string {
  const sanitizedEvents = events.map((ev) => ({
    ...ev,
    pseudonymIds: sanitizePseudonymIds(ev.pseudonymIds),
  }));
  return JSON.stringify(
    {
      format: 'florians-pseudo-gdpr-audit-v1',
      generatedAt: new Date().toISOString(),
      containsClearText: false,
      context,
      events: sanitizedEvents,
    },
    null,
    2
  );
}
