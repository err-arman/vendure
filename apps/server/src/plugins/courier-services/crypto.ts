import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function encryptCourierCredentials(value: string, rawKey: string): string {
  const key = parseEncryptionKey(rawKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map(part => part.toString('hex')).join(':');
}

export function decryptCourierCredentials(value: string, rawKey: string): string {
  const [ivHex, tagHex, ciphertextHex] = value.split(':');
  if (!ivHex || !tagHex || !ciphertextHex) {
    throw new Error('Stored courier credentials are invalid');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    parseEncryptionKey(rawKey),
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}

function parseEncryptionKey(rawKey: string): Buffer {
  if (!/^[\da-f]{64}$/i.test(rawKey)) {
    throw new Error(
      'COURIER_CREDENTIALS_ENCRYPTION_KEY must be a 64-character hexadecimal key',
    );
  }
  return Buffer.from(rawKey, 'hex');
}
