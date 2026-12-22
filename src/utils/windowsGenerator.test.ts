import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WINDOWS_CONFIG,
  INITIAL_MAPPINGS,
} from '../types/anondesk';
import {
  buildMappingWorkbookArray,
  parseUploadedMappingFile,
} from './excelCodec';
import {
  generateAllWindowsFiles,
  generateAutostartBat,
  generateBuildExeBat,
  generateInstallBat,
  generateMainPythonScript,
  generatePluginBackgroundJs,
  generatePluginManifest,
  generatePluginPopupJs,
  generateRequirementsTxt,
} from './windowsGenerator';

test('generateMainPythonScript embeds custom config, custom regex rules, Excel-lock safety, and hardcoded browser DB block', () => {
  const customConfig = {
    ...DEFAULT_WINDOWS_CONFIG,
    sheetName: 'Termine_Mapping',
    startRow: 20,
    serverPort: 5055,
    hotkeyInputWindow: 'ctrl+shift+m',
    rules: {
      ...DEFAULT_WINDOWS_CONFIG.rules,
      whitelist: ['Praxis Finke', 'Station 3'],
      customRegexRules: [
        {
          id: 'rx-1',
          name: 'Projektcode',
          pattern: '\\bPRJ-\\d{4}\\b',
          prefix: 'PROJEKT',
          category: 'custom' as const,
          enabled: true,
        },
      ],
    },
  };
  const py = generateMainPythonScript(customConfig);

  assert.ok(py.includes("Florian's Pseudonymisierer"));
  assert.ok(py.includes('SHEET_NAME = "Termine_Mapping"'));
  assert.ok(py.includes('START_ROW = 20'));
  assert.ok(py.includes('SERVER_PORT = 5055'));
  assert.ok(py.includes('HOTKEY_INPUT = "ctrl+shift+m"'));
  assert.ok(py.includes('getattr(sys, "frozen", False)'));
  assert.ok(py.includes('SetProcessDPIAware()'));
  assert.ok(py.includes('INPUT_WINDOW_LOCK'));
  assert.ok(py.includes('ThreadingHTTPServer'));
  assert.ok(py.includes('"/process-batch"'));
  assert.ok(py.includes('BLOCK_BROWSER_DB_ACCESS = True'));
  assert.ok(py.includes('BLOCKED_BROWSER_DB_PATHS'));
  assert.ok(py.includes('403'));
  assert.ok(py.includes('EXCEL_LOCK_SAFE_MODE = True'));
  assert.ok(py.includes('PENDING_JOURNAL_FILE'));
  assert.ok(py.includes('flush_pending_journal_loop'));
  assert.ok(py.includes('CUSTOM_REGEX_RULES'));
  assert.ok(py.includes('PROJEKT'));
  assert.ok(py.includes('WHITELIST_TERMS'));
  assert.ok(py.includes('is_whitelisted'));
  assert.ok(py.includes('Praxis Finke'));
  assert.ok(py.includes('DETECT_ADDRESSES = True'));
  assert.ok(py.includes('DETECT_CASE_IDS = True'));
  assert.ok(py.includes('Ergebnis-Vorschau'));
  assert.ok(py.includes('Dunkelmodus'));
  assert.ok(py.includes('winsound'));
  assert.ok(py.includes('Auto-Leeren'));
  // Pure pseudonymizer: no prompts.json, no text expander, no web scraper, no /latest pull, no AnonDesk branding
  assert.ok(!py.includes('prompts.json'));
  assert.ok(!py.includes('add_abbreviation'));
  assert.ok(!py.includes('BeautifulSoup'));
  assert.ok(!py.includes('"/latest"'));
  assert.ok(!py.includes('AnonDesk'));
});

