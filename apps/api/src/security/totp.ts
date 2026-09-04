import { createHmac, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function issueTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function buildTotpUri(email: string, secret: string): string {
  const label = encodeURIComponent(`API安全管控:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('API安全管控')}&algorithm=SHA1&digits=6&period=30`;
}

export function totpAt(secret: string, timestampMs: number): string {
  const step = Math.floor(timestampMs / 30_000);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value =
    (((digest[offset] & 0x7f) << 24) |
      (digest[offset + 1] << 16) |
      (digest[offset + 2] << 8) |
      digest[offset + 3]) %
    1_000_000;
  return value.toString().padStart(6, '0');
}

export function verifyTotp(
  secret: string,
  code: string,
  timestampMs = Date.now(),
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const currentStep = Math.floor(timestampMs / 30_000);
  for (const offset of [-1, 0, 1]) {
    const step = currentStep + offset;
    if (totpAt(secret, step * 30_000) === code) return step;
  }
  return null;
}

function encodeBase32(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const character of input.replace(/=+$/g, '').toUpperCase()) {
    const index = ALPHABET.indexOf(character);
    if (index < 0) throw new Error('invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}
