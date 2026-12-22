import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  FileArchive,
  FolderPlus,
  KeyRound,
  Lock,
  Moon,
  Pencil,
  PlusCircle,
  Settings,
  Sliders,
  Sun,
  Table2,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import type {
  AudioSettings,
  DatabaseAction,
  DatabaseProfile,
  ThemeMode,
} from '../types/anondesk';
import type { SettingsTab } from './SettingsModal';
import { playFeedbackTone } from '../utils/audioFeedback';

type GearSection = 'root' | 'database' | 'view' | 'audio' | 'more';

interface GearMenuProps {
  theme: ThemeMode;
  audio: AudioSettings;
  databases: DatabaseProfile[];
  activeDatabaseId: string;
  databaseBlocked: boolean;
  hasPin: boolean;
  isExporting: boolean;
  onChangeTheme: (theme: ThemeMode) => void;
  onChangeAudio: (audio: AudioSettings) => void;
  onSelectDatabase: (id: string) => void;
  onOpenDatabaseAction: (action: DatabaseAction) => void;
  onUnlockDatabaseWithPin: (pin: string) => Promise<boolean>;
  onOpenSettingsModal: (tab?: SettingsTab) => void;
  onDownloadZip: () => void;
}

const DATABASE_SUBITEMS: {
  id: DatabaseAction;
  label: string;
  icon: typeof Table2;
}[] = [
  { id: 'view', label: 'Datenbank anzeigen', icon: Table2 },
  { id: 'add', label: 'Eintrag hinzufügen', icon: PlusCircle },
  { id: 'edit', label: 'Eintrag bearbeiten', icon: Pencil },
  { id: 'delete', label: 'Eintrag löschen', icon: Trash2 },
  { id: 'import', label: 'Daten importieren', icon: Upload },
  { id: 'export', label: 'Daten exportieren', icon: Download },
  { id: 'maintain', label: 'Wartung & Dubletten', icon: Wrench },
  { id: 'manage', label: 'Datenbanken verwalten', icon: FolderPlus },
];

