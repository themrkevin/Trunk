import { randomUUID } from 'node:crypto';
import {
  voiceDiagnosticKinds,
  type VoiceDiagnosticEvent,
  type VoiceDiagnostics,
  type VoiceDiagnosticsLogger,
} from './types/voice-diagnostics.js';

export { voiceDiagnosticKinds };
export { voiceDiagnosticOutcomes } from './types/voice-diagnostics.js';
export type {
  VoiceDiagnosticEvent,
  VoiceDiagnosticEventInput,
  VoiceDiagnostics,
  VoiceDiagnosticsLogger,
} from './types/voice-diagnostics.js';

export const createVoiceDiagnostics = (
  logger: VoiceDiagnosticsLogger,
  _visitId: string,
): VoiceDiagnostics => {
  const sessionId = randomUUID();
  return {
    sessionId,
    emit(event) {
      const complete = { ...event, sessionId } as VoiceDiagnosticEvent;
      if (complete.kind === voiceDiagnosticKinds.sessionFailed) {
        logger.error(complete);
      } else {
        logger.info(complete);
      }
    },
  };
};
