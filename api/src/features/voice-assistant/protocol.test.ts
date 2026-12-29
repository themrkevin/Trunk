import { describe, expect, it } from 'vitest';
import {
  decodeVoiceFrame,
  parseVoiceControl,
  PROTOCOL_VERSION,
  voiceProtocol,
} from './protocol.js';

describe('voice assistant protocol', () => {
  it('parses a valid session start frame', () => {
    const frame = decodeVoiceFrame(Buffer.from(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      type: voiceProtocol.client.sessionStart,
      payload: { visitId: 'visit-1' },
    })), false);

    expect(frame.kind).toBe('control');
    if (frame.kind !== 'control') return;
    expect(parseVoiceControl(frame.data)).toEqual({
      ok: true,
      data: {
        protocolVersion: PROTOCOL_VERSION,
        type: voiceProtocol.client.sessionStart,
        payload: { visitId: 'visit-1' },
      },
    });
  });

  it('parses optional raceSessionId context in session start', () => {
    const frame = decodeVoiceFrame(Buffer.from(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      type: voiceProtocol.client.sessionStart,
      payload: { visitId: 'visit-1', raceSessionId: 'session-1' },
    })), false);

    expect(frame.kind).toBe('control');
    if (frame.kind !== 'control') return;
    expect(parseVoiceControl(frame.data)).toEqual({
      ok: true,
      data: {
        protocolVersion: PROTOCOL_VERSION,
        type: voiceProtocol.client.sessionStart,
        payload: { visitId: 'visit-1', raceSessionId: 'session-1' },
      },
    });
  });

  it('rejects oversized audio and malformed control frames', () => {
    expect(decodeVoiceFrame(Buffer.alloc(64 * 1024 + 1), true)).toEqual({
      kind: 'invalid',
      code: voiceProtocol.errorCodes.invalidFrame,
      message: 'Audio frame size is outside the MVP limit.',
    });

    const malformed = decodeVoiceFrame(Buffer.from('{bad json'), false);
    expect(malformed.kind).toBe('control');
    if (malformed.kind !== 'control') return;
    expect(parseVoiceControl(malformed.data)).toEqual({
      ok: false,
      code: voiceProtocol.errorCodes.invalidFrame,
      message: 'Control frame must be valid JSON.',
    });
  });

  it('rejects unsupported control types', () => {
    const frame = decodeVoiceFrame(Buffer.from(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      type: 'tool_response',
      payload: {},
    })), false);

    expect(frame.kind).toBe('control');
    if (frame.kind !== 'control') return;
    expect(parseVoiceControl(frame.data)).toMatchObject({
      ok: false,
      code: voiceProtocol.errorCodes.invalidControl,
    });
  });
});
