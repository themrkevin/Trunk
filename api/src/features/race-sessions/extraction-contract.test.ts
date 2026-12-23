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
    expect(result.data.payload.extractionVersion).toBe(1);
    expect(result.data.payload.evidence.length).toBeGreaterThan(0);
    const candidates = result.data.payload.evidence.flatMap(({ potentialAnomalies }) => potentialAnomalies);
    expect(candidates.some(({ reasonCodes }) => reasonCodes.length === 0)).toBe(true);
    expect(candidates.some(({ reasonCodes }) => reasonCodes.length > 0)).toBe(true);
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

  it('validates potential anomaly fields and reason-code arrays', () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.parse(fixture);
    if (result.status !== 'completed' || result.payload.evidence.length === 0) {
      throw new Error('Expected completed evidence.');
    }

    const candidate = {
      anomalyClass: 'rideControl',
      confirmationStatus: 'candidate',
      confidence: 0.8,
      supportingVariables: ['packetWindow'],
      reasonCodes: [] as string[],
    };
    const withCandidate = (value: unknown) => ({
      ...result,
      payload: {
        ...result.payload,
        evidence: [{ ...result.payload.evidence[0], potentialAnomalies: [value] }],
      },
    });

    expect(extractionResultSchema.safeParse(withCandidate(candidate)).success).toBe(true);
    expect(extractionResultSchema.safeParse(withCandidate({
      ...candidate, reasonCodes: ['anchorLapTimeUnavailable'],
    })).success).toBe(true);
    expect(extractionResultSchema.safeParse(withCandidate({ ...candidate, class: 'rideControl' })).success).toBe(false);
    expect(extractionResultSchema.safeParse(withCandidate({ ...candidate, reasonCodes: null })).success).toBe(false);
  });
});