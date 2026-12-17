import type { AuthenticatedSubject } from '#core/auth';
import type { Result } from '#core/types/result';

export type VoiceUpstreamEvent =
  | { readonly kind: 'ready' }
  | { readonly kind: 'inputTranscript'; readonly text: string; readonly isFinal: boolean }
  | { readonly kind: 'outputTranscript'; readonly text: string; readonly isFinal: boolean }
  | { readonly kind: 'outputAudio'; readonly data: Buffer }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'turnCompleted' }
  | { readonly kind: 'closed'; readonly reason: string | null };

export type VoiceUpstreamSession = {
  readonly sendAudio: (data: Buffer) => void;
  readonly sendAudioEnd: () => void;
  readonly sendText: (text: string) => void;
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
