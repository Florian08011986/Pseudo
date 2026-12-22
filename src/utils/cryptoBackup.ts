import type { DatabaseProfile } from '../types/anondesk';

interface EncryptedBackupEnvelope {
  format: 'florians-pseudo-backup-v1' | 'anondesk-backup-v1';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-GCM-256';
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt: string;
}

const PBKDF2_ITERATIONS = 200000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptDatabasesBackup(
  databases: DatabaseProfile[],
  password: string
): Promise<string> {
  if (password.length < 6) {
    throw new Error('Das Passwort muss mindestens 6 Zeichen lang sein.');
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt);

  const plaintext = new TextEncoder().encode(JSON.stringify({ databases }));
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plaintext
  );

  const envelope: EncryptedBackupEnvelope = {
    format: 'florians-pseudo-backup-v1',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-GCM-256',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    createdAt: new Date().toISOString(),
  };

  return JSON.stringify(envelope, null, 2);
}

export async function decryptDatabasesBackup(
  rawJson: string,
  password: string
): Promise<DatabaseProfile[]> {
  let envelope: EncryptedBackupEnvelope;
  try {
    envelope = JSON.parse(rawJson) as EncryptedBackupEnvelope;
  } catch {
    throw new Error('Ungültiges Backup-Dateiformat.');
  }

  if (
    (envelope.format !== 'florians-pseudo-backup-v1' && envelope.format !== 'anondesk-backup-v1') ||
    !envelope.salt ||
    !envelope.iv ||
    !envelope.ciphertext
  ) {
    throw new Error("Diese Datei ist kein gültiges Florian's-Pseudonymisierer-Backup.");
  }

  try {
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    const key = await deriveAesKey(password, salt);

    const decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    const decoded = JSON.parse(new TextDecoder().decode(decryptedBuffer)) as {
      databases?: DatabaseProfile[];
    };

    if (!Array.isArray(decoded.databases) || decoded.databases.length === 0) {
      throw new Error('Backup enthält keine Datenbanken.');
    }
    return decoded.databases;
  } catch {
    throw new Error('Entschlüsselung fehlgeschlagen — falsches Passwort oder beschädigte Datei.');
  }
}

const PIN_PBKDF2_ITERATIONS = 120000;

async function derivePinDigest(pin: string, salt: Uint8Array): Promise<string> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PIN_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return bytesToBase64(new Uint8Array(bits));
}

export async function hashPin(pin: string): Promise<{ hash: string; salt: string }> {
  const clean = pin.trim();
  if (clean.length < 4) {
    throw new Error('Die PIN muss mindestens 4 Zeichen lang sein.');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePinDigest(clean, salt);
  return { hash, salt: bytesToBase64(salt) };
}

export async function verifyPin(pin: string, expectedHash: string, saltB64: string): Promise<boolean> {
  try {
    const salt = base64ToBytes(saltB64);
    const actualHash = await derivePinDigest(pin.trim(), salt);
    if (actualHash.length !== expectedHash.length) return false;
    let diff = 0;
    for (let i = 0; i < actualHash.length; i++) {
      diff |= actualHash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}
