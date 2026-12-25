import type {
  DetectionRules,
  DetectionStage,
  MappingCategory,
  MappingEntry,
  OutputCheckResult,
  ProcessResult,
  ReplacementMatch,
  RundlaufResult,
} from '../types/anondesk';
import {
  isValidGermanHealthId,
  isValidGermanSvnr,
  isValidGermanTaxId,
  isValidIban,
  isValidLuhn,
} from './validators';

const CATEGORY_PREFIX: Record<MappingCategory, string> = {
  patient: 'PATIENT',
  date: 'DATUM',
  time: 'ZEIT',
  custom: 'BEGRIFF',
};

const NON_NAME_WORDS = new Set([
  'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag',
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September',
  'Oktober', 'November', 'Dezember', 'Termin', 'Praxis', 'Klinik', 'Vortrag', 'Folie',
  'Gruppe', 'Bericht', 'Diagnose', 'Befund', 'Studie', 'Datum', 'Uhrzeit', 'Notiz',
  'Herr', 'Herrn', 'Frau', 'Patient', 'Patientin', 'Sehr', 'Geehrte', 'Hallo', 'Liebe',
  'Lieber', 'Bitte', 'Danke', 'Viele', 'Grüße', 'Freundliche', 'Zusammenfassung',
  'Auswertung', 'Nachbesprechung', 'Rückfragen', 'Empfehlungen', 'Fallbeispiel',
  'Sitzung', 'Terminnotiz', 'Therapie', 'Gespräch', 'Ergebnis', 'Vorschau',
  'Dokument', 'Anlage', 'Betreff', 'Hinweis', 'Achtung', 'Wichtig', 'Thema',
]);

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getNextPseudonym(
  entries: MappingEntry[],
  category: MappingCategory,
  customPrefix?: string
): string {
  const prefix = (customPrefix || CATEGORY_PREFIX[category]).toUpperCase();
  const pattern = new RegExp(`^\\[${escapeRegExp(prefix)}_(\\d+)\\]$`);
  let maxNum = 0;

  for (const entry of entries) {
    const match = entry.pseudonym.match(pattern);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (parsed > maxNum) maxNum = parsed;
    }
  }

  const nextNum = maxNum + 1;
  return `[${prefix}_${String(nextNum).padStart(2, '0')}]`;
}

function buildWhitelistSet(whitelist?: string[]): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(whitelist)) return set;
  for (const raw of whitelist) {
    const clean = raw.trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

function buildAliasLookup(
  entries: MappingEntry[],
  expandNameAliases: boolean,
  whitelistSet: Set<string>
): Map<string, { pseudonym: string; category: MappingCategory }> {
  const lookup = new Map<string, { pseudonym: string; category: MappingCategory }>();

  for (const entry of entries) {
    if (entry.status !== 'Aktiv') continue;
    const key = entry.clearText.trim();
    if (!key) continue;
    if (whitelistSet.has(key.toLowerCase())) continue;

    lookup.set(key, { pseudonym: entry.pseudonym, category: entry.category });

    if (expandNameAliases && entry.category === 'patient' && key.includes(',')) {
      const parts = key.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length === 2) {
        const [lastName, firstName] = parts;
        const fullName = `${firstName} ${lastName}`;
        if (!whitelistSet.has(fullName.toLowerCase()) && !lookup.has(fullName)) {
          lookup.set(fullName, { pseudonym: entry.pseudonym, category: 'patient' });
        }
        if (
          lastName.length >= 3 &&
          !NON_NAME_WORDS.has(lastName) &&
          !whitelistSet.has(lastName.toLowerCase()) &&
          !lookup.has(lastName)
        ) {
          lookup.set(lastName, { pseudonym: entry.pseudonym, category: 'patient' });
        }
      }
    }
  }

  return lookup;
}

function isAlreadyKnownPerson(
  candidate: string,
  lookup: Map<string, { pseudonym: string; category: MappingCategory }>
): boolean {
  const trimmed = candidate.trim();
  if (lookup.has(trimmed)) return true;

  // Check if stripped title version or surname is already mapped as a patient
  const withoutTitle = trimmed.replace(/^(?:(?:Prof\.|Dr\.)\s+)+/i, '').trim();
  if (withoutTitle && lookup.has(withoutTitle)) return true;

  const tokens = withoutTitle.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const reversed = `${tokens[tokens.length - 1]}, ${tokens[0]}`;
    if (lookup.has(reversed)) return true;
  }

  const lastToken = tokens[tokens.length - 1];
  if (lastToken && lookup.get(lastToken)?.category === 'patient') {
    return true;
  }

  return false;
}

