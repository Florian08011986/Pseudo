import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Columns2,
  Copy,
  FileCheck2,
  FileDown,
  FileUp,
  Lock,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  X,
} from 'lucide-react';
import { DatabaseModal } from './components/DatabaseModal';
import { GearMenu } from './components/GearMenu';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_PRIVACY_SETTINGS,
  DEFAULT_REPLACEMENT_STATS,
  DEFAULT_WINDOWS_CONFIG,
  INITIAL_MAPPINGS,
  type AudioSettings,
  type DatabaseAction,
  type DatabaseProfile,
  type MappingCategory,
  type MappingEntry,
  type OutputCheckResult,
  type PrivacySettings,
  type ReplacementStats,
  type RundlaufResult,
  type SessionAuditEvent,
  type ThemeMode,
  type WindowsConfig,
} from './types/anondesk';
import { playFeedbackTone, speakOutputText, stopSpeaking } from './utils/audioFeedback';
import {
  buildSingleOperationReportText,
  createAuditEvent,
} from './utils/auditReport';
import { verifyPin } from './utils/cryptoBackup';
import {
  buildDocxBlobFromText,
  extractTextFromDocument,
  transformDocxBuffer,
  transformExcelBuffer,
} from './utils/documentCodec';
import {
  buildInlineDiffSegments,
  checkCloudOutput,
  depseudonymizeText,
  detectPotentialLeaks,
  detectSuspiciousTerms,
  escapeRegExp,
  getNextPseudonym,
  pseudonymizeText,
  type PotentialLeak,
} from './utils/pseudonymizer';
import { buildWindowsZipBlob } from './utils/windowsGenerator';

const STORAGE_KEYS = {
  databases: 'florians_pseudo_databases_v2',
  activeDbId: 'florians_pseudo_active_db_v2',
  config: 'florians_pseudo_config_v1',
  theme: 'florians_pseudo_theme_v1',
  audio: 'florians_pseudo_audio_v1',
  privacy: 'florians_pseudo_privacy_v1',
  stats: 'florians_pseudo_stats_v1',
  audit: 'florians_pseudo_audit_v1',
};

const LEGACY_STORAGE_KEYS = {
  legacyMappings: 'anondesk_mappings_v1',
  databases: 'anondesk_databases_v2',
  activeDbId: 'anondesk_active_db_v2',
  config: 'anondesk_config_v1',
  theme: 'anondesk_theme_v1',
  audio: 'anondesk_audio_v1',
  privacy: 'anondesk_privacy_v1',
};

function readWithFallback(primaryKey: string, legacyKey?: string): string | null {
  try {
    const direct = localStorage.getItem(primaryKey);
    if (direct !== null) return direct;
    return legacyKey ? localStorage.getItem(legacyKey) : null;
  } catch {
    return null;
  }
}

interface LastRunState {
  mode: 'hide' | 'show';
  sourceInput: string;
  outputText: string;
  newlyAdded: MappingEntry[];
  resultEntries: MappingEntry[];
  replacementCount: number;
  byCategory: Record<MappingCategory, number>;
  pseudonymIds: string[];
  rundlauf?: RundlaufResult;
  outputCheck?: OutputCheckResult;
}

interface LoadedDocxSource {
  fileName: string;
  buffer: ArrayBuffer;
  originalText: string;
}

interface LoadedExcelSource {
  fileName: string;
  buffer: ArrayBuffer;
  originalText: string;
}

interface PendingLeakConfirmation {
  action: 'copy' | 'docx' | 'xlsx' | 'txt';
  leaks: PotentialLeak[];
}

interface UndoSnapshot {
  inputText: string;
  outputText: string;
  mappings: MappingEntry[];
}

function loadInitialDatabases(): DatabaseProfile[] {
  try {
    const rawDbs = readWithFallback(STORAGE_KEYS.databases, LEGACY_STORAGE_KEYS.databases);
    if (rawDbs) {
      const parsed = JSON.parse(rawDbs);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as DatabaseProfile[];
      }
    }
  } catch {
    // Fall back to legacy mappings or seed data
  }

  let initialEntries = INITIAL_MAPPINGS;
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEYS.legacyMappings);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (Array.isArray(parsed)) {
        initialEntries = parsed as MappingEntry[];
      }
    }
  } catch {
    // Ignore
  }

  return [
    {
      id: 'db-default',
      name: DEFAULT_WINDOWS_CONFIG.excelFileName,
      entries: initialEntries,
    },
  ];
}

function loadStoredConfig(): WindowsConfig {
  try {
    const raw = readWithFallback(STORAGE_KEYS.config, LEGACY_STORAGE_KEYS.config);
    if (!raw) return DEFAULT_WINDOWS_CONFIG;
    const parsed = JSON.parse(raw) as Partial<WindowsConfig>;
    return {
      excelFileName: parsed.excelFileName || DEFAULT_WINDOWS_CONFIG.excelFileName,
      sheetName: parsed.sheetName || DEFAULT_WINDOWS_CONFIG.sheetName,
      startRow: typeof parsed.startRow === 'number' ? parsed.startRow : DEFAULT_WINDOWS_CONFIG.startRow,
      hotkeyInputWindow: parsed.hotkeyInputWindow || DEFAULT_WINDOWS_CONFIG.hotkeyInputWindow,
      hotkeyPseudonymize: parsed.hotkeyPseudonymize || DEFAULT_WINDOWS_CONFIG.hotkeyPseudonymize,
      hotkeyRestore: parsed.hotkeyRestore || DEFAULT_WINDOWS_CONFIG.hotkeyRestore,
      serverPort: typeof parsed.serverPort === 'number' ? parsed.serverPort : DEFAULT_WINDOWS_CONFIG.serverPort,
      enablePluginServer:
        typeof parsed.enablePluginServer === 'boolean'
          ? parsed.enablePluginServer
          : DEFAULT_WINDOWS_CONFIG.enablePluginServer,
      rules: {
        ...DEFAULT_WINDOWS_CONFIG.rules,
        ...(parsed.rules ?? {}),
        customRegexRules: Array.isArray(parsed.rules?.customRegexRules)
          ? parsed.rules.customRegexRules
          : [],
        whitelist: Array.isArray(parsed.rules?.whitelist) ? parsed.rules.whitelist : [],
      },
    };
  } catch {
    return DEFAULT_WINDOWS_CONFIG;
  }
}

function loadStoredTheme(): ThemeMode {
  const raw = readWithFallback(STORAGE_KEYS.theme, LEGACY_STORAGE_KEYS.theme);
  return raw === 'dark' ? 'dark' : 'light';
}

function loadStoredAudio(): AudioSettings {
  try {
    const raw = readWithFallback(STORAGE_KEYS.audio, LEGACY_STORAGE_KEYS.audio);
    if (!raw) return DEFAULT_AUDIO_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    return {
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_AUDIO_SETTINGS.soundEnabled,
      volume:
        typeof parsed.volume === 'number'
          ? Math.max(10, Math.min(100, parsed.volume))
          : DEFAULT_AUDIO_SETTINGS.volume,
      ttsEnabled:
        typeof parsed.ttsEnabled === 'boolean'
          ? parsed.ttsEnabled
          : DEFAULT_AUDIO_SETTINGS.ttsEnabled,
    };
  } catch {
    return DEFAULT_AUDIO_SETTINGS;
  }
}

function loadStoredPrivacy(): PrivacySettings {
  try {
    const raw = readWithFallback(STORAGE_KEYS.privacy, LEGACY_STORAGE_KEYS.privacy);
    if (!raw) return DEFAULT_PRIVACY_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PrivacySettings>;
    return {
      privateMode:
        typeof parsed.privateMode === 'boolean'
          ? parsed.privateMode
          : DEFAULT_PRIVACY_SETTINGS.privateMode,
      autoClearMinutes:
        typeof parsed.autoClearMinutes === 'number'
          ? parsed.autoClearMinutes
          : DEFAULT_PRIVACY_SETTINGS.autoClearMinutes,
      blockDatabaseInSensitiveMode:
        typeof parsed.blockDatabaseInSensitiveMode === 'boolean'
          ? parsed.blockDatabaseInSensitiveMode
          : DEFAULT_PRIVACY_SETTINGS.blockDatabaseInSensitiveMode,
      sensitivePinHash:
        typeof parsed.sensitivePinHash === 'string' ? parsed.sensitivePinHash : undefined,
      sensitivePinSalt:
        typeof parsed.sensitivePinSalt === 'string' ? parsed.sensitivePinSalt : undefined,
    };
  } catch {
    return DEFAULT_PRIVACY_SETTINGS;
  }
}