test('browser plugin is strictly hardened to text transformation without any database access', () => {
  const customConfig = { ...DEFAULT_WINDOWS_CONFIG, serverPort: 5061 };
  const manifest = JSON.parse(generatePluginManifest(customConfig));
  const bg = generatePluginBackgroundJs(customConfig);
  const popupJs = generatePluginPopupJs(customConfig);

  assert.ok(manifest.name.includes("Florian's Pseudonymisierer"));
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1:5061/*']);
  assert.ok(bg.includes('const API_BASE = "http://127.0.0.1:5061";'));
  assert.ok(bg.includes('API_BASE + "/process"'));
  assert.ok(bg.includes('API_BASE + "/process-batch"'));
  assert.ok(bg.includes('fp-page-hide'));
  assert.ok(bg.includes('fp-page-show'));
  // Strictly forbidden: any database access endpoints or DB-add context menus in browser plugin
  assert.ok(!bg.includes('/add-entry'));
  assert.ok(!bg.includes('/entries'));
  assert.ok(!bg.includes('/sync-entries'));
  assert.ok(!bg.includes('anon-db-'));
  assert.ok(!bg.includes('anon-pull'));
  assert.ok(!bg.includes('/latest'));
  assert.ok(!popupJs.includes('/add-entry'));
  assert.ok(!popupJs.includes('/entries'));
  assert.ok(popupJs.includes('TRANSFORM_ACTIVE_TAB'));
});

test('Windows 7 compatibility and Florian\'s Pseudonymisierer naming in requirements.txt and batch scripts', () => {
  const req = generateRequirementsTxt();
  assert.ok(req.includes('Pillow>=9.5.0,<11.0.0; python_version < "3.9"'));
  assert.ok(req.includes('openpyxl>=3.0.10,<3.2.0'));
  assert.ok(!req.includes('beautifulsoup4'));
  assert.ok(!req.includes('requests'));

  const installBat = generateInstallBat();
  assert.ok(installBat.includes('Python 3.8.10'));
  assert.ok(installBat.includes('--prefer-binary'));
  assert.ok(installBat.includes('\r\n'));
  assert.ok(!installBat.includes('chcp 65001'));
  assert.ok(!installBat.includes('AnonDesk'));
  assert.ok(/^[\x00-\x7F]*$/.test(installBat));

  const buildBat = generateBuildExeBat();
  assert.ok(buildBat.includes('pyinstaller==5.13.2'));
  assert.ok(buildBat.includes('--hidden-import=pystray._win32'));
  assert.ok(buildBat.includes('Florians_Pseudonymisierer'));
  assert.ok(!buildBat.includes('AnonDesk'));
  assert.ok(/^[\x00-\x7F]*$/.test(buildBat));

  const autostartBat = generateAutostartBat();
  assert.ok(autostartBat.includes('WScript.Shell'));
  assert.ok(autostartBat.includes('SpecialFolders("Startup")'));
  assert.ok(autostartBat.includes('Florians_Pseudonymisierer'));
  assert.ok(!autostartBat.toLowerCase().includes('powershell'));
  assert.ok(!autostartBat.includes('AnonDesk'));
  assert.ok(/^[\x00-\x7F]*$/.test(autostartBat));
});

test('generateAllWindowsFiles produces all 11 pure pseudonymizer + screen plugin files without prompts.json', () => {
  const files = generateAllWindowsFiles(DEFAULT_WINDOWS_CONFIG);
  const paths = files.map((f) => f.path);

  assert.ok(paths.includes('mein_anon_tool.py'));
  assert.ok(paths.includes('MeinAnonPlugin/manifest.json'));
  assert.ok(paths.includes('MeinAnonPlugin/background.js'));
  assert.ok(paths.includes('MeinAnonPlugin/popup.html'));
  assert.ok(paths.includes('MeinAnonPlugin/popup.js'));
  assert.ok(paths.includes('requirements.txt'));
  assert.ok(paths.includes('1_Installieren.bat'));
  assert.ok(paths.includes('2_Starten.bat'));
  assert.ok(paths.includes('3_Als_EXE_bauen.bat'));
  assert.ok(paths.includes('4_Autostart_einrichten.bat'));
  assert.ok(paths.includes('LIESMICH.txt'));
  assert.ok(!paths.includes('prompts.json'));
  assert.equal(files.length, 11);
});

test('Excel workbook round-trip preserves patients, dates, times, and custom entries at row 17', () => {
  const bytes = buildMappingWorkbookArray(INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG);
  const parsed = parseUploadedMappingFile(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    DEFAULT_WINDOWS_CONFIG
  );

  assert.equal(parsed.sheetUsed, 'Mapping');
  assert.equal(parsed.entries.length, INITIAL_MAPPINGS.length);
  assert.ok(parsed.entries.some((e) => e.clearText === 'Mustermann, Max' && e.pseudonym === '[PATIENT_01]'));
  assert.ok(parsed.entries.some((e) => e.clearText === '04.11.2026' && e.pseudonym === '[DATUM_01]'));
  assert.ok(parsed.entries.some((e) => e.clearText === '09:00' && e.pseudonym === '[ZEIT_01]'));
  assert.ok(parsed.entries.some((e) => e.clearText === 'Naumburg' && e.pseudonym === '[ORT_01]'));
});
