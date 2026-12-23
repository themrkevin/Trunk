import { z } from 'zod';

export const voiceProtocol = {
  version: 'voice-assistant/mvp',
  client: {
    sessionStart: 'session_start',
    textInput: 'text_input',
    audioEnd: 'audio_end',
    cancelTurn: 'cancel_turn',
    close: 'close',
  },
  server: {
    ready: 'ready',
    inputTranscript: 'input_transcript',
    outputTranscript: 'output_transcript',
    interrupted: 'interruption',
    turnCompleted: 'turn_completed',
    error: 'error',
    closed: 'closed',
  },
  closeReasons: {
    normal: 'CLOSED',
    upstreamClosed: 'UPSTREAM_CLOSED',
  },
  errorCodes: {
    invalidFrame: 'INVALID_FRAME',
    invalidControl: 'INVALID_CONTROL',
    alreadyStarted: 'ALREADY_STARTED',
    notReady: 'NOT_READY',
    providerUnavailable: 'PROVIDER_UNAVAILABLE',
    setupFailed: 'SETUP_FAILED',
    idleTimeout: 'IDLE_TIMEOUT',
    connectionLimit: 'CONNECTION_LIMIT',
  },
} as const;

export const PROTOCOL_VERSION = voiceProtocol.version;
export const MAX_CONTROL_FRAME_BYTES = 64 * 1024;
export const MAX_AUDIO_FRAME_BYTES = 64 * 1024;

const sessionStartSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  type: z.literal(voiceProtocol.client.sessionStart),
  payload: z.object({
    visitId: z.string().trim().min(1).max(128),
    raceSessionId: z.string().trim().min(1).max(128).optional(),
  }).strict(),
});

const textInputSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  type: z.literal(voiceProtocol.client.textInput),
  payload: z.object({
    text: z.string().trim().min(1).max(16_384),
  }),
});

export const voiceControlSchema = z.discriminatedUnion('type', [
  sessionStartSchema,
  textInputSchema,
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.enum([
      voiceProtocol.client.audioEnd,
      voiceProtocol.client.cancelTurn,
      voiceProtocol.client.close,
    ]),
  }),
]);

export type VoiceControlMessage = z.infer<typeof voiceControlSchema>;

export type RawVoiceFrame =
  | { readonly kind: 'binary'; readonly data: Buffer }
  | { readonly kind: 'control'; readonly data: Buffer }
  | { readonly kind: 'invalid'; readonly code: typeof voiceProtocol.errorCodes.invalidFrame; readonly message: string };

export const decodeVoiceFrame = (
  raw: Buffer | ArrayBuffer | Buffer[],
  isBinary: boolean,
): RawVoiceFrame => {
  const data = Array.isArray(raw)
    ? Buffer.concat(raw)
    : raw instanceof ArrayBuffer
      ? Buffer.from(raw)
      : Buffer.from(raw);

  if (isBinary) {
    if (data.length === 0 || data.length > MAX_AUDIO_FRAME_BYTES) {
      return {
        kind: 'invalid',
        code: voiceProtocol.errorCodes.invalidFrame,
        message: 'Audio frame size is outside the MVP limit.',
      };
    }
    return { kind: 'binary', data };
  }

  if (data.length > MAX_CONTROL_FRAME_BYTES) {
    return {
      kind: 'invalid',
      code: voiceProtocol.errorCodes.invalidFrame,
      message: 'Control frame is too large.',
    };
  }

  return { kind: 'control', data };
};

export const parseVoiceControl = (
  data: Buffer,
): { readonly ok: true; readonly data: VoiceControlMessage } | {
  readonly ok: false;
  readonly code:
    | typeof voiceProtocol.errorCodes.invalidFrame
    | typeof voiceProtocol.errorCodes.invalidControl;
  readonly message: string;
} => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch {
    return {
      ok: false,
      code: 'INVALID_FRAME',
      message: 'Control frame must be valid JSON.',
    };
  }

  const result = voiceControlSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      code: voiceProtocol.errorCodes.invalidControl,
      message: 'Control frame does not match the MVP protocol.',
    };
  }
  return { ok: true, data: result.data };
};

export type VoiceControlSender = {
  readonly sendControl: (type: string, payload?: unknown) => void;
};

export const createControlSender = (
  send: (data: string) => void,
): VoiceControlSender => ({
  sendControl(type, payload) {
    send(JSON.stringify({ protocolVersion: voiceProtocol.version, type, payload }));
  },
});