function loadStoredStats(): ReplacementStats {
  try {
    const raw = readWithFallback(STORAGE_KEYS.stats);
    if (!raw) return DEFAULT_REPLACEMENT_STATS;
    const parsed = JSON.parse(raw) as Partial<ReplacementStats>;
    return {
      totalRuns: typeof parsed.totalRuns === 'number' ? parsed.totalRuns : 0,
      totalPseudonymized:
        typeof parsed.totalPseudonymized === 'number' ? parsed.totalPseudonymized : 0,
      totalRestored: typeof parsed.totalRestored === 'number' ? parsed.totalRestored : 0,
      totalAutoDetected:
        typeof parsed.totalAutoDetected === 'number' ? parsed.totalAutoDetected : 0,
      byCategory: {
        patient: parsed.byCategory?.patient ?? 0,
        date: parsed.byCategory?.date ?? 0,
        time: parsed.byCategory?.time ?? 0,
        custom: parsed.byCategory?.custom ?? 0,
      },
    };
  } catch {
    return DEFAULT_REPLACEMENT_STATS;
  }
}

function loadStoredAuditEvents(): SessionAuditEvent[] {
  try {
    const raw = readWithFallback(STORAGE_KEYS.audit);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SessionAuditEvent[]).slice(0, 100) : [];
  } catch {
    return [];
  }
}

function countByCategoryFromReplacements(
  replacements: { category: MappingCategory }[]
): Record<MappingCategory, number> {
  const counts: Record<MappingCategory, number> = {
    patient: 0,
    date: 0,
    time: 0,
    custom: 0,
  };
  for (const r of replacements) {
    counts[r.category] = (counts[r.category] ?? 0) + 1;
  }
  return counts;
}

function extractPseudonymIdsFromReplacements(
  replacements: { original: string; replacement: string }[],
  mode: 'hide' | 'show'
): string[] {
  const set = new Set<string>();
  for (const r of replacements) {
    const token = mode === 'hide' ? r.replacement : r.original;
    if (/^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(token)) {
      set.add(token);
    }
  }
  return Array.from(set).sort();
}

function mergeEntriesUnique(existing: MappingEntry[], incoming: MappingEntry[]): {
  merged: MappingEntry[];
  addedCount: number;
} {
  if (incoming.length === 0) return { merged: existing, addedCount: 0 };
  const merged = [...existing];
  let addedCount = 0;
  for (const item of incoming) {
    const exists = merged.some(
      (e) =>
        e.clearText.toLowerCase() === item.clearText.toLowerCase() &&
        e.category === item.category
    );
    if (!exists) {
      merged.push(item);
      addedCount++;
    }
  }
  return { merged, addedCount };
}

function isValidSelectionSnippet(text: string): boolean {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length < 2 || clean.length > 80) return false;
  if (/^\[[A-ZÄÖÜ_]+_\d+\]$/.test(clean)) return false;
  return true;
}

