/**
 * Mathematical and structural PII validators ported from PseudosGuard (Validators.kt)
 * and kuckuck-privacy-bridge to eliminate false positives (e.g. Luhn hits inside IBANs).
 */

/**
 * Validates an International Bank Account Number (ISO 13616 Mod-97).
 */
export function isValidIban(iban: string): boolean {
  const clean = iban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(clean)) return false;

  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let numeric = '';
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      numeric += String(code - 55);
    } else {
      numeric += rearranged[i];
    }
  }

  // Compute mod 97 iteratively to avoid floating-point overflow
  let remainder = 0;
  for (let i = 0; i < numeric.length; i++) {
    remainder = (remainder * 10 + (numeric.charCodeAt(i) - 48)) % 97;
  }
  return remainder === 1;
}

/**
 * Validates a payment card number using the Luhn algorithm (13–19 digits).
 */
export function isValidLuhn(value: string): boolean {
  const clean = value.replace(/[\s-]+/g, '');
  if (!/^\d{13,19}$/.test(clean)) return false;

  let sum = 0;
  let shouldDouble = false;

  for (let i = clean.length - 1; i >= 0; i--) {
    let digit = clean.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

/**
 * Validates a German Steuer-ID (11 digits, ISO 7064 Mod 11,10 check digit).
 * First digit must be 1–9; among the first 10 digits, either one digit appears twice
 * (and one is missing) or one digit appears three times (and two are missing).
 */
export function isValidGermanTaxId(value: string): boolean {
  const clean = value.replace(/[\s-]+/g, '');
  if (!/^[1-9]\d{10}$/.test(clean)) return false;

  const counts = new Map<string, number>();
  for (let i = 0; i < 10; i++) {
    const ch = clean[i];
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  const freqValues = Array.from(counts.values());
  const hasDouble = freqValues.filter((c) => c === 2).length === 1 && freqValues.every((c) => c <= 2);
  const hasTriple = freqValues.filter((c) => c === 3).length === 1 && freqValues.every((c) => c <= 3);
  if (!hasDouble && !hasTriple) return false;

  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (Number(clean[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let checkDigit = 11 - product;
  if (checkDigit === 10) checkDigit = 0;
  return checkDigit === Number(clean[10]);
}

/**
 * Validates a German Rentenversicherungsnummer / SVNR (12 chars: DD DDMMYY L NN C).
 */
export function isValidGermanSvnr(value: string): boolean {
  const clean = value.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^\d{2}(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])\d{2}[A-Z]\d{3}$/.test(clean)) {
    return false;
  }
  const areaCode = Number(clean.slice(0, 2));
  if (areaCode < 2 || areaCode > 89) return false;
  return true;
}

/**
 * Validates a German eGK Krankenversichertennummer (1 uppercase letter + 9 digits).
 */
export function isValidGermanHealthId(value: string): boolean {
  const clean = value.replace(/[\s-]+/g, '').toUpperCase();
  return /^[A-Z]\d{9}$/.test(clean);
}
