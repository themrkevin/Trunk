import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractionResultSchema } from '@trunk/contracts';

const fixtureUrl = new URL('../../../../shared/fixtures/extraction-payload.sample.json', import.meta.url);

describe('Go extraction result contract', () => {
  it('accepts the worker-generated completed result', () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.safeParse(fixture);

    expect(result.success).toBe(true);
    if (!result.success || result.data.status !== 'completed') {
      throw new Error('Expected a valid completed extraction result.');
    }
    expect(result.data.schemaVersion).toBe(1);
    expect(result.data.payload.frameCount).toBe(7788);
    expect(result.data.payload.evidence.length).toBeGreaterThan(0);
  });

  it('rejects unsupported versions and malformed evidence', () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.parse(fixture);
    if (result.status !== 'completed') {
      throw new Error('Expected a completed extraction result.');
    }

    expect(extractionResultSchema.safeParse({ ...result, schemaVersion: 2 }).success).toBe(false);
    expect(extractionResultSchema.safeParse({
      ...result,
      payload: { ...result.payload, evidence: [{ cornerIndex: 0 }] },
    }).success).toBe(false);
  });
});