export default function App() {
  const [databases, setDatabases] = useState<DatabaseProfile[]>(loadInitialDatabases);
  const [activeDatabaseId, setActiveDatabaseId] = useState<string>(() => {
    return readWithFallback(STORAGE_KEYS.activeDbId, LEGACY_STORAGE_KEYS.activeDbId) || 'db-default';
  });
  const [config, setConfig] = useState<WindowsConfig>(loadStoredConfig);
  const [theme, setTheme] = useState<ThemeMode>(loadStoredTheme);
  const [audio, setAudio] = useState<AudioSettings>(loadStoredAudio);
  const [privacy, setPrivacy] = useState<PrivacySettings>(loadStoredPrivacy);
  const [stats, setStats] = useState<ReplacementStats>(loadStoredStats);
  const [auditEvents, setAuditEvents] = useState<SessionAuditEvent[]>(loadStoredAuditEvents);

  const [inputText, setInputText] = useState<string>('');
  const [outputText, setOutputText] = useState<string>('');
  const [lastRun, setLastRun] = useState<LastRunState | null>(null);
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);
  const [copied, setCopied] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [showDiffView, setShowDiffView] = useState(false);
  const [loadedDocxSource, setLoadedDocxSource] = useState<LoadedDocxSource | null>(null);
  const [loadedExcelSource, setLoadedExcelSource] = useState<LoadedExcelSource | null>(null);
  const [pendingLeakWarning, setPendingLeakWarning] = useState<PendingLeakConfirmation | null>(
    null
  );

  // Inline selection & suspicious-term suggestion state
  const [selectedSnippet, setSelectedSnippet] = useState<string | null>(null);
  const [activeSuggestion, setActiveSuggestion] = useState<string | null>(null);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);

  const [databaseAction, setDatabaseAction] = useState<DatabaseAction | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('general');

  const docInputRef = useRef<HTMLInputElement>(null);
  const saveMenuRef = useRef<HTMLDivElement>(null);

  const activeDatabase =
    databases.find((db) => db.id === activeDatabaseId) ?? databases[0];
  const mappings = activeDatabase.entries;
  const isDark = theme === 'dark';

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => {
      setStatusNotice((current) => (current === msg ? null : current));
    }, 3800);
  }, []);

  // Private mode cleanup & conditional localStorage persistence
  useEffect(() => {
    if (privacy.blockDatabaseInSensitiveMode) {
      setDatabaseAction(null);
    }
    if (privacy.privateMode) {
      try {
        [...Object.values(STORAGE_KEYS), ...Object.values(LEGACY_STORAGE_KEYS)].forEach((k) =>
          localStorage.removeItem(k)
        );
      } catch {
        // Ignore
      }
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEYS.privacy, JSON.stringify(privacy));
    } catch {
      // Ignore
    }
  }, [privacy]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.databases, JSON.stringify(databases));
    } catch {
      // Ignore storage quota errors
    }
  }, [databases, privacy.privateMode]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.activeDbId, activeDatabase.id);
    } catch {
      // Ignore
    }
  }, [activeDatabase.id, privacy.privateMode]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.config, JSON.stringify(config));
    } catch {
      // Ignore
    }
  }, [config, privacy.privateMode]);

  useEffect(() => {
    if (!privacy.privateMode) {
      try {
        localStorage.setItem(STORAGE_KEYS.theme, theme);
      } catch {
        // Ignore
      }
    }
    document.documentElement.style.colorScheme = theme;
    document.body.style.backgroundColor = theme === 'dark' ? '#0B1120' : '#F8FAFC';
    document.body.style.color = theme === 'dark' ? '#F8FAFC' : '#0F172A';
  }, [theme, privacy.privateMode]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.audio, JSON.stringify(audio));
    } catch {
      // Ignore
    }
  }, [audio, privacy.privateMode]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.stats, JSON.stringify(stats));
    } catch {
      // Ignore
    }
  }, [stats, privacy.privateMode]);

  useEffect(() => {
    if (privacy.privateMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.audit, JSON.stringify(auditEvents.slice(0, 100)));
    } catch {
      // Ignore
    }
  }, [auditEvents, privacy.privateMode]);

  // Inactivity auto-clear timer
  useEffect(() => {
    if (privacy.autoClearMinutes <= 0 || (!inputText && !outputText)) return;
    const delayMs = privacy.autoClearMinutes * 60 * 1000;
    let timerId = window.setTimeout(() => {
      stopSpeaking();
      setInputText('');
      setOutputText('');
      setLastRun(null);
      setUndoStack([]);
      setSelectedSnippet(null);
      setActiveSuggestion(null);
      showNotice(`Felder automatisch nach ${privacy.autoClearMinutes} Min. Inaktivität geleert.`);
    }, delayMs);

    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        stopSpeaking();
        setInputText('');
        setOutputText('');
        setLastRun(null);
        setUndoStack([]);
        setSelectedSnippet(null);
        setActiveSuggestion(null);
        showNotice(`Felder automatisch nach ${privacy.autoClearMinutes} Min. Inaktivität geleert.`);
      }, delayMs);
    };

    window.addEventListener('keydown', resetTimer);
    window.addEventListener('mousedown', resetTimer);
    window.addEventListener('input', resetTimer);
    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('keydown', resetTimer);
      window.removeEventListener('mousedown', resetTimer);
      window.removeEventListener('input', resetTimer);
    };
  }, [privacy.autoClearMinutes, inputText, outputText, showNotice]);

  // Close save dropdown on outside click
  useEffect(() => {
    if (!saveMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) {
        setSaveMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [saveMenuOpen]);

  const pushUndoSnapshot = () => {
    setUndoStack((prev) => {
      const next = [...prev, { inputText, outputText, mappings }];
      return next.length > 15 ? next.slice(next.length - 15) : next;
    });
  };

  const updateActiveMappings = (updated: MappingEntry[]) => {
    setDatabases((prev) =>
      prev.map((db) => (db.id === activeDatabase.id ? { ...db, entries: updated } : db))
    );
  };

  const handleCreateDatabase = (rawName: string) => {
    const cleanName = rawName.endsWith('.xlsx') ? rawName : `${rawName}.xlsx`;
    const newProfile: DatabaseProfile = {
      id: `db-${Date.now()}`,
      name: cleanName,
      entries: [],
    };
    setDatabases((prev) => [...prev, newProfile]);
    setActiveDatabaseId(newProfile.id);
    showNotice(`Neue Datenbank „${cleanName}“ angelegt.`);
  };

  const handleRenameDatabase = (id: string, rawName: string) => {
    const cleanName = rawName.endsWith('.xlsx') ? rawName : `${rawName}.xlsx`;
    setDatabases((prev) =>
      prev.map((db) => (db.id === id ? { ...db, name: cleanName } : db))
    );
  };

  const handleDeleteDatabase = (id: string) => {
    if (databases.length <= 1) return;
    const remaining = databases.filter((db) => db.id !== id);
    setDatabases(remaining);
    setActiveDatabaseId(remaining[0].id);
  };

  const handleRestoreBackupDatabases = (restored: DatabaseProfile[]) => {
    setDatabases(restored);
    setActiveDatabaseId(restored[0].id);
    showNotice(`${restored.length} Datenbank(en) aus Backup wiederhergestellt.`);
  };

  const handleOpenDatabaseAction = (action: DatabaseAction) => {
    if (privacy.blockDatabaseInSensitiveMode) {
      showNotice('Datenbankzugriff ist im Schutzmodus für sensible Umgebungen gesperrt.');
      return;
    }
    setDatabaseAction(action);
  };

  const recordAudit = useCallback(
    (params: Parameters<typeof createAuditEvent>[0]) => {
      const event = createAuditEvent(params);
      setAuditEvents((prev) => [event, ...prev].slice(0, 100));
      return event;
    },
    []
  );

  const countActiveRulesTotal = useCallback(() => {
    const r = config.rules;
    const bools = [
      r.detectTableNames,
      r.expandNameAliases,
      r.detectTitledNames,
      r.detectDates,
      r.detectTimes,
      r.detectEmails,
      r.detectPhones,
      r.detectIbans,
      r.detectAddresses,
      r.detectCaseIds,
    ].filter(Boolean).length;
    const customEnabled = (r.customRegexRules ?? []).filter((cx) => cx.enabled).length;
    return bools + customEnabled;
  }, [config.rules]);

  const handleResetStats = () => {
    setStats(DEFAULT_REPLACEMENT_STATS);
    showNotice('Ersetzungsstatistiken wurden zurückgesetzt.');
  };

  const handleClearAuditEvents = () => {
    setAuditEvents([]);
    showNotice('Sitzungs-Protokoll wurde geleert.');
  };

  const handleMaintenanceLog = (note: string, pseudonymIds: string[] = []) => {
    recordAudit({
      type: 'maintenance',
      databaseName: activeDatabase.name,
      pseudonymIds,
      note,
    });
  };

  const handleOpenSettingsModal = (tab: SettingsTab = 'general') => {
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  };

  const handleUnlockDatabaseWithPin = async (pin: string): Promise<boolean> => {
    if (!privacy.sensitivePinHash || !privacy.sensitivePinSalt) return false;
    const ok = await verifyPin(pin, privacy.sensitivePinHash, privacy.sensitivePinSalt);
    if (ok) {
      setPrivacy((prev) => ({ ...prev, blockDatabaseInSensitiveMode: false }));
      showNotice('Datenbank per PIN entsperrt.');
    }
    return ok;
  };

  const handleBatchComplete = (
    updatedEntries: MappingEntry[],
    newlyAdded: MappingEntry[],
    mode: 'hide' | 'show',
    totalReplacements: number,
    saveToDb: boolean,
    pseudonymIds: string[],
    fileCount: number
  ) => {
    if (saveToDb && mode === 'hide' && newlyAdded.length > 0) {
      updateActiveMappings(updatedEntries);
    }
    setStats((prev) => ({
      ...prev,
      totalRuns: prev.totalRuns + 1,
      totalPseudonymized:
        mode === 'hide' ? prev.totalPseudonymized + totalReplacements : prev.totalPseudonymized,
      totalRestored:
        mode === 'show' ? prev.totalRestored + totalReplacements : prev.totalRestored,
      totalAutoDetected: prev.totalAutoDetected + newlyAdded.length,
    }));
    recordAudit({
      type: 'batch',
      mode,
      databaseName: activeDatabase.name,
      replacementCount: totalReplacements,
      newEntriesCount: saveToDb && mode === 'hide' ? newlyAdded.length : 0,
      pseudonymIds,
      fileFormat: 'zip',
      layoutPreserved: true,
      note: `${fileCount} Datei(en) im Stapel verarbeitet.`,
    });
    showNotice(
      `Stapelverarbeitung abgeschlossen (${totalReplacements} Ersetzungen${
        saveToDb && newlyAdded.length > 0 ? `, ${newlyAdded.length} neue Einträge gespeichert` : ''
      }).`
    );
    if (audio.soundEnabled) {
      playFeedbackTone('save', audio.volume);
    }
  };

  const handlePseudonymize = () => {
    if (!inputText.trim()) return;
    pushUndoSnapshot();
    const processed = pseudonymizeText(inputText, mappings, config.rules);
    const byCategory = countByCategoryFromReplacements(processed.replacements);
    const pseudonymIds = extractPseudonymIdsFromReplacements(processed.replacements, 'hide');
    const leaks = detectPotentialLeaks(
      processed.outputText,
      processed.updatedEntries,
      config.rules,
      dismissedSuggestions
    );
    setOutputText(processed.outputText);
    setLastRun({
      mode: 'hide',
      sourceInput: inputText,
      outputText: processed.outputText,
      newlyAdded: processed.newlyAdded,
      resultEntries: processed.updatedEntries,
      replacementCount: processed.replacements.length,
      byCategory,
      pseudonymIds,
      rundlauf: processed.rundlauf,
    });
    setPendingLeakWarning(null);
    setStats((prev) => ({
      totalRuns: prev.totalRuns + 1,
      totalPseudonymized: prev.totalPseudonymized + processed.replacements.length,
      totalRestored: prev.totalRestored,
      totalAutoDetected: prev.totalAutoDetected + processed.newlyAdded.length,
      byCategory: {
        patient: prev.byCategory.patient + byCategory.patient,
        date: prev.byCategory.date + byCategory.date,
        time: prev.byCategory.time + byCategory.time,
        custom: prev.byCategory.custom + byCategory.custom,
      },
    }));
    recordAudit({
      type: 'pseudonymize',
      mode: 'hide',
      databaseName: activeDatabase.name,
      replacementCount: processed.replacements.length,
      newEntriesCount: processed.newlyAdded.length,
      leakCount: leaks.length,
      byCategory,
      pseudonymIds,
      fileFormat:
        loadedExcelSource && inputText === loadedExcelSource.originalText
          ? 'xlsx'
          : loadedDocxSource && inputText === loadedDocxSource.originalText
          ? 'docx'
          : 'txt',
      layoutPreserved: Boolean(
        (loadedExcelSource && inputText === loadedExcelSource.originalText) ||
          (loadedDocxSource && inputText === loadedDocxSource.originalText)
      ),
    });
    setActiveSuggestion(null);
    setDismissedSuggestions([]);
    setSelectedSnippet(null);
    if (audio.soundEnabled) {
      playFeedbackTone('process', audio.volume);
    }
  };

  const handleDepseudonymize = () => {
    if (!inputText.trim()) return;
    pushUndoSnapshot();
    const processed = depseudonymizeText(inputText, mappings);
    const outputCheck = checkCloudOutput(inputText, mappings);
    const byCategory = countByCategoryFromReplacements(processed.replacements);
    const pseudonymIds = extractPseudonymIdsFromReplacements(processed.replacements, 'show');
    setOutputText(processed.outputText);
    setLastRun({
      mode: 'show',
      sourceInput: inputText,
      outputText: processed.outputText,
      newlyAdded: [],
      resultEntries: mappings,
      replacementCount: processed.replacements.length,
      byCategory,
      pseudonymIds,
      outputCheck,
    });
    setPendingLeakWarning(null);
    setStats((prev) => ({
      ...prev,
      totalRuns: prev.totalRuns + 1,
      totalRestored: prev.totalRestored + processed.replacements.length,
    }));
    recordAudit({
      type: 'depseudonymize',
      mode: 'show',
      databaseName: activeDatabase.name,
      replacementCount: processed.replacements.length,
      byCategory,
      pseudonymIds,
      fileFormat:
        loadedExcelSource && inputText === loadedExcelSource.originalText
          ? 'xlsx'
          : loadedDocxSource && inputText === loadedDocxSource.originalText
          ? 'docx'
          : 'txt',
    });
    setActiveSuggestion(null);
    setSelectedSnippet(null);
    if (audio.soundEnabled) {
      playFeedbackTone('process', audio.volume);
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setInputText(previous.inputText);
    setOutputText(previous.outputText);
    updateActiveMappings(previous.mappings);
    setLastRun(null);
    setPendingLeakWarning(null);
    setShowDiffView(false);
    setActiveSuggestion(null);
    setSelectedSnippet(null);
    showNotice('Letzte Aktion rückgängig gemacht.');
  };

  const handleClear = () => {
    stopSpeaking();
    if (inputText || outputText) {
      pushUndoSnapshot();
    }
    setInputText('');
    setOutputText('');
    setLastRun(null);
    setLoadedDocxSource(null);
    setLoadedExcelSource(null);
    setPendingLeakWarning(null);
    setShowDiffView(false);
    setSelectedSnippet(null);
    setActiveSuggestion(null);
    setDismissedSuggestions([]);
    setStatusNotice(null);
  };

  const handleQuickAddTerm = (rawTerm: string, category: MappingCategory) => {
    const clean = rawTerm.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    pushUndoSnapshot();

    const existing = mappings.find(
      (m) => m.clearText.toLowerCase() === clean.toLowerCase()
    );
    let nextMappings = mappings;
    let pseudo = existing?.pseudonym;

    if (!existing) {
      pseudo = getNextPseudonym(mappings, category);
      const created: MappingEntry = {
        id: `inline-${Date.now()}`,
        category,
        clearText: clean,
        pseudonym: pseudo,
        status: 'Aktiv',
        source: 'manuell',
        createdAt: new Date().toISOString().slice(0, 10),
      };
      nextMappings = [...mappings, created];
      updateActiveMappings(nextMappings);
    }

    // Re-run pseudonymization live if we have input or active hide preview
    const baseSource = lastRun?.mode === 'hide' ? lastRun.sourceInput : inputText;
    if (baseSource.trim()) {
      const processed = pseudonymizeText(baseSource, nextMappings, config.rules);
      const byCategory = countByCategoryFromReplacements(processed.replacements);
      const pseudonymIds = extractPseudonymIdsFromReplacements(processed.replacements, 'hide');
      setOutputText(processed.outputText);
      setLastRun({
        mode: 'hide',
        sourceInput: baseSource,
        outputText: processed.outputText,
        newlyAdded: processed.newlyAdded,
        resultEntries: processed.updatedEntries,
        replacementCount: processed.replacements.length,
        byCategory,
        pseudonymIds,
      });
      setPendingLeakWarning(null);
    }

    recordAudit({
      type: 'manual_selection',
      mode: 'hide',
      databaseName: activeDatabase.name,
      replacementCount: 1,
      newEntriesCount: existing ? 0 : 1,
      byCategory: { [category]: 1 },
      pseudonymIds: pseudo ? [pseudo] : [],
      note: existing ? 'Bestehende ID auf Auswahl angewendet.' : 'Markierter Begriff in Datenbank aufgenommen.',
    });

    setSelectedSnippet(null);
    setActiveSuggestion(null);
    showNotice(
      existing
        ? `„${clean}“ war bereits als ${pseudo} hinterlegt — Vorschau aktualisiert.`
        : `„${clean}“ als ${pseudo} in der Datenbank gespeichert.`
    );
    if (audio.soundEnabled) {
      playFeedbackTone('save', audio.volume);
    }
  };

  const handleAddToWhitelist = (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    const current = config.rules.whitelist ?? [];
    if (!current.some((w) => w.toLowerCase() === clean.toLowerCase())) {
      setConfig((prev) => ({
        ...prev,
        rules: {
          ...prev.rules,
          whitelist: [...(prev.rules.whitelist ?? []), clean],
        },
      }));
    }
    setActiveSuggestion(null);
    setPendingLeakWarning(null);
    showNotice(`„${clean}“ zur Ausschlussliste hinzugefügt.`);
  };

  const handleMaskAllLeaks = (leaks: PotentialLeak[]) => {
    if (leaks.length === 0) return;
    pushUndoSnapshot();
    const working = [...mappings];
    let added = 0;
    for (const leak of leaks) {
      const clean = leak.term.trim();
      if (!clean) continue;
      if (working.some((m) => m.clearText.toLowerCase() === clean.toLowerCase())) continue;
      const category: MappingCategory = leak.reason === 'name' || leak.reason === 'fragment' ? 'patient' : 'custom';
      const pseudo = getNextPseudonym(working, category);
      working.push({
        id: `leak-${Date.now()}-${added}`,
        category,
        clearText: clean,
        pseudonym: pseudo,
        status: 'Aktiv',
        source: 'manuell',
        createdAt: new Date().toISOString().slice(0, 10),
      });
      added++;
    }
    updateActiveMappings(working);
    const baseSource = lastRun?.mode === 'hide' ? lastRun.sourceInput : inputText;
    if (baseSource.trim()) {
      const processed = pseudonymizeText(baseSource, working, config.rules);
      setOutputText(processed.outputText);
      setLastRun({
        mode: 'hide',
        sourceInput: baseSource,
        outputText: processed.outputText,
        newlyAdded: processed.newlyAdded,
        resultEntries: processed.updatedEntries,
        replacementCount: processed.replacements.length,
        byCategory: countByCategoryFromReplacements(processed.replacements),
        pseudonymIds: extractPseudonymIdsFromReplacements(processed.replacements, 'hide'),
      });
    }
    setPendingLeakWarning(null);
    showNotice(`${added} potenzielle Klartexte zusätzlich maskiert & gespeichert.`);
    if (audio.soundEnabled) {
      playFeedbackTone('save', audio.volume);
    }
  };

  const handleApplyToInputAndDatabase = () => {
    if (!outputText) return;
    pushUndoSnapshot();

    let nextInputValue = outputText;
    let feedbackMessage = 'Ergebnis in das Eingabefeld übernommen.';

    if (lastRun?.mode === 'hide') {
      if (lastRun.newlyAdded.length > 0) {
        const { merged, addedCount } = mergeEntriesUnique(mappings, lastRun.newlyAdded);
        if (addedCount > 0) {
          updateActiveMappings(merged);
          feedbackMessage =
            addedCount === 1
              ? 'Übernommen & 1 neuer Eintrag in die Datenbank gespeichert.'
              : `Übernommen & ${addedCount} neue Einträge in die Datenbank gespeichert.`;
        } else {
          feedbackMessage = 'Übernommen (Einträge bereits in der Datenbank vorhanden).';
        }
      } else if (lastRun.replacementCount === 0) {
        const cleanSource = lastRun.sourceInput.trim();
        const isAlreadyPlaceholder = /^\[[A-ZÄÖÜ_]+_\d+\]$/.test(cleanSource);
        const alreadyExists = mappings.some(
          (m) => m.clearText.toLowerCase() === cleanSource.toLowerCase()
        );

        if (cleanSource && !isAlreadyPlaceholder && !alreadyExists) {
          const pseudonym = getNextPseudonym(mappings, 'custom');
          const customEntry: MappingEntry = {
            id: `apply-${Date.now()}`,
            category: 'custom',
            clearText: cleanSource,
            pseudonym,
            status: 'Aktiv',
            source: 'manuell',
            createdAt: new Date().toISOString().slice(0, 10),
          };
          updateActiveMappings([...mappings, customEntry]);
          nextInputValue = pseudonym;
          feedbackMessage = `Übernommen & „${cleanSource}“ als ${pseudonym} in der Datenbank gespeichert.`;
        } else {
          feedbackMessage = 'Übernommen (Datenbank unverändert).';
        }
      } else {
        feedbackMessage = 'Übernommen (Einträge bereits in der Datenbank vorhanden).';
      }
    } else if (lastRun?.mode === 'show') {
      const scan = pseudonymizeText(outputText, mappings, config.rules);
      if (scan.newlyAdded.length > 0) {
        const { merged, addedCount } = mergeEntriesUnique(mappings, scan.newlyAdded);
        if (addedCount > 0) {
          updateActiveMappings(merged);
          feedbackMessage = `Übernommen & ${addedCount} Einträge in der Datenbank ergänzt.`;
        }
      } else {
        feedbackMessage = 'Übernommen (Datenbank aktuell).';
      }
    }

    setInputText(nextInputValue);
    setOutputText('');
    setLastRun(null);
    setSelectedSnippet(null);
    setActiveSuggestion(null);
    showNotice(feedbackMessage);

    if (audio.soundEnabled) {
      playFeedbackTone('save', audio.volume);
    }
  };

  const commitPendingEntriesIfAny = () => {
    if (lastRun && lastRun.newlyAdded.length > 0) {
      const { merged, addedCount } = mergeEntriesUnique(mappings, lastRun.newlyAdded);
      if (addedCount > 0) {
        updateActiveMappings(merged);
        setLastRun({ ...lastRun, newlyAdded: [] });
      }
    }
  };

  const executeCopyNow = async (overrideLeakCount = 0) => {
    if (!outputText) return;
    setPendingLeakWarning(null);
    commitPendingEntriesIfAny();
    try {
      await navigator.clipboard.writeText(outputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      recordAudit({
        type: overrideLeakCount > 0 ? 'leak_override' : 'copy',
        mode: lastRun?.mode,
        databaseName: activeDatabase.name,
        replacementCount: lastRun?.replacementCount ?? 0,
        leakCount: overrideLeakCount,
        byCategory: lastRun?.byCategory,
        pseudonymIds: lastRun?.pseudonymIds,
        note:
          overrideLeakCount > 0
            ? `Kopieren trotz ${overrideLeakCount} Leck-Warnung(en) bestätigt.`
            : undefined,
      });
      if (audio.soundEnabled) {
        playFeedbackTone('copy', audio.volume);
      }
    } catch {
      setCopied(false);
    }
  };

  const handleCopy = async () => {
    if (!outputText) return;
    if (lastRun?.mode === 'hide') {
      const leaks = detectPotentialLeaks(
        outputText,
        lastRun.resultEntries,
        config.rules,
        dismissedSuggestions
      );
      if (leaks.length > 0) {
        setPendingLeakWarning({ action: 'copy', leaks });
        return;
      }
    }
    await executeCopyNow();
  };

  const executeExportResultFileNow = async (
    format: 'docx' | 'xlsx' | 'txt',
    overrideLeakCount = 0
  ) => {
    if (!outputText) return;
    setSaveMenuOpen(false);
    setPendingLeakWarning(null);
    commitPendingEntriesIfAny();

    const stamp = new Date().toISOString().slice(0, 10);
    let blob: Blob;
    let fileName: string;
    let preservedLayout = false;
    let exportIds = lastRun?.pseudonymIds ?? [];
    let exportCount = lastRun?.replacementCount ?? 0;

    if (format === 'docx') {
      if (
        loadedDocxSource &&
        lastRun &&
        lastRun.sourceInput === loadedDocxSource.originalText
      ) {
        const transformed = await transformDocxBuffer(
          loadedDocxSource.buffer,
          lastRun.mode,
          mappings,
          config.rules
        );
        blob = transformed.blob;
        exportIds = transformed.pseudonymIds;
        exportCount = transformed.replacementCount;
        const base = loadedDocxSource.fileName.replace(/\.docx$/i, '');
        const suffix = lastRun.mode === 'hide' ? '_pseudonymisiert' : '_klartext';
        fileName = `${base}${suffix}.docx`;
        preservedLayout = true;
      } else {
        blob = await buildDocxBlobFromText(outputText);
        fileName = `Florians_Pseudonymisierer_Ergebnis_${stamp}.docx`;
      }
    } else if (format === 'xlsx') {
      if (
        loadedExcelSource &&
        lastRun &&
        lastRun.sourceInput === loadedExcelSource.originalText
      ) {
        const transformed = transformExcelBuffer(
          loadedExcelSource.buffer,
          lastRun.mode,
          mappings,
          config.rules
        );
        blob = transformed.blob;
        exportIds = transformed.pseudonymIds;
        exportCount = transformed.replacementCount;
        const base = loadedExcelSource.fileName.replace(/\.(xlsx|xls)$/i, '');
        const suffix = lastRun.mode === 'hide' ? '_pseudonymisiert' : '_klartext';
        fileName = `${base}${suffix}.xlsx`;
        preservedLayout = true;
      } else {
        return;
      }
    } else {
      blob = new Blob([outputText], { type: 'text/plain;charset=utf-8' });
      fileName = `Florians_Pseudonymisierer_Ergebnis_${stamp}.txt`;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);

    recordAudit({
      type:
        overrideLeakCount > 0
          ? 'leak_override'
          : format === 'docx'
          ? 'export_docx'
          : format === 'xlsx'
          ? 'export_xlsx'
          : 'export_txt',
      mode: lastRun?.mode,
      databaseName: activeDatabase.name,
      replacementCount: exportCount,
      leakCount: overrideLeakCount,
      byCategory: lastRun?.byCategory,
      pseudonymIds: exportIds,
      fileFormat: format,
      layoutPreserved: preservedLayout,
      note:
        overrideLeakCount > 0
          ? `Export (${format.toUpperCase()}) trotz ${overrideLeakCount} Leck-Warnung(en) bestätigt.`
          : undefined,
    });

    showNotice(
      preservedLayout && format === 'xlsx'
        ? `Excel-Datei „${fileName}“ gespeichert (Tabellen & Formeln erhalten).`
        : preservedLayout
        ? `Word-Datei „${fileName}“ formatgetreu gespeichert (Original-Layout erhalten).`
        : `Ergebnis als ${fileName} gespeichert.`
    );
    if (audio.soundEnabled) {
      playFeedbackTone('save', audio.volume);
    }
  };

  const handleExportResultFile = async (format: 'docx' | 'xlsx' | 'txt') => {
    if (!outputText) return;
    setSaveMenuOpen(false);
    if (lastRun?.mode === 'hide') {
      const leaks = detectPotentialLeaks(
        outputText,
        lastRun.resultEntries,
        config.rules,
        dismissedSuggestions
      );
      if (leaks.length > 0) {
        setPendingLeakWarning({ action: format, leaks });
        return;
      }
    }
    await executeExportResultFileNow(format);
  };

  const handleDownloadSingleReport = () => {
    if (!lastRun) return;
    const leaks =
      lastRun.mode === 'hide'
        ? detectPotentialLeaks(
            lastRun.outputText,
            lastRun.resultEntries,
            config.rules,
            dismissedSuggestions
          )
        : [];
    const format: 'txt' | 'docx' | 'xlsx' =
      loadedExcelSource && lastRun.sourceInput === loadedExcelSource.originalText
        ? 'xlsx'
        : loadedDocxSource && lastRun.sourceInput === loadedDocxSource.originalText
        ? 'docx'
        : 'txt';
    const event = createAuditEvent({
      type: lastRun.mode === 'hide' ? 'pseudonymize' : 'depseudonymize',
      mode: lastRun.mode,
      databaseName: activeDatabase.name,
      replacementCount: lastRun.replacementCount,
      newEntriesCount: lastRun.newlyAdded.length,
      leakCount: leaks.length,
      byCategory: lastRun.byCategory,
      pseudonymIds: lastRun.pseudonymIds,
      fileFormat: format,
      layoutPreserved: format === 'docx' || format === 'xlsx',
    });
    const reportText =
      '\uFEFF' +
      buildSingleOperationReportText(event, {
        databaseName: activeDatabase.name,
        rulesActiveCount: countActiveRulesTotal(),
        whitelistCount: (config.rules.whitelist ?? []).length,
        pinProtected: Boolean(
          privacy.blockDatabaseInSensitiveMode &&
            privacy.sensitivePinHash &&
            privacy.sensitivePinSalt
        ),
        privateMode: privacy.privateMode,
      });
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([reportText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DSGVO_Pruefbericht_Vorgang_${stamp}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showNotice('DSGVO-Prüfbericht ohne Klartext heruntergeladen.');
  };

  const loadDocumentFile = async (file: File) => {
    try {
      const extracted = await extractTextFromDocument(file);
      if (!extracted.text.trim()) {
        showNotice(`„${file.name}“ enthält keinen lesbaren Text.`);
        return;
      }
      pushUndoSnapshot();
      setInputText(extracted.text);
      setOutputText('');
      setLastRun(null);
      setPendingLeakWarning(null);
      setShowDiffView(false);
      setActiveSuggestion(null);
      if (extracted.format === 'docx' && extracted.rawBuffer) {
        setLoadedDocxSource({
          fileName: extracted.fileName,
          buffer: extracted.rawBuffer,
          originalText: extracted.text,
        });
        setLoadedExcelSource(null);
        showNotice(
          `Word-Dokument „${file.name}“ geladen (Original-Formatierung beim Export aktiv).`
        );
      } else if (extracted.format === 'xlsx' && extracted.rawBuffer) {
        setLoadedExcelSource({
          fileName: extracted.fileName,
          buffer: extracted.rawBuffer,
          originalText: extracted.text,
        });
        setLoadedDocxSource(null);
        showNotice(
          `Excel-Tabelle „${file.name}“ geladen (Direkt-Export als .xlsx mit Formelschutz aktiv).`
        );
      } else {
        setLoadedDocxSource(null);
        setLoadedExcelSource(null);
        showNotice(`Dokument „${file.name}“ lokal geladen (${extracted.text.length} Zeichen).`);
      }
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : `Dokument „${file.name}“ konnte nicht gelesen werden.`
      );
    }
  };

  const handleDocumentInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await loadDocumentFile(file);
    if (docInputRef.current) docInputRef.current.value = '';
  };

  const handleInputDrop = async (e: React.DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await loadDocumentFile(file);
    }
  };

  const handleTextareaSelect = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const selected = el.value.slice(el.selectionStart, el.selectionEnd).replace(/\s+/g, ' ').trim();
    if (isValidSelectionSnippet(selected)) {
      setSelectedSnippet(selected);
    } else if (selected.length === 0) {
      setSelectedSnippet(null);
    }
  };

  const handlePreviewMouseUp = () => {
    const sel = window.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? '';
    if (isValidSelectionSnippet(sel)) {
      setSelectedSnippet(sel);
    }
  };

  const handleDownloadZip = async () => {
    setIsExporting(true);
    try {
      const exportConfig: WindowsConfig = {
        ...config,
        excelFileName: activeDatabase.name || config.excelFileName,
      };
      const blob = await buildWindowsZipBlob(exportConfig, mappings);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Florians_Pseudonymisierer_Win7-11.zip';
      a.click();
      URL.revokeObjectURL(url);
      showNotice("Florian's Pseudonymisierer Win 7–11 Paket (.zip) wurde heruntergeladen.");
    } finally {
      setIsExporting(false);
    }
  };

  // Web-App Tastenkürzel (aktiv, wenn kein Dialog geöffnet ist)
  const shortcutHandlersRef = useRef({
    pseudonymize: handlePseudonymize,
    depseudonymize: handleDepseudonymize,
    apply: handleApplyToInputAndDatabase,
    copy: handleCopy,
    undo: handleUndo,
  });
  shortcutHandlersRef.current = {
    pseudonymize: handlePseudonymize,
    depseudonymize: handleDepseudonymize,
    apply: handleApplyToInputAndDatabase,
    copy: handleCopy,
    undo: handleUndo,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (databaseAction !== null || settingsModalOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        shortcutHandlersRef.current.pseudonymize();
      } else if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        shortcutHandlersRef.current.depseudonymize();
      } else if (e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        shortcutHandlersRef.current.apply();
      } else if (e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void shortcutHandlersRef.current.copy();
      } else if (e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        shortcutHandlersRef.current.undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [databaseAction, settingsModalOpen]);

  // Compute remaining potentially sensitive terms for clickable amber suggestions
  const suspiciousTerms = useMemo(() => {
    if (!outputText || lastRun?.mode !== 'hide') return [];
    return detectSuspiciousTerms(outputText, config.rules.whitelist).filter(
      (t) => !dismissedSuggestions.includes(t)
    );
  }, [outputText, lastRun?.mode, config.rules.whitelist, dismissedSuggestions]);

  const previewSegments = useMemo(() => {
    if (!outputText) return [];
    const parts: string[] = ['\\[[A-Z0-9ÄÖÜ_]+_\\d+\\]'];
    for (const term of suspiciousTerms) {
      parts.push(escapeRegExp(term));
    }
    const regex = new RegExp(`(${parts.join('|')})`, 'g');
    const suspiciousSet = new Set(suspiciousTerms);
    return outputText.split(regex).map((segment) => {
      if (/^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(segment)) {
        return { kind: 'placeholder' as const, text: segment };
      }
      if (suspiciousSet.has(segment)) {
        return { kind: 'suspicious' as const, text: segment };
      }
      return { kind: 'plain' as const, text: segment };
    });
  }, [outputText, suspiciousTerms]);

  const diffSegments = useMemo(() => {
    if (!showDiffView || !lastRun) return [];
    return buildInlineDiffSegments(
      lastRun.sourceInput,
      lastRun.mode,
      lastRun.resultEntries,
      config.rules
    );
  }, [showDiffView, lastRun, config.rules]);

  const hasPreservedWordLayout = Boolean(
    loadedDocxSource && lastRun && lastRun.sourceInput === loadedDocxSource.originalText
  );
  const hasPreservedExcelLayout = Boolean(
    loadedExcelSource && lastRun && lastRun.sourceInput === loadedExcelSource.originalText
  );

  const cardCls = isDark
    ? 'bg-slate-900 border-slate-800'
    : 'bg-white border-slate-200';
  const fieldCls = isDark
    ? 'bg-slate-950/70 border-slate-800 text-slate-100 placeholder:text-slate-500 focus:bg-slate-950 focus:border-blue-500 focus:ring-blue-500/20'
    : 'bg-slate-50/70 border-slate-200 text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1D4ED8] focus:ring-[#1D4ED8]/15';
  const secondaryBtnCls = isDark
    ? 'text-slate-100 bg-slate-800 border-slate-700 hover:bg-slate-700'
    : 'text-slate-900 bg-white border-slate-300 hover:bg-slate-50';
  const subtleBtnCls = isDark
    ? 'text-slate-300 bg-slate-800 border-slate-700 hover:bg-slate-700'
    : 'text-slate-700 bg-white border-slate-200 hover:bg-slate-50';

  return (
    <div
      className={`min-h-screen flex flex-col transition-colors duration-150 ${
        isDark ? 'bg-[#0B1120] text-slate-100' : 'bg-[#F8FAFC] text-[#0F172A]'
      }`}
    >
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 flex flex-col justify-center gap-4">
        {/* Minimal top bar: transient notice + Gear Menu */}
        <div className="flex items-center justify-end gap-3">
          {statusNotice && (
            <div
              role="status"
              className={`mr-auto px-3.5 py-2 text-xs font-medium border rounded-lg ${
                isDark
                  ? 'bg-slate-900 border-emerald-800 text-emerald-300'
                  : 'bg-white border-emerald-200 text-emerald-800'
              }`}
            >
              {statusNotice}
            </div>
          )}

          <GearMenu
            theme={theme}
            audio={audio}
            databases={databases}
            activeDatabaseId={activeDatabase.id}
            databaseBlocked={privacy.blockDatabaseInSensitiveMode}
            hasPin={Boolean(privacy.sensitivePinHash && privacy.sensitivePinSalt)}
            isExporting={isExporting}
            onChangeTheme={setTheme}
            onChangeAudio={setAudio}
            onSelectDatabase={setActiveDatabaseId}
            onOpenDatabaseAction={handleOpenDatabaseAction}
            onUnlockDatabaseWithPin={handleUnlockDatabaseWithPin}
            onOpenSettingsModal={handleOpenSettingsModal}
            onDownloadZip={handleDownloadZip}
          />
        </div>

        {/* Core Frontend: Textfeld, Funktionsbuttons & Ergebnis-Vorschau */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
          {/* Eingabe-Textfeld & Funktionsbuttons */}
          <section className={`flex flex-col border rounded-xl p-5 sm:p-6 ${cardCls}`}>
            <div className="flex items-center justify-between gap-2 mb-3">
              <label htmlFor="anon-input" className="font-display text-sm font-semibold">
                Eingabe
              </label>

              <div>
                <input
                  ref={docInputRef}
                  type="file"
                  accept=".txt,.md,.csv,.docx,.xlsx,.xls,.pdf"
                  onChange={handleDocumentInputChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => docInputRef.current?.click()}
                  title="Dokument (.txt, .docx, .xlsx, .pdf) lokal laden"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${subtleBtnCls}`}
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>Datei öffnen</span>
                </button>
              </div>
            </div>

            <textarea
              id="anon-input"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onSelect={handleTextareaSelect}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={handleInputDrop}
              rows={12}
              placeholder="Klartext eingeben oder .txt / .docx / .xlsx / .pdf hierher ziehen..."
              className={`w-full flex-1 min-h-[260px] p-4 text-sm border rounded-lg resize-y leading-relaxed focus:outline-none focus:ring-2 ${fieldCls} ${
                isDraggingFile ? 'ring-2 ring-[#1D4ED8] border-[#1D4ED8]' : ''
              }`}
            />

            {/* Inline Quick-Tagging Bar (nur sichtbar bei Textmarkierung) */}
            {selectedSnippet && (
              <div
                className={`mt-2.5 px-3 py-2 border rounded-lg flex flex-wrap items-center gap-1.5 text-xs ${
                  isDark
                    ? 'bg-slate-800/90 border-slate-700 text-slate-200'
                    : 'bg-blue-50/70 border-blue-200 text-slate-800'
                }`}
              >
                <span className="truncate max-w-[180px] font-medium" title={selectedSnippet}>
                  „{selectedSnippet}“ → DB:
                </span>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(selectedSnippet, 'patient')}
                  className="px-2 py-0.5 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded"
                >
                  Patient
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(selectedSnippet, 'custom')}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Begriff
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(selectedSnippet, 'date')}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Datum
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(selectedSnippet, 'time')}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Uhrzeit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleAddToWhitelist(selectedSnippet);
                    setSelectedSnippet(null);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Ausschließen
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedSnippet(null)}
                  aria-label="Auswahl schließen"
                  className="ml-auto p-0.5 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              className={`flex flex-wrap items-center gap-2 mt-4 pt-4 border-t ${
                isDark ? 'border-slate-800' : 'border-slate-100'
              }`}
            >
              <button
                type="button"
                onClick={handlePseudonymize}
                disabled={!inputText.trim()}
                title="Pseudonymisieren (Strg+Enter)"
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2"
              >
                <Lock className="w-4 h-4" />
                <span>Pseudonymisieren</span>
              </button>

              <button
                type="button"
                onClick={handleDepseudonymize}
                disabled={!inputText.trim()}
                title="Ent-Pseudonymisieren (Strg+Umschalt+Enter)"
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 ${secondaryBtnCls}`}
              >
                <Unlock
                  className={`w-4 h-4 ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}
                />
                <span>Ent-Pseudonymisieren</span>
              </button>

              <div className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  aria-label="Rückgängig"
                  title="Letzte Aktion rückgängig machen"
                  className={`inline-flex items-center gap-1 px-2.5 py-2.5 text-xs font-medium disabled:opacity-35 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    isDark
                      ? 'text-slate-400 hover:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Undo2 className="w-4 h-4" />
                  <span className="hidden sm:inline">Rückgängig</span>
                </button>

                <button
                  type="button"
                  onClick={handleClear}
                  disabled={!inputText && !outputText}
                  aria-label="Felder leeren"
                  className={`inline-flex items-center gap-1 px-2.5 py-2.5 text-xs font-medium disabled:opacity-35 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    isDark
                      ? 'text-slate-400 hover:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Leeren</span>
                </button>
              </div>
            </div>
          </section>

          {/* Ergebnis-Vorschau */}
          <section className={`flex flex-col border rounded-xl p-5 sm:p-6 ${cardCls}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="font-display text-sm font-semibold">Ergebnis-Vorschau</h2>
              <div className="flex flex-wrap items-center gap-1.5">
                {outputText && lastRun && (
                  <button
                    type="button"
                    onClick={() => setShowDiffView((prev) => !prev)}
                    aria-pressed={showDiffView}
                    title="Vorher-Nachher-Vergleich umschalten"
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                      showDiffView
                        ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                        : subtleBtnCls
                    }`}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    <span>Vergleich</span>
                  </button>
                )}
                {audio.ttsEnabled && (
                  <button
                    type="button"
                    onClick={() => speakOutputText(outputText, audio.volume)}
                    disabled={!outputText}
                    aria-label="Ergebnis vorlesen"
                    title="Ergebnis vorlesen"
                    className={`inline-flex items-center justify-center p-1.5 border disabled:opacity-40 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${subtleBtnCls}`}
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleApplyToInputAndDatabase}
                  disabled={!outputText}
                  title="In Eingabefeld und Mapping-Datenbank übernehmen (Strg+Umschalt+A)"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border disabled:opacity-40 rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${subtleBtnCls}`}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>Übernehmen</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!outputText}
                  title="Ergebnis kopieren (Strg+Umschalt+C)"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border disabled:opacity-40 rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${subtleBtnCls}`}
                >
                  {copied ? (
                    <Check
                      className={`w-3.5 h-3.5 ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}
                    />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copied ? 'Kopiert' : 'Kopieren'}</span>
                </button>

                <div ref={saveMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setSaveMenuOpen((prev) => !prev)}
                    disabled={!outputText}
                    title="Ergebnis als .docx oder .txt speichern"
                    aria-label="Ergebnis speichern"
                    aria-expanded={saveMenuOpen}
                    className={`inline-flex items-center justify-center p-1.5 border disabled:opacity-40 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${subtleBtnCls}`}
                  >
                    <FileDown className="w-3.5 h-3.5" />
                  </button>

                  {saveMenuOpen && (
                    <div
                      className={`absolute right-0 mt-1.5 w-56 border rounded-lg shadow-lg py-1 z-30 ${
                        isDark
                          ? 'bg-slate-900 border-slate-700 text-slate-100'
                          : 'bg-white border-slate-200 text-slate-900'
                      }`}
                    >
                      {hasPreservedExcelLayout && (
                        <button
                          type="button"
                          onClick={() => handleExportResultFile('xlsx')}
                          className={`w-full px-3 py-2 text-left text-xs font-medium transition-colors ${
                            isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div>Als Excel (.xlsx)</div>
                          <div className="text-[10px] text-[#1D4ED8] dark:text-blue-400 mt-0.5">
                            Tabellen &amp; Formeln bleiben erhalten
                          </div>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleExportResultFile('docx')}
                        className={`w-full px-3 py-2 text-left text-xs font-medium transition-colors ${
                          isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div>Als Word (.docx)</div>
                        {hasPreservedWordLayout && (
                          <div className="text-[10px] text-[#1D4ED8] dark:text-blue-400 mt-0.5">
                            Original-Layout wird erhalten
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportResultFile('txt')}
                        className={`w-full px-3 py-2 text-left text-xs font-medium transition-colors ${
                          isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-50'
                        }`}
                      >
                        Als Text (.txt)
                      </button>
                      {lastRun && (
                        <button
                          type="button"
                          onClick={() => {
                            setSaveMenuOpen(false);
                            handleDownloadSingleReport();
                          }}
                          className={`w-full px-3 py-2 text-left text-xs font-medium border-t transition-colors flex items-center gap-2 ${
                            isDark
                              ? 'border-slate-800 hover:bg-slate-800 text-slate-200'
                              : 'border-slate-100 hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <FileCheck2 className="w-3.5 h-3.5 text-[#1D4ED8]" />
                          <div>
                            <div>DSGVO-Prüfbericht (.txt)</div>
                            <div className="text-[10px] opacity-75">Ohne Klartexte</div>
                          </div>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div
              data-testid="workbench-output"
              onMouseUp={handlePreviewMouseUp}
              className={`flex-1 min-h-[260px] p-4 text-sm border rounded-lg whitespace-pre-wrap leading-relaxed font-sans overflow-y-auto ${
                isDark
                  ? 'bg-slate-950/70 border-slate-800 text-slate-100'
                  : 'bg-slate-50/70 border-slate-200 text-slate-900'
              }`}
            >
              {outputText ? (
                showDiffView && diffSegments.length > 0 ? (
                  diffSegments.map((seg, index) =>
                    seg.kind === 'replaced' ? (
                      <span key={index} className="inline">
                        <del
                          className={`px-1 rounded-xs mr-1 ${
                            isDark
                              ? 'bg-rose-950/70 text-rose-300'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {seg.before}
                        </del>
                        <span
                          className={`font-mono text-[13px] font-semibold px-1 rounded-xs ${
                            isDark
                              ? 'bg-blue-950/70 text-blue-300'
                              : 'bg-blue-100 text-[#1D4ED8]'
                          }`}
                        >
                          {seg.after}
                        </span>
                      </span>
                    ) : (
                      <span key={index}>{seg.text}</span>
                    )
                  )
                ) : (
                  previewSegments.map((seg, index) => {
                    if (seg.kind === 'placeholder') {
                      return (
                        <span
                          key={index}
                          className={`font-mono text-[13px] font-semibold ${
                            isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                          }`}
                        >
                          {seg.text}
                        </span>
                      );
                    }
                    if (seg.kind === 'suspicious') {
                      return (
                        <button
                          key={index}
                          type="button"
                          onClick={() => setActiveSuggestion(seg.text)}
                          title="Möglicherweise sensibler Begriff — klicken, um ihn aufzunehmen oder auszuschließen"
                          className={`inline px-0.5 rounded-xs border-b border-dotted transition-colors cursor-pointer ${
                            isDark
                              ? 'bg-amber-500/15 text-amber-300 border-amber-400 hover:bg-amber-500/25'
                              : 'bg-amber-100/80 text-amber-900 border-amber-500 hover:bg-amber-200/80'
                          }`}
                        >
                          {seg.text}
                        </button>
                      );
                    }
                    return <span key={index}>{seg.text}</span>;
                  })
                )
              ) : (
                <span className={isDark ? 'text-slate-500' : 'text-slate-400'}>
                  Ergebnis erscheint hier nach Klick auf einen Funktionsbutton.
                </span>
              )}
            </div>

            {/* Rundlauf-Status-Badge (3-stufig: zeichengenau / im Wortlaut / weicht ab) */}
            {lastRun?.mode === 'hide' && lastRun.rundlauf && (
              <div
                role={lastRun.rundlauf.status === 'fehler' ? 'alert' : 'status'}
                className={`mt-2.5 px-3 py-2 border rounded-lg flex items-center justify-between gap-2 text-xs ${
                  lastRun.rundlauf.status === 'exakt'
                    ? isDark
                      ? 'bg-emerald-950/35 border-emerald-800/70 text-emerald-200'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : lastRun.rundlauf.status === 'wortlaut'
                    ? isDark
                      ? 'bg-amber-950/35 border-amber-800/70 text-amber-200'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                    : isDark
                    ? 'bg-red-950/40 border-red-800/80 text-red-200'
                    : 'bg-red-50 border-red-200 text-red-950'
                }`}
              >
                <span className="font-semibold">
                  Rundlauf-Prüfung: {lastRun.rundlauf.label}
                  {lastRun.rundlauf.status === 'fehler' ? ' — bitte nicht weitergeben' : ''}
                </span>
                {lastRun.rundlauf.details && (
                  <span className="opacity-85 truncate">{lastRun.rundlauf.details}</span>
                )}
              </div>
            )}

            {/* Regel-3-Warnbanner bei Cloud-Rückübersetzung */}
            {lastRun?.mode === 'show' && lastRun.outputCheck && !lastRun.outputCheck.safe && (
              <div
                role="alert"
                className={`mt-2.5 p-3 border rounded-lg space-y-1 text-xs ${
                  isDark
                    ? 'bg-amber-950/40 border-amber-800/80 text-amber-200'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  Regel-3-Ausgabeprüfung: Auffälligkeiten in der Antwort erkannt
                </div>
                {lastRun.outputCheck.unknownPlaceholders.length > 0 && (
                  <div className="opacity-90 break-words">
                    Unbekannte Platzhalter: {lastRun.outputCheck.unknownPlaceholders.join(', ')}
                  </div>
                )}
                {lastRun.outputCheck.leakedPiiMatches.length > 0 && (
                  <div className="opacity-90 break-words">
                    Möglicher Klartext in Cloud-Antwort: {lastRun.outputCheck.leakedPiiMatches.join(', ')}
                  </div>
                )}
              </div>
            )}

            {/* Inline Leck-Warnung vor dem Kopieren / Speichern */}
            {pendingLeakWarning && (
              <div
                role="alert"
                className={`mt-2.5 p-3 border rounded-lg space-y-2 text-xs ${
                  isDark
                    ? 'bg-red-950/40 border-red-800/80 text-red-200'
                    : 'bg-red-50 border-red-200 text-red-950'
                }`}
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-500 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      Leck-Prüfung: {pendingLeakWarning.leaks.length}{' '}
                      {pendingLeakWarning.leaks.length === 1
                        ? 'möglicher Klartext'
                        : 'mögliche Klartexte'}{' '}
                      noch im Ergebnis gefunden
                    </div>
                    <div className="mt-0.5 opacity-90 break-words">
                      {pendingLeakWarning.leaks
                        .slice(0, 6)
                        .map((l) => l.term)
                        .join(', ')}
                      {pendingLeakWarning.leaks.length > 6
                        ? ` … (+${pendingLeakWarning.leaks.length - 6})`
                        : ''}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleMaskAllLeaks(pendingLeakWarning.leaks)}
                    className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded"
                  >
                    Alle maskieren
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const leakCount = pendingLeakWarning.leaks.length;
                      if (pendingLeakWarning.action === 'copy') {
                        void executeCopyNow(leakCount);
                      } else {
                        void executeExportResultFileNow(pendingLeakWarning.action, leakCount);
                      }
                    }}
                    className={`px-2.5 py-1 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                  >
                    {pendingLeakWarning.action === 'copy'
                      ? 'Trotzdem kopieren'
                      : 'Trotzdem speichern'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingLeakWarning(null)}
                    className="ml-auto px-2 py-1 text-[11px] font-medium hover:underline"
                  >
                    Abbrechen
                  </button>
                </div>
              </div>
            )}

            {/* Inline action strip when user clicks an amber suspicious term */}
            {activeSuggestion && (
              <div
                className={`mt-2.5 px-3 py-2 border rounded-lg flex flex-wrap items-center gap-1.5 text-xs ${
                  isDark
                    ? 'bg-amber-950/40 border-amber-800/70 text-amber-200'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
                }`}
              >
                <span className="truncate max-w-[160px] font-medium" title={activeSuggestion}>
                  Vorschlag „{activeSuggestion}“:
                </span>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(activeSuggestion, 'patient')}
                  className="px-2 py-0.5 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded"
                >
                  Als Patient
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickAddTerm(activeSuggestion, 'custom')}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Als Begriff
                </button>
                <button
                  type="button"
                  onClick={() => handleAddToWhitelist(activeSuggestion)}
                  className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${secondaryBtnCls}`}
                >
                  Auf Ausschlussliste
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDismissedSuggestions((prev) => [...prev, activeSuggestion]);
                    setActiveSuggestion(null);
                  }}
                  className={`ml-auto px-2 py-0.5 text-[11px] font-medium hover:underline ${
                    isDark ? 'text-amber-300' : 'text-amber-800'
                  }`}
                >
                  Ignorieren
                </button>
              </div>
            )}
          </section>
        </div>
      </main>

      {/* Modals accessed via Gear Menu */}
      <DatabaseModal
        action={databaseAction}
        isDark={isDark}
        isSensitiveBlocked={privacy.blockDatabaseInSensitiveMode}
        databases={databases}
        activeDatabaseId={activeDatabase.id}
        config={config}
        onClose={() => setDatabaseAction(null)}
        onChangeAction={handleOpenDatabaseAction}
        onSelectDatabase={setActiveDatabaseId}
        onCreateDatabase={handleCreateDatabase}
        onRenameDatabase={handleRenameDatabase}
        onDeleteDatabase={handleDeleteDatabase}
        onUpdateMappings={updateActiveMappings}
        onRestoreBackupDatabases={handleRestoreBackupDatabases}
        onMaintenanceLog={handleMaintenanceLog}
      />

      <SettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        isDark={isDark}
        config={config}
        privacy={privacy}
        entries={mappings}
        stats={stats}
        auditEvents={auditEvents}
        activeDatabaseName={activeDatabase.name}
        isExporting={isExporting}
        onClose={() => setSettingsModalOpen(false)}
        onUpdateConfig={setConfig}
        onUpdatePrivacy={setPrivacy}
        onBatchComplete={handleBatchComplete}
        onResetStats={handleResetStats}
        onClearAuditEvents={handleClearAuditEvents}
        onDownloadZip={handleDownloadZip}
      />
    </div>
  );
}
