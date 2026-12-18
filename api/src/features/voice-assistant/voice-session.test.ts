import { describe, expect, it } from 'vitest';
import { ok } from '#core/types/result';
import type { VoiceUpstreamEvent, VoiceUpstreamProvider, VoiceUpstreamSession } from './types/voice-upstream.js';
import type { VoiceControlSender } from './protocol.js';
import { VoiceSession } from './voice-session.js';

const controlSender = (): VoiceControlSender & { readonly sent: Array<{ type: string; payload?: unknown }> } => {
  const sent: Array<{ type: string; payload?: unknown }> = [];
  return {
    sent,
    sendControl(type, payload) {
      sent.push({ type, payload });
    },
  };
};

const fakeSocket = () => {
  const binary: Buffer[] = [];
  const closed: Array<{ code?: number; reason?: string }> = [];
  return {
    binary,
    closed,
    socket: {
      OPEN: 1,
      readyState: 1,
      sendText: (_data: string) => {},
      sendBinary: (data: Buffer) => binary.push(Buffer.from(data)),
      close: (code?: number, reason?: string) => closed.push({ code, reason }),
    },
  };
};

describe('VoiceSession', () => {
  it('starts once, forwards text/audio, and suppresses interrupted audio', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const sentText: string[] = [];
    const sentAudio: Buffer[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: (data) => sentAudio.push(Buffer.from(data)),
      sendAudioEnd: () => {},
      sendText: (text) => sentText.push(text),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const control = controlSender();
    const fake = fakeSocket();
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fake.socket,
      control,
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
    });

    await session.start('visit-1');
    session.sendText('Tell me about tire balance.');
    session.sendAudio(Buffer.alloc(320));
    emit({ kind: 'interrupted' });
    emit({ kind: 'outputAudio', data: Buffer.alloc(480) });

    expect(sentText).toEqual(['Tell me about tire balance.']);
    expect(sentAudio).toHaveLength(1);
    expect(fake.binary).toHaveLength(0);
    expect(control.sent.map((entry) => entry.type)).toContain('ready');
    expect(control.sent.map((entry) => entry.type)).toContain('interruption');

    session.dispose();
  });

  it('rejects text and audio before provider setup', () => {
    const provider: VoiceUpstreamProvider = {
      async connect() {
        throw new Error('not used');
      },
    };
    const control = controlSender();
    const fake = fakeSocket();
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fake.socket,
      control,
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
    });

    session.sendText('Hello');
    session.sendAudio(Buffer.alloc(320));

    expect(control.sent.map((entry) => entry.payload)).toContainEqual({
      code: 'NOT_READY',
      message: 'Start the voice session before sending control input.',
    });
  });

  it('closes the upstream session when disposed', async () => {
    let closeCount = 0;
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      close: () => { closeCount += 1; },
    };
    const provider: VoiceUpstreamProvider = {
      async connect() {
        return ok(upstream);
      },
    };
    const fake = fakeSocket();
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fake.socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
    });

    await session.start('visit-1');
    session.dispose();

    expect(closeCount).toBe(1);
  });
});
