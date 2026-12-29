import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  Code2,
  Download,
  FileArchive,
  FileCheck2,
  FlaskConical,
  Info,
  KeyRound,
  Keyboard,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import type {
  CustomRegexRule,
  DetectionRules,
  MappingCategory,
  MappingEntry,
  PrivacySettings,
  ReplacementStats,
  SessionAuditEvent,
  WindowsConfig,
} from '../types/anondesk';
import { DEFAULT_PRIVACY_SETTINGS, DEFAULT_WINDOWS_CONFIG } from '../types/anondesk';
import {
  buildAuditReportJson,
  buildGdprReportText,
  getAuditEventLabel,
} from '../utils/auditReport';
import { hashPin, verifyPin } from '../utils/cryptoBackup';
import { processBatchFilesToZip, type BatchFileResult } from '../utils/documentCodec';
import { checkLocalAppHealth } from '../utils/localBridge';
import { testCustomRegexRule } from '../utils/pseudonymizer';

export type SettingsTab = 'general' | 'regex' | 'batch' | 'stats';
type BooleanRuleKey = Exclude<keyof DetectionRules, 'customRegexRules' | 'whitelist' | 'learnedTerms'>;

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  isDark: boolean;
  config: WindowsConfig;
  privacy: PrivacySettings;
  entries: MappingEntry[];
  stats: ReplacementStats;
  auditEvents: SessionAuditEvent[];
  activeDatabaseName: string;
  isExporting: boolean;
  onClose: () => void;
  onUpdateConfig: (updated: WindowsConfig) => void;
  onUpdatePrivacy: (updated: PrivacySettings) => void;
  onBatchComplete: (
    updatedEntries: MappingEntry[],
    newlyAdded: MappingEntry[],
    mode: 'hide' | 'show',
    totalReplacements: number,
    saveToDb: boolean,
    pseudonymIds: string[],
    fileCount: number
  ) => void;
  onResetStats: () => void;
  onClearAuditEvents: () => void;
  onDownloadZip: () => void;
}

const RULE_ITEMS: {
  key: BooleanRuleKey;
  title: string;
  description: string;
}[] = [
  {
    key: 'detectTableNames',
    title: 'Tabellen-Namen ("Nachname, Vorname")',
    description: 'Erkennt Namen im Format "Mustermann, Max" automatisch als [PATIENT_XX].',
  },
  {
    key: 'expandNameAliases',
    title: 'Alias-Erkennung im Fließtext',
    description: 'Ordnet "Max Mustermann" und "Mustermann" demselben bestehenden [PATIENT_XX] zu.',
  },
  {
    key: 'detectTitledNames',
    title: 'Anreden & Titel (Herr, Frau, Dr., Prof., Patient)',
    description: 'Erkennt Personennamen nach deutschen Anreden und akademischen Titeln.',
  },
  {
    key: 'detectAddresses',
    title: 'Adressen & PLZ + Ort',
    description:
      'Erkennt deutsche Straßennamen mit Hausnummer ([ADRESSE_XX]) und 5-stellige PLZ mit Ort ([PLZ_ORT_XX]).',
  },
  {
    key: 'detectCaseIds',
    title: 'Akten-, Fall- & Patientennummern',
    description: 'Erkennt Muster wie AZ 123/2026, Pat.-Nr. 4821 oder Fall-Nr. 901 als [AKTE_XX].',
  },
  {
    key: 'detectDates',
    title: 'Datumsangaben (TT.MM.JJJJ)',
    description: 'Erkennt Termine wie 12.11.2026 als [DATUM_XX].',
  },
  {
    key: 'detectTimes',
    title: 'Uhrzeiten (HH:MM)',
    description: 'Erkennt Uhrzeiten wie 10:30 als [ZEIT_XX].',
  },
  {
    key: 'detectEmails',
    title: 'E-Mail-Adressen',
    description: 'Ersetzt E-Mail-Adressen automatisch durch [EMAIL_XX].',
  },
  {
    key: 'detectPhones',
    title: 'Telefonnummern (+49 / 0...)',
    description: 'Erkennt deutsche Festnetz- und Mobilnummern ab 7 Ziffern als [TEL_XX].',
  },
  {
    key: 'detectIbans',
    title: 'IBAN-Kontonummern (Mod-97)',
    description: 'Erkennt Mod-97-validierte IBANs im Vorlauf als [IBAN_XX] (schützt vor Luhn-Teilmatches).',
  },
  {
    key: 'detectTaxIds',
    title: 'Steuer-ID (11-stellig, ISO 7064)',
    description: 'Erkennt prüfziffern-validierte deutsche Steuer-IDs als [STEUER_ID_XX].',
  },
  {
    key: 'detectSvnr',
    title: 'Rentenversicherungsnummer (SVNR)',
    description: 'Erkennt deutsche Sozialversicherungsnummern als [SVNR_XX].',
  },
  {
    key: 'detectHealthIds',
    title: 'eGK Krankenversichertennummer',
    description: 'Erkennt 10-stellige eGK-Nummern (Buchstabe + 9 Ziffern) als [EGK_XX].',
  },
  {
    key: 'detectCreditCards',
    title: 'Kreditkarten (Luhn-validiert)',
    description: 'Erkennt Luhn-gültige Kartennummern als [KARTE_XX] — niemals innerhalb von IBANs.',
  },
  {
    key: 'detectLicensePlates',
    title: 'KFZ-Kennzeichen',
    description: 'Erkennt deutsche KFZ-Kennzeichen (z. B. B-AB 1234) als [KFZ_XX].',
  },
  {
    key: 'enableRestwortPass',
    title: 'Stufe 4: Restwort-Nachname',
    description: 'Fängt übrig gebliebene Nachnamen-Fragmente nach erkannten Personennamen ab.',
  },
  {
    key: 'enableRundlaufCheck',
    title: 'Rundlauf-Prüfung (3-stufig)',
    description: 'Prüft nach jedem Durchgang die Rückübersetzung (zeichengenau / im Wortlaut / weicht ab).',
  },
];

const REGEX_PRESETS: {
  label: string;
  name: string;
  pattern: string;
  prefix: string;
  category: MappingCategory;
  sample: string;
}[] = [
  {
    label: 'Versicherungs-Nr.',
    name: 'Versichertennummer (eGK)',
    pattern: '\\b[A-Z]\\d{9}\\b',
    prefix: 'VERSNR',
    category: 'custom',
    sample: 'Befund für Versichertennummer A123456789 und Rückfrage zu B987654321.',
  },
  {
    label: 'Projektcode',
    name: 'Interner Projektcode',
    pattern: '\\bPRJ-\\d{4}-[A-Z]{2}\\b',
    prefix: 'PROJEKT',
    category: 'custom',
    sample: 'Bericht gehört zu PRJ-2026-DE sowie Folgeprojekt PRJ-2026-AT.',
  },
  {
    label: 'Kfz-Kennzeichen',
    name: 'Deutsches Kfz-Kennzeichen',
    pattern: '\\b[A-ZÄÖÜ]{1,3}-[A-Z]{1,2}\\s?\\d{1,4}[EH]?\\b',
    prefix: 'KFZ',
    category: 'custom',
    sample: 'Anfahrt dokumentiert mit Kennzeichen BLK-FP 204 und L-AB 1234.',
  },
  {
    label: 'Steuer-ID',
    name: 'Steuer-ID (11 Ziffern)',
    pattern: '\\b\\d{2}\\s?\\d{3}\\s?\\d{3}\\s?\\d{3}\\b',
    prefix: 'STID',
    category: 'custom',
    sample: 'Abrechnung unter Steuer-ID 12 345 678 901 eingereicht.',
  },
];

