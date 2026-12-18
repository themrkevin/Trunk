import { GoogleGenAI, Modality, Type } from '@google/genai';

console.log = () => {};
console.warn = () => {};
console.error = () => {};
console.info = () => {};
console.debug = () => {};

const results = {
  setupAcknowledged: false,
  toolCallsReceived: 0,
  toolResultsSent: 0,
  matchingCallIdsReturned: 0,
  unexpectedToolShape: false,
  audioChunksReceived: 0,
  toolResultTurnCompleted: false,
};

let session;
let finished = false;
let deadline;
const completedIds = new Set();

const finish = (outcome) => {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  try {
    session?.close();
  } catch {}
  process.stdout.write(`${JSON.stringify({ outcome, ...results })}\n`);
  process.exit(outcome === 'observations_complete' ? 0 : 1);
};

process.on('uncaughtException', () => finish('sanitized_runtime_failure'));
process.on('unhandledRejection', () => finish('sanitized_runtime_failure'));
process.on('SIGINT', () => finish('cancelled'));
process.on('SIGTERM', () => finish('cancelled'));

const handleMessage = (message) => {
  if (finished) return;

  if (message.serverContent?.turnComplete === true && results.toolResultsSent > 0) {
    results.toolResultTurnCompleted = true;
  }

  const responses = [];
  for (const call of message.toolCall?.functionCalls ?? []) {
    if (typeof call.id !== 'string' || call.name !== 'get_race_anomalies') {
      results.unexpectedToolShape = true;
      finish('unexpected_tool_shape');
      return;
    }

    if (completedIds.has(call.id)) continue;

    results.toolCallsReceived += 1;
    completedIds.add(call.id);
    responses.push({
      id: call.id,
      name: call.name,
      response: {
        status: 'available',
        contentHash: 'synthetic-content-1',
        carCode: null,
        lapFirst: 4,
        lapLast: 4,
        anomalyCount: 2,
        anomalies: [
          {
            kind: 'domain-caution',
            lapNumber: 4,
            cornerIndex: 2,
            evidenceConfidence: 0.87,
            domain: 'gripUtilization',
          },
          {
            kind: 'data-warning',
            lapNumber: 4,
            cornerIndex: 2,
            evidenceConfidence: 0.87,
            warning: 'insufficient_speed_range',
          },
        ],
      },
    });
  }

  if (responses.length > 0) {
    session.sendToolResponse({ functionResponses: responses });
    results.toolResultsSent += responses.length;
    results.matchingCallIdsReturned += responses.length;
  }

  const parts = message.serverContent?.modelTurn?.parts ?? [];
  for (const part of parts) {
    if (part.inlineData?.mimeType?.startsWith('audio/')) {
      results.audioChunksReceived += 1;
    }
  }

  if (results.toolResultTurnCompleted && results.audioChunksReceived > 0) {
    finish('observations_complete');
  }
};

if (!process.env.GEMINI_API_KEY) finish('missing_key');
deadline = setTimeout(() => finish('deadline_reached'), 45_000);

try {
  const client = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { apiVersion: 'v1beta' },
  });

  session = await client.live.connect({
    model: process.env.GEMINI_LIVE_MODEL ?? 'gemini-3.1-flash-live-preview',
    config: {
      responseModalities: [Modality.AUDIO],
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      systemInstruction: 'Synthetic API compatibility test. Follow the request briefly. Use get_race_anomalies only when asked. Treat tool data as synthetic test data, not evidence or tuning advice.',
      tools: [{ functionDeclarations: [{
        name: 'get_race_anomalies',
        description: 'Get synthetic race anomalies for a live API tool-calling smoke test.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            contentHash: { type: Type.STRING, description: 'Synthetic race recording content hash.' },
            lapNumber: { type: Type.INTEGER, description: 'Optional lap number filter.' },
            cornerIndex: { type: Type.INTEGER, description: 'Optional corner index filter.' },
            limit: { type: Type.INTEGER, description: 'Maximum anomalies to return, from 1 to 16.' },
          },
          required: ['contentHash'],
        },
      }] }],
    },
    callbacks: {
      onmessage: (message) => queueMicrotask(() => handleMessage(message)),
      onerror: () => finish('sanitized_transport_failure'),
      onclose: () => finish('upstream_closed'),
    },
  });

  results.setupAcknowledged = true;
  session.sendClientContent({
    turns: [{ role: 'user', parts: [{ text:
      'Use get_race_anomalies for synthetic-content-1 on lap 4. After the result, say test complete briefly.' }] }],
    turnComplete: true,
  });
} catch {
  finish('sanitized_connect_or_send_failure');
}
