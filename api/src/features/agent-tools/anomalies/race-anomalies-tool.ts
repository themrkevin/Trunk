import { z } from 'zod';
import type { AuthenticatedSubject } from '#core/auth';
import type { Result } from '#core/types/result';
import type {
  RaceAnomalyQuery,
  RaceAnomalyQueryResult,
  RaceAnomalyQueryError,
} from '#features/race-sessions/anomalies/anomaly-query';

export const raceAnomaliesToolName = 'get_race_anomalies' as const;

export const raceAnomaliesToolInputSchema = z.object({
  raceSessionHash: z.string().trim().min(1).max(128),
  lapNumber: z.number().int().min(1).optional(),
  cornerIndex: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(16).default(8),
}).strict();

export type RaceAnomaliesToolInput = z.infer<typeof raceAnomaliesToolInputSchema>;
export type RaceAnomaliesToolResult = RaceAnomalyQueryResult;
export type RaceAnomaliesToolError = RaceAnomalyQueryError;

export type RaceAnomaliesTool = {
  readonly execute: (
    subject: AuthenticatedSubject,
    input: RaceAnomaliesToolInput,
  ) => Promise<Result<RaceAnomaliesToolResult, RaceAnomaliesToolError>>;
};

export const createRaceAnomaliesTool = (
  anomalyQuery: RaceAnomalyQuery,
): RaceAnomaliesTool => ({
  async execute(subject, input): Promise<Result<RaceAnomaliesToolResult, RaceAnomaliesToolError>> {
    return await anomalyQuery.execute(subject, input);
  },
});