export function pseudonymizeText(
  inputText: string,
  existingEntries: MappingEntry[],
  rules: DetectionRules,
  todayIso = new Date().toISOString().slice(0, 10)
): ProcessResult {
  if (!inputText) {
    return {
      outputText: '',
      updatedEntries: existingEntries,
      newlyAdded: [],
      replacements: [],
    };
  }

  const workingEntries = [...existingEntries];
  const newlyAdded: MappingEntry[] = [];
  const newClearTexts = new Set<string>();
  const stageByClearText = new Map<string, DetectionStage>();
  const whitelistSet = buildWhitelistSet(rules.whitelist);
  const protectedSpans: Array<{ start: number; end: number }> = [];

  const isInsideProtectedSpan = (start: number, end: number): boolean =>
    protectedSpans.some((span) => start >= span.start && end <= span.end);

  const registerIfMissing = (
    rawValue: string,
    category: MappingCategory,
    customPrefix?: string,
    stage: DetectionStage = 'engine'
  ): void => {
    const clean = rawValue.trim();
    if (!clean) return;
    if (whitelistSet.has(clean.toLowerCase())) return;
    if (!stageByClearText.has(clean)) {
      stageByClearText.set(clean, stage);
    }
    const activeLookup = buildAliasLookup(workingEntries, rules.expandNameAliases, whitelistSet);
    if (activeLookup.has(clean)) return;
    if (category === 'patient' && isAlreadyKnownPerson(clean, activeLookup)) return;

    const pseudonym = getNextPseudonym(workingEntries, category, customPrefix);
    const entry: MappingEntry = {
      id: `auto-${category}-${workingEntries.length + 1}-${Date.now()}`,
      category,
      clearText: clean,
      pseudonym,
      status: 'Aktiv',
      source: 'auto',
      createdAt: todayIso,
    };
    workingEntries.push(entry);
    newlyAdded.push(entry);
    newClearTexts.add(clean);
  };

  // ============================================================================
  // STUFE 1: VORLAUF (Longest-first exact/structured identifiers before engine)
  // Prevents partial-match leaks (e.g. phone eating case ID, Luhn eating IBAN,
  // PLZ breaking an address match).
  // ============================================================================

  // 1a. IBANs (Mod-97 validated, protected from Luhn credit card partial matches)
  if (rules.detectIbans) {
    const ibanRegex = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g;
    let m: RegExpExecArray | null;
    while ((m = ibanRegex.exec(inputText)) !== null) {
      const candidate = m[0].trim();
      if (isValidIban(candidate)) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(candidate, 'custom', 'IBAN', 'vorlauf');
      }
    }
  }

  // 1b. Case IDs, Aktenzeichen, Patienten-/Fall-/Versicherungs-/Personalnummern
  if (rules.detectCaseIds) {
    const caseIdRegex =
      /\b(?:(?:Aktenzeichen|Az\.?|AZ|Fall-?Nr\.?|Pat\.?-?Nr\.?|Patienten-?Nr\.?|Vers\.?-?Nr\.?|Kunden-?Nr\.?|Vorgangs-?Nr\.?|Personal-?Nr\.?)\s*:?\s*[A-Z0-9][A-Z0-9\-/.]{2,22})\b/g;
    let m: RegExpExecArray | null;
    while ((m = caseIdRegex.exec(inputText)) !== null) {
      protectedSpans.push({ start: m.index, end: m.index + m[0].length });
      registerIfMissing(m[0].trim(), 'custom', 'AKTE', 'vorlauf');
    }
  }

  // 1c. German street addresses and PLZ + City
  if (rules.detectAddresses) {
    const streetRegex =
      /\b(?:[A-ZÄÖÜ][a-zäöüß-]+(?:straße|strasse|str\.|weg|platz|allee|gasse|ring|damm|ufer|chaussee)|(?:Am|An der|Im|In der|Auf dem)\s+[A-ZÄÖÜ][a-zäöüß-]+)\s+\d{1,4}[a-zA-Z]?(?:\s*[-/]\s*\d{1,4}[a-zA-Z]?)?\b/g;
    let m: RegExpExecArray | null;
    while ((m = streetRegex.exec(inputText)) !== null) {
      protectedSpans.push({ start: m.index, end: m.index + m[0].length });
      registerIfMissing(m[0].trim(), 'custom', 'ADRESSE', 'vorlauf');
    }

    const plzCityRegex =
      /\b\d{5}\s+[A-ZÄÖÜ][a-zäöüß-]+(?:\s+(?:am|an der|im|in der|ob der)\s+[A-ZÄÖÜ][a-zäöüß-]+)?\b/g;
    while ((m = plzCityRegex.exec(inputText)) !== null) {
      const plz = m[0].trim();
      const cityPart = plz.replace(/^\d{5}\s+/, '').split(/\s+/)[0];
      if (!NON_NAME_WORDS.has(cityPart)) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(plz, 'custom', 'PLZ_ORT', 'vorlauf');
      }
    }
  }

  // 1d. User-defined custom regular expression rules
  if (Array.isArray(rules.customRegexRules) && rules.customRegexRules.length > 0) {
    for (const customRule of rules.customRegexRules) {
      if (!customRule.enabled || !customRule.pattern.trim()) continue;
      try {
        const regex = new RegExp(customRule.pattern, 'g');
        const safePrefix =
          customRule.prefix.trim().toUpperCase().replace(/[^A-Z0-9ÄÖÜ_]/g, '') || 'REGEX';
        let match: RegExpExecArray | null;
        let guard = 0;
        while ((match = regex.exec(inputText)) !== null && guard < 500) {
          guard++;
          const hit = match[0]?.trim();
          if (hit) {
            protectedSpans.push({ start: match.index, end: match.index + match[0].length });
            registerIfMissing(hit, customRule.category, safePrefix, 'vorlauf');
          }
          if (match[0] === '') {
            regex.lastIndex++;
          }
        }
      } catch {
        // Ignore invalid user regex without interrupting processing
      }
    }
  }

  // ============================================================================
  // STUFE 2: ENGINE (Validated German PII classes + structured patterns)
  // ============================================================================

  // 2a. German Steuer-ID (11 digits, ISO 7064 validated)
  if (rules.detectTaxIds) {
    const taxIdRegex = /\b[1-9]\d{10}\b|\b[1-9]\d{1}\s\d{3}\s\d{3}\s\d{3}\b/g;
    let m: RegExpExecArray | null;
    while ((m = taxIdRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      if (isValidGermanTaxId(m[0])) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(m[0].trim(), 'custom', 'STEUER_ID', 'engine');
      }
    }
  }

  // 2b. German Rentenversicherungsnummer (SVNR)
  if (rules.detectSvnr) {
    const svnrRegex = /\b\d{2}\s?(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])\d{2}\s?[A-Z]\s?\d{3}\b/g;
    let m: RegExpExecArray | null;
    while ((m = svnrRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      if (isValidGermanSvnr(m[0])) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(m[0].trim(), 'custom', 'SVNR', 'engine');
      }
    }
  }

  // 2c. German eGK Krankenversichertennummer ([A-Z]\d{9})
  if (rules.detectHealthIds) {
    const healthIdRegex = /\b[A-Z]\d{9}\b/g;
    let m: RegExpExecArray | null;
    while ((m = healthIdRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      if (isValidGermanHealthId(m[0])) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(m[0].trim(), 'custom', 'EGK', 'engine');
      }
    }
  }

  // 2d. Payment / Credit Cards (Luhn validated, never inside IBAN spans)
  if (rules.detectCreditCards) {
    const cardRegex = /\b(?:\d{4}[\s-]?){3}\d{1,7}\b/g;
    let m: RegExpExecArray | null;
    while ((m = cardRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      if (isValidLuhn(m[0])) {
        protectedSpans.push({ start: m.index, end: m.index + m[0].length });
        registerIfMissing(m[0].trim(), 'custom', 'KARTE', 'engine');
      }
    }
  }

  // 2e. German License Plates (KFZ-Kennzeichen)
  if (rules.detectLicensePlates) {
    const kfzRegex = /\b[A-ZÄÖÜ]{1,3}-[A-Z]{1,2}\s?\d{1,4}[EH]?\b/g;
    let m: RegExpExecArray | null;
    while ((m = kfzRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      registerIfMissing(m[0].trim(), 'custom', 'KFZ', 'engine');
    }
  }

  // 2f. Dates (TT.MM.JJJJ)
  if (rules.detectDates) {
    const dateMatches = inputText.match(/\b(?:0[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])\.\d{4}\b/g) ?? [];
    for (const d of dateMatches) {
      registerIfMissing(d, 'date', undefined, 'engine');
    }
  }

  // 2g. Times (HH:MM)
  if (rules.detectTimes) {
    const timeMatches = inputText.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? [];
    for (const t of timeMatches) {
      registerIfMissing(t, 'time', undefined, 'engine');
    }
  }

  // 2h. Emails
  if (rules.detectEmails) {
    const emailMatches = inputText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    for (const email of emailMatches) {
      registerIfMissing(email, 'custom', 'EMAIL', 'engine');
    }
  }

  // 2i. Phone numbers (German & international patterns, minimum 7 digits, outside protected spans)
  if (rules.detectPhones) {
    const phoneRegex = /(?:\+49|0049|0)[1-9][0-9\s\-/()]{5,18}[0-9]/g;
    let m: RegExpExecArray | null;
    while ((m = phoneRegex.exec(inputText)) !== null) {
      if (isInsideProtectedSpan(m.index, m.index + m[0].length)) continue;
      // Avoid eating the middle of space/hyphen-separated digit sequences (e.g. card numbers)
      const prefixSlice = inputText.slice(Math.max(0, m.index - 2), m.index);
      if (/\d[\s-]?$/.test(prefixSlice)) continue;
      const phone = m[0];
      const digitsOnly = phone.replace(/\D/g, '');
      if (digitsOnly.length >= 7 && !/^\d{2}\.\d{2}\.\d{4}$/.test(phone.trim())) {
        registerIfMissing(phone.trim(), 'custom', 'TEL', 'engine');
      }
    }
  }

  // 2j. Table names: "Nachname, Vorname"
  if (rules.detectTableNames) {
    const tableNameRegex = /\b([A-ZÄÖÜ][a-zäöüß-]{1,30},\s*[A-ZÄÖÜ][a-zäöüß-]{1,30})\b/g;
    let match: RegExpExecArray | null;
    while ((match = tableNameRegex.exec(inputText)) !== null) {
      const candidate = match[1].trim();
      const firstWord = candidate.split(',')[0].trim();
      if (!NON_NAME_WORDS.has(firstWord)) {
        registerIfMissing(candidate, 'patient', undefined, 'engine');
      }
    }
  }

  // 2k. Titled names in prose: "Herr Max Mustermann", "Frau Dr. Weber", "Patientin Anna Berger", "Prof. Hartmann"
  if (rules.detectTitledNames) {
    const salutationRegex =
      /\b(?:Herrn?|Frau|Patient(?:in)?)\s+((?:(?:Prof\.|Dr\.)\s+)*[A-ZÄÖÜ][a-zäöüß-]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = salutationRegex.exec(inputText)) !== null) {
      const coreName = m[1].trim();
      const words = coreName.split(/\s+/);
      if (words.every((w) => !NON_NAME_WORDS.has(w))) {
        registerIfMissing(coreName, 'patient', undefined, 'engine');
      }
    }

    const academicRegex =
      /\b((?:(?:Prof\.|Dr\.)\s+)+[A-ZÄÖÜ][a-zäöüß-]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+)?)/g;
    while ((m = academicRegex.exec(inputText)) !== null) {
      const coreName = m[1].trim();
      const words = coreName.replace(/^(?:(?:Prof\.|Dr\.)\s+)+/, '').split(/\s+/);
      if (words.every((w) => !NON_NAME_WORDS.has(w))) {
        registerIfMissing(coreName, 'patient', undefined, 'engine');
      }
    }
  }

  // ============================================================================
  // STUFE 3: NACHZUG (Human-approved / Active-Learning terms)
  // ============================================================================
  if (Array.isArray(rules.learnedTerms) && rules.learnedTerms.length > 0) {
    for (const term of rules.learnedTerms) {
      const clean = term.trim();
      if (clean && inputText.includes(clean)) {
        registerIfMissing(clean, 'custom', 'NACHZUG', 'nachzug');
      }
    }
  }

  // ============================================================================
  // STUFE 4: RESTWORT (Catch leftover surname fragments from detected patient names)
  // ============================================================================
  const finalLookup = buildAliasLookup(workingEntries, rules.expandNameAliases, whitelistSet);
  if (rules.enableRestwortPass !== false) {
    for (const entry of workingEntries) {
      if (entry.status !== 'Aktiv' || entry.category !== 'patient') continue;
      const clean = entry.clearText.replace(/^(?:(?:Prof\.|Dr\.)\s+)+/i, '').trim();
      if (!clean || clean.includes(',')) continue;
      const tokens = clean.split(/\s+/).filter(Boolean);
      if (tokens.length >= 2) {
        const surname = tokens[tokens.length - 1];
        if (
          surname.length >= 4 &&
          !NON_NAME_WORDS.has(surname) &&
          !whitelistSet.has(surname.toLowerCase()) &&
          !finalLookup.has(surname)
        ) {
          finalLookup.set(surname, { pseudonym: entry.pseudonym, category: 'patient' });
          stageByClearText.set(surname, 'restwort');
        }
      }
    }
  }

  // Single-pass longest-first replacement
  const sortedKeys = Array.from(finalLookup.keys()).sort((a, b) => b.length - a.length);

  if (sortedKeys.length === 0) {
    return {
      outputText: inputText,
      updatedEntries: workingEntries,
      newlyAdded,
      replacements: [],
      rundlauf:
        rules.enableRundlaufCheck !== false
          ? { status: 'exakt', label: 'zeichengenau', safeToForward: true }
          : undefined,
    };
  }

  const combinedRegex = new RegExp(
    sortedKeys.map((k) => escapeRegExp(k)).join('|'),
    'g'
  );

  const replacements: ReplacementMatch[] = [];
  const outputText = inputText.replace(combinedRegex, (matched) => {
    const info = finalLookup.get(matched);
    if (!info) return matched;
    replacements.push({
      original: matched,
      replacement: info.pseudonym,
      category: info.category,
      isNew: newClearTexts.has(matched),
      stage: stageByClearText.get(matched) ?? 'vorlauf',
    });
    return info.pseudonym;
  });

  const rundlauf =
    rules.enableRundlaufCheck !== false
      ? replacements.length === 0
        ? { status: 'exakt' as const, label: 'zeichengenau' as const, safeToForward: true }
        : verifyRoundTrip(
            inputText,
            outputText,
            workingEntries,
            rules.expandNameAliases,
            whitelistSet,
            finalLookup
          )
      : undefined;

  return {
    outputText,
    updatedEntries: workingEntries,
    newlyAdded,
    replacements,
    rundlauf,
  };
}

