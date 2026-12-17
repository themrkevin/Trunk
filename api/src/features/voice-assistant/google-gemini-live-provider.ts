import { GoogleGenAI, Modality } from '@google/genai';
import type { AuthenticatedSubject } from '#core/auth';
import { err, ok } from '#core/types/result';
import { voiceUpstreamKinds } from './types/voice-upstream.js';
import type {
  VoiceUpstreamEvent,
  VoiceUpstreamProvider,
  VoiceUpstreamSession,
} from './types/voice-upstream.js';
import { voiceProtocol } from './protocol.js';

export type GoogleGeminiLiveProviderOptions = {
  readonly apiKey: string;
  readonly model: string;
  readonly setupDeadlineMs?: number;
};

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null;

const readString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export const createGoogleGeminiLiveProvider = (
  options: GoogleGeminiLiveProviderOptions,
): VoiceUpstreamProvider => ({
  async connect(
    _subject: AuthenticatedSubject,
    visitId: string,
    onEvent: (event: VoiceUpstreamEvent) => void,
  ) {
    const client = new GoogleGenAI({ apiKey: options.apiKey });
    const abortController = new AbortController();
    const setupDeadlineMs = options.setupDeadlineMs ?? 10_000;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          abortController.abort();
          reject(new Error('Gemini Live setup timed out.'));
        }, setupDeadlineMs);
      });

      const session = await Promise.race([
        client.live.connect({
          model: options.model,
          config: {
            abortSignal: abortController.signal,
            responseModalities: [Modality.AUDIO],
            systemInstruction: 'You are RaceEngineer, a calm and safety-conscious GT7 tuning voice assistant. This MVP has no race recording, extracted evidence, setup snapshot, car identity, preferences, or prior tuning memory. Answer general tuning questions clearly and do not claim to know facts outside the conversation. Never apply or save settings.',
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: false,
              },
            },
          },
          callbacks: {
            onmessage: (message: unknown) => {
              if (!isRecord(message)) return;

              const serverContent = isRecord(message.serverContent)
                ? message.serverContent
                : null;
              if (serverContent?.interrupted === true) {
                onEvent({ kind: voiceUpstreamKinds.interrupted });
              }

              if (serverContent?.turnComplete === true) {
                onEvent({ kind: voiceUpstreamKinds.turnCompleted });
              }

              const inputTranscript = serverContent !== null && isRecord(serverContent.inputTranscription)
                ? readString(serverContent.inputTranscription.text)
                : null;
              if (inputTranscript !== null && serverContent !== null) {
                onEvent({ kind: voiceUpstreamKinds.inputTranscript, text: inputTranscript, isFinal: serverContent.turnComplete === true });
              }

              const outputTranscript = serverContent !== null && isRecord(serverContent.outputTranscription)
                ? readString(serverContent.outputTranscription.text)
                : null;
              if (outputTranscript !== null && serverContent !== null) {
                onEvent({ kind: voiceUpstreamKinds.outputTranscript, text: outputTranscript, isFinal: serverContent.turnComplete === true });
              }

              if (isRecord(serverContent?.modelTurn)) {
                const parts = Array.isArray(serverContent.modelTurn.parts)
                  ? serverContent.modelTurn.parts
                  : [];
                for (const part of parts) {
                  if (!isRecord(part) || !isRecord(part.inlineData)) continue;
                  const mimeType = readString(part.inlineData.mimeType);
                  const encoded = readString(part.inlineData.data);
                  if (mimeType?.startsWith('audio/') && encoded !== null) {
                    onEvent({ kind: voiceUpstreamKinds.outputAudio, data: Buffer.from(encoded, 'base64') });
                  }
                }
              }
            },
            onclose: () => onEvent({ kind: voiceUpstreamKinds.closed, reason: null }),
            onerror: () => onEvent({ kind: voiceUpstreamKinds.closed, reason: 'upstream_error' }),
          },
        }),
        deadline,
      ]);

      if (timeout !== null) {
        clearTimeout(timeout);
      }

      const upstreamSession: VoiceUpstreamSession = {
        sendAudio: (data: Buffer) => {
          session.sendRealtimeInput({
            audio: {
              mimeType: 'audio/pcm;rate=16000',
              data: data.toString('base64'),
            },
          });
        },
        sendAudioEnd: () => {
          session.sendRealtimeInput({ audioStreamEnd: true });
        },
        sendText: (text: string) => {
          session.sendClientContent({
            turns: [{ role: 'user', parts: [{ text }] }],
            turnComplete: true,
          });
        },
        close: () => session.close(),
      };

      return ok(upstreamSession);
    } catch {
      if (timeout !== null) clearTimeout(timeout);
      return err({ code: voiceProtocol.errorCodes.setupFailed, message: 'Gemini Live could not establish the voice session.' });
    }
  },
});
