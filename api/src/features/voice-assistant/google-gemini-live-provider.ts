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
import { geminiLiveMessageSchema } from './types/gemini-live-message.js';

export type GoogleGeminiLiveProviderOptions = {
  readonly apiKey: string;
  readonly model: string;
  readonly setupDeadlineMs?: number;
};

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
              const parsed = geminiLiveMessageSchema.safeParse(message);
              if (!parsed.success) return;

              const serverContent = parsed.data.serverContent;
              if (!serverContent) return;

              if (serverContent.interrupted === true) {
                onEvent({ kind: voiceUpstreamKinds.interrupted });
              }

              if (serverContent.turnComplete === true) {
                onEvent({ kind: voiceUpstreamKinds.turnCompleted });
              }

              const inputTranscript = serverContent.inputTranscription?.text;
              if (inputTranscript !== undefined) {
                onEvent({
                  kind: voiceUpstreamKinds.inputTranscript,
                  text: inputTranscript,
                  isFinal: serverContent.turnComplete === true,
                });
              }

              const outputTranscript = serverContent.outputTranscription?.text;
              if (outputTranscript !== undefined) {
                onEvent({
                  kind: voiceUpstreamKinds.outputTranscript,
                  text: outputTranscript,
                  isFinal: serverContent.turnComplete === true,
                });
              }

              for (const part of serverContent.modelTurn?.parts ?? []) {
                const inlineData = 'inlineData' in part ? part.inlineData : undefined;
                if (inlineData?.mimeType?.startsWith('audio/') && inlineData.data !== undefined) {
                  onEvent({
                    kind: voiceUpstreamKinds.outputAudio,
                    data: Buffer.from(inlineData.data, 'base64'),
                  });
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
