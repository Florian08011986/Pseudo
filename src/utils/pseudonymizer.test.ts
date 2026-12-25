import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  DEFAULT_REPLACEMENT_STATS,
  DEFAULT_WINDOWS_CONFIG,
  INITIAL_MAPPINGS,
  type DatabaseProfile,
  type MappingEntry,
} from '../types/anondesk';
import {
  buildAuditReportJson,
  buildGdprReportText,
  buildSingleOperationReportText,
  createAuditEvent,
  sanitizePseudonymIds,
} from './auditReport';
import {
  decryptDatabasesBackup,
  encryptDatabasesBackup,
  hashPin,
  verifyPin,
} from './cryptoBackup';
import {
  findDuplicateClusters,
  findStaleEntries,
  mergeDuplicateCluster,
} from './dbMaintenance';
import {
  buildDocxBlobFromText,
  extractPreviewFromExcelBuffer,
  extractTextFromDocxBuffer,
  transformDocxBuffer,
  transformExcelBuffer,
} from './documentCodec';
import { parseBulkExcelRows } from './excelCodec';
import {
  buildInlineDiffSegments,
  checkCloudOutput,
  depseudonymizeText,
  detectPotentialLeaks,
  detectSuspiciousTerms,
  getNextPseudonym,
  pseudonymizeText,
  testCustomRegexRule,
  verifyRoundTrip,
} from './pseudonymizer';

test('getNextPseudonym increments cleanly without collision after gaps', () => {
  const entries = [
    { ...INITIAL_MAPPINGS[0], pseudonym: '[PATIENT_01]' },
    { ...INITIAL_MAPPINGS[1], pseudonym: '[PATIENT_05]' },
  ];
  assert.equal(getNextPseudonym(entries, 'patient'), '[PATIENT_06]');
});

test('pseudonymizeText reuses existing patient aliases without creating duplicate IDs', () => {
  const sample =
    'Herr Max Mustermann (Mustermann, Max) sprach mit Herr Mustermann am 04.11.2026 um 09:00 Uhr.';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG.rules, '2026-11-27');

  assert.equal(res.newlyAdded.length, 0);
  assert.equal(
    res.outputText,
    'Herr [PATIENT_01] ([PATIENT_01]) sprach mit Herr [PATIENT_01] am [DATUM_01] um [ZEIT_01] Uhr.'
  );
});

test('pseudonymizeText detects new titled names, table names, dates, times, and emails sequentially', () => {
  const sample =
    'Frau Dr. Weber traf Lindner, Lukas am 12.11.2026 um 10:30 Uhr. Kontakt: lukas@praxis-test.de';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG.rules, '2026-11-27');

  assert.ok(res.outputText.includes('[PATIENT_03]'));
  assert.ok(res.outputText.includes('[PATIENT_04]'));
  assert.ok(res.outputText.includes('[DATUM_02]'));
  assert.ok(res.outputText.includes('[ZEIT_02]'));
  assert.ok(res.outputText.includes('[EMAIL_01]'));
  assert.equal(res.newlyAdded.length, 5);
});

test('pseudonymizeText detects German street addresses, PLZ + city, and case/patient IDs', () => {
  const sample =
    'Wohnhaft in der Bahnhofstraße 12, 06618 Weißenfels. Aktenzeichen: AZ 123/2026, Pat.-Nr. 10492.';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG.rules, '2026-11-27');

  assert.ok(res.outputText.includes('[ADRESSE_01]'));
  assert.ok(res.outputText.includes('[PLZ_ORT_01]'));
  assert.ok(res.outputText.includes('[AKTE_01]'));
  assert.ok(res.outputText.includes('[AKTE_02]'));
  assert.equal(res.newlyAdded.length, 4);
});

