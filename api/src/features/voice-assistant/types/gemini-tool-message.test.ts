import { describe, expect, it } from 'vitest';
import { geminiToolCallMessageSchema } from './gemini-tool-message.js';

describe('Gemini Live tool callback schema', () => {
  it('parses multiple function calls and arguments', () => {
    const result = geminiToolCallMessageSchema.safeParse({
      toolCall: {
        functionCalls: [
          { id: 'call-1', name: 'get_race_anomalies', args: { raceSessionId: 'session-1', limit: 8 } },
          { id: 'call-2', name: 'get_race_anomalies', args: { cornerIndex: 2 } },
        ],
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.toolCall?.functionCalls).toHaveLength(2);
  });

  it('parses tool cancellation IDs', () => {
    const result = geminiToolCallMessageSchema.safeParse({
      toolCallCancellation: { ids: ['call-1', 'call-2'] },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.toolCallCancellation?.ids).toEqual(['call-1', 'call-2']);
  });

  it('rejects invalid function-call field types', () => {
    expect(geminiToolCallMessageSchema.safeParse({
      toolCall: { functionCalls: [{ id: 12, name: 'get_race_anomalies' }] },
    }).success).toBe(false);
  });
});
