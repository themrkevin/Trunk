export const voiceDiagnosticKinds = {
  sessionStarted: 'voice_session_started',
  sessionReady: 'voice_session_ready',
  sessionInterrupted: 'voice_session_interrupted',
  sessionClosed: 'voice_session_closed',
  sessionFailed: 'voice_session_failed',
  toolStarted: 'voice_tool_started',
  toolCompleted: 'voice_tool_completed',
} as const;

export const voiceDiagnosticOutcomes = {
  started: 'started',
  ready: 'ready',
  success: 'success',
  timeout: 'timeout',
  cancelled: 'cancelled',
  failed: 'failed',
} as const;

export type VoiceDiagnosticEvent =
  | {
    readonly kind: typeof voiceDiagnosticKinds.sessionStarted;
    readonly sessionId: string;
    readonly visitId: string;
    readonly outcome: typeof voiceDiagnosticOutcomes.started;
    readonly elapsedMs: number;
    readonly raceSessionAttached: boolean;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.sessionReady;
    readonly sessionId: string;
    readonly visitId: string;
    readonly outcome: typeof voiceDiagnosticOutcomes.ready;
    readonly elapsedMs: number;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.sessionInterrupted;
    readonly sessionId: string;
    readonly visitId: string;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.sessionClosed;
    readonly sessionId: string;
    readonly visitId: string;
    readonly reason: string;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.sessionFailed;
    readonly sessionId: string;
    readonly visitId: string;
    readonly errorCode: string;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.toolStarted;
    readonly sessionId: string;
    readonly visitId: string;
    readonly toolName: string;
  }
  | {
    readonly kind: typeof voiceDiagnosticKinds.toolCompleted;
    readonly sessionId: string;
    readonly visitId: string;
    readonly toolName: string;
    readonly outcome:
      | typeof voiceDiagnosticOutcomes.success
      | typeof voiceDiagnosticOutcomes.timeout
      | typeof voiceDiagnosticOutcomes.cancelled
      | typeof voiceDiagnosticOutcomes.failed;
    readonly elapsedMs: number;
  };

export type VoiceDiagnosticEventInput =
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.sessionStarted }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.sessionReady }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.sessionInterrupted }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.sessionClosed }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.sessionFailed }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.toolStarted }>, 'sessionId'>
  | Omit<Extract<VoiceDiagnosticEvent, { readonly kind: typeof voiceDiagnosticKinds.toolCompleted }>, 'sessionId'>;

export type VoiceDiagnostics = {
  readonly sessionId: string;
  readonly emit: (event: VoiceDiagnosticEventInput) => void;
};

export type VoiceDiagnosticsLogger = {
  readonly info: (event: VoiceDiagnosticEvent) => void;
  readonly error: (event: VoiceDiagnosticEvent) => void;
};