test('pseudonymizeText executes enabled custom regex rules and skips disabled ones', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    customRegexRules: [
      {
        id: 'rx-1',
        name: 'Projektcode',
        pattern: '\\bPRJ-\\d{4}-[A-Z]{2}\\b',
        prefix: 'PROJEKT',
        category: 'custom' as const,
        enabled: true,
      },
      {
        id: 'rx-2',
        name: 'Disabled Rule',
        pattern: '\\bKEEP-\\d{3}\\b',
        prefix: 'IGN',
        category: 'custom' as const,
        enabled: false,
      },
    ],
  };
  const res = pseudonymizeText(
    'Übergabe PRJ-2026-DE und PRJ-2026-AT sowie KEEP-123.',
    INITIAL_MAPPINGS,
    rules,
    '2026-11-27'
  );

  assert.ok(res.outputText.includes('[PROJEKT_01]'));
  assert.ok(res.outputText.includes('[PROJEKT_02]'));
  assert.ok(res.outputText.includes('KEEP-123'));
  assert.equal(res.newlyAdded.length, 2);
});

test('testCustomRegexRule previews matches cleanly and reports syntax errors', () => {
  const ok = testCustomRegexRule('\\b[A-Z]\\d{9}\\b', 'VERSNR', 'Kunde A123456789 und A123456789.');
  assert.equal(ok.valid, true);
  assert.equal(ok.matches.length, 2);
  assert.equal(ok.previewText, 'Kunde [VERSNR_01] und [VERSNR_01].');

  const bad = testCustomRegexRule('[unclosed(', 'ERR', 'Test');
  assert.equal(bad.valid, false);
  assert.ok(bad.error);
});

test('parseBulkExcelRows imports tab-separated Excel rows, skips headers & duplicates, and assigns pseudonyms', () => {
  const pasted = [
    'Klartext_Patient\tPseudonym_Patient\tKategorie',
    'Mustermann, Max\t[PATIENT_01]\tPatient',
    'Schneider, Julia\t\tPatient',
    'Klinik Mitte\t[KLINIK_01]\tBegriff',
    '19.11.2026',
  ].join('\r\n');

  const res = parseBulkExcelRows(pasted, 'date', INITIAL_MAPPINGS, '2026-11-27');
  assert.equal(res.skippedCount, 1);
  assert.equal(res.duplicateCount, 1);
  assert.equal(res.newEntries.length, 3);
  assert.equal(res.newEntries[0].clearText, 'Schneider, Julia');
  assert.equal(res.newEntries[0].pseudonym, '[PATIENT_03]');
  assert.equal(res.newEntries[1].clearText, 'Klinik Mitte');
  assert.equal(res.newEntries[1].pseudonym, '[KLINIK_01]');
  assert.equal(res.newEntries[1].category, 'custom');
  assert.equal(res.newEntries[2].clearText, '19.11.2026');
  assert.equal(res.newEntries[2].category, 'date');
  assert.equal(res.newEntries[2].pseudonym, '[DATUM_02]');
});

test('detectSuspiciousTerms finds untitled names and clinic names without flagging placeholders', () => {
  const text =
    '[PATIENT_01] kam mit Lisa Meier in die Sonnenklinik zur Nachbesprechung am [DATUM_01].';
  const suggestions = detectSuspiciousTerms(text);

  assert.ok(suggestions.includes('Lisa Meier'));
  assert.ok(suggestions.includes('Sonnenklinik'));
  assert.ok(!suggestions.some((s) => s.includes('PATIENT_01')));
});

test('depseudonymizeText restores clear text accurately from placeholders', () => {
  const pseudoText = 'Bericht für [PATIENT_01] am [DATUM_01] um [ZEIT_01] in [ORT_01] ([FIRMA_01]).';
  const restored = depseudonymizeText(pseudoText, INITIAL_MAPPINGS);

  assert.equal(
    restored.outputText,
    'Bericht für Mustermann, Max am 04.11.2026 um 09:00 in Naumburg (Beispiel GmbH).'
  );
  assert.equal(restored.replacements.length, 5);
});

test('DOCX codec round-trip preserves multi-line German text', async () => {
  const original = 'Befundbericht für [PATIENT_01]\nBahnhofstraße 12 — Überprüfung & Rücksprache';
  const blob = await buildDocxBlobFromText(original);
  const buffer = await blob.arrayBuffer();
  const extracted = await extractTextFromDocxBuffer(buffer);

  assert.equal(extracted, original);
});

