import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { redactArgs, redactText } from '../src/redact.js';

describe('redaction', () => {
  it('redacts token-like JSON properties recursively', () => {
    const result = redactText(JSON.stringify({ nested: { entityToken: 'hidden', ok: 'visible' } }));
    expect(result).not.toContain('hidden');
    expect(result).toContain('visible');
  });

  it('redacts bearer values and flag values', () => {
    expect(redactText('Authorization: Bearer abc123')).not.toContain('abc123');
    expect(redactArgs(['--body', 'secret body', '--count=4'])).toEqual(['--body', '[REDACTED]', '--count=4']);
  });

  it('redacts bounded PEM blocks, JWTs, and SessionTicket fields', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----';
    expect(redactText(`key=${pem}`)).not.toContain('abc123');
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123';
    expect(redactText(`token ${jwt}`)).not.toContain(jwt);
    const session = JSON.parse(redactText(JSON.stringify({ SessionTicket: 'session-secret', ok: true }))) as { SessionTicket: string };
    expect(session.SessionTicket).toBe('[REDACTED]');
  });

  it('preserves benign argv byte-for-byte, including values named key', () => {
    const args = ['--key', ' welcome ', ' 007 ', '{ "label": "x" }'];
    expect(redactArgs(args)).toEqual(args);
  });

  it('still redacts explicit credential flags', () => {
    expect(redactArgs(['--api-key', 'abc', '--private-key=file.pem', '--session-ticket', 'ticket', '--entity-token=entity', '--access-token', 'access', '--key', 'welcome'])).toEqual([
      '--api-key', '[REDACTED]', '--private-key=[REDACTED]', '--session-ticket', '[REDACTED]', '--entity-token=[REDACTED]', '--access-token', '[REDACTED]', '--key', 'welcome',
    ]);
  });

  it('never preserves arbitrary values assigned to sensitive JSON keys', () => {
    fc.assert(fc.property(fc.string({ minLength: 1 }), (secret) => {
      const result = JSON.parse(redactText(JSON.stringify({ access_token: secret }))) as { access_token: string };
      expect(result.access_token).toBe('[REDACTED]');
    }));
  });
});
