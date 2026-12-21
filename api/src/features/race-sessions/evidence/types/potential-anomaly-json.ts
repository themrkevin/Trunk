export type PotentialAnomalyJson = {
  readonly anomalyClass: 'rideControl' | 'platformContact' | 'gripUtilization' | 'suspensionBehavior' | 'aeroInfluence';
  readonly confirmationStatus: 'candidate' | 'corroborated' | 'rejected' | 'notConfirmed';
  readonly confidence: number;
  readonly supportingVariables: readonly string[];
  readonly reasonCodes: readonly string[];
};