test('encrypted .fpb backup round-trip succeeds with right password and rejects wrong password', async () => {
  const sampleDbs: DatabaseProfile[] = [
    { id: 'db-1', name: 'Praxis_2026.xlsx', entries: INITIAL_MAPPINGS },
  ];
  const encrypted = await encryptDatabasesBackup(sampleDbs, 'SicheresPasswort!26');
  assert.ok(!encrypted.includes('Mustermann'));
  assert.ok(encrypted.includes('florians-pseudo-backup-v1'));

  const decrypted = await decryptDatabasesBackup(encrypted, 'SicheresPasswort!26');
  assert.equal(decrypted.length, 1);
  assert.equal(decrypted[0].name, 'Praxis_2026.xlsx');
  assert.equal(decrypted[0].entries.length, INITIAL_MAPPINGS.length);

  await assert.rejects(
    () => decryptDatabasesBackup(encrypted, 'FalschesPasswort'),
    /Entschlüsselung fehlgeschlagen/
  );
});

test('whitelist excludes terms from auto-detection, replacement, suspicious flagging, and leak checks', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    whitelist: ['Naumburg', 'Dr. Weber', 'Sonnenklinik'],
  };
  const input = 'Frau Dr. Weber arbeitete in Naumburg in der Sonnenklinik mit Lindner, Lukas.';
  const res = pseudonymizeText(input, INITIAL_MAPPINGS, rules, '2026-11-27');

  assert.ok(res.outputText.includes('Dr. Weber'));
  assert.ok(res.outputText.includes('Naumburg'));
  assert.ok(res.outputText.includes('Sonnenklinik'));
  assert.ok(res.outputText.includes('[PATIENT_03]'));
  assert.equal(res.newlyAdded.length, 1);

  const suspicious = detectSuspiciousTerms(res.outputText, rules.whitelist);
  assert.ok(!suspicious.includes('Sonnenklinik'));

  const leaks = detectPotentialLeaks(res.outputText, [...INITIAL_MAPPINGS, ...res.newlyAdded], rules);
  assert.ok(!leaks.some((l) => l.term === 'Sonnenklinik' || l.term === 'Naumburg'));
});

test('detectPotentialLeaks flags untitled names, emails, phones, and active patient fragments while respecting dismissed/whitelist', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    whitelist: ['Praxis Nord'],
  };
  const output =
    '[PATIENT_01] kam mit Lisa Meier und Erika vorbei. Kontakt: test@beispiel.de oder 03443 998877 in Praxis Nord.';
  const leaks = detectPotentialLeaks(output, INITIAL_MAPPINGS, rules, ['Lisa Meier']);

  assert.ok(!leaks.some((l) => l.term === 'Lisa Meier'));
  assert.ok(!leaks.some((l) => l.term === 'Praxis Nord'));
  assert.ok(leaks.some((l) => l.term === 'Erika'));
  assert.ok(leaks.some((l) => l.term === 'test@beispiel.de'));
  assert.ok(leaks.some((l) => l.term.includes('03443')));
});

test('buildInlineDiffSegments produces exact equal and replaced segments for Vorher-Nachher view', () => {
  const segments = buildInlineDiffSegments(
    'Termin für Mustermann, Max am 04.11.2026.',
    'hide',
    INITIAL_MAPPINGS,
    DEFAULT_WINDOWS_CONFIG.rules
  );

  const replaced = segments.filter((s) => s.kind === 'replaced');
  assert.equal(replaced.length, 2);
  assert.deepEqual(replaced[0], { kind: 'replaced', before: 'Mustermann, Max', after: '[PATIENT_01]' });
  assert.deepEqual(replaced[1], { kind: 'replaced', before: '04.11.2026', after: '[DATUM_01]' });
  const reconstructedBefore = segments
    .map((s) => (s.kind === 'equal' ? s.text : s.before))
    .join('');
  assert.equal(reconstructedBefore, 'Termin für Mustermann, Max am 04.11.2026.');
});