/**
 * 3-state round-trip verification (Rundlauf) ported from kuckuck-privacy-bridge:
 * - 'exakt' (zeichengenau): character-exact match (or canonical alias match)
 * - 'wortlaut' (im Wortlaut): only line breaks/whitespace inside replaced values differ
 * - 'fehler' (weicht ab): mapping is broken — do not forward
 */
export function verifyRoundTrip(
  originalText: string,
  pseudonymizedText: string,
  entries: MappingEntry[],
  expandNameAliases = true,
  whitelistSet?: Set<string>,
  aliasLookupOverride?: Map<string, { pseudonym: string; category: MappingCategory }>
): RundlaufResult {
  const restored = depseudonymizeText(pseudonymizedText, entries).outputText;
  if (restored === originalText) {
    return { status: 'exakt', label: 'zeichengenau', safeToForward: true };
  }

  // Normalize known alias canonicalizations (e.g. "Max Mustermann" -> "Mustermann, Max", or Restwort surname)
  const aliasMap =
    aliasLookupOverride ?? buildAliasLookup(entries, expandNameAliases, whitelistSet ?? new Set());
  const canonicalByPseudo = new Map<string, string>();
  for (const entry of entries) {
    if (entry.status === 'Aktiv' && !canonicalByPseudo.has(entry.pseudonym)) {
      canonicalByPseudo.set(entry.pseudonym, entry.clearText.trim());
    }
  }

  let canonicalOriginal = originalText;
  const sortedAliases = Array.from(aliasMap.keys()).sort((a, b) => b.length - a.length);
  if (sortedAliases.length > 0) {
    const re = new RegExp(sortedAliases.map((k) => escapeRegExp(k)).join('|'), 'g');
    canonicalOriginal = originalText.replace(re, (m) => {
      const info = aliasMap.get(m);
      return (info && canonicalByPseudo.get(info.pseudonym)) || m;
    });
  }

  if (restored === canonicalOriginal) {
    return { status: 'exakt', label: 'zeichengenau', safeToForward: true };
  }

  const normalizeWs = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (normalizeWs(restored) === normalizeWs(canonicalOriginal)) {
    return {
      status: 'wortlaut',
      label: 'im Wortlaut',
      safeToForward: true,
      details: 'Nur Zeilenumbrüche oder Leerzeichen innerhalb ersetzter Werte weichen ab.',
    };
  }

  return {
    status: 'fehler',
    label: 'weicht ab',
    safeToForward: false,
    details: 'Rückübersetzung weicht vom Original ab — Zuordnung prüfen, nicht weitergeben.',
  };
}

