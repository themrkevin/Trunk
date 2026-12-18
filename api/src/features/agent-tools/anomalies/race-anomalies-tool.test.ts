import { describe, expect, it } from 'vitest';
import { raceAnomaliesToolInputSchema } from './race-anomalies-tool.js';

describe('race anomalies tool', () => {
  it('applies bounded defaults and validates strict inputs', () => {
    expect(raceAnomaliesToolInputSchema.parse({ contentHash: 'content-1' })).toMatchObject({
      contentHash: 'content-1',
      limit: 8,
    });
    expect(raceAnomaliesToolInputSchema.safeParse({
      contentHash: '',
      lapNumber: 0,
      limit: 17,
    }).success).toBe(false);
  });

  it('rejects unknown tool arguments', () => {
    expect(raceAnomaliesToolInputSchema.safeParse({
      contentHash: 'content-1',
      tuningRecommendation: 'stiffer springs',
    }).success).toBe(false);
  });
});
