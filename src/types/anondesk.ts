export type MappingCategory = 'patient' | 'date' | 'time' | 'custom';

export interface MappingEntry {
  id: string;
  category: MappingCategory;
  clearText: string;
  pseudonym: string;
  status: 'Aktiv' | 'Inaktiv';
  source: 'manuell' | 'auto' | 'import';
  createdAt: string;
}

export interface CustomRegexRule {
  id: string;
  name: string;
  pattern: string;
  prefix: string;
  category: MappingCategory;
  enabled: boolean;
}

export type DetectionStage = 'vorlauf' | 'engine' | 'nachzug' | 'restwort';

export type RundlaufStatus = 'exakt' | 'wortlaut' | 'fehler';

export interface RundlaufResult {
  status: RundlaufStatus;
  label: 'zeichengenau' | 'im Wortlaut' | 'weicht ab';
  safeToForward: boolean;
  details?: string;
}

export interface OutputCheckResult {
  safe: boolean;
  unknownPlaceholders: string[];
  leakedPiiMatches: string[];
}

export interface DetectionRules {
  detectTableNames: boolean;     // "Nachname, Vorname"
  expandNameAliases: boolean;    // "Vorname Nachname" & "Nachname" aus "Nachname, Vorname"
  detectTitledNames: boolean;    // "Herr / Frau / Dr. / Prof. / Patient ..."
  detectDates: boolean;          // TT.MM.JJJJ
  detectTimes: boolean;          // HH:MM
  detectEmails: boolean;         // E-Mail-Adressen
  detectPhones: boolean;         // Telefonnummern
  detectIbans: boolean;          // IBAN (Mod-97 validiert)
  detectAddresses: boolean;      // Straßen, Hausnummern & PLZ + Ort
  detectCaseIds: boolean;        // Aktenzeichen, Fall- & Patientennummern
  detectTaxIds?: boolean;        // Deutsche Steuer-ID (11-stellig, ISO 7064)
  detectSvnr?: boolean;          // Rentenversicherungsnummer (SVNR)
  detectHealthIds?: boolean;     // eGK Krankenversichertennummer
  detectCreditCards?: boolean;   // Kreditkarten (Luhn-validiert, ohne IBAN-Überlappung)
  detectLicensePlates?: boolean; // Deutsche KFZ-Kennzeichen
  enableRestwortPass?: boolean;  // Stufe 4: Restwort-Nachname nach Namenserkennung
  enableRundlaufCheck?: boolean; // 3-stufige Rundlauf-Prüfung (zeichengenau/im Wortlaut/weicht ab)
  learnedTerms?: string[];       // Stufe 3 (Nachzug): Manuell nachgelernte Begriffe
  customRegexRules: CustomRegexRule[];
  whitelist: string[];           // Ausschlussliste: Begriffe, die niemals pseudonymisiert werden
}

export interface ReplacementStats {
  totalRuns: number;
  totalPseudonymized: number;
  totalRestored: number;
  totalAutoDetected: number;
  byCategory: Record<MappingCategory, number>;
}

export interface WindowsConfig {
  excelFileName: string;
  sheetName: string;
  startRow: number;
  hotkeyInputWindow: string;
  hotkeyPseudonymize: string;
  hotkeyRestore: string;
  serverPort: number;
  enablePluginServer: boolean;
  rules: DetectionRules;
}

export interface ReplacementMatch {
  original: string;
  replacement: string;
  category: MappingCategory;
  isNew: boolean;
  stage?: DetectionStage;
}

export interface ProcessResult {
  outputText: string;
  updatedEntries: MappingEntry[];
  newlyAdded: MappingEntry[];
  replacements: ReplacementMatch[];
  rundlauf?: RundlaufResult;
}

export type ThemeMode = 'light' | 'dark';

export interface AudioSettings {
  soundEnabled: boolean;
  volume: number; // 0..100
  ttsEnabled: boolean;
}