export function GearMenu({
  theme,
  audio,
  databases,
  activeDatabaseId,
  databaseBlocked,
  hasPin,
  isExporting,
  onChangeTheme,
  onChangeAudio,
  onSelectDatabase,
  onOpenDatabaseAction,
  onUnlockDatabaseWithPin,
  onOpenSettingsModal,
  onDownloadZip,
}: GearMenuProps) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<GearSection>('root');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);
  const [pinChecking, setPinChecking] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDark = theme === 'dark';

  const activeDb = databases.find((db) => db.id === activeDatabaseId) ?? databases[0];

  const closeMenu = () => {
    setOpen(false);
    setSection('root');
    setPinInput('');
    setPinError(false);
  };

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const panelCls = isDark
    ? 'bg-slate-900 border-slate-700 text-slate-100'
    : 'bg-white border-slate-200 text-slate-900';
  const dividerCls = isDark ? 'border-slate-800' : 'border-slate-100';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-500';
  const itemHoverCls = isDark
    ? 'hover:bg-slate-800 text-slate-100'
    : 'hover:bg-slate-100 text-slate-800';
  const selectCls = isDark
    ? 'bg-slate-800 border-slate-700 text-slate-100 focus:border-blue-500'
    : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-[#1D4ED8]';

  const renderBackHeader = (title: string) => (
    <div className={`px-3 py-2.5 border-b ${dividerCls} flex items-center gap-2`}>
      <button
        type="button"
        onClick={() => setSection('root')}
        aria-label="Zurück zum Hauptmenü"
        className={`p-1 rounded-md transition-colors ${
          isDark
            ? 'text-slate-400 hover:text-white hover:bg-slate-800'
            : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
        }`}
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <span className="text-xs font-semibold tracking-tight">{title}</span>
    </div>
  );

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          if (open) {
            closeMenu();
          } else {
            setSection('root');
            setOpen(true);
          }
        }}
        aria-label="Menü öffnen"
        aria-expanded={open}
        aria-haspopup="menu"
        className={`p-2.5 rounded-xl border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
          isDark
            ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-white'
            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
        }`}
      >
        <Settings className={`w-5 h-5 transition-transform duration-200 ${open ? 'rotate-45' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] border rounded-2xl shadow-xl z-40 overflow-hidden ${panelCls}`}
        >
          {/* Root level: 4 separate selectable menu items */}
          {section === 'root' && (
            <div className="p-2 space-y-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => setSection('database')}
                className={`w-full px-3 py-2.5 text-sm font-medium rounded-lg flex items-center justify-between gap-3 transition-colors ${itemHoverCls}`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {databaseBlocked ? (
                    <Lock className="w-4 h-4 text-amber-500 shrink-0" />
                  ) : (
                    <Database className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  )}
                  <span>Datenbank</span>
                </span>
                <span className="inline-flex items-center gap-1.5 shrink-0">
                  {databaseBlocked && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-500">
                      Gesperrt
                    </span>
                  )}
                  <ChevronRight className={`w-4 h-4 ${mutedCls}`} />
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => setSection('view')}
                className={`w-full px-3 py-2.5 text-sm font-medium rounded-lg flex items-center justify-between gap-3 transition-colors ${itemHoverCls}`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {isDark ? (
                    <Moon className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  ) : (
                    <Sun className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  )}
                  <span>Ansicht</span>
                </span>
                <ChevronRight className={`w-4 h-4 shrink-0 ${mutedCls}`} />
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => setSection('audio')}
                className={`w-full px-3 py-2.5 text-sm font-medium rounded-lg flex items-center justify-between gap-3 transition-colors ${itemHoverCls}`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {audio.soundEnabled ? (
                    <Volume2 className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  ) : (
                    <VolumeX className={`w-4 h-4 shrink-0 ${mutedCls}`} />
                  )}
                  <span>Audio</span>
                </span>
                <ChevronRight className={`w-4 h-4 shrink-0 ${mutedCls}`} />
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => setSection('more')}
                className={`w-full px-3 py-2.5 text-sm font-medium rounded-lg flex items-center justify-between gap-3 transition-colors ${itemHoverCls}`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Sliders className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <span>Weitere Einstellungen</span>
                </span>
                <ChevronRight className={`w-4 h-4 shrink-0 ${mutedCls}`} />
              </button>
            </div>
          )}

          {/* Submenu: Datenbank (Auswahlfeld + separate Unterpunkte) */}
          {section === 'database' && (
            <div>
              {renderBackHeader('Datenbank')}
              {databaseBlocked ? (
                <div className="p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Lock className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                    <div className="space-y-1">
                      <div className="text-xs font-semibold">
                        Datenbankzugriff gesperrt
                      </div>
                      <p className={`text-[11px] leading-relaxed ${mutedCls}`}>
                        Der Schutz für sensible Browser-Umgebungen ist aktiv. Die Tabelle kann
                        aktuell weder geöffnet noch exportiert werden.
                      </p>
                    </div>
                  </div>
                  {hasPin ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!pinInput.trim()) return;
                        setPinChecking(true);
                        setPinError(false);
                        const ok = await onUnlockDatabaseWithPin(pinInput);
                        setPinChecking(false);
                        if (ok) {
                          setPinInput('');
                        } else {
                          setPinError(true);
                        }
                      }}
                      className="space-y-2"
                    >
                      <div className="relative">
                        <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="password"
                          value={pinInput}
                          onChange={(e) => {
                            setPinInput(e.target.value);
                            setPinError(false);
                          }}
                          placeholder="PIN eingeben..."
                          className={`w-full h-8 pl-8 pr-2.5 text-xs border rounded-lg focus:outline-none ${selectCls}`}
                        />
                      </div>
                      {pinError && (
                        <p className="text-[11px] text-red-500 font-medium">
                          Falsche PIN — Zugriff bleibt gesperrt.
                        </p>
                      )}
                      <button
                        type="submit"
                        disabled={pinChecking || !pinInput.trim()}
                        className="w-full h-8 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-45 rounded-lg"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        <span>{pinChecking ? 'Prüfe PIN...' : 'Mit PIN entsperren'}</span>
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        closeMenu();
                        onOpenSettingsModal('general');
                      }}
                      className={`w-full h-8 text-xs font-medium border rounded-lg transition-colors ${
                        isDark
                          ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                          : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      In Einstellungen entsperren
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div className={`px-3.5 py-3 border-b ${dividerCls} space-y-1.5`}>
                    <div className="flex items-center justify-between">
                      <label htmlFor="gear-db-select" className={`text-[11px] font-medium ${mutedCls}`}>
                        Aktive Datenbank
                      </label>
                      <span className={`font-mono text-[11px] tabular-nums ${mutedCls}`}>
                        {activeDb.entries.length} Einträge
                      </span>
                    </div>
                    <select
                      id="gear-db-select"
                      value={activeDb.id}
                      onChange={(e) => onSelectDatabase(e.target.value)}
                      className={`w-full h-8 px-2.5 text-xs font-mono border rounded-lg focus:outline-none ${selectCls}`}
                    >
                      {databases.map((db) => (
                        <option key={db.id} value={db.id}>
                          {db.name} ({db.entries.length})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="p-2 space-y-0.5">
                    {DATABASE_SUBITEMS.map((item) => {
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            onOpenDatabaseAction(item.id);
                          }}
                          className={`w-full px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between gap-2.5 transition-colors ${itemHoverCls}`}
                        >
                          <span className="inline-flex items-center gap-2.5">
                            <Icon
                              className={`w-3.5 h-3.5 shrink-0 ${
                                item.id === 'delete'
                                  ? isDark
                                    ? 'text-red-400'
                                    : 'text-red-600'
                                  : 'text-[#1D4ED8]'
                              }`}
                            />
                            <span>{item.label}</span>
                          </span>
                          <ChevronRight className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Submenu: Ansicht */}
          {section === 'view' && (
            <div>
              {renderBackHeader('Ansicht')}
              <div className="p-4 space-y-2">
                <button
                  type="button"
                  onClick={() => onChangeTheme('light')}
                  aria-pressed={theme === 'light'}
                  className={`w-full px-3 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${
                    theme === 'light'
                      ? 'bg-[#1D4ED8] text-white'
                      : itemHoverCls
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Sun className="w-4 h-4" />
                    <span>Hellmodus</span>
                  </span>
                  {theme === 'light' && <span className="text-[11px]">Aktiv</span>}
                </button>

                <button
                  type="button"
                  onClick={() => onChangeTheme('dark')}
                  aria-pressed={theme === 'dark'}
                  className={`w-full px-3 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${
                    theme === 'dark'
                      ? 'bg-[#1D4ED8] text-white'
                      : itemHoverCls
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Moon className="w-4 h-4" />
                    <span>Dunkelmodus</span>
                  </span>
                  {theme === 'dark' && <span className="text-[11px]">Aktiv</span>}
                </button>
              </div>
            </div>
          )}

          {/* Submenu: Audio */}
          {section === 'audio' && (
            <div>
              {renderBackHeader('Audio')}
              <div className="p-4 space-y-3.5">
                <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                  <span>Signalton bei Aktionen</span>
                  <input
                    type="checkbox"
                    checked={audio.soundEnabled}
                    onChange={(e) => onChangeAudio({ ...audio, soundEnabled: e.target.checked })}
                    className="w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                </label>

                <div className="space-y-1.5">
                  <div className={`flex items-center justify-between text-[11px] ${mutedCls}`}>
                    <span>Lautstärke</span>
                    <span className="font-mono tabular-nums">{audio.volume}%</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={audio.volume}
                    onChange={(e) =>
                      onChangeAudio({ ...audio, volume: Number.parseInt(e.target.value, 10) })
                    }
                    aria-label="Audio-Lautstärke"
                    className="w-full accent-[#1D4ED8] cursor-pointer"
                  />
                </div>

                <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                  <span>Vorlesen-Button (Sprachausgabe)</span>
                  <input
                    type="checkbox"
                    checked={audio.ttsEnabled}
                    onChange={(e) => onChangeAudio({ ...audio, ttsEnabled: e.target.checked })}
                    className="w-4 h-4 rounded border-slate-400 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => playFeedbackTone('save', audio.volume)}
                  className={`w-full h-8 text-xs font-medium border rounded-lg transition-colors ${
                    isDark
                      ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                      : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Testton abspielen
                </button>
              </div>
            </div>
          )}

          {/* Submenu: Weitere Einstellungen */}
          {section === 'more' && (
            <div>
              {renderBackHeader('Weitere Einstellungen')}
              <div className="p-2.5 space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    onOpenSettingsModal('general');
                  }}
                  className={`w-full px-3 py-2.5 text-xs font-medium rounded-lg flex items-center gap-2.5 transition-colors ${itemHoverCls}`}
                >
                  <Sliders className="w-4 h-4 shrink-0 text-[#1D4ED8]" />
                  <span>Regeln, Regex, PIN &amp; Bericht</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    onOpenSettingsModal('batch');
                  }}
                  className={`w-full px-3 py-2.5 text-xs font-medium rounded-lg flex items-center gap-2.5 transition-colors ${itemHoverCls}`}
                >
                  <FileArchive className="w-4 h-4 shrink-0 text-[#1D4ED8]" />
                  <span>Stapelverarbeitung (Word/Excel)</span>
                </button>

                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => {
                    closeMenu();
                    onDownloadZip();
                  }}
                  className={`w-full px-3 py-2.5 text-xs font-medium rounded-lg flex items-center gap-2.5 transition-colors disabled:opacity-50 ${itemHoverCls}`}
                >
                  <Download className="w-4 h-4 shrink-0 text-[#1D4ED8]" />
                  <span>
                    {isExporting
                      ? 'Erstelle Paket...'
                      : "Florian's Pseudonymisierer (.zip)"}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