test('hashPin and verifyPin validate correct PINs, reject wrong PINs, and reject too-short PINs', async () => {
  await assert.rejects(() => hashPin('123'), /mindestens 4 Zeichen/);

  const { hash, salt } = await hashPin('4829');
  assert.ok(hash.length > 10);
  assert.ok(salt.length > 10);
  assert.equal(await verifyPin('4829', hash, salt), true);
  assert.equal(await verifyPin('9999', hash, salt), false);
});

test('transformDocxBuffer preserves bold runs, handles split <w:t> runs, transforms headers, and restores cleanly', async () => {
  const zip = new JSZip();
  const docXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' +
    '<w:p>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Befund: </w:t></w:r>' +
    '<w:r><w:t>Mus</w:t></w:r>' +
    '<w:r><w:t>termann, Max</w:t></w:r>' +
    '<w:r><w:t xml:space="preserve"> am 04.11.2026</w:t></w:r>' +
    '</w:p>' +
    '</w:body></w:document>';
  const headerXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:p><w:r><w:t>Kopfzeile: Mustermann, Max</w:t></w:r></w:p>' +
    '</w:hdr>';
  zip.file('word/document.xml', docXml);
  zip.file('word/header1.xml', headerXml);

  const originalBuf = await zip.generateAsync({ type: 'arraybuffer' });
  const hidden = await transformDocxBuffer(
    originalBuf,
    'hide',
    INITIAL_MAPPINGS,
    DEFAULT_WINDOWS_CONFIG.rules
  );

  assert.equal(hidden.replacementCount, 3);
  const hiddenZip = await JSZip.loadAsync(await hidden.blob.arrayBuffer());
  const hiddenDocXml = await hiddenZip.file('word/document.xml')!.async('string');
  const hiddenHeaderXml = await hiddenZip.file('word/header1.xml')!.async('string');

  assert.ok(hiddenDocXml.includes('<w:rPr><w:b/></w:rPr>'));
  assert.ok(hiddenDocXml.includes('[PATIENT_01]'));
  assert.ok(hiddenDocXml.includes('[DATUM_01]'));
  assert.ok(!hiddenDocXml.includes('Mustermann'));
  assert.ok(hiddenHeaderXml.includes('[PATIENT_01]'));
  assert.ok(!hiddenHeaderXml.includes('Mustermann'));

  const restored = await transformDocxBuffer(
    await hidden.blob.arrayBuffer(),
    'show',
    INITIAL_MAPPINGS,
    DEFAULT_WINDOWS_CONFIG.rules
  );
  const restoredZip = await JSZip.loadAsync(await restored.blob.arrayBuffer());
  const restoredDocXml = await restoredZip.file('word/document.xml')!.async('string');
  const restoredHeaderXml = await restoredZip.file('word/header1.xml')!.async('string');

  assert.ok(restoredDocXml.includes('<w:rPr><w:b/></w:rPr>'));
  assert.ok(restoredDocXml.includes('Mustermann, Max'));
  assert.ok(restoredDocXml.includes('04.11.2026'));
  assert.ok(restoredHeaderXml.includes('Mustermann, Max'));
});