/**
 * Regel 3 (PseudosGuard / REGELN.md): Inspect cloud model output before display/forwarding
 * for unknown/hallucinated placeholders and un-pseudonymized PII leaks.
 */
export function checkCloudOutput(
  cloudResponseText: string,
  entries: MappingEntry[]
): OutputCheckResult {
  const activePseudos = new Set(
    entries.filter((e) => e.status === 'Aktiv').map((e) => e.pseudonym.trim())
  );
  const unknownPlaceholders = new Set<string>();
  const tokenRegex = /\[[A-Z0-9ÄÖÜ_]+_\d+\]/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(cloudResponseText)) !== null) {
    if (!activePseudos.has(m[0])) {
      unknownPlaceholders.add(m[0]);
    }
  }

  const leakedPiiMatches = new Set<string>();
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  while ((m = emailRegex.exec(cloudResponseText)) !== null) {
    leakedPiiMatches.add(m[0]);
  }
  const ibanRegex = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g;
  while ((m = ibanRegex.exec(cloudResponseText)) !== null) {
    if (isValidIban(m[0])) leakedPiiMatches.add(m[0]);
  }
  const taxRegex = /\b[1-9]\d{10}\b/g;
  while ((m = taxRegex.exec(cloudResponseText)) !== null) {
    if (isValidGermanTaxId(m[0])) leakedPiiMatches.add(m[0]);
  }

  const unknownList = Array.from(unknownPlaceholders);
  const leakedList = Array.from(leakedPiiMatches);
  return {
    safe: unknownList.length === 0 && leakedList.length === 0,
    unknownPlaceholders: unknownList,
    leakedPiiMatches: leakedList,
  };
}

