import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '#core/types/result';
import type { VoiceUpstreamEvent, VoiceUpstreamProvider, VoiceUpstreamSession } from './types/voice-upstream.js';
import { voiceProtocol, type VoiceControlSender } from './protocol.js';
import { VoiceSession, voiceSessionMessages } from './voice-session.js';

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

afterEach(() => {
  vi.useRealTimers();
});

describe('VoiceSession', () => {
  it('starts once, forwards text/audio, and suppresses interrupted audio', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const sentText: string[] = [];
    const sentAudio: Buffer[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: (data) => sentAudio.push(Buffer.from(data)),
      sendAudioEnd: () => {},
      sendText: (text) => sentText.push(text),
      sendToolResponse: () => {},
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

  it('rejects a second start after provider setup', async () => {
    let connectCount = 0;
    const provider: VoiceUpstreamProvider = {
      async connect() {
        connectCount += 1;
        return ok({
          sendAudio: () => {},
          sendAudioEnd: () => {},
          sendText: () => {},
          close: () => {},
        });
      },
    };
    const control = controlSender();
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control,
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
    });

    await session.start('visit-1');
    await session.start('visit-2');

    expect(connectCount).toBe(1);
    expect(control.sent).toContainEqual({
      type: voiceProtocol.server.error,
      payload: {
        code: voiceProtocol.errorCodes.alreadyStarted,
        message: voiceSessionMessages.alreadyStarted,
      },
    });
  });

  it('closes on idle timeout and connection limit', async () => {
    vi.useFakeTimers();
    let upstreamCloseCount = 0;
    const provider: VoiceUpstreamProvider = {
      async connect() {
        return ok({
          sendAudio: () => {},
          sendAudioEnd: () => {},
          sendText: () => {},
          close: () => { upstreamCloseCount += 1; },
        });
      },
    };

    const idleControl = controlSender();
    const idleSocket = fakeSocket();
    const idleSession = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: idleSocket.socket,
      control: idleControl,
      idleTimeoutMs: 100,
      maxConnectionMs: 300_000,
    });
    await idleSession.start('idle');
    await vi.advanceTimersByTimeAsync(101);

    expect(idleControl.sent).toContainEqual({
      type: voiceProtocol.server.error,
      payload: {
        code: voiceProtocol.errorCodes.idleTimeout,
        message: voiceSessionMessages.idleTimeout,
      },
    });
    expect(idleSocket.closed).toContainEqual({ code: 1008, reason: voiceProtocol.errorCodes.idleTimeout });

    const limitControl = controlSender();
    const limitSocket = fakeSocket();
    const limitSession = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: limitSocket.socket,
      control: limitControl,
      idleTimeoutMs: 300_000,
      maxConnectionMs: 100,
    });
    await limitSession.start('limit');
    await vi.advanceTimersByTimeAsync(101);

    expect(limitControl.sent).toContainEqual({
      type: voiceProtocol.server.error,
      payload: {
        code: voiceProtocol.errorCodes.connectionLimit,
        message: voiceSessionMessages.connectionLimit,
      },
    });
    expect(limitSocket.closed).toContainEqual({ code: 1008, reason: voiceProtocol.errorCodes.connectionLimit });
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
      message: voiceSessionMessages.controlNotReady,
    });
  });

  it('forwards transcripts and upstream close events', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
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
    emit({ kind: 'outputTranscript', text: 'Try a gentler setup.', isFinal: true });
    emit({ kind: 'closed', reason: 'upstream_error' });

    expect(control.sent).toContainEqual({
      type: voiceProtocol.server.outputTranscript,
      payload: { text: 'Try a gentler setup.', isFinal: true },
    });
    expect(control.sent).toContainEqual({
      type: voiceProtocol.server.closed,
      payload: { reason: 'upstream_error' },
    });
  });

  it('does not send output audio to a non-open consumer', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok({
          sendAudio: () => {},
          sendAudioEnd: () => {},
          sendText: () => {},
          close: () => {},
        });
      },
    };
    const fake = fakeSocket();
    fake.socket.readyState = 3;
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fake.socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
    });

    await session.start('visit-1');
    emit({ kind: 'outputAudio', data: Buffer.alloc(480) });

    expect(fake.binary).toHaveLength(0);
  });

  it('executes race anomaly tool requests and returns the matching response', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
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
      raceAnomaliesTool: {
        async execute() {
          return ok({
            status: 'missing',
            raceSessionId: 'session-1',
            message: 'No race evidence session was found for this race session ID.',
          });
        },
      },
    });

    await session.start('visit-1');
    emit({
      kind: 'toolRequested',
      callId: 'call-1',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });

    await vi.waitFor(() => {
      expect(toolResponses).toHaveLength(1);
    });
    expect(toolResponses[0]).toMatchObject({
      callId: 'call-1',
      name: 'get_race_anomalies',
      response: { status: 'missing', raceSessionId: 'session-1' },
    });
  });

  it('returns a typed timeout response and suppresses a late duplicate result', async () => {
    vi.useFakeTimers();
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
      toolTimeoutMs: 10,
      raceAnomaliesTool: {
        async execute() {
          return await new Promise<never>(() => {});
        },
      },
    });

    await session.start('visit-1');
    emit({
      kind: 'toolRequested',
      callId: 'timeout-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });

    await vi.advanceTimersByTimeAsync(10);

    expect(toolResponses).toEqual([{
      callId: 'timeout-call',
      name: 'get_race_anomalies',
      response: {
        status: 'failed',
        code: 'TOOL_TIMEOUT',
        message: 'Race anomaly lookup timed out.',
      },
    }]);
  });

  it('ignores duplicate requests and malformed anomaly arguments', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    let executeCount = 0;
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
      raceAnomaliesTool: {
        async execute() {
          executeCount += 1;
          return ok({
            status: 'missing',
            raceSessionId: 'session-1',
            message: 'No race evidence session was found for this race session ID.',
          });
        },
      },
    });

    await session.start('visit-1');
    emit({
      kind: 'toolRequested',
      callId: 'duplicate-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: '' },
    });
    await vi.waitFor(() => expect(toolResponses).toHaveLength(1));

    emit({
      kind: 'toolRequested',
      callId: 'duplicate-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });

    expect(executeCount).toBe(0);
    expect(toolResponses[0]).toMatchObject({
      callId: 'duplicate-call',
      response: { status: 'failed', code: 'INVALID_INPUT' },
    });
  });

  it('cancels a pending call and ignores a late repeated request', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    let executeCount = 0;
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
      raceAnomaliesTool: {
        async execute() {
          executeCount += 1;
          return await new Promise<never>(() => {});
        },
      },
    });

    await session.start('visit-1');
    emit({
      kind: 'toolRequested',
      callId: 'cancel-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });
    emit({ kind: 'toolCancelled', callIds: ['cancel-call'] });
    emit({
      kind: 'toolRequested',
      callId: 'cancel-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });

    expect(executeCount).toBe(1);
    expect(toolResponses).toHaveLength(0);
  });

  it('suppresses a pending tool result after interruption and cancellation', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    let resolveLookup: (() => void) | undefined;
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
      raceAnomaliesTool: {
        async execute() {
          await new Promise<void>((resolve) => {
            resolveLookup = resolve;
          });
          return ok({
            status: 'available',
            raceSessionId: 'hash-1',
            carCode: null,
            lapFirst: null,
            lapLast: null,
            anomalyCount: 0,
            anomalies: [],
          });
        },
      },
    });

    await session.start('visit-1');
    emit({
      kind: 'toolRequested',
      callId: 'interrupted-call',
      name: 'get_race_anomalies',
      arguments: { raceSessionId: 'session-1' },
    });
    emit({ kind: 'interrupted' });
    emit({ kind: 'toolCancelled', callIds: ['interrupted-call'] });

    resolveLookup?.();
    await Promise.resolve();

    expect(toolResponses).toHaveLength(0);
  });

  it('uses session raceSessionId context when a tool argument omits it', async () => {
    let emit: (event: VoiceUpstreamEvent) => void = () => {};
    let receivedId: unknown;
    const toolResponses: unknown[] = [];
    const upstream: VoiceUpstreamSession = {
      sendAudio: () => {},
      sendAudioEnd: () => {},
      sendText: () => {},
      sendToolResponse: (response) => toolResponses.push(response),
      close: () => {},
    };
    const provider: VoiceUpstreamProvider = {
      async connect(_subject, _visitId, onEvent) {
        emit = onEvent;
        return ok(upstream);
      },
    };
    const session = new VoiceSession({
      provider,
      subject: { id: 'user-1' },
      socket: fakeSocket().socket,
      control: controlSender(),
      idleTimeoutMs: 60_000,
      maxConnectionMs: 300_000,
      raceAnomaliesTool: {
        async execute(_subject, input) {
          receivedId = input.raceSessionId;
          return ok({
            status: 'missing',
            raceSessionId: input.raceSessionId,
            message: 'No race evidence session was found for this race session ID.',
          });
        },
      },
    });

    await session.start('visit-1', 'session-from-context');
    emit({
      kind: 'toolRequested',
      callId: 'context-call',
      name: 'get_race_anomalies',
      arguments: {},
    });

    await vi.waitFor(() => expect(toolResponses).toHaveLength(1));
    expect(receivedId).toBe('session-from-context');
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
