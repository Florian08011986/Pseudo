import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Download,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  DatabaseAction,
  DatabaseProfile,
  MappingCategory,
  MappingEntry,
  WindowsConfig,
} from '../types/anondesk';
import { decryptDatabasesBackup, encryptDatabasesBackup } from '../utils/cryptoBackup';
import {
  findDuplicateClusters,
  findStaleEntries,
  mergeDuplicateCluster,
  type DuplicateReason,
} from '../utils/dbMaintenance';
import {
  buildMappingWorkbookArray,
  parseBulkExcelRows,
  parseUploadedMappingFile,
} from '../utils/excelCodec';
import { getNextPseudonym } from '../utils/pseudonymizer';

interface DatabaseModalProps {
  action: DatabaseAction | null;
  isDark: boolean;
  isSensitiveBlocked: boolean;
  databases: DatabaseProfile[];
  activeDatabaseId: string;
  config: WindowsConfig;
  onClose: () => void;
  onChangeAction: (action: DatabaseAction) => void;
  onSelectDatabase: (id: string) => void;
  onCreateDatabase: (name: string) => void;
  onRenameDatabase: (id: string, name: string) => void;
  onDeleteDatabase: (id: string) => void;
  onUpdateMappings: (updated: MappingEntry[]) => void;
  onRestoreBackupDatabases: (restored: DatabaseProfile[]) => void;
  onMaintenanceLog?: (note: string, pseudonymIds?: string[]) => void;
}

const ACTION_TITLES: Record<DatabaseAction, { title: string; subtitle: string }> = {
  view: {
    title: 'Datenbank anzeigen',
    subtitle: 'Alle Einträge filtern, durchsuchen und Status direkt umschalten.',
  },
  add: {
    title: 'Eintrag hinzufügen',
    subtitle: 'Neuen Klartext mit automatischem oder eigenem Pseudonym in die Tabelle aufnehmen.',
  },
  edit: {
    title: 'Eintrag bearbeiten',
    subtitle: 'Klartext, Pseudonym, Kategorie oder Status bestehender Einträge anpassen.',
  },
  delete: {
    title: 'Eintrag löschen',
    subtitle: 'Einzelne oder mehrere Einträge gezielt aus der Datenbank entfernen.',
  },
  import: {
    title: 'Daten importieren',
    subtitle: 'Excel-Zeilen direkt einfügen oder .xlsx / .xls / .csv Dateien ohne Duplikate einlesen.',
  },
  export: {
    title: 'Daten exportieren',
    subtitle: 'Aktive Mapping-Datenbank als Excel-Vorlage (.xlsx) oder CSV-Datei speichern.',
  },
  manage: {
    title: 'Datenbanken verwalten',
    subtitle: 'Zwischen mehreren Datenbanken wechseln, neue anlegen oder umbenennen.',
  },
  maintain: {
    title: 'Wartung & Dubletten',
    subtitle: 'Ähnliche Namen zusammenführen und veraltete Einträge sicher bereinigen.',
  },
};

const DUPLICATE_REASON_LABEL: Record<DuplicateReason, string> = {
  exact_normalized: 'Duplikat',
  name_variant: 'Namensvariante',
  same_pseudonym: 'Gleiche ID',
  similar_spelling: 'Ähnliche Schreibweise',
};

const FILTER_TABS: { id: 'all' | MappingCategory; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'patient', label: 'Patienten (A/B)' },
  { id: 'date', label: 'Daten (E/F)' },
  { id: 'time', label: 'Uhrzeiten (I/J)' },
  { id: 'custom', label: 'Begriffe (M/N)' },
];

const CATEGORY_COLUMN_LABEL: Record<MappingCategory, string> = {
  patient: 'Patient · A/B',
  date: 'Datum · E/F',
  time: 'Uhrzeit · I/J',
  custom: 'Begriff · M/N',
};

