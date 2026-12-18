import type { AuthenticatedSubject } from '#core/auth';
import type { Result } from '#core/types/result';

export const voiceUpstreamKinds = {
  ready: 'ready',
  inputTranscript: 'inputTranscript',
  outputTranscript: 'outputTranscript',
  outputAudio: 'outputAudio',
  interrupted: 'interrupted',
  turnCompleted: 'turnCompleted',
  toolRequested: 'toolRequested',
  toolCancelled: 'toolCancelled',
  closed: 'closed',
} as const;

export type VoiceUpstreamEvent =
  | { readonly kind: typeof voiceUpstreamKinds.ready }
  | { readonly kind: typeof voiceUpstreamKinds.inputTranscript; readonly text: string; readonly isFinal: boolean }
  | { readonly kind: typeof voiceUpstreamKinds.outputTranscript; readonly text: string; readonly isFinal: boolean }
  | { readonly kind: typeof voiceUpstreamKinds.outputAudio; readonly data: Buffer }
  | { readonly kind: typeof voiceUpstreamKinds.interrupted }
  | { readonly kind: typeof voiceUpstreamKinds.turnCompleted }
  | { readonly kind: typeof voiceUpstreamKinds.toolRequested; readonly callId: string; readonly name: string; readonly arguments: Readonly<Record<string, unknown>> }
  | { readonly kind: typeof voiceUpstreamKinds.toolCancelled; readonly callIds: readonly string[] }
  | { readonly kind: typeof voiceUpstreamKinds.closed; readonly reason: string | null };

export type VoiceUpstreamToolResponse = {
  readonly callId: string;
  readonly name: string;
  readonly response: Readonly<Record<string, unknown>>;
};

export type VoiceUpstreamSession = {
  readonly sendAudio: (data: Buffer) => void;
  readonly sendAudioEnd: () => void;
  readonly sendText: (text: string) => void;
  readonly sendToolResponse?: (response: VoiceUpstreamToolResponse) => void;
  readonly close: () => void;
};

export type VoiceUpstreamError = {
  readonly code: 'PROVIDER_UNAVAILABLE' | 'SETUP_FAILED';
  readonly message: string;
};

export type VoiceUpstreamProvider = {
  connect: (
    subject: AuthenticatedSubject,
    visitId: string,
    onEvent: (event: VoiceUpstreamEvent) => void,
  ) => Promise<Result<VoiceUpstreamSession, VoiceUpstreamError>>;
};
