import { describe, expect, it } from 'vitest';
import { raceAnomaliesToolInputSchema } from './race-anomalies-tool.js';

describe('race anomalies tool', () => {
  it('applies bounded defaults and validates strict inputs', () => {
    expect(raceAnomaliesToolInputSchema.parse({ raceSessionId: 'session-1' })).toMatchObject({
      raceSessionId: 'session-1',
      limit: 8,
    });
    expect(raceAnomaliesToolInputSchema.safeParse({
      raceSessionId: '',
      lapNumber: 0,
      limit: 17,
    }).success).toBe(false);
  });

  it('rejects unknown tool arguments', () => {
    expect(raceAnomaliesToolInputSchema.safeParse({
      raceSessionId: 'session-1',
      tuningRecommendation: 'stiffer springs',
    }).success).toBe(false);
  });
});
