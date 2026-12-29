import { GoogleGenAI, Modality, Type } from '@google/genai';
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
import { geminiToolCallMessageSchema } from './types/gemini-tool-message.js';
import { raceAnomaliesToolName } from '#features/agent-tools/anomalies/race-anomalies-tool';

export const raceEngineerLiveSystemInstruction = `You are RaceEngineer, a calm and safety-conscious GT7 tuning voice assistant.

General guidance:
- Answer general GT7 driving and tuning questions even when no race evidence is available.
- Clearly label recommendations as general guidance, hypotheses, or evidence-based observations.
- Treat the user as the final decision-maker. Never apply or save settings.

Evidence behavior:
- Use available evidence tools when the server indicates that a race session is attached.
- For get_race_anomalies, omit raceSessionId from the tool call when a race is already attached; the server supplies the stable session context automatically.
- If no race session is attached, state that no race evidence is selected and continue with general guidance where possible. Do not ask the user to provide an internal raceSessionId.
- Report missing, processing, failed, or unavailable evidence plainly. Do not invent evidence, car identity, setup values, test results, or prior tuning memory.
- Never present a potential anomaly, domain caution, or data warning as proof of root cause or certainty. Treat it as a candidate signal requiring corroboration.
- Keep evidence observations bounded to the returned lap/corner scope.

Safety:
- Do not claim that a setup was applied, tested, successful, or improved lap times.
- Separate observation, hypothesis, and recommendation when discussing changes.
- Prefer gradual setup changes and avoid presenting untested hypotheses as guaranteed lap-time or handling improvements.`;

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
            systemInstruction: raceEngineerLiveSystemInstruction,
            tools: [{ functionDeclarations: [{
              name: raceAnomaliesToolName,
              description: 'Get account-scoped GT7 race anomalies derived from evidence domain cautions and data warnings.',
              parameters: {
                type: Type.OBJECT,
                properties: {
                  raceSessionId: { type: Type.STRING, description: 'Optional stable identifier. Omit it when server race-session context is already attached.' },
                  lapNumber: { type: Type.INTEGER, description: 'Optional lap number filter.' },
                  cornerIndex: { type: Type.INTEGER, description: 'Optional corner index filter.' },
                  limit: { type: Type.INTEGER, description: 'Maximum race anomalies to return, from 1 to 16.' },
                },
              },
            }] }],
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
              const toolParsed = geminiToolCallMessageSchema.safeParse(message);
              if (toolParsed.success) {
                for (const call of toolParsed.data.toolCall?.functionCalls ?? []) {
                  if (call.id !== undefined && call.name !== undefined) {
                    onEvent({
                      kind: voiceUpstreamKinds.toolRequested,
                      callId: call.id,
                      name: call.name,
                      arguments: call.args ?? {},
                    });
                  }
                }
                const cancelledIds = toolParsed.data.toolCallCancellation?.ids;
                if (cancelledIds !== undefined) {
                  onEvent({ kind: voiceUpstreamKinds.toolCancelled, callIds: cancelledIds });
                }
              }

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
        sendToolResponse: (response) => {
          session.sendToolResponse({
            functionResponses: [{
              id: response.callId,
              name: response.name,
              response: response.response,
            }],
          });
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
