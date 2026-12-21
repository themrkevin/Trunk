export type TelemetryRangeJson = {
  readonly minimum: number | null;
  readonly maximum: number | null;
};

export type DerivedTelemetryEventJson = {
  readonly packetIndex: number;
  readonly elapsedTime: number;
  readonly lapElapsedTime: number | null;
  readonly lapNumber: number;
  readonly phase: 'loading' | 'preSession' | 'paused' | 'driving';
  readonly valueG: number;
  readonly speedMetersPerSecond: number;
  readonly yawRateRadiansPerSecond: number;
};

export type SessionConditionsJson = {
  readonly tireSurfaceTempC: TelemetryRangeJson;
  readonly suspensionTravel: TelemetryRangeJson;
  readonly surfaceTypes: readonly string[];
  readonly waterTempC: TelemetryRangeJson;
};

export type SessionStatsJson = {
  readonly speed: TelemetryRangeJson;
  readonly peakAccelerationEvent: DerivedTelemetryEventJson | null;
  readonly peakLateralCentripetalEvent: DerivedTelemetryEventJson | null;
  readonly invalidPacketCount: number;
  readonly sequenceGapCount: number;
};
