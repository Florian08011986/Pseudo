import type {
  DetectionRules,
  MappingCategory,
  MappingEntry,
  ProcessResult,
  ReplacementMatch,
} from '../types/anondesk';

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
  const whitelistSet = buildWhitelistSet(rules.whitelist);

  const registerIfMissing = (
    rawValue: string,
    category: MappingCategory,
    customPrefix?: string
  ): void => {
    const clean = rawValue.trim();
    if (!clean) return;
    if (whitelistSet.has(clean.toLowerCase())) return;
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

  // 1. Dates (TT.MM.JJJJ)
  if (rules.detectDates) {
    const dateMatches = inputText.match(/\b(?:0[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])\.\d{4}\b/g) ?? [];
    for (const d of dateMatches) {
      registerIfMissing(d, 'date');
    }
  }

  // 2. Times (HH:MM)
  if (rules.detectTimes) {
    const timeMatches = inputText.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? [];
    for (const t of timeMatches) {
      registerIfMissing(t, 'time');
    }
  }

  // 3. Emails
  if (rules.detectEmails) {
    const emailMatches = inputText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    for (const email of emailMatches) {
      registerIfMissing(email, 'custom', 'EMAIL');
    }
  }

  // 4. IBANs
  if (rules.detectIbans) {
    const ibanMatches = inputText.match(/\b[A-Z]{2}\d{2}(?:\s?\d{4}){3,5}(?:\s?\d{1,4})?\b/g) ?? [];
    for (const iban of ibanMatches) {
      registerIfMissing(iban, 'custom', 'IBAN');
    }
  }

  // 5. Phone numbers (German & international patterns, minimum 7 digits)
  if (rules.detectPhones) {
    const phoneRegex = /(?:\+49|0049|0)[1-9][0-9\s\-/()]{5,18}[0-9]/g;
    const phoneMatches = inputText.match(phoneRegex) ?? [];
    for (const phone of phoneMatches) {
      const digitsOnly = phone.replace(/\D/g, '');
      // Avoid matching dates or short codes
      if (digitsOnly.length >= 7 && !/^\d{2}\.\d{2}\.\d{4}$/.test(phone.trim())) {
        registerIfMissing(phone.trim(), 'custom', 'TEL');
      }
    }
  }

  // 5b. Case IDs, Aktenzeichen, Patienten-/Fall-/Versicherungsnummern
  if (rules.detectCaseIds) {
    const caseIdRegex =
      /\b(?:(?:Aktenzeichen|Az\.?|AZ|Fall-?Nr\.?|Pat\.?-?Nr\.?|Patienten-?Nr\.?|Vers\.?-?Nr\.?|Kunden-?Nr\.?|Vorgangs-?Nr\.?)\s*:?\s*[A-Z0-9][A-Z0-9\-/.]{2,22})\b/g;
    const caseMatches = inputText.match(caseIdRegex) ?? [];
    for (const cid of caseMatches) {
      registerIfMissing(cid.trim(), 'custom', 'AKTE');
    }
  }

  // 5c. German street addresses and PLZ + City
  if (rules.detectAddresses) {
    const streetRegex =
      /\b(?:[A-ZÄÖÜ][a-zäöüß-]+(?:straße|strasse|str\.|weg|platz|allee|gasse|ring|damm|ufer|chaussee)|(?:Am|An der|Im|In der|Auf dem)\s+[A-ZÄÖÜ][a-zäöüß-]+)\s+\d{1,4}[a-zA-Z]?(?:\s*[-/]\s*\d{1,4}[a-zA-Z]?)?\b/g;
    const streetMatches = inputText.match(streetRegex) ?? [];
    for (const street of streetMatches) {
      registerIfMissing(street.trim(), 'custom', 'ADRESSE');
    }

    const plzCityRegex =
      /\b\d{5}\s+[A-ZÄÖÜ][a-zäöüß-]+(?:\s+(?:am|an der|im|in der|ob der)\s+[A-ZÄÖÜ][a-zäöüß-]+)?\b/g;
    const plzMatches = inputText.match(plzCityRegex) ?? [];
    for (const plz of plzMatches) {
      const cityPart = plz.replace(/^\d{5}\s+/, '').split(/\s+/)[0];
      if (!NON_NAME_WORDS.has(cityPart)) {
        registerIfMissing(plz.trim(), 'custom', 'PLZ_ORT');
      }
    }
  }

  // 6. Table names: "Nachname, Vorname"
  if (rules.detectTableNames) {
    const tableNameRegex = /\b([A-ZÄÖÜ][a-zäöüß-]{1,30},\s*[A-ZÄÖÜ][a-zäöüß-]{1,30})\b/g;
    let match: RegExpExecArray | null;
    while ((match = tableNameRegex.exec(inputText)) !== null) {
      const candidate = match[1].trim();
      const firstWord = candidate.split(',')[0].trim();
      if (!NON_NAME_WORDS.has(firstWord)) {
        registerIfMissing(candidate, 'patient');
      }
    }
  }

  // 7. Titled names in prose: "Herr Max Mustermann", "Frau Dr. Weber", "Patientin Anna Berger", "Prof. Hartmann"
  if (rules.detectTitledNames) {
    const salutationRegex =
      /\b(?:Herrn?|Frau|Patient(?:in)?)\s+((?:(?:Prof\.|Dr\.)\s+)*[A-ZÄÖÜ][a-zäöüß-]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = salutationRegex.exec(inputText)) !== null) {
      const coreName = m[1].trim();
      const words = coreName.split(/\s+/);
      if (words.every((w) => !NON_NAME_WORDS.has(w))) {
        registerIfMissing(coreName, 'patient');
      }
    }

    const academicRegex =
      /\b((?:(?:Prof\.|Dr\.)\s+)+[A-ZÄÖÜ][a-zäöüß-]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+)?)/g;
    while ((m = academicRegex.exec(inputText)) !== null) {
      const coreName = m[1].trim();
      const words = coreName.replace(/^(?:(?:Prof\.|Dr\.)\s+)+/, '').split(/\s+/);
      if (words.every((w) => !NON_NAME_WORDS.has(w))) {
        registerIfMissing(coreName, 'patient');
      }
    }
  }

  // 7b. User-defined custom regular expression rules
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
            registerIfMissing(hit, customRule.category, safePrefix);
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

  // 8. Build final alias lookup and perform single-pass longest-first replacement
  const finalLookup = buildAliasLookup(workingEntries, rules.expandNameAliases, whitelistSet);
  const sortedKeys = Array.from(finalLookup.keys()).sort((a, b) => b.length - a.length);

  if (sortedKeys.length === 0) {
    return {
      outputText: inputText,
      updatedEntries: workingEntries,
      newlyAdded,
      replacements: [],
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
    });
    return info.pseudonym;
  });

  return {
    outputText,
    updatedEntries: workingEntries,
    newlyAdded,
    replacements,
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

