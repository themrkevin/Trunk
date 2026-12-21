import type { AuthenticatedSubject } from '#core/auth';
import type { RaceAnomaliesTool } from '#features/agent-tools/anomalies/race-anomalies-tool';
import type { VoiceControlSender } from '../protocol.js';
import type { VoiceUpstreamProvider } from './voice-upstream.js';
import type { VoiceDiagnosticsLogger } from './voice-diagnostics.js';

export type VoiceWebSocket = {
  readonly OPEN: number;
  readyState: number;
  sendText: (data: string) => void;
  sendBinary: (data: Buffer) => void;
  close: (code?: number, reason?: string) => void;
};

export type VoiceSessionOptions = {
  readonly provider: VoiceUpstreamProvider;
  readonly subject: AuthenticatedSubject;
  readonly socket: VoiceWebSocket;
  readonly control: VoiceControlSender;
  readonly idleTimeoutMs: number;
  readonly maxConnectionMs: number;
  readonly diagnosticsLogger?: VoiceDiagnosticsLogger;
  readonly toolTimeoutMs?: number;
  readonly raceAnomaliesTool?: RaceAnomaliesTool;
};