const CATEGORY_STATS_META: {
  id: MappingCategory;
  label: string;
  colLabel: string;
  barCls: string;
}[] = [
  { id: 'patient', label: 'Patienten', colLabel: 'A/B', barCls: 'bg-[#1D4ED8]' },
  { id: 'date', label: 'Daten', colLabel: 'E/F', barCls: 'bg-emerald-600' },
  { id: 'time', label: 'Uhrzeiten', colLabel: 'I/J', barCls: 'bg-amber-500' },
  { id: 'custom', label: 'Begriffe & Regex', colLabel: 'M/N', barCls: 'bg-violet-600' },
];

export function SettingsModal({
  open,
  initialTab = 'general',
  isDark,
  config,
  privacy,
  entries,
  stats,
  auditEvents,
  activeDatabaseName,
  isExporting,
  onClose,
  onUpdateConfig,
  onUpdatePrivacy,
  onBatchComplete,
  onResetStats,
  onClearAuditEvents,
  onDownloadZip,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [bridgeStatus, setBridgeStatus] = useState<string | null>(null);
  const [testingBridge, setTestingBridge] = useState(false);

  // PIN lock state
  const [newPinInput, setNewPinInput] = useState('');
  const [unlockPinInput, setUnlockPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Custom regex builder & live tester state
  const [ruleName, setRuleName] = useState('');
  const [rulePattern, setRulePattern] = useState('\\bPRJ-\\d{4}-[A-Z]{2}\\b');
  const [rulePrefix, setRulePrefix] = useState('PROJEKT');
  const [ruleCategory, setRuleCategory] = useState<MappingCategory>('custom');
  const [sampleText, setSampleText] = useState(
    'Übergabe zu PRJ-2026-DE mit Vers.-Nr. A123456789 und Kennzeichen BLK-FP 204.'
  );
  const [regexFeedback, setRegexFeedback] = useState<string | null>(null);

  // Whitelist state
  const [whitelistInput, setWhitelistInput] = useState('');
  const [learnedInput, setLearnedInput] = useState('');

  // Batch document processing state
  const [batchFiles, setBatchFiles] = useState<File[]>([]);
  const [batchMode, setBatchMode] = useState<'hide' | 'show'>('hide');
  const [batchSaveToDb, setBatchSaveToDb] = useState(true);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResults, setBatchResults] = useState<BatchFileResult[] | null>(null);
  const [batchDragging, setBatchDragging] = useState(false);
  const batchFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    } else {
      setBridgeStatus(null);
      setRegexFeedback(null);
      setPinFeedback(null);
      setNewPinInput('');
      setUnlockPinInput('');
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const regexTest = useMemo(
    () => testCustomRegexRule(rulePattern, rulePrefix, sampleText),
    [rulePattern, rulePrefix, sampleText]
  );

  const previewParts = useMemo(() => {
    if (!regexTest.valid || !regexTest.previewText) return [];
    return regexTest.previewText.split(/(\[[A-Z0-9ÄÖÜ_]+_\d+\])/g);
  }, [regexTest.valid, regexTest.previewText]);

  const dbSummary = useMemo(() => {
    const total = entries.length;
    const activeCount = entries.filter((e) => e.status === 'Aktiv').length;
    const inactiveCount = total - activeCount;
    const byCategory: Record<MappingCategory, number> = {
      patient: 0,
      date: 0,
      time: 0,
      custom: 0,
    };
    for (const entry of entries) {
      byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
    }
    return { total, activeCount, inactiveCount, byCategory };
  }, [entries]);

  if (!open) return null;

  const customRules = config.rules.customRegexRules ?? [];
  const whitelist = config.rules.whitelist ?? [];
  const learnedTerms = config.rules.learnedTerms ?? [];
  const enabledCustomCount = customRules.filter((r) => r.enabled).length;
  const hasPin = Boolean(privacy.sensitivePinHash && privacy.sensitivePinSalt);
  const isPinLocked = privacy.blockDatabaseInSensitiveMode && hasPin;
  const totalCategoryReplacements =
    stats.byCategory.patient +
    stats.byCategory.date +
    stats.byCategory.time +
    stats.byCategory.custom;

  const handleTestBridge = async () => {
    setTestingBridge(true);
    setBridgeStatus(null);
    const res = await checkLocalAppHealth(config.serverPort);
    setBridgeStatus(
      res.ok
        ? `Verbunden mit Florian's Pseudonymisierer (${res.excel || config.excelFileName} · DB-Zugriff im Browser gesperrt).`
        : `Florian's Pseudonymisierer auf 127.0.0.1:${config.serverPort} aktuell nicht erreichbar.`
    );
    setTestingBridge(false);
  };

  const updateField = <K extends keyof WindowsConfig>(key: K, value: WindowsConfig[K]) => {
    onUpdateConfig({ ...config, [key]: value });
  };

  const toggleRule = (key: BooleanRuleKey) => {
    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        [key]: !config.rules[key],
      },
    });
  };

  const handleSetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPinInput.trim().length < 4) {
      setPinFeedback({ kind: 'err', text: 'Die PIN muss mindestens 4 Zeichen lang sein.' });
      return;
    }
    setPinBusy(true);
    try {
      const { hash, salt } = await hashPin(newPinInput);
      onUpdatePrivacy({
        ...privacy,
        blockDatabaseInSensitiveMode: true,
        sensitivePinHash: hash,
        sensitivePinSalt: salt,
      });
      setNewPinInput('');
      setPinFeedback({
        kind: 'ok',
        text: 'PIN gespeichert & Datenbank-Sperre für sensible Umgebungen aktiviert.',
      });
    } catch (err) {
      setPinFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'PIN konnte nicht gespeichert werden.',
      });
    } finally {
      setPinBusy(false);
    }
  };

  const handleUnlockWithPin = async (removePin: boolean) => {
    if (!privacy.sensitivePinHash || !privacy.sensitivePinSalt) return;
    if (!unlockPinInput.trim()) {
      setPinFeedback({ kind: 'err', text: 'Bitte die gespeicherte PIN eingeben.' });
      return;
    }
    setPinBusy(true);
    try {
      const ok = await verifyPin(unlockPinInput, privacy.sensitivePinHash, privacy.sensitivePinSalt);
      if (!ok) {
        setPinFeedback({ kind: 'err', text: 'Falsche PIN — Datenbank bleibt gesperrt.' });
        return;
      }
      setUnlockPinInput('');
      if (removePin) {
        onUpdatePrivacy({
          ...privacy,
          blockDatabaseInSensitiveMode: false,
          sensitivePinHash: undefined,
          sensitivePinSalt: undefined,
        });
        setPinFeedback({ kind: 'ok', text: 'PIN entfernt und Datenbank entsperrt.' });
      } else {
        onUpdatePrivacy({
          ...privacy,
          blockDatabaseInSensitiveMode: false,
        });
        setPinFeedback({ kind: 'ok', text: 'Datenbank erfolgreich entsperrt.' });
      }
    } finally {
      setPinBusy(false);
    }
  };

  const handleToggleSensitiveLock = (checked: boolean) => {
    if (!checked && isPinLocked) {
      setPinFeedback({
        kind: 'err',
        text: 'Zum Entsperren bitte unten zuerst die PIN eingeben.',
      });
      return;
    }
    setPinFeedback(null);
    onUpdatePrivacy({
      ...privacy,
      blockDatabaseInSensitiveMode: checked,
    });
  };

  const handleResetDefaults = () => {
    onUpdateConfig(DEFAULT_WINDOWS_CONFIG);
    if (isPinLocked) {
      // Never allow "Standardwerte" to bypass an active PIN lock
      onUpdatePrivacy({
        ...DEFAULT_PRIVACY_SETTINGS,
        blockDatabaseInSensitiveMode: true,
        sensitivePinHash: privacy.sensitivePinHash,
        sensitivePinSalt: privacy.sensitivePinSalt,
      });
    } else {
      onUpdatePrivacy(DEFAULT_PRIVACY_SETTINGS);
    }
  };

  const handleAddCustomRegex = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = ruleName.trim();
    const cleanPattern = rulePattern.trim();
    const cleanPrefix =
      rulePrefix.trim().toUpperCase().replace(/[^A-Z0-9ÄÖÜ_]/g, '') || 'REGEX';

    if (!cleanName || !cleanPattern || !regexTest.valid) {
      setRegexFeedback('Bitte gib einen Regelnamen und ein gültiges Regex-Muster ein.');
      return;
    }

    const newRule: CustomRegexRule = {
      id: `rx-${Date.now()}`,
      name: cleanName,
      pattern: cleanPattern,
      prefix: cleanPrefix,
      category: ruleCategory,
      enabled: true,
    };

    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        customRegexRules: [...customRules, newRule],
      },
    });
    setRuleName('');
    setRegexFeedback(`Regel „${cleanName}“ ([${cleanPrefix}_XX]) gespeichert und aktiviert.`);
  };

  const handleToggleCustomRegex = (id: string) => {
    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        customRegexRules: customRules.map((r) =>
          r.id === id ? { ...r, enabled: !r.enabled } : r
        ),
      },
    });
  };

  const handleDeleteCustomRegex = (id: string) => {
    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        customRegexRules: customRules.filter((r) => r.id !== id),
      },
    });
  };

  const handleLoadRuleInTester = (rule: CustomRegexRule) => {
    setRuleName(rule.name);
    setRulePattern(rule.pattern);
    setRulePrefix(rule.prefix);
    setRuleCategory(rule.category);
    setRegexFeedback(`Regel „${rule.name}“ in den Live-Tester geladen.`);
  };

  const handleAddWhitelistTerms = (e: React.FormEvent) => {
    e.preventDefault();
    const incoming = whitelistInput
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;

    const existingLower = new Set(whitelist.map((w) => w.toLowerCase()));
    const merged = [...whitelist];
    let added = 0;
    for (const term of incoming) {
      if (!existingLower.has(term.toLowerCase())) {
        merged.push(term);
        existingLower.add(term.toLowerCase());
        added++;
      }
    }
    if (added > 0) {
      onUpdateConfig({
        ...config,
        rules: {
          ...config.rules,
          whitelist: merged,
        },
      });
      setRegexFeedback(
        added === 1
          ? `„${incoming[0]}“ zur Ausschlussliste hinzugefügt.`
          : `${added} Begriffe zur Ausschlussliste hinzugefügt.`
      );
    }
    setWhitelistInput('');
  };

  const handleRemoveWhitelistTerm = (term: string) => {
    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        whitelist: whitelist.filter((w) => w !== term),
      },
    });
  };

  const handleAddLearnedTerms = (e: React.FormEvent) => {
    e.preventDefault();
    const incoming = learnedInput
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;

    const existingLower = new Set(learnedTerms.map((w) => w.toLowerCase()));
    const merged = [...learnedTerms];
    let added = 0;
    for (const term of incoming) {
      if (!existingLower.has(term.toLowerCase())) {
        merged.push(term);
        existingLower.add(term.toLowerCase());
        added++;
      }
    }
    if (added > 0) {
      onUpdateConfig({
        ...config,
        rules: {
          ...config.rules,
          learnedTerms: merged,
        },
      });
      setRegexFeedback(
        added === 1
          ? `„${incoming[0]}“ zum Nachzug (Active Learning) hinzugefügt.`
          : `${added} Begriffe zum Nachzug (Active Learning) hinzugefügt.`
      );
    }
    setLearnedInput('');
  };

  const handleRemoveLearnedTerm = (term: string) => {
    onUpdateConfig({
      ...config,
      rules: {
        ...config.rules,
        learnedTerms: learnedTerms.filter((w) => w !== term),
      },
    });
  };

  const addBatchFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList);
    setBatchFiles((prev) => {
      const existingNames = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const f of incoming) {
        const sig = `${f.name}:${f.size}`;
        if (!existingNames.has(sig)) {
          next.push(f);
          existingNames.add(sig);
        }
      }
      return next;
    });
    setBatchResults(null);
  };

  const handleRunBatch = async () => {
    if (batchFiles.length === 0) return;
    setBatchBusy(true);
    setBatchResults(null);
    try {
      const outcome = await processBatchFilesToZip(batchFiles, batchMode, entries, config.rules);
      setBatchResults(outcome.results);
      onBatchComplete(
        outcome.updatedEntries,
        outcome.newlyAdded,
        batchMode,
        outcome.totalReplacements,
        batchSaveToDb,
        outcome.pseudonymIds,
        batchFiles.length
      );

      const stamp = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(outcome.zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Florians_Pseudonymisierer_Stapel_${stamp}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBatchBusy(false);
    }
  };

  const countActiveStandardRules = () => {
    let count = 0;
    for (const item of RULE_ITEMS) {
      if (config.rules[item.key]) count++;
    }
    return count + enabledCustomCount;
  };

  const buildAuditContext = () => ({
    databaseName: activeDatabaseName,
    stats,
    rulesActiveCount: countActiveStandardRules(),
    whitelistCount: whitelist.length,
    pinProtected: isPinLocked,
    privateMode: privacy.privateMode,
  });

  const handleDownloadAuditReport = (format: 'txt' | 'json') => {
    const stamp = new Date().toISOString().slice(0, 10);
    const ctx = buildAuditContext();
    const content =
      format === 'txt'
        ? '\uFEFF' + buildGdprReportText(auditEvents, ctx)
        : buildAuditReportJson(auditEvents, ctx);
    const mime =
      format === 'txt' ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DSGVO_Pruefbericht_${stamp}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const surfaceCls = isDark
    ? 'bg-slate-900 text-slate-100 border-slate-700'
    : 'bg-white text-slate-900 border-slate-200';
  const subCardCls = isDark
    ? 'bg-slate-800/60 border-slate-700'
    : 'bg-slate-50/70 border-slate-200';
  const inputCls = isDark
    ? 'bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-400 focus:border-blue-500'
    : 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8]';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-500';
  const dividerCls = isDark ? 'border-slate-800' : 'border-slate-200';
  const kbdCls = isDark
    ? 'bg-slate-900 border-slate-600 text-slate-200'
    : 'bg-white border-slate-300 text-slate-800';

  const tabBtnCls = (tab: SettingsTab) =>
    `px-3 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
      activeTab === tab
        ? 'bg-[#1D4ED8] text-white'
        : isDark
        ? 'text-slate-300 hover:bg-slate-800 hover:text-white'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className={`w-full max-w-3xl max-h-[90vh] flex flex-col border rounded-2xl shadow-2xl overflow-hidden ${surfaceCls}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`px-6 py-4 border-b ${dividerCls} flex items-center justify-between gap-4`}>
          <div>
            <h2 id="settings-modal-title" className="font-display text-lg font-bold tracking-tight">
              Florian&apos;s Pseudonymisierer — Einstellungen
            </h2>
            <p className={`text-xs mt-0.5 ${mutedCls}`}>
              Regeln, Regex &amp; Ausschlussliste, Stapelverarbeitung, PIN-Schutz &amp; Statistiken
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetDefaults}
              className={`h-9 px-3 inline-flex items-center gap-1.5 text-xs font-semibold border rounded-lg transition-colors ${
                isDark
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Standardwerte</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Einstellungen schließen"
              className={`p-2 rounded-lg transition-colors ${
                isDark
                  ? 'text-slate-400 hover:text-white hover:bg-slate-800'
                  : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Dedicated Modal Tabs */}
        <div
          role="tablist"
          aria-label="Einstellungsbereiche"
          className={`px-6 py-2.5 border-b ${dividerCls} flex flex-wrap items-center gap-1.5 ${
            isDark ? 'bg-slate-900/80' : 'bg-slate-50/70'
          }`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'general'}
            onClick={() => setActiveTab('general')}
            className={tabBtnCls('general')}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Allgemein &amp; Regeln</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'regex'}
            onClick={() => setActiveTab('regex')}
            className={tabBtnCls('regex')}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>
              Regex &amp; Ausschluss
              {enabledCustomCount + whitelist.length > 0
                ? ` (${enabledCustomCount + whitelist.length})`
                : ''}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'batch'}
            onClick={() => setActiveTab('batch')}
            className={tabBtnCls('batch')}
          >
            <FileArchive className="w-3.5 h-3.5" />
            <span>Stapelverarbeitung</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stats'}
            onClick={() => setActiveTab('stats')}
            className={tabBtnCls('stats')}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Statistik &amp; Bericht</span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* TAB 1: ALLGEMEIN & REGELN */}
          {activeTab === 'general' && (
            <>
              {/* Excel & Hotkeys */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <section className={`border rounded-xl p-4 space-y-3.5 ${subCardCls}`}>
                  <h3 className="font-display text-sm font-semibold">Excel-Datenbank-Layout</h3>
                  <div>
                    <label htmlFor="set-excel" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                      Dateiname
                    </label>
                    <input
                      id="set-excel"
                      type="text"
                      value={config.excelFileName}
                      onChange={(e) => updateField('excelFileName', e.target.value)}
                      className={`w-full h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="set-sheet" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Tabellenblatt
                      </label>
                      <input
                        id="set-sheet"
                        type="text"
                        value={config.sheetName}
                        onChange={(e) => updateField('sheetName', e.target.value)}
                        className={`w-full h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                    <div>
                      <label htmlFor="set-row" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Startzeile
                      </label>
                      <input
                        id="set-row"
                        type="number"
                        min={2}
                        max={200}
                        value={config.startRow}
                        onChange={(e) =>
                          updateField(
                            'startRow',
                            Math.max(2, Number.parseInt(e.target.value, 10) || 17)
                          )
                        }
                        className={`w-full h-9 px-3 font-mono tabular-nums text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                  </div>
                  <p className={`text-[11px] leading-relaxed ${mutedCls}`}>
                    Excel-Lock-Schutz ist hartcodiert aktiv: Die Datei darf beim Pseudonymisieren in
                    Microsoft Excel geöffnet bleiben.
                  </p>
                </section>

                <section className={`border rounded-xl p-4 space-y-3.5 ${subCardCls}`}>
                  <h3 className="font-display text-sm font-semibold">
                    Windows 7–11 Hotkeys &amp; Plugin
                  </h3>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label
                        htmlFor="set-hk-in"
                        className={`block text-[11px] font-medium mb-1 ${mutedCls}`}
                      >
                        Eingabe
                      </label>
                      <input
                        id="set-hk-in"
                        type="text"
                        value={config.hotkeyInputWindow}
                        onChange={(e) => updateField('hotkeyInputWindow', e.target.value)}
                        className={`w-full h-9 px-2 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="set-hk-anon"
                        className={`block text-[11px] font-medium mb-1 ${mutedCls}`}
                      >
                        Pseudonym
                      </label>
                      <input
                        id="set-hk-anon"
                        type="text"
                        value={config.hotkeyPseudonymize}
                        onChange={(e) => updateField('hotkeyPseudonymize', e.target.value)}
                        className={`w-full h-9 px-2 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="set-hk-res"
                        className={`block text-[11px] font-medium mb-1 ${mutedCls}`}
                      >
                        Klartext
                      </label>
                      <input
                        id="set-hk-res"
                        type="text"
                        value={config.hotkeyRestore}
                        onChange={(e) => updateField('hotkeyRestore', e.target.value)}
                        className={`w-full h-9 px-2 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <div className="w-28">
                      <label
                        htmlFor="set-port"
                        className={`block text-[11px] font-medium mb-1 ${mutedCls}`}
                      >
                        Plugin-Port
                      </label>
                      <input
                        id="set-port"
                        type="number"
                        min={1024}
                        max={65535}
                        value={config.serverPort}
                        onChange={(e) =>
                          updateField(
                            'serverPort',
                            Math.min(
                              65535,
                              Math.max(1024, Number.parseInt(e.target.value, 10) || 5050)
                            )
                          )
                        }
                        className={`w-full h-9 px-2.5 font-mono tabular-nums text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer pt-4">
                      <input
                        type="checkbox"
                        checked={config.enablePluginServer}
                        onChange={(e) => updateField('enablePluginServer', e.target.checked)}
                        className="w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                      />
                      <span>Bildschirm-Plugin aktiv</span>
                    </label>
                  </div>

                  <div className={`pt-2 border-t ${dividerCls} space-y-1.5`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[11px] ${mutedCls}`}>
                        Lokaler Dienst (<span className="font-mono">127.0.0.1:{config.serverPort}</span>)
                      </span>
                      <button
                        type="button"
                        onClick={handleTestBridge}
                        disabled={testingBridge}
                        className={`h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-semibold border rounded-md transition-colors ${
                          isDark
                            ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                            : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                        }`}
                      >
                        <RefreshCw className={`w-3 h-3 ${testingBridge ? 'animate-spin' : ''}`} />
                        <span>Prüfen</span>
                      </button>
                    </div>
                    {bridgeStatus && <p className={`text-[11px] ${mutedCls}`}>{bridgeStatus}</p>}
                  </div>
                </section>
              </div>

              {/* Kompakte Info-Box: Web- & Windows-Tastenkombinationen + Browser-Plugin */}
              <section
                className={`border rounded-xl p-4 space-y-3 ${
                  isDark
                    ? 'bg-blue-950/25 border-blue-900/60'
                    : 'bg-blue-50/60 border-blue-200/80'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Info className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <h3 className="font-display text-xs font-semibold uppercase tracking-wider">
                    Tipps: Tastenkombinationen &amp; lokales Browser-Plugin
                  </h3>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 font-semibold">
                      <Keyboard className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      <span>Tastenkürzel im Browser &amp; unter Windows</span>
                    </div>
                    <ul className={`space-y-1.5 text-[11px] ${mutedCls}`}>
                      <li className="flex items-center justify-between gap-2">
                        <span>Web: Pseudonymisieren</span>
                        <kbd className={`px-1.5 py-0.5 font-mono border rounded ${kbdCls}`}>
                          Strg+Enter
                        </kbd>
                      </li>
                      <li className="flex items-center justify-between gap-2">
                        <span>Web: Ent-Pseudonymisieren</span>
                        <kbd className={`px-1.5 py-0.5 font-mono border rounded ${kbdCls}`}>
                          Strg+Umschalt+Enter
                        </kbd>
                      </li>
                      <li className="flex items-center justify-between gap-2">
                        <span>Web: Übernehmen / Kopieren</span>
                        <kbd className={`px-1.5 py-0.5 font-mono border rounded ${kbdCls}`}>
                          Strg+Umschalt+A / C
                        </kbd>
                      </li>
                      <li className="flex items-center justify-between gap-2">
                        <span>Windows global (Eingabe / Pseudo / Klartext)</span>
                        <kbd className={`px-1.5 py-0.5 font-mono border rounded ${kbdCls}`}>
                          {config.hotkeyInputWindow}
                        </kbd>
                      </li>
                    </ul>
                  </div>

                  <div className="space-y-2">
                    <div className="font-semibold">Browser-Plugin sicher nutzen (Chrome / Edge)</div>
                    <ul className={`space-y-1.5 text-[11px] leading-relaxed list-disc pl-4 ${mutedCls}`}>
                      <li>
                        Entpacke das ZIP und lade <span className="font-mono">MeinAnonPlugin</span> im
                        Erweiterungs-Entwicklermodus.
                      </li>
                      <li>
                        Texte werden ausschließlich lokal über{' '}
                        <span className="font-mono">127.0.0.1:{config.serverPort}</span> ersetzt — ohne Cloud.
                      </li>
                      <li>
                        Datenbank-Abfragen aus dem Browser sind hartcodiert gesperrt (HTTP 403); Excel darf
                        währenddessen geöffnet bleiben.
                      </li>
                    </ul>
                  </div>
                </div>
              </section>

              {/* Datenschutz, Sitzungsschutz & PIN-Sperre */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
                  <h3 className="font-display text-sm font-semibold">
                    Datenschutz, Sitzungsschutz &amp; PIN-Sperre
                  </h3>
                </div>

                {pinFeedback && (
                  <div
                    role="status"
                    className={`px-3 py-2 text-xs font-medium border rounded-lg ${
                      pinFeedback.kind === 'err'
                        ? isDark
                          ? 'bg-red-950/50 border-red-800 text-red-300'
                          : 'bg-red-50 border-red-200 text-red-700'
                        : isDark
                        ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    {pinFeedback.text}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={privacy.privateMode}
                      onChange={(e) =>
                        onUpdatePrivacy({ ...privacy, privateMode: e.target.checked })
                      }
                      className="mt-0.5 w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                    />
                    <div>
                      <div className="text-xs font-semibold">
                        Privatmodus (keine Browser-Speicherung)
                      </div>
                      <div className={`text-[11px] mt-0.5 ${mutedCls}`}>
                        Löscht gespeicherte Daten aus dem Browser und hält alles nur im
                        Arbeitsspeicher.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={privacy.blockDatabaseInSensitiveMode}
                      onChange={(e) => handleToggleSensitiveLock(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                    />
                    <div>
                      <div className="text-xs font-semibold flex items-center gap-1.5">
                        <span>Datenbankzugriff in sensibler Umgebung sperren</span>
                        {isPinLocked && <Lock className="w-3.5 h-3.5 text-amber-500" />}
                      </div>
                      <div className={`text-[11px] mt-0.5 ${mutedCls}`}>
                        Sperrt Ansicht, Bearbeitung, Import &amp; Export der Mapping-Datenbank im
                        Zahnrad-Menü dieses Browsers.
                      </div>
                    </div>
                  </label>
                </div>

                {/* PIN-Schutz Bereich */}
                <div className={`pt-3 border-t ${dividerCls} space-y-2.5`}>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <KeyRound className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    <span>
                      PIN-Schutz zum Entsperren der Datenbank{' '}
                      <span className={`font-normal ${mutedCls}`}>
                        ({hasPin ? 'PIN aktiv · SHA-256 gehasht' : 'optional'})
                      </span>
                    </span>
                  </div>

                  {!hasPin ? (
                    <form onSubmit={handleSetPin} className="flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={newPinInput}
                        onChange={(e) => setNewPinInput(e.target.value)}
                        placeholder="Neue PIN festlegen (mind. 4 Zeichen)"
                        className={`flex-1 min-w-[200px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                      <button
                        type="submit"
                        disabled={pinBusy || newPinInput.trim().length < 4}
                        className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>PIN setzen &amp; sperren</span>
                      </button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={unlockPinInput}
                        onChange={(e) => setUnlockPinInput(e.target.value)}
                        placeholder="PIN zum Entsperren oder Entfernen eingeben"
                        className={`flex-1 min-w-[200px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                      />
                      {privacy.blockDatabaseInSensitiveMode && (
                        <button
                          type="button"
                          disabled={pinBusy || !unlockPinInput.trim()}
                          onClick={() => handleUnlockWithPin(false)}
                          className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>Entsperren</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={pinBusy || !unlockPinInput.trim()}
                        onClick={() => handleUnlockWithPin(true)}
                        className={`h-9 px-3 inline-flex items-center gap-1.5 text-xs font-semibold border disabled:opacity-45 rounded-lg transition-colors ${
                          isDark
                            ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                            : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                        }`}
                      >
                        <ShieldOff className="w-3.5 h-3.5" />
                        <span>PIN entfernen</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="pt-1 max-w-sm">
                  <label
                    htmlFor="set-autoclear"
                    className={`block text-xs font-medium mb-1 ${mutedCls}`}
                  >
                    Textfelder automatisch leeren bei Inaktivität
                  </label>
                  <select
                    id="set-autoclear"
                    value={privacy.autoClearMinutes}
                    onChange={(e) =>
                      onUpdatePrivacy({
                        ...privacy,
                        autoClearMinutes: Number.parseInt(e.target.value, 10) || 0,
                      })
                    }
                    className={`w-full h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  >
                    <option value={0}>Aus (nicht automatisch leeren)</option>
                    <option value={2}>Nach 2 Minuten Inaktivität</option>
                    <option value={5}>Nach 5 Minuten Inaktivität</option>
                    <option value={15}>Nach 15 Minuten Inaktivität</option>
                  </select>
                </div>
              </section>

              {/* Standard Detection Rules */}
              <section className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div
                  className={`px-4 py-3 border-b ${dividerCls} ${
                    isDark ? 'bg-slate-800/60' : 'bg-slate-50/80'
                  }`}
                >
                  <h3 className="font-display text-sm font-semibold">
                    Automatische Erkennungsregeln
                  </h3>
                </div>
                <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                  {RULE_ITEMS.map((item) => (
                    <label
                      key={item.key}
                      className={`flex items-start justify-between gap-4 px-4 py-3 cursor-pointer ${
                        isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold">{item.title}</div>
                        <div className={`text-xs mt-0.5 ${mutedCls}`}>{item.description}</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(config.rules[item.key])}
                        onChange={() => toggleRule(item.key)}
                        className="mt-0.5 w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8] shrink-0"
                      />
                    </label>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* TAB 2: EIGENE REGEX-REGELN & AUSSCHLUSSLISTE */}
          {activeTab === 'regex' && (
            <div className="space-y-5">
              {regexFeedback && (
                <div
                  role="status"
                  className={`px-4 py-2.5 text-xs font-medium border rounded-lg ${
                    isDark
                      ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  }`}
                >
                  {regexFeedback}
                </div>
              )}

              {/* Ausschlussliste (Whitelist) gegen Fehl-Erkennungen */}
              <section className={`border rounded-xl p-4 space-y-3 ${subCardCls}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold">
                      Ausschlussliste (Whitelist) — Niemals ersetzen
                    </h3>
                    <p className={`text-[11px] mt-0.5 ${mutedCls}`}>
                      Eigene Praxis, Fachbegriffe, Ortsnamen oder Anreden, die weder automatisch
                      pseudonymisiert noch als Leck gemeldet werden (wird auch nach Windows exportiert).
                    </p>
                  </div>
                  <span className={`font-mono text-xs tabular-nums ${mutedCls}`}>
                    {whitelist.length}
                  </span>
                </div>

                <form onSubmit={handleAddWhitelistTerms} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={whitelistInput}
                    onChange={(e) => setWhitelistInput(e.target.value)}
                    placeholder="z. B. Dr. Finke, Praxis Mitte, Station 3 (Komma-getrennt)"
                    className={`flex-1 min-w-[220px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    disabled={!whitelistInput.trim()}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ausschließen</span>
                  </button>
                </form>

                {whitelist.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {whitelist.map((term) => (
                      <span
                        key={term}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border rounded-md ${
                          isDark
                            ? 'bg-slate-900 border-slate-700 text-slate-200'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveWhitelistTerm(term)}
                          aria-label={`'${term}' von Ausschlussliste entfernen`}
                          className="text-slate-400 hover:text-red-500"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* Nachzug / Active Learning — Immer ersetzen */}
              <section className={`border rounded-xl p-4 space-y-3 ${subCardCls}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold">
                      Nachzug (Active Learning) — Immer ersetzen
                    </h3>
                    <p className={`text-[11px] mt-0.5 ${mutedCls}`}>
                      Begriffe, Projektnamen oder Eigennamen, die in Stufe 3 (Nachzug) automatisch
                      als [NACHZUG_XX] pseudonymisiert werden sollen.
                    </p>
                  </div>
                  <span className={`font-mono text-xs tabular-nums ${mutedCls}`}>
                    {learnedTerms.length}
                  </span>
                </div>

                <form onSubmit={handleAddLearnedTerms} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={learnedInput}
                    onChange={(e) => setLearnedInput(e.target.value)}
                    placeholder="z. B. Sonderprojekt-Alpha, Interner Code (Komma-getrennt)"
                    className={`flex-1 min-w-[220px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    disabled={!learnedInput.trim()}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 rounded-lg"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Nachlernen</span>
                  </button>
                </form>

                {learnedTerms.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {learnedTerms.map((term) => (
                      <span
                        key={term}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border rounded-md ${
                          isDark
                            ? 'bg-emerald-950/40 border-emerald-800/70 text-emerald-200'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        }`}
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveLearnedTerm(term)}
                          aria-label={`'${term}' aus Nachzug entfernen`}
                          className="text-emerald-500 hover:text-red-500"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* Quick Presets */}
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-xs font-medium ${mutedCls}`}>Regex-Vorlagen:</span>
                {REGEX_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setRuleName(preset.name);
                      setRulePattern(preset.pattern);
                      setRulePrefix(preset.prefix);
                      setRuleCategory(preset.category);
                      setSampleText(preset.sample);
                      setRegexFeedback(null);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium border rounded-md transition-colors ${
                      isDark
                        ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200'
                        : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {/* Regel erstellen + Live testen */}
              <form
                onSubmit={handleAddCustomRegex}
                className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}
              >
                <div className="flex items-center gap-2">
                  <FlaskConical className="w-4 h-4 text-[#1D4ED8]" />
                  <h3 className="font-display text-sm font-semibold">
                    Eigene Regex-Regel anlegen &amp; live testen
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="rx-name" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                      Regelname
                    </label>
                    <input
                      id="rx-name"
                      type="text"
                      value={ruleName}
                      onChange={(e) => setRuleName(e.target.value)}
                      placeholder="z. B. Interner Projektcode"
                      className={`w-full h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label htmlFor="rx-cat" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                      Ziel-Kategorie in Datenbank
                    </label>
                    <select
                      id="rx-cat"
                      value={ruleCategory}
                      onChange={(e) => setRuleCategory(e.target.value as MappingCategory)}
                      className={`w-full h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    >
                      <option value="custom">Eigener Begriff (Spalte M/N)</option>
                      <option value="patient">Patient (Spalte A/B)</option>
                      <option value="date">Datum (Spalte E/F)</option>
                      <option value="time">Uhrzeit (Spalte I/J)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="rx-pattern" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                      Regulärer Ausdruck (RegExp)
                    </label>
                    <input
                      id="rx-pattern"
                      type="text"
                      value={rulePattern}
                      onChange={(e) => setRulePattern(e.target.value)}
                      placeholder="z. B. \bPRJ-\d{4}-[A-Z]{2}\b"
                      className={`w-full h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label htmlFor="rx-prefix" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                      Platzhalter-Präfix (ergibt [{(rulePrefix || 'REGEX').toUpperCase()}_01])
                    </label>
                    <input
                      id="rx-prefix"
                      type="text"
                      value={rulePrefix}
                      onChange={(e) => setRulePrefix(e.target.value.toUpperCase())}
                      placeholder="PROJEKT"
                      className={`w-full h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    />
                  </div>
                </div>

                {/* Live Tester */}
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="rx-sample" className={`text-xs font-medium ${mutedCls}`}>
                      Live-Testtext
                    </label>
                    {regexTest.valid ? (
                      <span
                        className={`text-[11px] font-medium ${
                          regexTest.matches.length > 0
                            ? isDark
                              ? 'text-emerald-400'
                              : 'text-emerald-700'
                            : mutedCls
                        }`}
                      >
                        {regexTest.matches.length} Treffer gefunden
                      </span>
                    ) : (
                      <span className="text-[11px] font-medium text-red-500">
                        Regex-Fehler: {regexTest.error}
                      </span>
                    )}
                  </div>

                  <textarea
                    id="rx-sample"
                    value={sampleText}
                    onChange={(e) => setSampleText(e.target.value)}
                    rows={3}
                    placeholder="Beispieltext zum sofortigen Prüfen deines Regex-Musters..."
                    className={`w-full p-3 text-xs border rounded-lg resize-y leading-relaxed focus:outline-none ${inputCls}`}
                  />

                  <div
                    className={`p-3 border rounded-lg text-xs leading-relaxed whitespace-pre-wrap ${
                      isDark
                        ? 'bg-slate-950/70 border-slate-700 text-slate-200'
                        : 'bg-white border-slate-200 text-slate-800'
                    }`}
                  >
                    <div className={`text-[10px] font-semibold uppercase tracking-wider mb-1 ${mutedCls}`}>
                      Vorschau nach Ersetzung
                    </div>
                    {regexTest.valid ? (
                      previewParts.map((part, idx) =>
                        /^\[[A-Z0-9ÄÖÜ_]+_\d+\]$/.test(part) ? (
                          <span
                            key={idx}
                            className={`font-mono font-semibold ${
                              isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                            }`}
                          >
                            {part}
                          </span>
                        ) : (
                          <span key={idx}>{part}</span>
                        )
                      )
                    ) : (
                      <span className="text-red-500">{regexTest.error}</span>
                    )}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!ruleName.trim() || !rulePattern.trim() || !regexTest.valid}
                    className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Regex-Regel speichern</span>
                  </button>
                </div>
              </form>

              {/* Gespeicherte Regex-Regeln */}
              <section className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div
                  className={`px-4 py-3 border-b ${dividerCls} flex items-center justify-between ${
                    isDark ? 'bg-slate-800/60' : 'bg-slate-50/80'
                  }`}
                >
                  <h3 className="font-display text-sm font-semibold">
                    Gespeicherte Regex-Regeln ({customRules.length})
                  </h3>
                  <span className={`text-[11px] ${mutedCls}`}>
                    Werden auch ins Windows-Paket exportiert
                  </span>
                </div>

                {customRules.length === 0 ? (
                  <div className={`p-6 text-center text-xs ${mutedCls}`}>
                    Noch keine eigenen Regex-Regeln angelegt. Wähle oben eine Vorlage oder erstelle
                    ein eigenes Muster.
                  </div>
                ) : (
                  <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                    {customRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <label className="flex items-start gap-3 min-w-0 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            onChange={() => handleToggleCustomRegex(rule.id)}
                            className="mt-0.5 w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8] shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate">{rule.name}</div>
                            <div className={`mt-0.5 flex flex-wrap items-center gap-2 text-[11px] ${mutedCls}`}>
                              <code className="font-mono break-all">{rule.pattern}</code>
                              <span>→</span>
                              <span
                                className={`font-mono font-semibold ${
                                  isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                                }`}
                              >
                                [{rule.prefix}_XX]
                              </span>
                            </div>
                          </div>
                        </label>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleLoadRuleInTester(rule)}
                            className={`px-2.5 py-1 text-[11px] font-medium border rounded-md transition-colors ${
                              isDark
                                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200'
                                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
                            }`}
                          >
                            Testen
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCustomRegex(rule.id)}
                            aria-label={`Regel '${rule.name}' löschen`}
                            className="p-1.5 text-slate-400 hover:text-red-500 rounded-md transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 3: STAPELVERARBEITUNG (BATCH + FORMATGETREUER WORD-MODUS) */}
          {activeTab === 'batch' && (
            <div className="space-y-5">
              <div className={`border rounded-xl p-4 space-y-3.5 ${subCardCls}`}>
                <div>
                  <h3 className="font-display text-sm font-semibold">
                    Mehrere Dokumente in einem Durchlauf verarbeiten
                  </h3>
                  <p className={`text-xs mt-0.5 leading-relaxed ${mutedCls}`}>
                    Bei Word-Dateien (<span className="font-mono">.docx</span>) bleiben Tabellen,
                    Überschriften, Kopf-/Fußzeilen und Formatierungen erhalten; bei Excel-Dateien (
                    <span className="font-mono">.xlsx / .xls</span>) bleiben Blätter, Zahlen und
                    Formeln erhalten. Alle Dateien teilen sich dieselbe Mapping-Tabelle für
                    konsistente Pseudonyme und werden gesammelt als ZIP heruntergeladen.
                  </p>
                </div>

                {/* Modus & Optionen */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div
                    className={`inline-flex p-1 rounded-lg ${
                      isDark ? 'bg-slate-900' : 'bg-slate-200/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setBatchMode('hide')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                        batchMode === 'hide'
                          ? 'bg-[#1D4ED8] text-white'
                          : isDark
                          ? 'text-slate-300'
                          : 'text-slate-700'
                      }`}
                    >
                      Pseudonymisieren
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchMode('show')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                        batchMode === 'show'
                          ? 'bg-[#1D4ED8] text-white'
                          : isDark
                          ? 'text-slate-300'
                          : 'text-slate-700'
                      }`}
                    >
                      Ent-Pseudonymisieren
                    </button>
                  </div>

                  {batchMode === 'hide' && (
                    <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={batchSaveToDb}
                        onChange={(e) => setBatchSaveToDb(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                      />
                      <span>Neue Einträge in „{activeDatabaseName}“ speichern</span>
                    </label>
                  )}
                </div>

                {/* Multi-File Dropzone */}
                <input
                  ref={batchFileInputRef}
                  type="file"
                  multiple
                  accept=".docx,.xlsx,.xls,.txt,.md,.csv,.pdf"
                  onChange={(e) => {
                    addBatchFiles(e.target.files);
                    if (batchFileInputRef.current) batchFileInputRef.current.value = '';
                  }}
                  className="hidden"
                />
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setBatchDragging(true);
                  }}
                  onDragLeave={() => setBatchDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setBatchDragging(false);
                    addBatchFiles(e.dataTransfer.files);
                  }}
                  onClick={() => batchFileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      batchFileInputRef.current?.click();
                    }
                  }}
                  className={`w-full py-7 px-6 border-2 border-dashed rounded-xl flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors ${
                    batchDragging
                      ? 'border-[#1D4ED8] bg-blue-500/10'
                      : isDark
                      ? 'border-slate-700 hover:border-blue-500 bg-slate-900/50'
                      : 'border-slate-300 hover:border-[#1D4ED8] bg-white'
                  }`}
                >
                  <Upload className="w-5 h-5 text-[#1D4ED8]" />
                  <span className="text-sm font-semibold">
                    Dateien auswählen oder hierher ziehen
                  </span>
                  <span className={`text-xs ${mutedCls}`}>
                    Unterstützt .docx &amp; .xlsx/.xls (formatgetreu), .txt, .md, .csv und .pdf
                  </span>
                </div>

                {/* Ausgewählte Dateien */}
                {batchFiles.length > 0 && (
                  <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                    <div
                      className={`px-3.5 py-2 border-b ${dividerCls} flex items-center justify-between text-xs ${
                        isDark ? 'bg-slate-900/60' : 'bg-white'
                      }`}
                    >
                      <span className="font-semibold">
                        {batchFiles.length} {batchFiles.length === 1 ? 'Datei' : 'Dateien'} in der Warteschlange
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setBatchFiles([]);
                          setBatchResults(null);
                        }}
                        className={`text-[11px] hover:underline ${mutedCls}`}
                      >
                        Liste leeren
                      </button>
                    </div>
                    <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                      {batchFiles.map((file, idx) => (
                        <div
                          key={`${file.name}-${idx}`}
                          className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-mono truncate">{file.name}</span>
                            {(file.name.toLowerCase().endsWith('.docx') ||
                              file.name.toLowerCase().endsWith('.xlsx') ||
                              file.name.toLowerCase().endsWith('.xls')) && (
                              <span
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                  isDark
                                    ? 'bg-blue-950/60 text-blue-300'
                                    : 'bg-blue-50 text-[#1D4ED8]'
                                }`}
                              >
                                Formatgetreu
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setBatchFiles((prev) => prev.filter((_, i) => i !== idx))
                            }
                            aria-label={`${file.name} entfernen`}
                            className="p-1 text-slate-400 hover:text-red-500"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={batchBusy || batchFiles.length === 0}
                    onClick={handleRunBatch}
                    className="h-9 px-4 inline-flex items-center gap-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {batchBusy
                        ? 'Verarbeite Stapel...'
                        : `${batchFiles.length || ''} ${
                            batchFiles.length === 1 ? 'Datei' : 'Dateien'
                          } verarbeiten & als ZIP laden`}
                    </span>
                  </button>
                </div>
              </div>

              {/* Stapel-Ergebnisprotokoll */}
              {batchResults && (
                <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                  <div
                    className={`px-4 py-2.5 border-b ${dividerCls} flex items-center gap-2 text-xs font-semibold ${
                      isDark ? 'bg-emerald-950/30 text-emerald-300' : 'bg-emerald-50 text-emerald-800'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>Stapel-ZIP wurde erstellt und heruntergeladen</span>
                  </div>
                  <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                    {batchResults.map((r, i) => (
                      <div
                        key={`${r.inputName}-${i}`}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-medium truncate">
                            {r.outputName || r.inputName}
                          </div>
                          {r.error ? (
                            <div className="text-[11px] text-red-500">{r.error}</div>
                          ) : (
                            <div className={`text-[11px] ${mutedCls}`}>
                              {r.replacementCount} Ersetzungen
                              {r.layoutPreserved && r.format === 'docx'
                                ? ' · Original-Word-Formatierung erhalten'
                                : r.layoutPreserved && r.format === 'xlsx'
                                ? ' · Tabellen & Formeln erhalten'
                                : ''}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: VISUELLE DATENBANK- & ERSETZUNGSSTATISTIKEN */}
          {activeTab === 'stats' && (
            <div className="space-y-6">
              {/* Datenbank-Übersicht */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold">
                      Datenbank-Zusammenfassung
                    </h3>
                    <p className={`text-[11px] font-mono ${mutedCls}`}>{activeDatabaseName}</p>
                  </div>
                  <span className={`text-xs font-mono font-semibold tabular-nums ${mutedCls}`}>
                    {dbSummary.total} Einträge · {whitelist.length} Ausschlüsse
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Gesamt</div>
                    <div className="mt-0.5 font-mono text-xl font-bold tabular-nums">
                      {dbSummary.total}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Aktiv</div>
                    <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
                      {dbSummary.activeCount}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Inaktiv</div>
                    <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${mutedCls}`}>
                      {dbSummary.inactiveCount}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Eigene Regex aktiv</div>
                    <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${isDark ? 'text-blue-400' : 'text-[#1D4ED8]'}`}>
                      {enabledCustomCount}
                    </div>
                  </div>
                </div>

                {/* Aktiv / Inaktiv Split Bar */}
                <div className="space-y-1.5">
                  <div className={`flex items-center justify-between text-[11px] ${mutedCls}`}>
                    <span>Status-Verteilung</span>
                    <span className="font-mono tabular-nums">
                      {dbSummary.total > 0
                        ? `${Math.round((dbSummary.activeCount / dbSummary.total) * 100)}% Aktiv`
                        : '0%'}
                    </span>
                  </div>
                  <div
                    className={`h-2.5 w-full rounded-full overflow-hidden flex ${
                      isDark ? 'bg-slate-700' : 'bg-slate-200'
                    }`}
                  >
                    {dbSummary.total > 0 && (
                      <div
                        className="h-full bg-emerald-500 transition-all duration-300"
                        style={{
                          width: `${Math.round((dbSummary.activeCount / dbSummary.total) * 100)}%`,
                        }}
                      />
                    )}
                  </div>
                </div>

                {/* Kategorie-Balkendiagramm */}
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold">Einträge nach Kategorie</div>
                  {CATEGORY_STATS_META.map((cat) => {
                    const count = dbSummary.byCategory[cat.id];
                    const pct = dbSummary.total > 0 ? Math.round((count / dbSummary.total) * 100) : 0;
                    return (
                      <div key={cat.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span>
                            {cat.label}{' '}
                            <span className={`text-[11px] ${mutedCls}`}>({cat.colLabel})</span>
                          </span>
                          <span className="font-mono text-xs tabular-nums">
                            {count} <span className={mutedCls}>({pct}%)</span>
                          </span>
                        </div>
                        <div
                          className={`h-2 w-full rounded-full overflow-hidden ${
                            isDark ? 'bg-slate-700' : 'bg-slate-200'
                          }`}
                        >
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${cat.barCls}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Ersetzungsstatistiken */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold">Ersetzungsstatistiken</h3>
                    <p className={`text-[11px] ${mutedCls}`}>
                      Kumulierte Auswertung aller lokalen Durchläufe in dieser Sitzung/Installation
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onResetStats}
                    disabled={stats.totalRuns === 0}
                    className={`h-8 px-2.5 inline-flex items-center gap-1 text-[11px] font-semibold border disabled:opacity-40 rounded-md transition-colors ${
                      isDark
                        ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                        : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Zurücksetzen</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Durchläufe</div>
                    <div className="mt-0.5 font-mono text-xl font-bold tabular-nums">
                      {stats.totalRuns}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Pseudonymisiert</div>
                    <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${isDark ? 'text-blue-400' : 'text-[#1D4ED8]'}`}>
                      {stats.totalPseudonymized}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Wiederhergestellt</div>
                    <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
                      {stats.totalRestored}
                    </div>
                  </div>
                  <div className={`border rounded-lg p-3 ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'}`}>
                    <div className={`text-[11px] ${mutedCls}`}>Auto-erkannt</div>
                    <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-amber-500">
                      {stats.totalAutoDetected}
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold">Ersetzungen nach Kategorie</div>
                  {CATEGORY_STATS_META.map((cat) => {
                    const count = stats.byCategory[cat.id];
                    const pct =
                      totalCategoryReplacements > 0
                        ? Math.round((count / totalCategoryReplacements) * 100)
                        : 0;
                    return (
                      <div key={cat.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span>{cat.label}</span>
                          <span className="font-mono text-xs tabular-nums">
                            {count} <span className={mutedCls}>({pct}%)</span>
                          </span>
                        </div>
                        <div
                          className={`h-2 w-full rounded-full overflow-hidden ${
                            isDark ? 'bg-slate-700' : 'bg-slate-200'
                          }`}
                        >
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${cat.barCls}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* DSGVO-Prüfbericht & Sitzungs-Protokoll (ohne Klartext) */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold inline-flex items-center gap-2">
                      <FileCheck2 className="w-4 h-4 text-[#1D4ED8]" />
                      <span>DSGVO-Prüfbericht &amp; Sitzungs-Protokoll</span>
                    </h3>
                    <p className={`text-[11px] mt-0.5 ${mutedCls}`}>
                      Dokumentiert alle Vorgänge strikt ohne Klartexte — ausschließlich Zeitstempel,
                      Zählwerte, Dateiformat und Pseudonym-IDs.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleDownloadAuditReport('txt')}
                      className="h-8 px-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md"
                    >
                      <Download className="w-3 h-3" />
                      <span>Prüfbericht (.txt)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadAuditReport('json')}
                      className={`h-8 px-2.5 inline-flex items-center gap-1 text-[11px] font-semibold border rounded-md transition-colors ${
                        isDark
                          ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                          : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <span>JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={onClearAuditEvents}
                      disabled={auditEvents.length === 0}
                      className={`h-8 px-2.5 inline-flex items-center gap-1 text-[11px] font-semibold border disabled:opacity-40 rounded-md transition-colors ${
                        isDark
                          ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                          : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Leeren</span>
                    </button>
                  </div>
                </div>

                {auditEvents.length === 0 ? (
                  <div
                    className={`px-4 py-4 text-xs border rounded-lg text-center ${
                      isDark
                        ? 'bg-slate-900/50 border-slate-700 text-slate-400'
                        : 'bg-white border-slate-200 text-slate-500'
                    }`}
                  >
                    Noch keine protokollierten Vorgänge.
                  </div>
                ) : (
                  <div className={`border rounded-lg overflow-hidden max-h-60 overflow-y-auto ${dividerCls}`}>
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr
                          className={`border-b ${dividerCls} font-semibold ${
                            isDark ? 'bg-slate-900/80 text-slate-400' : 'bg-white text-slate-500'
                          }`}
                        >
                          <th className="py-2 px-3">Zeit</th>
                          <th className="py-2 px-3">Vorgang</th>
                          <th className="py-2 px-3 text-right">Ersetzt</th>
                          <th className="py-2 px-3">Pseudonym-IDs</th>
                        </tr>
                      </thead>
                      <tbody className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                        {auditEvents.slice(0, 25).map((ev) => (
                          <tr
                            key={ev.id}
                            className={isDark ? 'bg-slate-900/40' : 'bg-white'}
                          >
                            <td className={`py-2 px-3 font-mono whitespace-nowrap ${mutedCls}`}>
                              {new Date(ev.timestamp).toLocaleTimeString('de-DE', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td className="py-2 px-3 font-medium">
                              <div>{getAuditEventLabel(ev.type)}</div>
                              {ev.note && (
                                <div className={`text-[10px] ${mutedCls}`}>{ev.note}</div>
                              )}
                            </td>
                            <td className="py-2 px-3 font-mono text-right tabular-nums">
                              {ev.replacementCount}
                            </td>
                            <td className={`py-2 px-3 font-mono truncate max-w-[180px] ${isDark ? 'text-blue-400' : 'text-[#1D4ED8]'}`}>
                              {ev.pseudonymIds.length > 0 ? ev.pseudonymIds.join(', ') : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>

        {/* Footer with Windows 7-11 Package Export */}
        <div
          className={`px-6 py-4 border-t ${dividerCls} flex flex-wrap items-center justify-between gap-3`}
        >
          <span className={`text-xs ${mutedCls}`}>
            Windows 7 SP1 (Python 3.8.10), Windows 10 &amp; 11 inkl. gehärtetem Browser-Plugin
          </span>
          <button
            type="button"
            onClick={onDownloadZip}
            disabled={isExporting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {isExporting
                ? 'Erstelle Paket...'
                : "Florian's Pseudonymisierer Win 7–11 (.zip)"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