test('transformExcelBuffer pseudonymizes text cells across sheets while preserving numbers and formulas', async () => {
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([
    ['Patient', 'Datum', 'Honorar'],
    ['Mustermann, Max', '04.11.2026', 120],
    ['Beispiel, Erika', '04.11.2026', 80],
  ]);
  ws1['C4'] = { t: 'n', f: 'SUM(C2:C3)', v: 200 };
  ws1['!ref'] = 'A1:C4';
  const ws2 = XLSX.utils.aoa_to_sheet([
    ['Notiz'],
    ['Rücksprache mit Mustermann, Max in Naumburg'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws1, 'Termine');
  XLSX.utils.book_append_sheet(wb, ws2, 'Notizen');

  const rawArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const preview = extractPreviewFromExcelBuffer(rawArray);
  assert.equal(preview.sheetCount, 2);
  assert.ok(preview.text.includes('=== Termine ==='));
  assert.ok(preview.text.includes('Mustermann, Max'));

  const hidden = transformExcelBuffer(rawArray, 'hide', INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG.rules);
  assert.equal(hidden.sheetCount, 2);
  assert.ok(hidden.replacementCount >= 5);
  assert.ok(hidden.pseudonymIds.includes('[PATIENT_01]'));
  assert.ok(hidden.pseudonymIds.includes('[PATIENT_02]'));
  assert.ok(hidden.pseudonymIds.includes('[ORT_01]'));

  const hiddenBuf = await hidden.blob.arrayBuffer();
  const hiddenWb = XLSX.read(hiddenBuf, { type: 'array', cellFormula: true });
  assert.equal(hiddenWb.Sheets['Termine']['A2'].v, '[PATIENT_01]');
  assert.equal(hiddenWb.Sheets['Termine']['B2'].v, '[DATUM_01]');
  assert.equal(hiddenWb.Sheets['Termine']['C2'].v, 120);
  assert.equal(hiddenWb.Sheets['Termine']['C4'].f, 'SUM(C2:C3)');
  assert.ok(String(hiddenWb.Sheets['Notizen']['A2'].v).includes('[PATIENT_01]'));
  assert.ok(String(hiddenWb.Sheets['Notizen']['A2'].v).includes('[ORT_01]'));
  assert.ok(!String(hiddenWb.Sheets['Notizen']['A2'].v).includes('Mustermann'));

  const restored = transformExcelBuffer(hiddenBuf, 'show', INITIAL_MAPPINGS, DEFAULT_WINDOWS_CONFIG.rules);
  const restoredWb = XLSX.read(await restored.blob.arrayBuffer(), { type: 'array', cellFormula: true });
  assert.equal(restoredWb.Sheets['Termine']['A2'].v, 'Mustermann, Max');
  assert.equal(restoredWb.Sheets['Termine']['C4'].f, 'SUM(C2:C3)');
});

test('dbMaintenance finds swapped/typo/same-ID duplicates, merges cleanly, and filters stale entries', () => {
  const sample: MappingEntry[] = [
    {
      id: 'e1',
      category: 'patient',
      clearText: 'Mustermann, Max',
      pseudonym: '[PATIENT_01]',
      status: 'Aktiv',
      source: 'manuell',
      createdAt: '2026-01-10',
    },
    {
      id: 'e2',
      category: 'patient',
      clearText: 'Max Mustermann',
      pseudonym: '[PATIENT_09]',
      status: 'Aktiv',
      source: 'auto',
      createdAt: '2026-02-01',
    },
    {
      id: 'e3',
      category: 'patient',
      clearText: 'Musterman, Max',
      pseudonym: '[PATIENT_10]',
      status: 'Aktiv',
      source: 'auto',
      createdAt: '2026-12-10',
    },
    {
      id: 'e4',
      category: 'custom',
      clearText: 'Klinik Nord',
      pseudonym: '[ORT_01]',
      status: 'Aktiv',
      source: 'manuell',
      createdAt: '2026-12-15',
    },
  ];

  const clusters = findDuplicateClusters(sample);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].entries.length, 3);
  assert.equal(clusters[0].suggestedPrimaryId, 'e1');

  const unified = mergeDuplicateCluster(
    sample,
    clusters[0].entries.map((e) => e.id),
    'e1',
    'unify_pseudonym'
  );
  assert.equal(unified.filter((e) => e.pseudonym === '[PATIENT_01]').length, 3);

  const deduped = mergeDuplicateCluster(
    sample,
    clusters[0].entries.map((e) => e.id),
    'e1',
    'delete_duplicates'
  );
  assert.equal(deduped.length, 2);

  const stale = findStaleEntries(sample, 90, '2026-12-20');
  assert.deepEqual(
    stale.map((s) => s.id),
    ['e1', 'e2']
  );
});

