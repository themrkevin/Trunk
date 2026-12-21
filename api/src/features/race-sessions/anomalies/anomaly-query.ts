import type { AuthenticatedSubject } from '#core/auth';
import type { Result } from '#core/types/result';
import type { RaceSessionService } from '../service.js';
import type { CornerEvidenceJson } from '../evidence/types/corner-evidence-json.js';

export type RaceAnomalyDomain =
  | 'rideControl'
  | 'platformContact'
  | 'gripUtilization'
  | 'suspensionBehavior'
  | 'aeroInfluence';

export type RaceAnomalyInput = {
  readonly raceSessionHash: string;
  readonly lapNumber?: number;
  readonly cornerIndex?: number;
  readonly limit: number;
};

export type RaceAnomaly =
  | {
    readonly kind: 'potential-anomaly';
    readonly lapNumber: number;
    readonly cornerIndex: number;
    readonly evidenceConfidence: number;
    readonly anomalyClass: RaceAnomalyDomain;
    readonly confirmationStatus: 'candidate' | 'corroborated' | 'rejected' | 'notConfirmed';
    readonly supportingVariables: readonly string[];
    readonly reasonCodes: readonly string[];
  }
  | {
    readonly kind: 'domain-caution';
    readonly lapNumber: number;
    readonly cornerIndex: number;
    readonly evidenceConfidence: number;
    readonly domain: RaceAnomalyDomain;
  }
  | {
    readonly kind: 'data-warning';
    readonly lapNumber: number;
    readonly cornerIndex: number;
    readonly evidenceConfidence: number;
    readonly warning: string;
  };

export type RaceAnomalyQueryResult =
  | {
    readonly status: 'available';
    readonly raceSessionHash: string;
    readonly carCode: number | null;
    readonly lapFirst: number | null;
    readonly lapLast: number | null;
    readonly anomalyCount: number;
    readonly anomalies: readonly RaceAnomaly[];
  }
  | {
    readonly status: 'processing' | 'failed' | 'missing';
    readonly raceSessionHash: string;
    readonly message: string;
  };

export type RaceAnomalyQueryError = {
  readonly code: 'INVALID_INPUT' | 'STORE_UNAVAILABLE';
  readonly message: string;
};

export type RaceAnomalyQuery = {
  readonly execute: (
    subject: AuthenticatedSubject,
    input: RaceAnomalyInput,
  ) => Promise<Result<RaceAnomalyQueryResult, RaceAnomalyQueryError>>;
};

const domainNames: readonly RaceAnomalyDomain[] = [
  'rideControl',
  'platformContact',
  'gripUtilization',
  'suspensionBehavior',
  'aeroInfluence',
];

const anomaliesForCorner = (corner: CornerEvidenceJson): readonly RaceAnomaly[] => {
  const anomalies: RaceAnomaly[] = [];

  for (const potential of corner.potentialAnomalies ?? []) {
    anomalies.push({
      kind: 'potential-anomaly',
      lapNumber: corner.lapNumber,
      cornerIndex: corner.cornerIndex,
      evidenceConfidence: potential.confidence,
      anomalyClass: potential.anomalyClass,
      confirmationStatus: potential.confirmationStatus,
      supportingVariables: potential.supportingVariables,
      reasonCodes: potential.reasonCodes,
    });
  }

  if ((corner.potentialAnomalies?.length ?? 0) === 0) {
    for (const domain of domainNames) {
      if (corner.domainTags[domain] === 'caution') {
        anomalies.push({
          kind: 'domain-caution',
          lapNumber: corner.lapNumber,
          cornerIndex: corner.cornerIndex,
          evidenceConfidence: corner.evidenceConfidence,
          domain,
        });
      }
    }
  }

  for (const warning of corner.dataWarnings) {
    anomalies.push({
      kind: 'data-warning',
      lapNumber: corner.lapNumber,
      cornerIndex: corner.cornerIndex,
      evidenceConfidence: corner.evidenceConfidence,
      warning,
    });
  }

  return anomalies;
};

export const createRaceAnomalyQuery = (
  raceSessionService: RaceSessionService,
): RaceAnomalyQuery => ({
  async execute(subject, input): Promise<Result<RaceAnomalyQueryResult, RaceAnomalyQueryError>> {
    const sessionResult = await raceSessionService.getSession(subject, input.raceSessionHash);
    if (!sessionResult.ok) {
      return {
        ok: false,
        error: {
          code: sessionResult.error.code === 'STORE_UNAVAILABLE'
            ? 'STORE_UNAVAILABLE'
            : 'INVALID_INPUT',
          message: sessionResult.error.message,
        },
      };
    }

    const session = sessionResult.data;
    if (session === null) {
      return {
        ok: true,
        data: {
          status: 'missing',
          raceSessionHash: input.raceSessionHash,
          message: 'No race evidence session was found for this race session hash.',
        },
      };
    }

    if (session.status === 'processing') {
      return {
        ok: true,
        data: {
          status: 'processing',
          raceSessionHash: input.raceSessionHash,
          message: 'Race evidence extraction is still processing.',
        },
      };
    }

    if (session.status === 'failed') {
      return {
        ok: true,
        data: {
          status: 'failed',
          raceSessionHash: input.raceSessionHash,
          message: session.error ?? 'Race evidence extraction failed.',
        },
      };
    }

    let corners = session.evidence ?? [];
    if (input.lapNumber !== undefined) {
      corners = corners.filter((corner) => corner.lapNumber === input.lapNumber);
    }
    if (input.cornerIndex !== undefined) {
      corners = corners.filter((corner) => corner.cornerIndex === input.cornerIndex);
    }

    const anomalies = corners.flatMap(anomaliesForCorner);

    return {
      ok: true,
      data: {
        status: 'available',
        raceSessionHash: input.raceSessionHash,
        carCode: session.carCode,
        lapFirst: session.lapFirst,
        lapLast: session.lapLast,
        anomalyCount: anomalies.length,
        anomalies: anomalies.slice(0, input.limit),
      },
    };
  },
});