export function depseudonymizeText(
  inputText: string,
  entries: MappingEntry[]
): ProcessResult {
  if (!inputText) {
    return {
      outputText: '',
      updatedEntries: entries,
      newlyAdded: [],
      replacements: [],
    };
  }

  const reverseLookup = new Map<string, MappingEntry>();
  for (const entry of entries) {
    if (entry.status !== 'Aktiv') continue;
    const pseudo = entry.pseudonym.trim();
    if (pseudo && !reverseLookup.has(pseudo)) {
      reverseLookup.set(pseudo, entry);
    }
  }

  const sortedPseudos = Array.from(reverseLookup.keys()).sort((a, b) => b.length - a.length);
  if (sortedPseudos.length === 0) {
    return {
      outputText: inputText,
      updatedEntries: entries,
      newlyAdded: [],
      replacements: [],
    };
  }

  const combinedRegex = new RegExp(
    sortedPseudos.map((p) => escapeRegExp(p)).join('|'),
    'g'
  );

  const replacements: ReplacementMatch[] = [];
  const outputText = inputText.replace(combinedRegex, (matched) => {
    const entry = reverseLookup.get(matched);
    if (!entry) return matched;
    replacements.push({
      original: matched,
      replacement: entry.clearText,
      category: entry.category,
      isNew: false,
    });
    return entry.clearText;
  });

  return {
    outputText,
    updatedEntries: entries,
    newlyAdded: [],
    replacements,
  };
}