test('auditReport strictly strips clear text and outputs only metadata and pseudonym IDs', () => {
  assert.deepEqual(
    sanitizePseudonymIds(['[PATIENT_01]', 'Mustermann, Max', '[DATUM_01]', 'Geheim']),
    ['[DATUM_01]', '[PATIENT_01]']
  );

  const ev = createAuditEvent({
    type: 'pseudonymize',
    mode: 'hide',
    databaseName: 'Praxis_2026.xlsx',
    replacementCount: 3,
    newEntriesCount: 1,
    leakCount: 0,
    byCategory: { patient: 2, date: 1, time: 0, custom: 0 },
    pseudonymIds: ['[PATIENT_01]', 'Mustermann, Max', '[DATUM_01]'],
    fileFormat: 'xlsx',
    layoutPreserved: true,
    timestamp: '2026-12-20T10:00:00.000Z',
  });

  assert.deepEqual(ev.pseudonymIds, ['[DATUM_01]', '[PATIENT_01]']);

  const ctx = {
    databaseName: 'Praxis_2026.xlsx',
    stats: DEFAULT_REPLACEMENT_STATS,
    rulesActiveCount: 9,
    whitelistCount: 2,
    pinProtected: true,
    privateMode: false,
  };

  const singleTxt = buildSingleOperationReportText(ev, ctx);
  assert.ok(singleTxt.includes('KEINE Klartexte'));
  assert.ok(singleTxt.includes('[PATIENT_01]'));
  assert.ok(!singleTxt.includes('Mustermann'));

  const fullTxt = buildGdprReportText([ev], ctx);
  assert.ok(fullTxt.includes('DSGVO-PRÜFBERICHT'));
  assert.ok(!fullTxt.includes('Mustermann'));

  const json = buildAuditReportJson([ev], ctx);
  const parsed = JSON.parse(json);
  assert.equal(parsed.containsClearText, false);
  assert.ok(!json.includes('Mustermann'));
});

test('4-stage pipeline protects IBAN from Luhn partial match and detects German Tax ID, SVNR, eGK, Nachzug, and Restwort', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    detectIbans: true,
    detectTaxIds: true,
    detectSvnr: true,
    detectHealthIds: true,
    detectCreditCards: true,
    enableRestwortPass: true,
    enableRundlaufCheck: true,
    learnedTerms: ['Sonderprojekt-Alpha'],
  };
  const sample = [
    'IBAN DE89 3704 0044 0532 0130 00, Steuer-ID 86095742719, SVNR 12 150385 M 001, eGK A123456789.',
    'Patientin Vera Ostermann kam zu Sonderprojekt-Alpha. Später meldete sich Ostermann erneut.',
  ].join('\n');

  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, rules, '2026-12-22');

  assert.ok(res.outputText.includes('[IBAN_01]'));
  assert.ok(!res.outputText.includes('[KARTE_01]'));
  assert.ok(res.outputText.includes('[STEUER_ID_01]'));
  assert.ok(res.outputText.includes('[SVNR_01]'));
  assert.ok(res.outputText.includes('[EGK_01]'));
  assert.ok(res.outputText.includes('[NACHZUG_01]'));
  assert.ok(!res.outputText.includes('Ostermann'), 'Restwort pass must catch standalone surname Ostermann');
  assert.equal(res.rundlauf?.status, 'exakt');
  assert.equal(res.rundlauf?.safeToForward, true);
});

test('verifyRoundTrip detects exakt, wortlaut, and fehler states', () => {
  const ok = verifyRoundTrip('Termin am 04.11.2026.', 'Termin am [DATUM_01].', INITIAL_MAPPINGS);
  assert.equal(ok.status, 'exakt');
  assert.equal(ok.safeToForward, true);

  const wortlaut = verifyRoundTrip('Termin am\n04.11.2026.', 'Termin am [DATUM_01].', INITIAL_MAPPINGS);
  assert.equal(wortlaut.status, 'wortlaut');
  assert.equal(wortlaut.safeToForward, true);

  const broken = verifyRoundTrip('Termin am 04.11.2026.', 'Termin am [DATUM_99].', INITIAL_MAPPINGS);
  assert.equal(broken.status, 'fehler');
  assert.equal(broken.safeToForward, false);
});

