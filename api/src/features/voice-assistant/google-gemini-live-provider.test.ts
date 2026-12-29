import { describe, expect, it } from 'vitest';
import { raceEngineerLiveSystemInstruction } from './google-gemini-live-provider.js';

describe('RaceEngineer Live system instruction', () => {
  it('allows general advice without race evidence', () => {
    expect(raceEngineerLiveSystemInstruction).toContain('Answer general GT7 driving and tuning questions even when no race evidence is available');
  });

  it('requires evidence to be scoped and avoids fabricated certainty', () => {
    expect(raceEngineerLiveSystemInstruction).toContain('Use available evidence tools when the server indicates that a race session is attached');
    expect(raceEngineerLiveSystemInstruction).toContain('omit raceSessionId');
    expect(raceEngineerLiveSystemInstruction).toContain('Do not ask the user to provide an internal raceSessionId');
    expect(raceEngineerLiveSystemInstruction).toContain('Do not invent evidence, car identity, setup values, test results, or prior tuning memory');
    expect(raceEngineerLiveSystemInstruction).toContain('Never present a potential anomaly, domain caution, or data warning as proof of root cause or certainty');
  });

  it('uses gradual setup-change guidance and prevents claiming setup results', () => {
    expect(raceEngineerLiveSystemInstruction).toContain('Prefer gradual setup changes and avoid presenting untested hypotheses');
    expect(raceEngineerLiveSystemInstruction).toContain('Never apply or save settings');
    expect(raceEngineerLiveSystemInstruction).toContain('Do not claim that a setup was applied, tested, successful, or improved lap times');
  });
});
