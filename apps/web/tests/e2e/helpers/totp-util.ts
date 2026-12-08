import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Locator, Page } from '@playwright/test';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character: ${ch}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(output);
}

/**
 * Pure Node crypto RFC 6238 TOTP generator (SHA-1, 6 digits, 30s step).
 */
export function computeRfc6238Totp(base32Secret: string, timestampMs = Date.now()): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);

  const otp = binary % 1_000_000;
  return String(otp).padStart(6, '0');
}

const TOTP_USED_FILE = path.join(os.tmpdir(), 'smart-lms-playwright-totp-used.json');

interface UsedTotpEntry {
  steps: number[];
  ts: number;
}

function readUsedTotpSteps(nowMs: number): Record<string, UsedTotpEntry> {
  try {
    if (!fs.existsSync(TOTP_USED_FILE)) return {};
    const raw = JSON.parse(fs.readFileSync(TOTP_USED_FILE, 'utf8')) as Record<string, UsedTotpEntry>;
    const pruned: Record<string, UsedTotpEntry> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v && Array.isArray(v.steps) && typeof v.ts === 'number' && nowMs - v.ts <= 120_000) {
        pruned[k] = v;
      }
    }
    return pruned;
  } catch {
    return {};
  }
}

function writeUsedTotpSteps(data: Record<string, UsedTotpEntry>): void {
  fs.writeFileSync(TOTP_USED_FILE, JSON.stringify(data), 'utf8');
}

/**
 * Generates a fresh RFC 6238 TOTP code, trying unused window=1 steps (N, N+1, N-1)
 * before waiting for the next 30s window. Persists used steps per userKey in os.tmpdir().
 */
export async function generateFreshRfc6238Totp(
  base32Secret: string,
  userKey = 'default',
): Promise<string> {
  const normalized = base32Secret.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let nowMs = Date.now();
  const used = readUsedTotpSteps(nowMs);
  const usedSteps = new Set(used[userKey]?.steps ?? []);
  const currentStep = Math.floor(nowMs / 30_000);
  const remainingMs = 30_000 - (nowMs % 30_000);

  const candidates =
    remainingMs >= 5_000
      ? [currentStep, currentStep + 1, currentStep - 1]
      : [currentStep + 1, currentStep - 1];

  let chosenStep = candidates.find((s) => !usedSteps.has(s));

  if (chosenStep === undefined) {
    const waitMs = remainingMs + 500;
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    nowMs = Date.now();
    chosenStep = Math.floor(nowMs / 30_000);
  }

  usedSteps.add(chosenStep);
  used[userKey] = { steps: Array.from(usedSteps), ts: nowMs };
  writeUsedTotpSteps(used);
  return computeRfc6238Totp(normalized, chosenStep * 30_000);
}

export const ARTIFACT_SCREENSHOT_DIR =
  process.env.SWARM_SCREENSHOT_DIR ??
  path.join(os.tmpdir(), 'smart-lms-playwright-screenshots');

export function screenshotFilePath(fileName: string): string {
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  return path.join(ARTIFACT_SCREENSHOT_DIR, fileName);
}

export const API_BASE_URL =
  process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:4000/api/v1';

export const SHARED_SEED_PASSWORD = 'SmartLms@2026!';

/**
 * Tracks /auth/2fa/setup responses on a Playwright page (handling React StrictMode
 * double-invocation in dev) and returns the secret from the FINAL setup response.
 */
export function trackFinal2faSetupSecret(page: Page): {
  getSecret: (fallbackLocator: Locator) => Promise<string>;
} {
  let lastSetupSecret = '';
  page.on('response', async (res) => {
    if (res.url().includes('/auth/2fa/setup') && res.ok()) {
      try {
        const body = (await res.json()) as { secret?: string };
        if (body.secret) lastSetupSecret = body.secret;
      } catch {
        // ignore non-json
      }
    }
  });
  return {
    getSecret: async (fallbackLocator: Locator) => {
      await page.waitForLoadState('networkidle');
      return lastSetupSecret || (await fallbackLocator.innerText()).trim();
    },
  };
}
