import type { FastifyPluginAsync } from 'fastify';
import type { Authenticator } from '#core/auth';
import type { VoiceUpstreamProvider } from './types/voice-upstream.js';
import { createControlSender, decodeVoiceFrame, parseVoiceControl, voiceProtocol } from './protocol.js';
import { VoiceSession } from './voice-session.js';

export type VoiceAssistantPluginOptions = {
  readonly authenticator: Authenticator;
  readonly provider: VoiceUpstreamProvider;
  readonly idleTimeoutMs?: number;
  readonly maxConnectionMs?: number;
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

    const control = createControlSender((data) => socket.send(data));
    const session = new VoiceSession({
      provider: options.provider,
      subject: authentication.data,
      socket: {
        OPEN: socket.OPEN,
        get readyState() {
          return socket.readyState;
        },
        sendText: (data) => socket.send(data),
        sendBinary: (data) => socket.send(data, { binary: true }),
        close: (code, reason) => socket.close(code, reason),
      },
      control,
      idleTimeoutMs: options.idleTimeoutMs ?? 5 * 60_000,
      maxConnectionMs: options.maxConnectionMs ?? 30 * 60_000,
    });

    socket.on('close', () => session.dispose());
    socket.on('error', () => session.dispose());

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      const frame = decodeVoiceFrame(raw, isBinary);
      if (frame.kind === 'invalid') {
        control.sendControl(voiceProtocol.server.error, {
          code: frame.code,
          message: frame.message,
        });
        return;
      }

      if (frame.kind === 'binary') {
        session.sendAudio(frame.data);
        return;
      }

      const controlMessage = parseVoiceControl(frame.data);
      if (!controlMessage.ok) {
        control.sendControl(voiceProtocol.server.error, {
          code: controlMessage.code,
          message: controlMessage.message,
        });
        return;
      }

      if (controlMessage.data.type === voiceProtocol.client.close) {
        session.closeSession(1000, voiceProtocol.closeReasons.normal);
      } else if (controlMessage.data.type === voiceProtocol.client.sessionStart) {
        void session.start(controlMessage.data.payload.visitId);
      } else if (controlMessage.data.type === voiceProtocol.client.textInput) {
        session.sendText(controlMessage.data.payload.text);
      } else if (controlMessage.data.type === voiceProtocol.client.audioEnd) {
        session.endAudio();
      } else if (controlMessage.data.type === voiceProtocol.client.cancelTurn) {
        session.cancelTurn();
      }
    });
  });
};