test('checkCloudOutput (Regel 3) flags hallucinated placeholders and leaked PII', () => {
  const clean = checkCloudOutput('Antwort für [PATIENT_01] am [DATUM_01].', INITIAL_MAPPINGS);
  assert.equal(clean.safe, true);
  assert.deepEqual(clean.unknownPlaceholders, []);
  assert.deepEqual(clean.leakedPiiMatches, []);

  const unsafe = checkCloudOutput(
    'Antwort für [PATIENT_99] mit Kontakt test@beispiel.de und Steuer-ID 86095742719.',
    INITIAL_MAPPINGS
  );
  assert.equal(unsafe.safe, false);
  assert.deepEqual(unsafe.unknownPlaceholders, ['[PATIENT_99]']);
  assert.ok(unsafe.leakedPiiMatches.includes('test@beispiel.de'));
  assert.ok(unsafe.leakedPiiMatches.includes('86095742719'));
});

test('Vorlauf protects Personal-Nr. from phone regex partial match and preserves full address replacement', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    detectCaseIds: true,
    detectPhones: true,
    detectAddresses: true,
  };
  const sample =
    'Mitarbeiter Personal-Nr. 017612345678 wohnt in der Musterstraße 47, 82407 Wielenbach.';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, rules, '2026-12-25');

  assert.ok(res.outputText.includes('[AKTE_01]'));
  assert.ok(!res.outputText.includes('[TEL_01]'), 'Phone regex must not eat Personal-Nr. digits');
  assert.ok(res.outputText.includes('[ADRESSE_01]'));
  assert.ok(res.outputText.includes('[PLZ_ORT_01]'));
  assert.ok(!res.outputText.includes('Musterstraße'));
  assert.equal(res.rundlauf?.status, 'exakt');
});

test('Engine detects valid Luhn card & German KFZ plates while rejecting invalid Luhn numbers', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    detectCreditCards: true,
    detectLicensePlates: true,
  };
  const sample =
    'Karte gültig: 4532 0151 1283 0366, ungültig: 4532 0151 1283 0367. Fahrzeuge: B-XY 1234 und M-AB 99E.';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, rules, '2026-12-25');

  assert.ok(res.outputText.includes('[KARTE_01]'));
  assert.ok(!res.outputText.includes('[KARTE_02]'));
  assert.ok(res.outputText.includes('4532 0151 1283 0367'));
  assert.ok(res.outputText.includes('[KFZ_01]'));
  assert.ok(res.outputText.includes('[KFZ_02]'));
  assert.equal(res.rundlauf?.status, 'exakt');
});

test('Restwort pass respects whitelist and does not replace whitelisted surnames', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    enableRestwortPass: true,
    whitelist: ['Ostermann'],
  };
  const sample = 'Patientin Vera Ostermann erschien pünktlich. Rückfrage an Ostermann.';
  const res = pseudonymizeText(sample, INITIAL_MAPPINGS, rules, '2026-12-25');

  assert.ok(res.outputText.includes('[PATIENT_03]'));
  assert.ok(res.outputText.includes('Rückfrage an Ostermann.'));
});

test('pseudonymizeText is idempotent on already-pseudonymized output', () => {
  const rules = {
    ...DEFAULT_WINDOWS_CONFIG.rules,
    detectIbans: true,
    detectTaxIds: true,
    enableRestwortPass: true,
    enableRundlaufCheck: true,
  };
  const sample =
    'Frau Dr. Weber (Steuer-ID 86095742719, IBAN DE89 3704 0044 0532 0130 00) am 12.11.2026.';
  const first = pseudonymizeText(sample, INITIAL_MAPPINGS, rules, '2026-12-25');
  const second = pseudonymizeText(first.outputText, first.updatedEntries, rules, '2026-12-25');

  assert.equal(second.outputText, first.outputText);
  assert.equal(second.newlyAdded.length, 0);
  assert.equal(second.rundlauf?.status, 'exakt');
});




