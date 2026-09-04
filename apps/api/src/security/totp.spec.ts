import { describe, expect, it } from 'vitest';
import { issueTotpSecret, totpAt, verifyTotp } from './totp.js';

describe('TOTP', () => {
  it('generates a base32 secret and verifies only the bounded time window', () => {
    const secret = issueTotpSecret();
    const timestamp = 1_800_000_000_000;
    const code = totpAt(secret, timestamp);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(verifyTotp(secret, code, timestamp)).toBe(Math.floor(timestamp / 30_000));
    expect(verifyTotp(secret, code, timestamp + 90_000)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', timestamp)).toBeNull();
  });
});