/**
 * Finds remaining potentially sensitive proper names or institutions in pseudonymized output
 * (e.g. untitled "Lisa Meier" or "Klinikum Burgenlandkreis") so the UI can highlight them as
 * clickable one-click suggestions without causing false-positive automatic replacements.
 */
export function detectSuspiciousTerms(
  pseudonymizedText: string,
  whitelist?: string[]
): string[] {
  if (!pseudonymizedText.trim()) return [];
  const found = new Set<string>();
  const whitelistSet = buildWhitelistSet(whitelist);

  // Strip existing placeholders before scanning so we never flag them
  const cleaned = pseudonymizedText.replace(/\[[A-Z0-9ÄÖÜ_]+_\d+\]/g, ' ');

  // 1. Capitalized two-word proper names or organizations (e.g. "Lisa Meier", "Klinikum Mitte")
  const twoWordRegex =
    /\b([A-ZÄÖÜ][a-zäöüß-]{2,24}\s+[A-ZÄÖÜ][a-zäöüß-]{2,24}(?:\s+(?:GmbH|AG|UG|e\.V\.|OHG|KG))?)\b/g;
  let m: RegExpExecArray | null;
  while ((m = twoWordRegex.exec(cleaned)) !== null) {
    const phrase = m[1].trim();
    if (whitelistSet.has(phrase.toLowerCase())) continue;
    const parts = phrase.split(/\s+/);
    if (parts.every((p) => !NON_NAME_WORDS.has(p) && !whitelistSet.has(p.toLowerCase()))) {
      found.add(phrase);
    }
  }

  // 2. Single-word organization / clinic / company suffixes (e.g. "Universitätsklinikum", "Sonnenpraxis")
  const orgRegex =
    /\b([A-ZÄÖÜ][a-zäöüß-]+(?:klinik(?:um)?|krankenhaus|praxis|zentrum|institut|kanzlei|stiftung|verband))\b/g;
  while ((m = orgRegex.exec(cleaned)) !== null) {
    const word = m[1].trim();
    if (!NON_NAME_WORDS.has(word) && !whitelistSet.has(word.toLowerCase()) && word.length >= 8) {
      const covered = Array.from(found).some((existing) => existing.includes(word));
      if (!covered) found.add(word);
    }
  }

  return Array.from(found).sort((a, b) => b.length - a.length);
}

