import { z } from 'zod';

const telemetryRangeSchema = z.object({
  minimum: z.number().nullable(),
  maximum: z.number().nullable(),
}).strict();

const derivedTelemetryEventSchema = z.object({
  packetIndex: z.number().int(),
  elapsedTime: z.number(),
  lapElapsedTime: z.number().nullable(),
  lapNumber: z.number().int(),
  phase: z.enum(['loading', 'preSession', 'paused', 'driving']),
  valueG: z.number(),
  speedMetersPerSecond: z.number(),
  yawRateRadiansPerSecond: z.number(),
}).strict();

const sessionConditionsSchema = z.object({
  tireSurfaceTempC: telemetryRangeSchema,
  suspensionTravel: telemetryRangeSchema,
  surfaceTypes: z.array(z.string()),
  waterTempC: telemetryRangeSchema,
}).strict();

const sessionStatsSchema = z.object({
  speed: telemetryRangeSchema,
  peakAccelerationEvent: derivedTelemetryEventSchema.nullable(),
  peakLateralCentripetalEvent: derivedTelemetryEventSchema.nullable(),
  invalidPacketCount: z.number().int().nonnegative(),
  sequenceGapCount: z.number().int().nonnegative(),
}).strict();

const cornerEvidenceSchema = z.object({
  cornerIndex: z.number().int(),
  lapNumber: z.number().int(),
  anchorLapTimeSeconds: z.number().nullable(),
  anchorSessionTimeSeconds: z.number(),
  entryLapTimeSeconds: z.number().nullable(),
  entrySessionTimeSeconds: z.number(),
  minimumSpeedLapTimeSeconds: z.number().nullable(),
  minimumSpeedSessionTimeSeconds: z.number(),
  exitLapTimeSeconds: z.number().nullable(),
  exitSessionTimeSeconds: z.number(),
  throttlePickupLapTimeSeconds: z.number().nullable(),
  throttlePickupSessionTimeSeconds: z.number().nullable(),
  entrySpeedMetersPerSecond: z.number(),
  minimumSpeedMetersPerSecond: z.number(),
  exitSpeedMetersPerSecond: z.number(),
  speedRecoveryMetersPerSecond: z.number(),
  peakLateralCentripetalG: z.number(),
  entryGear: z.number().int(),
  minimumSpeedGear: z.number().int(),
  exitGear: z.number().int(),
  entryBrake: z.number(),
  exitThrottle: z.number(),
  throttlePickupDelaySeconds: z.number().nullable(),
  exitAccelerationEstimateMetersPerSecondSquared: z.number(),
  isPossibleCorner: z.boolean(),
  evidenceConfidence: z.number(),
  domainTags: z.object({
    rideControl: z.enum(['ready', 'caution', 'unavailable']),
    platformContact: z.enum(['ready', 'caution', 'unavailable']),
    gripUtilization: z.enum(['ready', 'caution', 'unavailable']),
    suspensionBehavior: z.enum(['ready', 'caution', 'unavailable']),
    aeroInfluence: z.enum(['ready', 'caution', 'unavailable']),
  }).strict(),
  dataWarnings: z.array(z.string()),
  potentialAnomalies: z.array(z.object({
    anomalyClass: z.enum(['rideControl', 'platformContact', 'gripUtilization', 'suspensionBehavior', 'aeroInfluence']),
    confirmationStatus: z.enum(['candidate', 'corroborated', 'rejected', 'notConfirmed']),
    confidence: z.number(),
    supportingVariables: z.array(z.string()),
    reasonCodes: z.array(z.string()),
  }).strict()).optional().default([]),
}).strict();

export const completeExtractionPayloadSchema = z.object({
  extractionVersion: z.number().int().positive(),
  fileSizeBytes: z.number().int().nonnegative(),
  frameCount: z.number().int().nonnegative(),
  sampleRateHz: z.number().int().nonnegative(),
  durationSeconds: z.number().nonnegative(),
  carCode: z.number().int().nullable(),
  lapFirst: z.number().int().nullable(),
  lapLast: z.number().int().nullable(),
  phases: z.array(z.string()),
  conditions: sessionConditionsSchema,
  stats: sessionStatsSchema,
  evidence: z.array(cornerEvidenceSchema),
}).strict();

export const extractionResultSchema = z.discriminatedUnion('status', [
  z.object({
    schemaVersion: z.literal(1),
    jobId: z.uuid(),
    status: z.literal('completed'),
    payload: completeExtractionPayloadSchema,
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    jobId: z.uuid(),
    status: z.literal('failed'),
    error: z.object({
      code: z.string().min(1),
      message: z.string(),
    }).strict(),
  }).strict(),
]);

export type CompleteExtractionPayload = z.infer<typeof completeExtractionPayloadSchema>;
export type ExtractionResult = z.infer<typeof extractionResultSchema>;