export function DatabaseModal({
  action,
  isDark,
  isSensitiveBlocked,
  databases,
  activeDatabaseId,
  config,
  onClose,
  onChangeAction,
  onSelectDatabase,
  onCreateDatabase,
  onRenameDatabase,
  onDeleteDatabase,
  onUpdateMappings,
  onRestoreBackupDatabases,
  onMaintenanceLog,
}: DatabaseModalProps) {
  const [filter, setFilter] = useState<'all' | MappingCategory>('all');
  const [search, setSearch] = useState('');

  // Add state
  const [newCategory, setNewCategory] = useState<MappingCategory>('patient');
  const [newClearText, setNewClearText] = useState('');
  const [newPseudonym, setNewPseudonym] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<MappingCategory>('patient');
  const [editClearText, setEditClearText] = useState('');
  const [editPseudonym, setEditPseudonym] = useState('');
  const [editStatus, setEditStatus] = useState<'Aktiv' | 'Inaktiv'>('Aktiv');

  // Delete multi-select state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Bulk Excel rows paste state
  const [bulkText, setBulkText] = useState('');
  const [bulkDefaultCategory, setBulkDefaultCategory] = useState<MappingCategory>('patient');

  // Manage databases state
  const [newDbName, setNewDbName] = useState('');
  const [renameValue, setRenameValue] = useState('');

  // Encrypted backup state
  const [backupPassword, setBackupPassword] = useState('');
  const [restorePassword, setRestorePassword] = useState('');
  const [pendingBackupRaw, setPendingBackupRaw] = useState<{ name: string; raw: string } | null>(null);
  const [isCryptoBusy, setIsCryptoBusy] = useState(false);

  // Maintenance state (duplicates & stale cleanup)
  const [primaryChoices, setPrimaryChoices] = useState<Record<string, string>>({});
  const [staleDays, setStaleDays] = useState<number>(90);
  const [staleSelectedIds, setStaleSelectedIds] = useState<string[]>([]);
  const [confirmDeleteAllStale, setConfirmDeleteAllStale] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  const activeDb = databases.find((db) => db.id === activeDatabaseId) ?? databases[0];
  const mappings = activeDb.entries;

  const duplicateClusters = useMemo(() => findDuplicateClusters(mappings), [mappings]);
  const staleEntries = useMemo(() => findStaleEntries(mappings, staleDays), [mappings, staleDays]);

  const bulkPreview = useMemo(
    () =>
      bulkText.trim()
        ? parseBulkExcelRows(bulkText, bulkDefaultCategory, mappings)
        : { newEntries: [], duplicateCount: 0, skippedCount: 0 },
    [bulkText, bulkDefaultCategory, mappings]
  );

  useEffect(() => {
    setFeedback(null);
    setEditingId(null);
    setSelectedIds([]);
    setStaleSelectedIds([]);
    setConfirmDeleteAllStale(false);
    setBulkText('');
    setRenameValue(activeDb.name);
    setBackupPassword('');
    setRestorePassword('');
    setPendingBackupRaw(null);
  }, [action, activeDb.id, activeDb.name]);

  useEffect(() => {
    if (!action) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [action, onClose]);

  if (!action) return null;

  const filteredMappings = mappings.filter((entry) => {
    if (filter !== 'all' && entry.category !== filter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      entry.clearText.toLowerCase().includes(q) ||
      entry.pseudonym.toLowerCase().includes(q)
    );
  });

  const countByCat = (cat: MappingCategory) =>
    mappings.filter((m) => m.category === cat).length;

  const handleAddEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newClearText.trim();
    if (!clean) {
      setFeedback({
        kind: 'err',
        text: 'Bitte gib einen Klartext ein (z. B. „Schneider, Julia“ oder „Naumburg“).',
      });
      return;
    }
    if (mappings.some((m) => m.clearText.toLowerCase() === clean.toLowerCase())) {
      setFeedback({
        kind: 'err',
        text: 'Dieser Klartext ist bereits in der Datenbank vorhanden.',
      });
      return;
    }

    const pseudo = newPseudonym.trim() || getNextPseudonym(mappings, newCategory);
    const created: MappingEntry = {
      id: `man-${Date.now()}`,
      category: newCategory,
      clearText: clean,
      pseudonym: pseudo,
      status: 'Aktiv',
      source: 'manuell',
      createdAt: new Date().toISOString().slice(0, 10),
    };

    onUpdateMappings([...mappings, created]);
    setNewClearText('');
    setNewPseudonym('');
    setFeedback({
      kind: 'ok',
      text: `Eintrag „${clean}“ → ${pseudo} wurde gespeichert.`,
    });
  };

  const startEditing = (entry: MappingEntry) => {
    setEditingId(entry.id);
    setEditCategory(entry.category);
    setEditClearText(entry.clearText);
    setEditPseudonym(entry.pseudonym);
    setEditStatus(entry.status);
    setFeedback(null);
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    const cleanClear = editClearText.trim();
    const cleanPseudo = editPseudonym.trim();
    if (!cleanClear || !cleanPseudo) {
      setFeedback({ kind: 'err', text: 'Klartext und Pseudonym dürfen nicht leer sein.' });
      return;
    }
    const duplicate = mappings.some(
      (m) => m.id !== editingId && m.clearText.toLowerCase() === cleanClear.toLowerCase()
    );
    if (duplicate) {
      setFeedback({ kind: 'err', text: 'Ein anderer Eintrag nutzt diesen Klartext bereits.' });
      return;
    }

    onUpdateMappings(
      mappings.map((m) =>
        m.id === editingId
          ? {
              ...m,
              category: editCategory,
              clearText: cleanClear,
              pseudonym: cleanPseudo,
              status: editStatus,
            }
          : m
      )
    );
    setEditingId(null);
    setFeedback({
      kind: 'ok',
      text: `Änderungen für „${cleanClear}“ (${cleanPseudo}) gespeichert.`,
    });
  };

  const handleToggleStatus = (id: string) => {
    onUpdateMappings(
      mappings.map((m) =>
        m.id === id ? { ...m, status: m.status === 'Aktiv' ? 'Inaktiv' : 'Aktiv' } : m
      )
    );
  };

  const handleDeleteSingle = (entry: MappingEntry) => {
    onUpdateMappings(mappings.filter((m) => m.id !== entry.id));
    setSelectedIds((prev) => prev.filter((id) => id !== entry.id));
    setFeedback({ kind: 'ok', text: `Eintrag „${entry.clearText}“ wurde gelöscht.` });
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0) return;
    const count = selectedIds.length;
    onUpdateMappings(mappings.filter((m) => !selectedIds.includes(m.id)));
    setSelectedIds([]);
    setFeedback({
      kind: 'ok',
      text: `${count} ${count === 1 ? 'Eintrag' : 'Einträge'} gelöscht.`,
    });
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExportExcel = () => {
    const fileName = activeDb.name.endsWith('.xlsx') ? activeDb.name : `${activeDb.name}.xlsx`;
    const bytes = buildMappingWorkbookArray(mappings, { ...config, excelFileName: fileName });
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setFeedback({ kind: 'ok', text: `${fileName} wurde heruntergeladen.` });
  };

  const handleExportCsv = () => {
    const baseName = activeDb.name.replace(/\.xlsx$/i, '');
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const lines = [
      'Kategorie;Klartext;Pseudonym;Status',
      ...mappings.map((m) =>
        [m.category, m.clearText, m.pseudonym, m.status].map(escapeCsv).join(';')
      ),
    ];
    // UTF-8 BOM for clean German umlaut handling in Windows 7/10/11 Excel
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setFeedback({ kind: 'ok', text: `${baseName}.csv wurde heruntergeladen.` });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      const { entries, sheetUsed } = parseUploadedMappingFile(buffer, config);
      if (entries.length === 0) {
        setFeedback({
          kind: 'err',
          text: `Keine Mapping-Zeilen in „${file.name}“ gefunden (Blatt: ${sheetUsed}).`,
        });
        return;
      }
      const merged = [...mappings];
      let addedCount = 0;
      for (const item of entries) {
        if (!merged.some((m) => m.clearText === item.clearText && m.category === item.category)) {
          merged.push(item);
          addedCount++;
        }
      }
      onUpdateMappings(merged);
      setFeedback({
        kind: 'ok',
        text: `${addedCount} neue Einträge aus „${file.name}“ (Blatt „${sheetUsed}“) importiert.`,
      });
    } catch {
      setFeedback({
        kind: 'err',
        text: 'Datei konnte nicht gelesen werden. Bitte eine gültige .xlsx-, .xls- oder .csv-Datei wählen.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateDbSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newDbName.trim();
    if (!trimmed) {
      setFeedback({ kind: 'err', text: 'Bitte einen Namen für die neue Datenbank eingeben.' });
      return;
    }
    onCreateDatabase(trimmed);
    setNewDbName('');
    setFeedback({ kind: 'ok', text: `Neue Datenbank „${trimmed}“ angelegt.` });
  };

  const handleRenameDbSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setFeedback({ kind: 'err', text: 'Name darf nicht leer sein.' });
      return;
    }
    onRenameDatabase(activeDb.id, trimmed);
    setFeedback({ kind: 'ok', text: `Datenbank umbenannt in „${trimmed}“.` });
  };

  const handleBulkImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkText.trim()) {
      setFeedback({
        kind: 'err',
        text: 'Bitte füge mindestens eine kopierte Excel-Zeile in das Textfeld ein.',
      });
      return;
    }
    if (bulkPreview.newEntries.length === 0) {
      setFeedback({
        kind: 'err',
        text:
          bulkPreview.duplicateCount > 0
            ? `Alle ${bulkPreview.duplicateCount} erkannten Zeilen sind bereits in der Datenbank vorhanden.`
            : 'Es wurden keine gültigen Zeilen zum Importieren erkannt.',
      });
      return;
    }
    onUpdateMappings([...mappings, ...bulkPreview.newEntries]);
    const added = bulkPreview.newEntries.length;
    const dupes = bulkPreview.duplicateCount;
    setBulkText('');
    setFeedback({
      kind: 'ok',
      text:
        dupes > 0
          ? `${added} Excel-Zeilen direkt in „${activeDb.name}“ importiert (${dupes} Duplikate übersprungen).`
          : `${added} Excel-Zeilen direkt in „${activeDb.name}“ importiert.`,
    });
  };

  const handleExportEncryptedBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupPassword.length < 6) {
      setFeedback({ kind: 'err', text: 'Bitte gib ein Passwort mit mindestens 6 Zeichen ein.' });
      return;
    }
    setIsCryptoBusy(true);
    try {
      const payload = await encryptDatabasesBackup(databases, backupPassword);
      const stamp = new Date().toISOString().slice(0, 10);
      const fileName = `Florians_Pseudonymisierer_Backup_${stamp}.fpb`;
      const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setBackupPassword('');
      setFeedback({
        kind: 'ok',
        text: `Verschlüsseltes Backup „${fileName}“ (${databases.length} Datenbanken) erstellt.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Verschlüsselung fehlgeschlagen.',
      });
    } finally {
      setIsCryptoBusy(false);
    }
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      setPendingBackupRaw({ name: file.name, raw });
      setFeedback({
        kind: 'ok',
        text: `Backup-Datei „${file.name}“ gewählt. Bitte Passwort eingeben.`,
      });
    } catch {
      setFeedback({ kind: 'err', text: 'Backup-Datei konnte nicht gelesen werden.' });
    } finally {
      if (backupFileInputRef.current) backupFileInputRef.current.value = '';
    }
  };

  const handleRestoreEncryptedBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingBackupRaw) {
      setFeedback({ kind: 'err', text: 'Bitte zuerst eine .fpb oder .anondesk Backup-Datei wählen.' });
      return;
    }
    if (!restorePassword) {
      setFeedback({ kind: 'err', text: 'Bitte das Backup-Passwort eingeben.' });
      return;
    }
    setIsCryptoBusy(true);
    try {
      const restored = await decryptDatabasesBackup(pendingBackupRaw.raw, restorePassword);
      onRestoreBackupDatabases(restored);
      setPendingBackupRaw(null);
      setRestorePassword('');
      setFeedback({
        kind: 'ok',
        text: `${restored.length} Datenbank(en) aus dem verschlüsselten Backup wiederhergestellt.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Entschlüsselung fehlgeschlagen.',
      });
    } finally {
      setIsCryptoBusy(false);
    }
  };

  const autoPreviewPseudo = getNextPseudonym(mappings, newCategory);
  const meta = ACTION_TITLES[action];

  const surfaceCls = isDark
    ? 'bg-slate-900 text-slate-100 border-slate-700'
    : 'bg-white text-slate-900 border-slate-200';
  const subCardCls = isDark
    ? 'bg-slate-800/70 border-slate-700'
    : 'bg-slate-50/70 border-slate-200';
  const inputCls = isDark
    ? 'bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-400 focus:border-blue-500'
    : 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8]';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-500';
  const dividerCls = isDark ? 'border-slate-800' : 'border-slate-200';

  const modalSizeCls = isSensitiveBlocked
    ? 'max-w-md'
    : action === 'view' || action === 'edit' || action === 'delete' || action === 'maintain'
    ? 'max-w-4xl'
    : action === 'import'
    ? 'max-w-2xl'
    : 'max-w-xl';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="db-modal-title"
    >
      <div
        className={`w-full ${modalSizeCls} max-h-[90vh] flex flex-col border rounded-2xl shadow-2xl overflow-hidden ${surfaceCls}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`px-6 py-4 border-b ${dividerCls} flex items-center justify-between gap-4`}>
          <div className="min-w-0">
            <h2 id="db-modal-title" className="font-display text-lg font-bold tracking-tight">
              {meta.title}
            </h2>
            <p className={`text-xs mt-0.5 ${mutedCls}`}>
              {activeDb.name} · {mappings.length} Einträge
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fenster schließen"
            className={`p-2 rounded-lg transition-colors shrink-0 ${
              isDark
                ? 'text-slate-400 hover:text-white hover:bg-slate-800'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {isSensitiveBlocked ? (
            <div className={`p-5 border rounded-xl space-y-2.5 ${subCardCls}`}>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
                <span>Datenbankzugriff in sensibler Umgebung gesperrt</span>
              </div>
              <p className={`text-xs leading-relaxed ${mutedCls}`}>
                Die Sperre für sensible Browser-Umgebungen ist aktiv. Einträge können hier nicht
                eingesehen, exportiert oder bearbeitet werden. Du kannst diese Schutzsperre unter
                „Weitere Einstellungen → Datenschutz“ bei Bedarf wieder aufheben.
              </p>
            </div>
          ) : (
            <>
          {feedback && (
            <div
              role="status"
              className={`px-4 py-3 text-xs font-medium border rounded-lg ${
                feedback.kind === 'err'
                  ? isDark
                    ? 'bg-red-950/50 border-red-800 text-red-300'
                    : 'bg-red-50 border-red-200 text-red-700'
                  : isDark
                  ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* 1. DATENBANK ANZEIGEN */}
          {action === 'view' && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className={`border rounded-xl p-3 ${subCardCls}`}>
                  <div className={`text-xs ${mutedCls}`}>Patienten (A/B)</div>
                  <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                    {countByCat('patient')}
                  </div>
                </div>
                <div className={`border rounded-xl p-3 ${subCardCls}`}>
                  <div className={`text-xs ${mutedCls}`}>Daten (E/F)</div>
                  <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                    {countByCat('date')}
                  </div>
                </div>
                <div className={`border rounded-xl p-3 ${subCardCls}`}>
                  <div className={`text-xs ${mutedCls}`}>Uhrzeiten (I/J)</div>
                  <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                    {countByCat('time')}
                  </div>
                </div>
                <div className={`border rounded-xl p-3 ${subCardCls}`}>
                  <div className={`text-xs ${mutedCls}`}>Begriffe (M/N)</div>
                  <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                    {countByCat('custom')}
                  </div>
                </div>
              </div>

              <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div className={`p-3 border-b ${dividerCls} flex flex-col lg:flex-row lg:items-center justify-between gap-3`}>
                  <div
                    className={`flex flex-wrap items-center gap-1 p-1 rounded-lg ${
                      isDark ? 'bg-slate-800' : 'bg-slate-100'
                    }`}
                  >
                    {FILTER_TABS.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setFilter(tab.id)}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          filter === tab.id
                            ? isDark
                              ? 'bg-slate-700 text-white'
                              : 'bg-white text-slate-900 shadow-xs'
                            : isDark
                            ? 'text-slate-400 hover:text-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full lg:w-60">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Suchen..."
                      className={`w-full h-9 pl-9 pr-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                    />
                  </div>
                </div>

                {filteredMappings.length === 0 ? (
                  <div className="p-10 text-center text-sm">
                    Keine passenden Einträge gefunden.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr
                          className={`border-b ${dividerCls} text-xs font-semibold ${
                            isDark ? 'bg-slate-800/60 text-slate-400' : 'bg-slate-50/80 text-slate-500'
                          }`}
                        >
                          <th className="py-2.5 px-4">Klartext</th>
                          <th className="py-2.5 px-4">Pseudonym</th>
                          <th className="py-2.5 px-4">Kategorie</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Aktionen</th>
                        </tr>
                      </thead>
                      <tbody className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                        {filteredMappings.map((entry) => (
                          <tr
                            key={entry.id}
                            className={isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50/70'}
                          >
                            <td className="py-2.5 px-4 font-medium">{entry.clearText}</td>
                            <td
                              className={`py-2.5 px-4 font-mono text-xs font-medium ${
                                isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                              }`}
                            >
                              {entry.pseudonym}
                            </td>
                            <td className={`py-2.5 px-4 text-xs ${mutedCls}`}>
                              {CATEGORY_COLUMN_LABEL[entry.category]}
                            </td>
                            <td className="py-2.5 px-4">
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(entry.id)}
                                className={`text-xs font-medium hover:underline ${
                                  entry.status === 'Aktiv'
                                    ? isDark
                                      ? 'text-emerald-400'
                                      : 'text-emerald-700'
                                    : 'text-slate-400'
                                }`}
                              >
                                {entry.status}
                              </button>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => {
                                  onChangeAction('edit');
                                  setTimeout(() => startEditing(entry), 0);
                                }}
                                aria-label={`Eintrag '${entry.clearText}' bearbeiten`}
                                className="p-1.5 text-slate-400 hover:text-[#1D4ED8] rounded-md transition-colors"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSingle(entry)}
                                aria-label={`Eintrag '${entry.clearText}' löschen`}
                                className="p-1.5 text-slate-400 hover:text-red-500 rounded-md transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* 2. EINTRAG HINZUFÜGEN */}
          {action === 'add' && (
            <form onSubmit={handleAddEntry} noValidate className="space-y-4">
              <p className={`text-xs ${mutedCls}`}>{meta.subtitle}</p>

              <div className="space-y-3.5">
                <div>
                  <label htmlFor="add-cat" className={`block text-xs font-medium mb-1.5 ${mutedCls}`}>
                    Kategorie (Excel-Spalte)
                  </label>
                  <select
                    id="add-cat"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as MappingCategory)}
                    className={`w-full h-10 px-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                  >
                    <option value="patient">Patient (Spalte A/B)</option>
                    <option value="date">Datum (Spalte E/F)</option>
                    <option value="time">Uhrzeit (Spalte I/J)</option>
                    <option value="custom">Eigener Begriff (Spalte M/N)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="add-clear" className={`block text-xs font-medium mb-1.5 ${mutedCls}`}>
                    Klartext (Original)
                  </label>
                  <input
                    id="add-clear"
                    type="text"
                    value={newClearText}
                    onChange={(e) => setNewClearText(e.target.value)}
                    placeholder={
                      newCategory === 'patient'
                        ? 'z. B. Schneider, Julia'
                        : newCategory === 'date'
                        ? 'z. B. 18.11.2026'
                        : newCategory === 'time'
                        ? 'z. B. 14:30'
                        : 'z. B. Klinik Naumburg'
                    }
                    className={`w-full h-10 px-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="add-pseudo" className={`text-xs font-medium ${mutedCls}`}>
                      Pseudonym (optional)
                    </label>
                    <span className={`text-xs ${mutedCls}`}>
                      Automatisch: <span className="font-mono font-semibold">{autoPreviewPseudo}</span>
                    </span>
                  </div>
                  <input
                    id="add-pseudo"
                    type="text"
                    value={newPseudonym}
                    onChange={(e) => setNewPseudonym(e.target.value)}
                    placeholder={autoPreviewPseudo}
                    className={`w-full h-10 px-3 font-mono text-sm border rounded-lg focus:outline-none ${inputCls}`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>In Datenbank speichern</span>
                </button>
              </div>
            </form>
          )}

          {/* 3. EINTRAG BEARBEITEN */}
          {action === 'edit' && (
            <div className="space-y-4">
              {editingId ? (
                <form
                  onSubmit={handleSaveEdit}
                  className={`p-5 border rounded-xl space-y-4 ${subCardCls}`}
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold">Eintrag bearbeiten</h3>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className={`text-xs hover:underline ${mutedCls}`}
                    >
                      Abbrechen
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="edit-clear" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Klartext
                      </label>
                      <input
                        id="edit-clear"
                        type="text"
                        value={editClearText}
                        onChange={(e) => setEditClearText(e.target.value)}
                        className={`w-full h-10 px-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-pseudo" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Pseudonym
                      </label>
                      <input
                        id="edit-pseudo"
                        type="text"
                        value={editPseudonym}
                        onChange={(e) => setEditPseudonym(e.target.value)}
                        className={`w-full h-10 px-3 font-mono text-sm border rounded-lg focus:outline-none ${inputCls}`}
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-cat" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Kategorie
                      </label>
                      <select
                        id="edit-cat"
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as MappingCategory)}
                        className={`w-full h-10 px-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                      >
                        <option value="patient">Patient (Spalte A/B)</option>
                        <option value="date">Datum (Spalte E/F)</option>
                        <option value="time">Uhrzeit (Spalte I/J)</option>
                        <option value="custom">Eigener Begriff (Spalte M/N)</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="edit-status" className={`block text-xs font-medium mb-1 ${mutedCls}`}>
                        Status
                      </label>
                      <select
                        id="edit-status"
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as 'Aktiv' | 'Inaktiv')}
                        className={`w-full h-10 px-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                      >
                        <option value="Aktiv">Aktiv</option>
                        <option value="Inaktiv">Inaktiv</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                    >
                      <Check className="w-4 h-4" />
                      <span>Änderungen speichern</span>
                    </button>
                  </div>
                </form>
              ) : (
                <p className={`text-xs ${mutedCls}`}>
                  Wähle unten den Eintrag aus, den du bearbeiten möchtest.
                </p>
              )}

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Eintrag zum Bearbeiten suchen..."
                  className={`w-full h-9 pl-9 pr-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                />
              </div>

              <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                  {filteredMappings.length === 0 ? (
                    <div className="p-8 text-center text-sm">Keine Einträge vorhanden.</div>
                  ) : (
                    filteredMappings.map((entry) => (
                      <div
                        key={entry.id}
                        className={`px-4 py-3 flex items-center justify-between gap-4 ${
                          editingId === entry.id
                            ? isDark
                              ? 'bg-slate-800/80'
                              : 'bg-blue-50/70'
                            : isDark
                            ? 'hover:bg-slate-800/50'
                            : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{entry.clearText}</div>
                          <div className={`text-xs flex items-center gap-2 mt-0.5 ${mutedCls}`}>
                            <span className={`font-mono ${isDark ? 'text-blue-400' : 'text-[#1D4ED8]'}`}>
                              {entry.pseudonym}
                            </span>
                            <span>·</span>
                            <span>{CATEGORY_COLUMN_LABEL[entry.category]}</span>
                            <span>·</span>
                            <span>{entry.status}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => startEditing(entry)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Bearbeiten</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 4. EINTRAG LÖSCHEN */}
          {action === 'delete' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Einträge zum Löschen filtern..."
                    className={`w-full h-9 pl-9 pr-3 text-sm border rounded-lg focus:outline-none ${inputCls}`}
                  />
                </div>

                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Ausgewählte löschen ({selectedIds.length})</span>
                  </button>
                )}
              </div>

              <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                  {filteredMappings.length === 0 ? (
                    <div className="p-8 text-center text-sm">Keine Einträge zum Löschen gefunden.</div>
                  ) : (
                    filteredMappings.map((entry) => {
                      const checked = selectedIds.includes(entry.id);
                      return (
                        <div
                          key={entry.id}
                          className={`px-4 py-3 flex items-center justify-between gap-4 ${
                            isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <label className="flex items-center gap-3 min-w-0 cursor-pointer flex-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelectId(entry.id)}
                              className="w-4 h-4 rounded border-slate-400 text-red-600 focus:ring-red-600 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-medium truncate">{entry.clearText}</div>
                              <div className={`text-xs flex items-center gap-2 mt-0.5 ${mutedCls}`}>
                                <span className={`font-mono ${isDark ? 'text-blue-400' : 'text-[#1D4ED8]'}`}>
                                  {entry.pseudonym}
                                </span>
                                <span>·</span>
                                <span>{CATEGORY_COLUMN_LABEL[entry.category]}</span>
                              </div>
                            </div>
                          </label>

                          <button
                            type="button"
                            onClick={() => handleDeleteSingle(entry)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border rounded-lg shrink-0 transition-colors ${
                              isDark
                                ? 'border-red-800 bg-red-950/40 text-red-300 hover:bg-red-900/50'
                                : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Löschen</span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 5. DATEN IMPORTIEREN */}
          {action === 'import' && (
            <div className="space-y-5">
              {/* Excel-Zeilen direkt per Copy & Paste importieren */}
              <form
                onSubmit={handleBulkImportSubmit}
                className={`p-4 border rounded-xl space-y-3 ${subCardCls}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <ClipboardPaste className="w-4 h-4 text-[#1D4ED8]" />
                    <span>Excel-Zeilen direkt einfügen (Bulk-Import)</span>
                  </div>
                  <select
                    aria-label="Standard-Kategorie für Bulk-Import"
                    value={bulkDefaultCategory}
                    onChange={(e) => setBulkDefaultCategory(e.target.value as MappingCategory)}
                    className={`h-8 px-2.5 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  >
                    <option value="patient">Standard: Patient (A/B)</option>
                    <option value="date">Standard: Datum (E/F)</option>
                    <option value="time">Standard: Uhrzeit (I/J)</option>
                    <option value="custom">Standard: Begriff (M/N)</option>
                  </select>
                </div>

                <p className={`text-xs leading-relaxed ${mutedCls}`}>
                  Markiere Zeilen in Microsoft Excel (Strg+C) und füge sie hier ein (Strg+V).
                  Spalten: <span className="font-mono">Klartext [Tab] Pseudonym [Tab] Kategorie</span> — fehlende
                  Pseudonyme werden automatisch vergeben.
                </p>

                <textarea
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  rows={5}
                  placeholder={
                    'Schneider, Julia\t[PATIENT_05]\tPatient\nKlinik Naumburg\t[ORT_02]\tBegriff\n19.11.2026'
                  }
                  className={`w-full p-3 font-mono text-xs border rounded-lg resize-y leading-relaxed focus:outline-none ${inputCls}`}
                />

                {bulkText.trim() && (
                  <div className="space-y-2">
                    <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] ${mutedCls}`}>
                      <span>
                        Erkannt:{' '}
                        <strong className={isDark ? 'text-emerald-400' : 'text-emerald-700'}>
                          {bulkPreview.newEntries.length} neu
                        </strong>
                        {bulkPreview.duplicateCount > 0 && (
                          <> · {bulkPreview.duplicateCount} Duplikate übersprungen</>
                        )}
                        {bulkPreview.skippedCount > 0 && (
                          <> · {bulkPreview.skippedCount} Kopf-/Leerzeilen ignoriert</>
                        )}
                      </span>
                    </div>

                    {bulkPreview.newEntries.length > 0 && (
                      <div className={`border rounded-lg overflow-hidden ${dividerCls}`}>
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr
                              className={`border-b ${dividerCls} text-[11px] font-semibold ${
                                isDark ? 'bg-slate-900/70 text-slate-400' : 'bg-white text-slate-500'
                              }`}
                            >
                              <th className="py-1.5 px-2.5">Klartext</th>
                              <th className="py-1.5 px-2.5">Pseudonym</th>
                              <th className="py-1.5 px-2.5">Kategorie</th>
                            </tr>
                          </thead>
                          <tbody className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                            {bulkPreview.newEntries.slice(0, 8).map((row) => (
                              <tr key={row.id}>
                                <td className="py-1.5 px-2.5 font-medium truncate max-w-[180px]">
                                  {row.clearText}
                                </td>
                                <td
                                  className={`py-1.5 px-2.5 font-mono ${
                                    isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                                  }`}
                                >
                                  {row.pseudonym}
                                </td>
                                <td className={`py-1.5 px-2.5 ${mutedCls}`}>
                                  {CATEGORY_COLUMN_LABEL[row.category]}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {bulkPreview.newEntries.length > 8 && (
                          <div className={`px-2.5 py-1.5 text-[11px] border-t ${dividerCls} ${mutedCls}`}>
                            … und {bulkPreview.newEntries.length - 8} weitere Zeilen
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={bulkPreview.newEntries.length === 0}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>
                      {bulkPreview.newEntries.length > 0
                        ? `${bulkPreview.newEntries.length} Excel-Zeilen direkt importieren`
                        : 'Excel-Zeilen importieren'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Excel / CSV Datei importieren */}
              <div className="space-y-3">
                <p className={`text-xs leading-relaxed ${mutedCls}`}>
                  Oder importiere eine komplette Excel- oder CSV-Mapping-Datei in{' '}
                  <span className="font-mono font-semibold">{activeDb.name}</span>. Vorhandene Einträge
                  bleiben erhalten; nur neue Einträge werden ergänzt.
                </p>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileUpload}
                  className="hidden"
                />

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={`w-full py-6 px-6 border-2 border-dashed rounded-xl flex flex-col items-center justify-center gap-2 transition-colors ${
                    isDark
                      ? 'border-slate-700 hover:border-blue-500 bg-slate-800/40'
                      : 'border-slate-300 hover:border-[#1D4ED8] bg-slate-50/70'
                  }`}
                >
                  <Upload className="w-5 h-5 text-[#1D4ED8]" />
                  <span className="text-sm font-semibold">Excel- oder CSV-Datei auswählen</span>
                  <span className={`text-xs ${mutedCls}`}>
                    Unterstützt .xlsx, .xls, .csv (Blatt „{config.sheetName}“, ab Zeile {config.startRow})
                  </span>
                </button>
              </div>

              {/* Verschlüsseltes Backup wiederherstellen */}
              <form
                onSubmit={handleRestoreEncryptedBackup}
                className={`p-4 border rounded-xl space-y-3 ${subCardCls}`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <KeyRound className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Verschlüsseltes Backup wiederherstellen (.fpb / .anondesk)</span>
                </div>
                <p className={`text-xs ${mutedCls}`}>
                  Stellt alle gesicherten Datenbanken aus einer AES-256-verschlüsselten Backup-Datei wieder her.
                </p>

                <input
                  ref={backupFileInputRef}
                  type="file"
                  accept=".fpb,.anondesk,.json"
                  onChange={handleSelectBackupFile}
                  className="hidden"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => backupFileInputRef.current?.click()}
                    className={`h-9 px-3 text-xs font-medium border rounded-lg transition-colors ${
                      isDark
                        ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200'
                        : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    {pendingBackupRaw ? pendingBackupRaw.name : 'Backup-Datei wählen...'}
                  </button>
                  <input
                    type="password"
                    value={restorePassword}
                    onChange={(e) => setRestorePassword(e.target.value)}
                    placeholder="Backup-Passwort"
                    className={`flex-1 min-w-[160px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    disabled={isCryptoBusy || !pendingBackupRaw}
                    className="h-9 px-3.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    {isCryptoBusy ? 'Entschlüsselt...' : 'Wiederherstellen'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 6. DATEN EXPORTIEREN */}
          {action === 'export' && (
            <div className="space-y-4">
              <p className={`text-xs leading-relaxed ${mutedCls}`}>
                Exportiere <span className="font-mono font-semibold">{activeDb.name}</span> ({mappings.length}{' '}
                Einträge) lokal auf deinen Computer.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className={`p-4 border rounded-xl text-left space-y-1.5 transition-colors ${subCardCls} hover:border-[#1D4ED8]`}
                >
                  <div className="inline-flex items-center gap-2 text-sm font-semibold">
                    <FileSpreadsheet className="w-4 h-4 text-[#1D4ED8]" />
                    <span>Excel (.xlsx)</span>
                  </div>
                  <p className={`text-xs ${mutedCls}`}>
                    Exaktes Spalten-Layout (A/B, E/F, I/J, M/N) ab Zeile {config.startRow} — direkt für das
                    Windows-Programm nutzbar.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  className={`p-4 border rounded-xl text-left space-y-1.5 transition-colors ${subCardCls} hover:border-[#1D4ED8]`}
                >
                  <div className="inline-flex items-center gap-2 text-sm font-semibold">
                    <FileText className="w-4 h-4 text-[#1D4ED8]" />
                    <span>CSV-Tabelle (.csv)</span>
                  </div>
                  <p className={`text-xs ${mutedCls}`}>
                    Semikolon-getrennt mit UTF-8-BOM für saubere Umlaute in Excel (Win 7–11) und
                    Texteditoren.
                  </p>
                </button>
              </div>

              {/* Verschlüsseltes Backup (.fpb) */}
              <form
                onSubmit={handleExportEncryptedBackup}
                className={`p-4 border rounded-xl space-y-3 ${subCardCls}`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Lock className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Verschlüsseltes Backup (.fpb)</span>
                </div>
                <p className={`text-xs ${mutedCls}`}>
                  Sichert alle {databases.length} Datenbank(en) lokal mit Passwort (AES-256-GCM &amp; PBKDF2-SHA256)
                  — ideal für USB-Sticks oder Gerätewechsel.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={backupPassword}
                    onChange={(e) => setBackupPassword(e.target.value)}
                    placeholder="Passwort festlegen (mind. 6 Zeichen)"
                    className={`flex-1 min-w-[200px] h-9 px-3 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    disabled={isCryptoBusy || backupPassword.length < 6}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isCryptoBusy ? 'Verschlüsselt...' : 'Backup speichern'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 7. DATENBANKEN VERWALTEN */}
          {action === 'manage' && (
            <div className="space-y-5">
              {/* Sicherheitshinweis: DB-Zugriff über Browser-Plugin gesperrt & Excel-Lock-Schutz */}
              <div className={`p-4 border rounded-xl space-y-1.5 ${subCardCls}`}>
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <h3 className="font-display text-xs font-semibold uppercase tracking-wider">
                    Datenbank- &amp; Excel-Schutz aktiv
                  </h3>
                </div>
                <p className={`text-xs leading-relaxed ${mutedCls}`}>
                  Der Zugriff auf die Mapping-Datenbank aus Browser-Plugins ist im Windows-Programm
                  (<span className="font-mono">Florians_Pseudonymisierer.exe</span>) hartcodiert gesperrt (HTTP 403).
                  Gleichzeitig darf <span className="font-mono">{config.excelFileName}</span> in Excel geöffnet
                  bleiben — neue Einträge werden sicher über ein lokales Journal nachgetragen.
                </p>
              </div>

              {/* Aktive Datenbank umbenennen */}
              <form onSubmit={handleRenameDbSubmit} className={`p-4 border rounded-xl space-y-3 ${subCardCls}`}>
                <h3 className="font-display text-xs font-semibold uppercase tracking-wider">
                  Aktive Datenbank umbenennen
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    className={`flex-1 min-w-[200px] h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    className="h-9 px-3.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    Speichern
                  </button>
                </div>
              </form>

              {/* Neue Datenbank anlegen */}
              <form onSubmit={handleCreateDbSubmit} className={`p-4 border rounded-xl space-y-3 ${subCardCls}`}>
                <h3 className="font-display text-xs font-semibold uppercase tracking-wider">
                  Neue Datenbank anlegen
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={newDbName}
                    onChange={(e) => setNewDbName(e.target.value)}
                    placeholder="z. B. Praxis_2026.xlsx"
                    className={`flex-1 min-w-[200px] h-9 px-3 font-mono text-xs border rounded-lg focus:outline-none ${inputCls}`}
                  />
                  <button
                    type="submit"
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>Anlegen</span>
                  </button>
                </div>
              </form>

              {/* Alle Datenbanken */}
              <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                  {databases.map((db) => {
                    const isCurrent = db.id === activeDb.id;
                    return (
                      <div
                        key={db.id}
                        className="px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold truncate">{db.name}</div>
                          <div className={`text-[11px] mt-0.5 ${mutedCls}`}>
                            {db.entries.length} Einträge {isCurrent ? '· Aktiv' : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {!isCurrent && (
                            <button
                              type="button"
                              onClick={() => onSelectDatabase(db.id)}
                              className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md"
                            >
                              Auswählen
                            </button>
                          )}
                          {databases.length > 1 && (
                            <button
                              type="button"
                              onClick={() => onDeleteDatabase(db.id)}
                              aria-label={`Datenbank '${db.name}' entfernen`}
                              className="p-1.5 text-slate-400 hover:text-red-500 rounded-md"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 8. WARTUNG & DUBLETTEN */}
          {action === 'maintain' && (
            <div className="space-y-6">
              {/* Dubletten-Finder & Alias-Zusammenführung */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold inline-flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-[#1D4ED8]" />
                      <span>Dubletten-Finder &amp; Alias-Zusammenführung</span>
                    </h3>
                    <p className={`text-xs mt-0.5 ${mutedCls}`}>
                      Erkennt vertauschte Namen (z. B. „Mustermann, Max“ ↔ „Max Mustermann“),
                      Initialen, Tippfehler-Varianten und doppelt vergebene Pseudonym-IDs.
                    </p>
                  </div>

                  {duplicateClusters.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        let next = [...mappings];
                        const ids: string[] = [];
                        for (const cluster of duplicateClusters) {
                          const primaryId =
                            primaryChoices[cluster.id] &&
                            cluster.entries.some((e) => e.id === primaryChoices[cluster.id])
                              ? primaryChoices[cluster.id]
                              : cluster.suggestedPrimaryId;
                          const primary = next.find((e) => e.id === primaryId);
                          if (primary) ids.push(primary.pseudonym);
                          next = mergeDuplicateCluster(
                            next,
                            cluster.entries.map((e) => e.id),
                            primaryId,
                            'unify_pseudonym'
                          );
                        }
                        onUpdateMappings(next);
                        onMaintenanceLog?.(
                          `${duplicateClusters.length} Dubletten-Gruppen automatisch unter einheitlichen IDs vereint.`,
                          ids
                        );
                        setFeedback({
                          kind: 'ok',
                          text: `${duplicateClusters.length} Gruppen wurden unter einheitlichen Pseudonym-IDs vereint.`,
                        });
                      }}
                      className="h-8 px-3 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg shrink-0"
                    >
                      Alle vereinen ({duplicateClusters.length})
                    </button>
                  )}
                </div>

                {duplicateClusters.length === 0 ? (
                  <div
                    className={`px-4 py-5 text-xs border rounded-lg text-center ${
                      isDark
                        ? 'bg-slate-900/50 border-slate-700 text-slate-300'
                        : 'bg-white border-slate-200 text-slate-600'
                    }`}
                  >
                    Keine ähnlichen Namen oder Dubletten in „{activeDb.name}“ gefunden.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {duplicateClusters.map((cluster) => {
                      const selectedPrimaryId =
                        primaryChoices[cluster.id] &&
                        cluster.entries.some((e) => e.id === primaryChoices[cluster.id])
                          ? primaryChoices[cluster.id]
                          : cluster.suggestedPrimaryId;
                      const primaryEntry =
                        cluster.entries.find((e) => e.id === selectedPrimaryId) ??
                        cluster.entries[0];
                      const allSameId = cluster.entries.every(
                        (e) => e.pseudonym.toLowerCase() === primaryEntry.pseudonym.toLowerCase()
                      );

                      return (
                        <div
                          key={cluster.id}
                          className={`border rounded-xl p-3.5 space-y-2.5 ${
                            isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-white border-slate-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs">
                              <span
                                className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide rounded ${
                                  isDark
                                    ? 'bg-amber-950/60 text-amber-300'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {DUPLICATE_REASON_LABEL[cluster.reason]}
                              </span>
                              <span className={mutedCls}>
                                {cluster.entries.length} Einträge · Ziel-ID:{' '}
                                <span
                                  className={`font-mono font-semibold ${
                                    isDark ? 'text-blue-400' : 'text-[#1D4ED8]'
                                  }`}
                                >
                                  {primaryEntry.pseudonym}
                                </span>
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {!allSameId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = mergeDuplicateCluster(
                                      mappings,
                                      cluster.entries.map((e) => e.id),
                                      selectedPrimaryId,
                                      'unify_pseudonym'
                                    );
                                    onUpdateMappings(updated);
                                    onMaintenanceLog?.(
                                      `${cluster.entries.length} Einträge unter einer Pseudonym-ID vereint.`,
                                      [primaryEntry.pseudonym]
                                    );
                                    setFeedback({
                                      kind: 'ok',
                                      text: `${cluster.entries.length} Einträge wurden unter ${primaryEntry.pseudonym} vereint.`,
                                    });
                                  }}
                                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md"
                                >
                                  Unter einer ID vereinen
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const removedCount = cluster.entries.length - 1;
                                  const updated = mergeDuplicateCluster(
                                    mappings,
                                    cluster.entries.map((e) => e.id),
                                    selectedPrimaryId,
                                    'delete_duplicates'
                                  );
                                  onUpdateMappings(updated);
                                  onMaintenanceLog?.(
                                    `${removedCount} doppelte Datenbank-Einträge bereinigt.`,
                                    [primaryEntry.pseudonym]
                                  );
                                  setFeedback({
                                    kind: 'ok',
                                    text: `${removedCount} Duplikat(e) entfernt; Haupt-Eintrag (${primaryEntry.pseudonym}) bleibt erhalten.`,
                                  });
                                }}
                                className={`px-2.5 py-1 text-[11px] font-semibold border rounded-md transition-colors ${
                                  isDark
                                    ? 'border-red-800 bg-red-950/40 text-red-300 hover:bg-red-900/50'
                                    : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                                }`}
                              >
                                Duplikate löschen
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1">
                            {cluster.entries.map((entry) => (
                              <label
                                key={entry.id}
                                className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-3 text-xs cursor-pointer ${
                                  selectedPrimaryId === entry.id
                                    ? isDark
                                      ? 'bg-slate-800'
                                      : 'bg-blue-50/70'
                                    : isDark
                                    ? 'hover:bg-slate-800/50'
                                    : 'hover:bg-slate-50'
                                }`}
                              >
                                <span className="flex items-center gap-2.5 min-w-0">
                                  <input
                                    type="radio"
                                    name={`primary-${cluster.id}`}
                                    checked={selectedPrimaryId === entry.id}
                                    onChange={() =>
                                      setPrimaryChoices((prev) => ({
                                        ...prev,
                                        [cluster.id]: entry.id,
                                      }))
                                    }
                                    className="accent-[#1D4ED8] shrink-0"
                                  />
                                  <span className="font-medium truncate">{entry.clearText}</span>
                                </span>
                                <span className={`flex items-center gap-2 shrink-0 text-[11px] ${mutedCls}`}>
                                  <span className="font-mono">{entry.pseudonym}</span>
                                  <span>·</span>
                                  <span>{entry.createdAt}</span>
                                  <span>·</span>
                                  <span>{entry.status}</span>
                                </span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Veraltete Einträge filtern & bereinigen */}
              <section className={`border rounded-xl p-4 space-y-4 ${subCardCls}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold">
                      Veraltete Einträge nach Alter bereinigen
                    </h3>
                    <p className={`text-xs mt-0.5 ${mutedCls}`}>
                      Filtert Einträge anhand ihres Erstellungsdatums und erlaubt das Deaktivieren
                      oder sichere Löschen.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <label htmlFor="stale-days" className={`text-xs font-medium ${mutedCls}`}>
                      Älter als
                    </label>
                    <select
                      id="stale-days"
                      value={staleDays}
                      onChange={(e) => {
                        setStaleDays(Number.parseInt(e.target.value, 10) || 90);
                        setStaleSelectedIds([]);
                        setConfirmDeleteAllStale(false);
                      }}
                      className={`h-8 px-2.5 text-xs border rounded-lg focus:outline-none ${inputCls}`}
                    >
                      <option value={30}>30 Tage</option>
                      <option value={90}>90 Tage</option>
                      <option value={180}>180 Tage</option>
                      <option value={365}>365 Tage</option>
                    </select>
                  </div>
                </div>

                {staleEntries.length === 0 ? (
                  <div
                    className={`px-4 py-5 text-xs border rounded-lg text-center ${
                      isDark
                        ? 'bg-slate-900/50 border-slate-700 text-slate-300'
                        : 'bg-white border-slate-200 text-slate-600'
                    }`}
                  >
                    Keine Einträge sind älter als {staleDays} Tage.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className={mutedCls}>
                        <strong className={isDark ? 'text-slate-100' : 'text-slate-900'}>
                          {staleEntries.length}
                        </strong>{' '}
                        {staleEntries.length === 1 ? 'Eintrag' : 'Einträge'} älter als {staleDays}{' '}
                        Tage
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const targets =
                              staleSelectedIds.length > 0
                                ? new Set(staleSelectedIds)
                                : new Set(staleEntries.map((e) => e.id));
                            onUpdateMappings(
                              mappings.map((m) =>
                                targets.has(m.id) ? { ...m, status: 'Inaktiv' } : m
                              )
                            );
                            onMaintenanceLog?.(
                              `${targets.size} veraltete Einträge (> ${staleDays} Tage) deaktiviert.`
                            );
                            setStaleSelectedIds([]);
                            setFeedback({
                              kind: 'ok',
                              text: `${targets.size} veraltete Einträge auf „Inaktiv“ gesetzt.`,
                            });
                          }}
                          className={`px-2.5 py-1 text-[11px] font-semibold border rounded-md transition-colors ${
                            isDark
                              ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200'
                              : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          {staleSelectedIds.length > 0
                            ? `Auswahl deaktivieren (${staleSelectedIds.length})`
                            : 'Alle deaktivieren'}
                        </button>

                        {!confirmDeleteAllStale ? (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAllStale(true)}
                            className={`px-2.5 py-1 text-[11px] font-semibold border rounded-md transition-colors ${
                              isDark
                                ? 'border-red-800 bg-red-950/40 text-red-300 hover:bg-red-900/50'
                                : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                            }`}
                          >
                            {staleSelectedIds.length > 0
                              ? `Auswahl löschen (${staleSelectedIds.length})`
                              : `Alle ${staleEntries.length} löschen`}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const targets =
                                  staleSelectedIds.length > 0
                                    ? new Set(staleSelectedIds)
                                    : new Set(staleEntries.map((e) => e.id));
                                onUpdateMappings(mappings.filter((m) => !targets.has(m.id)));
                                onMaintenanceLog?.(
                                  `${targets.size} veraltete Einträge (> ${staleDays} Tage) gelöscht.`
                                );
                                setStaleSelectedIds([]);
                                setConfirmDeleteAllStale(false);
                                setFeedback({
                                  kind: 'ok',
                                  text: `${targets.size} veraltete Einträge endgültig gelöscht.`,
                                });
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md"
                            >
                              Endgültig löschen bestätigen
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAllStale(false)}
                              className={`px-2 py-1 text-[11px] font-medium hover:underline ${mutedCls}`}
                            >
                              Abbrechen
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className={`border rounded-xl overflow-hidden ${dividerCls}`}>
                      <div className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-100'}`}>
                        {staleEntries.map((entry) => {
                          const checked = staleSelectedIds.includes(entry.id);
                          return (
                            <label
                              key={entry.id}
                              className={`px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer ${
                                isDark ? 'bg-slate-900/50 hover:bg-slate-800/50' : 'bg-white hover:bg-slate-50'
                              }`}
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setStaleSelectedIds((prev) =>
                                      prev.includes(entry.id)
                                        ? prev.filter((id) => id !== entry.id)
                                        : [...prev, entry.id]
                                    )
                                  }
                                  className="w-4 h-4 rounded border-slate-400 text-red-600 focus:ring-red-600 shrink-0"
                                />
                                <span className="font-medium truncate">{entry.clearText}</span>
                              </span>
                              <span className={`flex items-center gap-2 shrink-0 text-[11px] ${mutedCls}`}>
                                <span className="font-mono">{entry.pseudonym}</span>
                                <span>·</span>
                                <span>{entry.createdAt}</span>
                                <span>·</span>
                                <span>{entry.status}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