export interface PotentialLeak {
  term: string;
  reason: 'name' | 'contact' | 'fragment';
}

/**
 * Checks pseudonymized output before copying or exporting for possible clear-text leaks:
 * remaining untitled names/clinics, unmasked emails/IBANs/phones, or partial patient name fragments.
 */
export function detectPotentialLeaks(
  pseudonymizedText: string,
  entries: MappingEntry[],
  rules: DetectionRules,
  dismissed: string[] = []
): PotentialLeak[] {
  if (!pseudonymizedText.trim()) return [];
  const whitelistSet = buildWhitelistSet(rules.whitelist);
  const dismissedSet = new Set(dismissed.map((d) => d.toLowerCase()));
  const seen = new Set<string>();
  const leaks: PotentialLeak[] = [];

  const pushLeak = (term: string, reason: PotentialLeak['reason']) => {
    const clean = term.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key) || whitelistSet.has(key) || dismissedSet.has(key)) return;
    seen.add(key);
    leaks.push({ term: clean, reason });
  };

  // 1. Suspicious unmasked names & clinics
  for (const term of detectSuspiciousTerms(pseudonymizedText, rules.whitelist)) {
    pushLeak(term, 'name');
  }

  // 2. Unmasked emails / IBANs / phone numbers (e.g. if a rule was turned off)
  const cleaned = pseudonymizedText.replace(/\[[A-Z0-9ÄÖÜ_]+_\d+\]/g, ' ');
  const emails = cleaned.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  for (const e of emails) pushLeak(e, 'contact');

  const ibans = cleaned.match(/\b[A-Z]{2}\d{2}(?:\s?\d{4}){3,5}(?:\s?\d{1,4})?\b/g) ?? [];
  for (const iban of ibans) pushLeak(iban, 'contact');

  const phones = cleaned.match(/(?:\+49|0049|0)[1-9][0-9\s\-/()]{5,18}[0-9]/g) ?? [];
  for (const ph of phones) {
    const digits = ph.replace(/\D/g, '');
    if (digits.length >= 7 && !/^\d{2}\.\d{2}\.\d{4}$/.test(ph.trim())) {
      pushLeak(ph, 'contact');
    }
  }

  // 3. Partial fragments of active patient names (e.g. standalone first name "Max" / "Erika" >= 4 chars)
  for (const entry of entries) {
    if (entry.status !== 'Aktiv' || entry.category !== 'patient') continue;
    const rawParts = entry.clearText
      .replace(/^(?:(?:Prof\.|Dr\.)\s+)+/i, '')
      .split(/[\s,]+/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 4 && !NON_NAME_WORDS.has(p));

    for (const part of rawParts) {
      if (whitelistSet.has(part.toLowerCase())) continue;
      const partRe = new RegExp(`\\b${escapeRegExp(part)}\\b`, 'i');
      if (partRe.test(cleaned)) {
        pushLeak(part, 'fragment');
      }
    }
  }

  return leaks;
}