export interface PrivacySettings {
  privateMode: boolean;                   // Keine Speicherung im Browser (localStorage)
  autoClearMinutes: number;               // 0 = Aus, sonst Minuten bis zum automatischen Leeren
  blockDatabaseInSensitiveMode: boolean;  // Sperrt Datenbank-Ansicht/-Bearbeitung in sensiblen Browser-Umgebungen
  sensitivePinHash?: string;              // PBKDF2-SHA256 Hash der Entsperr-PIN (kein Klartext)
  sensitivePinSalt?: string;              // Base64-Salt fuer PIN-Pruefung
}

export interface DatabaseProfile {
  id: string;
  name: string;
  entries: MappingEntry[];
}

export type DatabaseAction =
  | 'view'
  | 'add'
  | 'edit'
  | 'delete'
  | 'import'
  | 'export'
  | 'manage'
  | 'maintain';

export type AuditEventType =
  | 'pseudonymize'
  | 'depseudonymize'
  | 'manual_selection'
  | 'export_docx'
  | 'export_xlsx'
  | 'export_txt'
  | 'copy'
  | 'batch'
  | 'leak_override'
  | 'maintenance';

export interface SessionAuditEvent {
  id: string;
  timestamp: string;
  type: AuditEventType;
  mode?: 'hide' | 'show';
  databaseName: string;
  replacementCount: number;
  newEntriesCount: number;
  leakCount: number;
  byCategory: Record<MappingCategory, number>;
  /** Strictly bracketed pseudonym tokens only (e.g. [PATIENT_01]) — never clear text */
  pseudonymIds: string[];
  fileFormat?: 'txt' | 'docx' | 'xlsx' | 'pdf' | 'zip';
  layoutPreserved?: boolean;
  /** Short anonymized note — never contains clear text */
  note?: string;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  soundEnabled: true,
  volume: 60,
  ttsEnabled: false,
};

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  privateMode: false,
  autoClearMinutes: 5,
  blockDatabaseInSensitiveMode: false,
};

export const DEFAULT_REPLACEMENT_STATS: ReplacementStats = {
  totalRuns: 0,
  totalPseudonymized: 0,
  totalRestored: 0,
  totalAutoDetected: 0,
  byCategory: {
    patient: 0,
    date: 0,
    time: 0,
    custom: 0,
  },
};

export const DEFAULT_WINDOWS_CONFIG: WindowsConfig = {
  excelFileName: 'Mapping_Datenbank.xlsx',
  sheetName: 'Mapping',
  startRow: 17,
  hotkeyInputWindow: 'ctrl+alt+m',
  hotkeyPseudonymize: 'ctrl+alt+p',
  hotkeyRestore: 'ctrl+alt+r',
  serverPort: 5050,
  enablePluginServer: true,
  rules: {
    detectTableNames: true,
    expandNameAliases: true,
    detectTitledNames: true,
    detectDates: true,
    detectTimes: true,
    detectEmails: true,
    detectPhones: true,
    detectIbans: false,
    detectAddresses: true,
    detectCaseIds: true,
    detectTaxIds: true,
    detectSvnr: true,
    detectHealthIds: true,
    detectCreditCards: true,
    detectLicensePlates: false,
    enableRestwortPass: true,
    enableRundlaufCheck: true,
    learnedTerms: [],
    customRegexRules: [],
    whitelist: [],
  },
};

export const INITIAL_MAPPINGS: MappingEntry[] = [
  {
    id: 'seed-p-1',
    category: 'patient',
    clearText: 'Mustermann, Max',
    pseudonym: '[PATIENT_01]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
  {
    id: 'seed-p-2',
    category: 'patient',
    clearText: 'Beispiel, Erika',
    pseudonym: '[PATIENT_02]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
  {
    id: 'seed-d-1',
    category: 'date',
    clearText: '04.11.2026',
    pseudonym: '[DATUM_01]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
  {
    id: 'seed-t-1',
    category: 'time',
    clearText: '09:00',
    pseudonym: '[ZEIT_01]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
  {
    id: 'seed-c-1',
    category: 'custom',
    clearText: 'Beispiel GmbH',
    pseudonym: '[FIRMA_01]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
  {
    id: 'seed-c-2',
    category: 'custom',
    clearText: 'Naumburg',
    pseudonym: '[ORT_01]',
    status: 'Aktiv',
    source: 'manuell',
    createdAt: '2026-11-24',
  },
];
