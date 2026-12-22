import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidGermanHealthId,
  isValidGermanSvnr,
  isValidGermanTaxId,
  isValidIban,
  isValidLuhn,
} from './validators';

// All test values are strictly synthetic / fictional (Regel 6)

test('isValidIban validates German Mod-97 IBANs and rejects corrupted check digits', () => {
  // Official German example IBAN (Bundesbank / synthetic)
  assert.equal(isValidIban('DE89 3704 0044 0532 0130 00'), true);
  assert.equal(isValidIban('DE89370400440532013000'), true);
  assert.equal(isValidIban('DE00 3704 0044 0532 0130 00'), false);
  assert.equal(isValidIban('NOT_AN_IBAN'), false);
});

test('isValidLuhn validates synthetic card numbers and rejects invalid ones', () => {
  assert.equal(isValidLuhn('4532-0151-1283-0366'), true);
  assert.equal(isValidLuhn('4532 0151 1283 0367'), false);
  assert.equal(isValidLuhn('12345'), false);
});

test('isValidGermanTaxId validates 11-digit ISO 7064 German Steuer-ID', () => {
  // Official synthetic BMF test Steuer-ID
  assert.equal(isValidGermanTaxId('86095742719'), true);
  assert.equal(isValidGermanTaxId('86 095 742 719'), true);
  assert.equal(isValidGermanTaxId('86095742710'), false);
  assert.equal(isValidGermanTaxId('01234567890'), false);
});

test('isValidGermanSvnr validates synthetic 12-char German SVNR', () => {
  assert.equal(isValidGermanSvnr('12 150385 M 001'), true);
  assert.equal(isValidGermanSvnr('12150385M001'), true);
  assert.equal(isValidGermanSvnr('00150385M001'), false);
  assert.equal(isValidGermanSvnr('12999985M001'), false);
});

test('isValidGermanHealthId validates synthetic eGK Krankenversichertennummer', () => {
  assert.equal(isValidGermanHealthId('A123456789'), true);
  assert.equal(isValidGermanHealthId('1234567890'), false);
  assert.equal(isValidGermanHealthId('AB12345678'), false);
});
