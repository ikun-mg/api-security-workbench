import { describe, expect, it } from 'vitest';
import {
  decryptValue,
  encryptValue,
  hashPassword,
  issueOpaqueToken,
  tokenDigest,
  verifyPassword,
} from './secrets.js';

describe('secret primitives', () => {
  const key = Buffer.alloc(32, 9).toString('base64');

  it('hashes passwords with independent salts and verifies without plaintext', async () => {
    const first = await hashPassword('A-correct-horse-battery-staple!');
    const second = await hashPassword('A-correct-horse-battery-staple!');
    expect(first).not.toBe(second);
    await expect(verifyPassword('A-correct-horse-battery-staple!', first)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password', first)).resolves.toBe(false);
    expect(first).not.toContain('correct-horse');
  });

  it('issues distinct typed tokens and stores stable peppered digests', () => {
    const first = issueOpaqueToken('usr');
    const second = issueOpaqueToken('usr');
    expect(first).toMatch(/^usr_[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(tokenDigest(first, 'pepper').equals(tokenDigest(first, 'pepper'))).toBe(true);
    expect(tokenDigest(first, 'pepper').equals(tokenDigest(first, 'other'))).toBe(false);
  });

  it('uses authenticated encryption and rejects modified ciphertext', () => {
    const encrypted = encryptValue('upstream-secret-value', key);
    expect(JSON.stringify(encrypted)).not.toContain('upstream-secret-value');
    expect(decryptValue(encrypted, key)).toBe('upstream-secret-value');
    const modified = { ...encrypted, ciphertext: `${encrypted.ciphertext.slice(0, -2)}AA` };
    expect(() => decryptValue(modified, key)).toThrow();
  });
});
