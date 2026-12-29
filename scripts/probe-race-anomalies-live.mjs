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
  pendingToolCallReceived: false,
  pendingToolCancellationAttempted: false,
  cancellationIdsReceived: 0,
  cancellationMatchedPendingTool: false,
  syntheticActivitySent: false,
};

let session;
let finished = false;
let deadline;
let stage = 'initial';
const completedIds = new Set();
const pendingIds = new Set();

const finish = (outcome) => {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  try {
    session?.close();
  } catch {}
  process.stdout.write(`${JSON.stringify({ outcome, ...results })}\n`);
  const completedOutcomes = new Set([
    'observations_complete',
    'cancellation_not_observed',
    'pending_tool_not_received',
  ]);
  process.exit(completedOutcomes.has(outcome) ? 0 : 1);
};

process.on('uncaughtException', () => finish('sanitized_runtime_failure'));
process.on('unhandledRejection', () => finish('sanitized_runtime_failure'));
process.on('SIGINT', () => finish('cancelled'));
process.on('SIGTERM', () => finish('cancelled'));

const sendSyntheticActivity = (text) => {
  results.syntheticActivitySent = true;
  session.sendRealtimeInput({ activityStart: {} });
  session.sendRealtimeInput({ text });
  session.sendRealtimeInput({ activityEnd: {} });
};

const handleMessage = (message) => {
  if (finished) return;

  const cancelledIds = message.toolCallCancellation?.ids ?? [];
  results.cancellationIdsReceived += cancelledIds.length;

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

    if (completedIds.has(call.id) || pendingIds.has(call.id)) continue;

    results.toolCallsReceived += 1;
    if (stage === 'pending_requested') {
      pendingIds.add(call.id);
      results.pendingToolCallReceived = true;
    } else {
      completedIds.add(call.id);
      responses.push({
        id: call.id,
        name: call.name,
        response: {
          status: 'available',
          raceSessionId: 'synthetic-session-1',
        },
      });
    }
  }

  for (const identifier of cancelledIds) {
    if (pendingIds.delete(identifier)) {
      results.cancellationMatchedPendingTool = true;
    }
  }

  if (results.cancellationMatchedPendingTool) {
    finish('observations_complete');
    return;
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

  if (stage === 'initial' && results.toolResultTurnCompleted && results.audioChunksReceived > 0) {
    stage = 'pending_requested';
    sendSyntheticActivity('Cancel that lookup before it returns. Call get_race_anomalies once for synthetic-pending-session on lap 4.');
  } else if (pendingIds.size > 0 && stage === 'pending_requested') {
    stage = 'pending_interrupted';
    results.pendingToolCancellationAttempted = true;
    sendSyntheticActivity('Cancel that lookup. Do not call tools again.');
  } else if (stage === 'pending_requested' && message.serverContent?.turnComplete === true) {
    finish('pending_tool_not_received');
  } else if (stage === 'pending_interrupted' && message.serverContent?.turnComplete === true) {
    finish('cancellation_not_observed');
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
            raceSessionId: { type: Type.STRING, description: 'Synthetic race session ID.' },
            lapNumber: { type: Type.INTEGER, description: 'Optional lap number filter.' },
            cornerIndex: { type: Type.INTEGER, description: 'Optional corner index filter.' },
            limit: { type: Type.INTEGER, description: 'Maximum anomalies to return, from 1 to 16.' },
          },
          required: ['raceSessionId'],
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
      'Use get_race_anomalies for synthetic-session-1 on lap 4. After the result, say test complete briefly.' }] }],
    turnComplete: true,
  });
} catch {
  finish('sanitized_connect_or_send_failure');
}
