import type { FastifyPluginAsync } from 'fastify';
import type { AuthenticatedSubject, Authenticator } from '#core/auth';
import type { VoiceUpstreamProvider } from './types/voice-upstream.js';
import type { RaceAnomaliesTool } from '#features/agent-tools/anomalies/race-anomalies-tool';
import { createControlSender, decodeVoiceFrame, parseVoiceControl, voiceProtocol } from './protocol.js';
import { VoiceSession } from './voice-session.js';

declare module 'fastify' {
  interface FastifyRequest {
    voiceAuthenticatedSubject?: AuthenticatedSubject;
  }
}

export type VoiceAssistantPluginOptions = {
  readonly authenticator: Authenticator;
  readonly provider: VoiceUpstreamProvider;
  readonly idleTimeoutMs?: number;
  readonly maxConnectionMs?: number;
  readonly raceAnomaliesTool?: RaceAnomaliesTool;
  readonly toolTimeoutMs?: number;
};

export const voiceAssistantPlugin: FastifyPluginAsync<VoiceAssistantPluginOptions> = async (
  fastify,
  options,
): Promise<void> => {
  fastify.get('/v1/voice-assistant/sessions', {
    websocket: true,
    preValidation: async (request, reply) => {
      const authentication = options.authenticator.authenticate(request.headers.authorization);
      if (!authentication.ok) {
        return reply.code(401).send({ ok: false, error: authentication.error });
      }
      request.voiceAuthenticatedSubject = authentication.data;
    },
  }, async (socket, request) => {
    const authentication = request.voiceAuthenticatedSubject;
    if (!authentication) {
      socket.close(1008, 'UNAUTHENTICATED');
      return;
    }

    const control = createControlSender((data) => socket.send(data));
    const session = new VoiceSession({
      provider: options.provider,
      subject: authentication,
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
      diagnosticsLogger: {
        info: (event) => fastify.log.info(event, 'voice diagnostic'),
        error: (event) => fastify.log.error(event, 'voice diagnostic'),
      },
      idleTimeoutMs: options.idleTimeoutMs ?? 5 * 60_000,
      maxConnectionMs: options.maxConnectionMs ?? 30 * 60_000,
      raceAnomaliesTool: options.raceAnomaliesTool,
      toolTimeoutMs: options.toolTimeoutMs,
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
        void session.start(
          controlMessage.data.payload.visitId,
          controlMessage.data.payload.raceSessionId,
        );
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
