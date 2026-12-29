import { describe, expect, it } from 'vitest';
import type { AuthenticatedSubject } from '#core/auth';
import type { CornerEvidenceJson } from '../evidence/types/corner-evidence-json.js';
import type { RaceSessionService } from '../service.js';
import type { RaceSessionRecord } from '../types/race-session-store.js';
import { createRaceAnomalyQuery } from './anomaly-query.js';

const subject: AuthenticatedSubject = { id: 'user-1' };

const corner: CornerEvidenceJson = {
  cornerIndex: 2,
  lapNumber: 4,
  anchorLapTimeSeconds: null,
  anchorSessionTimeSeconds: 20,
  entryLapTimeSeconds: null,
  entrySessionTimeSeconds: 18,
  minimumSpeedLapTimeSeconds: null,
  minimumSpeedSessionTimeSeconds: 19,
  exitLapTimeSeconds: null,
  exitSessionTimeSeconds: 21,
  throttlePickupLapTimeSeconds: null,
  throttlePickupSessionTimeSeconds: null,
  entrySpeedMetersPerSecond: 48,
  minimumSpeedMetersPerSecond: 34,
  exitSpeedMetersPerSecond: 52,
  speedRecoveryMetersPerSecond: 18,
  peakLateralCentripetalG: 1.2,
  entryGear: 4,
  minimumSpeedGear: 2,
  exitGear: 4,
  entryBrake: 70,
  exitThrottle: 80,
  throttlePickupDelaySeconds: null,
  exitAccelerationEstimateMetersPerSecondSquared: 2.5,
  isPossibleCorner: true,
  evidenceConfidence: 0.87,
  domainTags: {
    rideControl: 'ready',
    platformContact: 'ready',
    gripUtilization: 'caution',
    suspensionBehavior: 'ready',
    aeroInfluence: 'unavailable',
  },
  dataWarnings: ['insufficient_speed_range'],
  potentialAnomalies: [{
    anomalyClass: 'gripUtilization',
    confirmationStatus: 'candidate',
    confidence: 0.87,
    supportingVariables: ['entrySpeed', 'exitSpeed', 'exitThrottle', 'exitAcceleration'],
    reasonCodes: ['insufficient_speed_range'],
  }],
};

const completedSession = (
  evidence: readonly CornerEvidenceJson[] = [corner],
  overrides: Partial<RaceSessionRecord> = {},
): RaceSessionRecord => ({
  id: 'session-1',
  userId: 'user-1',
  contentHash: 'content-1',
  blobKey: 'u/user-1/races/session.race',
  status: 'completed',
  fileSizeBytes: 2866000,
  frameCount: 7788,
  sampleRateHz: 60,
  durationSeconds: 129.8,
  carCode: 1234,
  lapFirst: 3,
  lapLast: 5,
  phases: ['driving'],
  conditions: null,
  stats: null,
  evidence,
  schemaVersion: 1,
  extractionVersion: evidence.length > 0 ? 1 : null,
  error: null,
  createdAt: new Date('2026-12-18T00:00:00Z'),
  updatedAt: new Date('2026-12-18T00:00:00Z'),
  extractedAt: new Date('2026-12-18T00:01:00Z'),
  ...overrides,
});

const fakeService = (session: RaceSessionRecord | null): RaceSessionService => ({
  resolve: async () => ({ ok: true, data: { kind: 'completed', session: completedSession() } }),
  getJob: async () => ({ ok: true, data: null }),
  getSession: async () => ({ ok: true, data: session }),
});

