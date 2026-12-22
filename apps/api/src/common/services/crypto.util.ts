import * as crypto from 'crypto';
import { JsonValue } from '@smart-lms/shared';

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export interface EncryptedSettingEnvelope extends EncryptedPayload {
  __aes256gcm: true;
}

export function resolveSettingsEncryptionKey(): string {
  return (
    process.env.SETTINGS_ENCRYPTION_KEY ??
    process.env.TOTP_ENCRYPTION_KEY ??
    'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
  );
}

export function isEncryptedSettingEnvelope(val: unknown): val is EncryptedSettingEnvelope {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const obj = val as Record<string, unknown>;
  return (
    obj.__aes256gcm === true &&
    typeof obj.ciphertext === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.authTag === 'string'
  );
}

export function encryptSettingSecretPayload(
  valueJson: JsonValue,
  rawKeyMaterial: string = resolveSettingsEncryptionKey(),
): EncryptedSettingEnvelope {
  const serialized = JSON.stringify(valueJson);
  const enc = encryptAes256Gcm(serialized, rawKeyMaterial);
  return {
    __aes256gcm: true,
    ciphertext: enc.ciphertext,
    iv: enc.iv,
    authTag: enc.authTag,
  };
}

export function decryptSettingSecretPayload(
  storedJson: unknown,
  rawKeyMaterial: string = resolveSettingsEncryptionKey(),
): JsonValue {
  if (isEncryptedSettingEnvelope(storedJson)) {
    const plaintext = decryptAes256Gcm(
      {
        ciphertext: storedJson.ciphertext,
        iv: storedJson.iv,
        authTag: storedJson.authTag,
      },
      rawKeyMaterial,
    );
    return JSON.parse(plaintext) as JsonValue;
  }
  return (storedJson ?? null) as JsonValue;
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function deriveAes256Key(rawKeyMaterial: string): Buffer {
  const trimmed = rawKeyMaterial.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function encryptAes256Gcm(plaintext: string, rawKeyMaterial: string): EncryptedPayload {
  const key = deriveAes256Key(rawKeyMaterial);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('hex'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
  };
}

export function decryptAes256Gcm(payload: EncryptedPayload, rawKeyMaterial: string): string {
  const key = deriveAes256Key(rawKeyMaterial);
  const iv = Buffer.from(payload.iv, 'hex');
  const authTag = Buffer.from(payload.authTag, 'hex');
  const encrypted = Buffer.from(payload.ciphertext, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateRandomHex(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function maskSecretString(secret: string): string {
  if (!secret || secret.length <= 4) {
    return '********';
  }
  return `********${secret.slice(-4)}`;
}

export function maskSecretJson(value: JsonValue): JsonValue {
  if (typeof value === 'string') {
    return maskSecretString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskSecretJson(item));
  }
  if (value !== null && typeof value === 'object') {
    const result: { [key: string]: JsonValue } = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = maskSecretJson(v);
    }
    return result;
  }
  return value;
}
