import { describe, expect, it } from 'vitest';
import { connectionInputSchema, journeyInputSchema, experimentInputSchema } from '../../src/server/validation.js';

describe('request validation', () => {
  it('requires explicit sandbox authorization', () => {
    const input = { apiUrl: 'http://localhost:8000', environmentKey: 'environment-key-long', serverEnvironmentKey: 'server-environment-key-long', managementKey: 'management-key-long' };
    expect(connectionInputSchema.safeParse({ ...input, sandboxAcknowledgement: 'I authorize temporary changes to this isolated environment' }).success).toBe(true);
    expect(connectionInputSchema.safeParse({ ...input, sandboxAcknowledgement: 'yes' }).success).toBe(false);
  });

  it('requires a visible assertion and blocks sensitive field journeys', () => {
    const base = { name: 'Checkout confirmation', appUrl: 'http://127.0.0.1:4175', steps: [] as Array<Record<string, unknown>> };
    expect(journeyInputSchema.safeParse(base).success).toBe(false);
    expect(journeyInputSchema.safeParse({ ...base, steps: [{ id: 'assert-1', type: 'assert-text', selector: '[role="status"]', label: 'Order complete', expected: 'Order confirmed' }] }).success).toBe(true);
    const sensitive = { ...base, steps: [
      { id: 'fill-1', type: 'fill', selector: '#password', label: 'Password', value: 'unsafe', synthetic: true },
      { id: 'assert-1', type: 'assert-text', selector: '[role="status"]', label: 'Signed in', expected: 'Welcome' },
    ] };
    expect(journeyInputSchema.safeParse(sensitive).success).toBe(false);
  });

  it('rejects empty success assertions and duplicate step IDs', () => {
    const base = { name: 'Checkout confirmation', appUrl: 'http://127.0.0.1:4175' };
    const assertion = { type: 'assert-text', selector: 'body', label: 'Order complete', expected: 'Order confirmed' };
    expect(journeyInputSchema.safeParse({ ...base, steps: [{ id: 'assert-1', ...assertion, expected: '   ' }] }).success).toBe(false);
    expect(journeyInputSchema.safeParse({ ...base, steps: [
      { id: 'duplicate', ...assertion },
      { id: 'duplicate', ...assertion, expected: 'Receipt ready' },
    ] }).success).toBe(false);
  });

  it('requires synthetic test identities for replay', () => {
    const base = { journeyId: 'journey-1', candidate: {}, failWhen: 'assertion-fails' as const };
    expect(experimentInputSchema.safeParse({ ...base, identity: 'switchback-test-1' }).success).toBe(true);
    expect(experimentInputSchema.safeParse({ ...base, identity: 'customer-123' }).success).toBe(false);
  });
});
