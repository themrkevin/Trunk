import type { AuthenticatedSubject } from '#core/auth';
import { ok } from '#core/types/result';
import type {
  VoiceUpstreamEvent,
  VoiceUpstreamProvider,
  VoiceUpstreamSession,
} from './types/voice-upstream.js';

export type FakeVoiceUpstream = {
  readonly sentAudio: Buffer[];
  readonly sentText: string[];
  readonly closed: { count: number };
  readonly emit: (event: VoiceUpstreamEvent) => void;
};

export const createFakeVoiceUpstreamProvider = (
  onConnect?: (subject: AuthenticatedSubject, visitId: string) => void,
): VoiceUpstreamProvider & { readonly upstream: FakeVoiceUpstream } => {
  const sentAudio: Buffer[] = [];
  const sentText: string[] = [];
  const closed = { count: 0 };
  let emitEvent: ((event: VoiceUpstreamEvent) => void) | null = null;

  const upstream: FakeVoiceUpstream = {
    sentAudio,
    sentText,
    closed,
    emit: (event) => emitEvent?.(event),
  };

  return {
    upstream,
    async connect(subject, visitId, onEvent) {
      onConnect?.(subject, visitId);
      emitEvent = onEvent;
      const session: VoiceUpstreamSession = {
        sendAudio: (data) => sentAudio.push(Buffer.from(data)),
        sendAudioEnd: () => {},
        sendText: (text) => sentText.push(text),
        sendToolResponse: () => {},
        close: () => {
          closed.count += 1;
        },
      };
      return ok(session);
    },
  };
};