export interface DiffSegment {
  kind: 'equal' | 'replaced';
  text?: string;
  before?: string;
  after?: string;
}

/**
 * Produces exact inline Vorher -> Nachher diff segments for the Ergebnis-Vorschau comparison view.
 */
export function buildInlineDiffSegments(
  sourceText: string,
  mode: 'hide' | 'show',
  entries: MappingEntry[],
  rules: DetectionRules
): DiffSegment[] {
  if (!sourceText) return [];
  const whitelistSet = buildWhitelistSet(rules.whitelist);
  const replacementMap = new Map<string, string>();

  if (mode === 'hide') {
    const lookup = buildAliasLookup(entries, rules.expandNameAliases, whitelistSet);
    for (const [k, v] of lookup.entries()) {
      replacementMap.set(k, v.pseudonym);
    }
  } else {
    for (const entry of entries) {
      if (entry.status !== 'Aktiv') continue;
      const pseudo = entry.pseudonym.trim();
      if (pseudo && !replacementMap.has(pseudo)) {
        replacementMap.set(pseudo, entry.clearText);
      }
    }
  }

  const keys = Array.from(replacementMap.keys()).sort((a, b) => b.length - a.length);
  if (keys.length === 0) {
    return [{ kind: 'equal', text: sourceText }];
  }

  const combined = new RegExp(`(${keys.map((k) => escapeRegExp(k)).join('|')})`, 'g');
  const segments: DiffSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = combined.exec(sourceText)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'equal', text: sourceText.slice(lastIndex, match.index) });
    }
    const before = match[0];
    const after = replacementMap.get(before) ?? before;
    segments.push({ kind: 'replaced', before, after });
    lastIndex = match.index + before.length;
  }

  if (lastIndex < sourceText.length) {
    segments.push({ kind: 'equal', text: sourceText.slice(lastIndex) });
  }

  return segments;
}

export interface RegexTestResult {
  valid: boolean;
  error?: string;
  matches: string[];
  previewText: string;
}

export function testCustomRegexRule(
  pattern: string,
  prefix: string,
  sampleText: string
): RegexTestResult {
  if (!pattern.trim()) {
    return { valid: false, error: 'Bitte ein Regex-Muster eingeben.', matches: [], previewText: sampleText };
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, 'g');
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Ungültiger regulärer Ausdruck.',
      matches: [],
      previewText: sampleText,
    };
  }

  const safePrefix = prefix.trim().toUpperCase().replace(/[^A-Z0-9ÄÖÜ_]/g, '') || 'REGEX';
  const matchToPseudo = new Map<string, string>();
  const matches: string[] = [];
  let counter = 0;

  const previewText = sampleText.replace(regex, (hit) => {
    if (!hit) return hit;
    matches.push(hit);
    let pseudo = matchToPseudo.get(hit);
    if (!pseudo) {
      counter++;
      pseudo = `[${safePrefix}_${String(counter).padStart(2, '0')}]`;
      matchToPseudo.set(hit, pseudo);
    }
    return pseudo;
  });

  return { valid: true, matches, previewText };
}

