import { describe, expect, it } from 'vitest';
import { geminiLiveMessageSchema } from './gemini-live-message.js';

describe('Gemini Live callback message schema', () => {
  it('parses transcripts, interruption, turn completion, and audio', () => {
    const encodedAudio = Buffer.from([1, 2, 3]).toString('base64');
    const result = geminiLiveMessageSchema.safeParse({
      serverContent: {
        interrupted: true,
        turnComplete: true,
        inputTranscription: { text: 'hello' },
        outputTranscription: { text: 'welcome' },
        modelTurn: {
          parts: [{
            inlineData: {
              mimeType: 'audio/pcm;rate=24000',
              data: encodedAudio,
            },
          }],
        },
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.serverContent?.interrupted).toBe(true);
    expect(result.data.serverContent?.inputTranscription?.text).toBe('hello');
    expect(result.data.serverContent?.outputTranscription?.text).toBe('welcome');
    expect(result.data.serverContent?.modelTurn?.parts?.[0]).toMatchObject({
      inlineData: { data: encodedAudio },
    });
  });

  it('accepts unrelated provider messages as passthrough without server content', () => {
    expect(geminiLiveMessageSchema.safeParse({ setupComplete: {} }).success).toBe(true);
  });

  it('rejects invalid server-content field types', () => {
    expect(geminiLiveMessageSchema.safeParse({
      serverContent: { interrupted: 'yes' },
    }).success).toBe(false);
  });
});
