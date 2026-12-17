import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Authenticator } from '#core/auth';
import type { VoiceUpstreamProvider, VoiceUpstreamSession } from './types/voice-upstream.js';

export type VoiceAssistantPluginOptions = {
  readonly authenticator: Authenticator;
  readonly provider: VoiceUpstreamProvider;
  readonly idleTimeoutMs?: number;
  readonly maxConnectionMs?: number;
};

const sessionStartSchema = z.object({
  protocolVersion: z.literal('voice-assistant/mvp'),
  type: z.literal('session_start'),
  payload: z.object({
    visitId: z.string().trim().min(1).max(128),
  }),
});

const textInputSchema = z.object({
  protocolVersion: z.literal('voice-assistant/mvp'),
  type: z.literal('text_input'),
  payload: z.object({
    text: z.string().trim().min(1).max(16_384),
  }),
});

const controlSchema = z.discriminatedUnion('type', [
  sessionStartSchema,
  textInputSchema,
  z.object({
    protocolVersion: z.literal('voice-assistant/mvp'),
    type: z.enum(['audio_end', 'cancel_turn', 'close']),
  }),
]);

const sendControl = (socket: { send: (data: string) => void }, type: string, payload?: unknown): void => {
  socket.send(JSON.stringify({ protocolVersion: 'voice-assistant/mvp', type, payload }));
};

export const voiceAssistantPlugin: FastifyPluginAsync<VoiceAssistantPluginOptions> = async (
  fastify,
  options,
): Promise<void> => {
  fastify.get('/v1/voice-assistant/sessions', { websocket: true }, async (socket, request) => {
    const authentication = options.authenticator.authenticate(request.headers.authorization);
    if (!authentication.ok) {
      socket.close(1008, 'UNAUTHENTICATED');
      return;
    }

    let upstream: VoiceUpstreamSession | null = null;
    let closed = false;
    let interrupted = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let connectionTimer: ReturnType<typeof setTimeout> | null = null;

    const closeUpstream = (): void => {
      if (closed) return;
      closed = true;
      interrupted = false;
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (connectionTimer !== null) clearTimeout(connectionTimer);
      upstream?.close();
    };

    const resetIdleTimer = (): void => {
      if (closed || idleTimer === null) return;
      clearTimeout(idleTimer);
      const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000;
      idleTimer = setTimeout(() => {
        if (closed) return;
        sendControl(socket, 'error', { code: 'IDLE_TIMEOUT', message: 'The voice session exceeded the idle limit.' });
        socket.close(1008, 'IDLE_TIMEOUT');
      }, idleTimeoutMs);
    };

    socket.on('close', closeUpstream);
    socket.on('error', closeUpstream);

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (closed) return;

      const data = Array.isArray(raw)
        ? Buffer.concat(raw)
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : Buffer.from(raw);

      if (isBinary) {
        if (data.length === 0 || data.length > 64 * 1024) {
          sendControl(socket, 'error', { code: 'INVALID_FRAME', message: 'Audio frame size is outside the MVP limit.' });
          return;
        }
        if (upstream !== null) {
          resetIdleTimer();
          upstream.sendAudio(data);
        } else {
          sendControl(socket, 'error', { code: 'NOT_READY', message: 'Start the voice session before sending audio.' });
        }
        return;
      }

      if (data.length > 64 * 1024) {
        sendControl(socket, 'error', { code: 'INVALID_FRAME', message: 'Control frame is too large.' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString('utf8'));
      } catch {
        sendControl(socket, 'error', { code: 'INVALID_FRAME', message: 'Control frame must be valid JSON.' });
        return;
      }

      const control = controlSchema.safeParse(parsed);
      if (!control.success) {
        sendControl(socket, 'error', { code: 'INVALID_CONTROL', message: 'Control frame does not match the MVP protocol.' });
        return;
      }

      if (control.data.type === 'close') {
        socket.close(1000, 'CLOSED');
        return;
      }

      if (control.data.type === 'session_start') {
        if (upstream !== null) {
          sendControl(socket, 'error', { code: 'ALREADY_STARTED', message: 'This voice session is already started.' });
          return;
        }

        void options.provider.connect(authentication.data, control.data.payload.visitId, (event) => {
          if (closed) return;
          if (event.kind === 'ready') {
            sendControl(socket, 'ready');
          } else if (event.kind === 'inputTranscript') {
            resetIdleTimer();
            sendControl(socket, 'input_transcript', { text: event.text, isFinal: event.isFinal });
          } else if (event.kind === 'outputTranscript') {
            resetIdleTimer();
            sendControl(socket, 'output_transcript', { text: event.text, isFinal: event.isFinal });
          } else if (event.kind === 'outputAudio') {
            resetIdleTimer();
            if (!interrupted && socket.readyState === socket.OPEN) socket.send(event.data, { binary: true });
          } else if (event.kind === 'interrupted') {
            interrupted = true;
            sendControl(socket, 'interruption');
          } else if (event.kind === 'turnCompleted') {
            interrupted = false;
            resetIdleTimer();
            sendControl(socket, 'turn_completed');
          } else if (event.kind === 'closed') {
            sendControl(socket, 'closed', { reason: event.reason });
            socket.close(1011, 'UPSTREAM_CLOSED');
          }
        }).then((result) => {
          if (closed) {
            if (result.ok) result.data.close();
            return;
          }
          if (!result.ok) {
            sendControl(socket, 'error', { code: result.error.code, message: result.error.message });
            socket.close(1011, 'PROVIDER_UNAVAILABLE');
            return;
          }
          upstream = result.data;
          sendControl(socket, 'ready');

          const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000;
          const maxConnectionMs = options.maxConnectionMs ?? 30 * 60_000;
          idleTimer = setTimeout(() => {
            if (closed) return;
            sendControl(socket, 'error', { code: 'IDLE_TIMEOUT', message: 'The voice session exceeded the idle limit.' });
            socket.close(1008, 'IDLE_TIMEOUT');
          }, idleTimeoutMs);
          connectionTimer = setTimeout(() => {
            if (closed) return;
            sendControl(socket, 'error', { code: 'CONNECTION_LIMIT', message: 'The voice session exceeded the MVP connection limit.' });
            socket.close(1008, 'CONNECTION_LIMIT');
          }, maxConnectionMs);
        });
        return;
      }

      if (upstream === null) {
        sendControl(socket, 'error', { code: 'NOT_READY', message: 'Start the voice session before sending control input.' });
        return;
      }

      if (control.data.type === 'text_input') {
        interrupted = false;
        resetIdleTimer();
        upstream.sendText(control.data.payload.text);
      } else if (control.data.type === 'audio_end') {
        resetIdleTimer();
        upstream.sendAudioEnd();
      } else if (control.data.type === 'cancel_turn') {
        interrupted = true;
        resetIdleTimer();
        upstream.sendText('Stop the current response and wait for my next input.');
      }
    });
  });
};