describe('race anomaly query', () => {
  it('returns domain cautions and data warnings for matching corners', async () => {
    const query = createRaceAnomalyQuery(fakeService(completedSession()));
    const result = await query.execute(subject, {
      raceSessionId: 'session-1',
      lapNumber: 4,
      cornerIndex: 2,
      limit: 8,
    });

    expect(result).toEqual({
      ok: true,
      data: {
        status: 'available',
        raceSessionId: 'session-1',
        carCode: 1234,
        lapFirst: 3,
        lapLast: 5,
        anomalyCount: 2,
        anomalies: [
          {
            kind: 'potential-anomaly',
            lapNumber: 4,
            cornerIndex: 2,
            evidenceConfidence: 0.87,
            anomalyClass: 'gripUtilization',
            confirmationStatus: 'candidate',
            supportingVariables: ['entrySpeed', 'exitSpeed', 'exitThrottle', 'exitAcceleration'],
            reasonCodes: ['insufficient_speed_range'],
          },
          {
            kind: 'data-warning',
            lapNumber: 4,
            cornerIndex: 2,
            evidenceConfidence: 0.87,
            warning: 'insufficient_speed_range',
          },
        ],
      },
    });
  });

  it('returns missing, processing, and failed evidence states', async () => {
    const missing = createRaceAnomalyQuery(fakeService(null));
    const processing = createRaceAnomalyQuery(fakeService(completedSession([], { status: 'processing', evidence: null })));
    const failed = createRaceAnomalyQuery(fakeService(completedSession([], { status: 'failed', evidence: null, error: 'worker failed' })));

    await expect(missing.execute(subject, { raceSessionId: 'missing-id', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: { status: 'missing', raceSessionId: 'missing-id' },
    });
    await expect(processing.execute(subject, { raceSessionId: 'processing-id', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: { status: 'processing', raceSessionId: 'processing-id' },
    });
    await expect(failed.execute(subject, { raceSessionId: 'failed-id', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: { status: 'failed', raceSessionId: 'failed-id', message: 'worker failed' },
    });
  });

  it('does not return evidence belonging to another account', async () => {
    const service: RaceSessionService = {
      resolve: async () => ({ ok: true, data: { kind: 'completed', session: completedSession() } }),
      getJob: async () => ({ ok: true, data: null }),
      getSession: async (requestSubject, raceSessionId) => {
        if (requestSubject.id !== 'user-1' || raceSessionId !== 'session-1') {
          return { ok: true, data: null };
        }
        return { ok: true, data: completedSession() };
      },
    };
    const query = createRaceAnomalyQuery(service);

    await expect(query.execute({ id: 'other-user' }, { raceSessionId: 'session-1', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: { status: 'missing' },
    });
  });

  it('maps store failures to typed unavailable errors', async () => {
    const service: RaceSessionService = {
      resolve: async () => ({ ok: false, error: { code: 'STORE_UNAVAILABLE', message: 'database unavailable' } }),
      getJob: async () => ({ ok: true, data: null }),
      getSession: async () => ({ ok: false, error: { code: 'STORE_UNAVAILABLE', message: 'database unavailable' } }),
    };

    await expect(createRaceAnomalyQuery(service).execute(subject, {
      raceSessionId: 'session-1',
      limit: 8,
    })).resolves.toEqual({
      ok: false,
      error: { code: 'STORE_UNAVAILABLE', message: 'database unavailable' },
    });
  });

  it('returns no anomalies for evidence without cautions or warnings', async () => {
    const readyCorner: CornerEvidenceJson = {
      ...corner,
      domainTags: {
        rideControl: 'ready',
        platformContact: 'ready',
        gripUtilization: 'ready',
        suspensionBehavior: 'ready',
        aeroInfluence: 'ready',
      },
      dataWarnings: [],
      potentialAnomalies: [],
    };
    const query = createRaceAnomalyQuery(fakeService(completedSession([readyCorner])));

    await expect(query.execute(subject, { raceSessionId: 'session-1', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: { status: 'available', anomalyCount: 0, anomalies: [] },
    });
  });

  it('returns potential anomalies for candidate records', async () => {
    const candidateCorner: CornerEvidenceJson = {
      ...corner,
      dataWarnings: [],
      potentialAnomalies: [{
        anomalyClass: 'gripUtilization',
        confirmationStatus: 'candidate',
        confidence: 0.9,
        supportingVariables: ['entrySpeed', 'exitSpeed', 'exitThrottle', 'exitAcceleration'],
        reasonCodes: ['insufficient_speed_range'],
      }],
    };
    const query = createRaceAnomalyQuery(fakeService(completedSession([candidateCorner])));

    await expect(query.execute(subject, { raceSessionId: 'session-1', limit: 8 })).resolves.toMatchObject({
      ok: true,
      data: {
        status: 'available',
        anomalyCount: 1,
        anomalies: [{
          kind: 'potential-anomaly',
          lapNumber: 4,
          cornerIndex: 2,
          evidenceConfidence: 0.9,
          anomalyClass: 'gripUtilization',
          confirmationStatus: 'candidate',
          supportingVariables: ['entrySpeed', 'exitSpeed', 'exitThrottle', 'exitAcceleration'],
          reasonCodes: ['insufficient_speed_range'],
        }],
      },
    });
  });
});
