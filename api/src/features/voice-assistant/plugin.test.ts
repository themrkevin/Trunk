import { describe, expect, it } from 'vitest';
import type { Authenticator } from '#core/auth';
import type { TrunkConfig } from '#core/config';
import { buildApp } from '#app';
import { createFakeVoiceUpstreamProvider } from './fake-upstream-provider.js';
import { err } from '#core/types/result';
import type { VoiceUpstreamError, VoiceUpstreamProvider } from './types/voice-upstream.js';

const config: TrunkConfig = {
  port: 3000,
  host: '127.0.0.1',
  geminiApiKey: 'test-only-key',
  geminiModel: 'test-model',
  credentialLifetimeMinutes: 30,
  newSessionLifetimeMinutes: 1,
  authenticationRequired: true,
  localAuthToken: 'test',
  s3: {
    region: 'us-east-2',
    bucket: 'test-bucket',
    accessKey: '',
    secretKey: '',
  },
};

const authenticator: Authenticator = {
  authenticate(header) {
    return header === 'Bearer test'
      ? { ok: true, data: { id: 'user-1' } }
      : { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.' } };
  },
};

const nextMessage = (socket: import('ws').WebSocket): Promise<{ type?: string; payload?: unknown }> =>
  new Promise((resolve, reject) => {
    socket.once('message', (raw) => {
      try {
        resolve(JSON.parse(raw.toString('utf8')) as { type?: string; payload?: unknown });
      } catch {
        reject(new Error('Expected JSON control message'));
      }
    });
  });

describe('voice assistant MVP WebSocket plugin', () => {
  it('starts a fake upstream session and forwards text and audio', async () => {
    const connected: { subjectId: string | null; visitId: string | null } = {
      subjectId: null,
      visitId: null,
    };
    const provider = createFakeVoiceUpstreamProvider((subject, visitId) => {
      connected.subjectId = subject.id;
      connected.visitId = visitId;
    });
    const app = buildApp(config, { authenticator, voiceUpstreamProvider: provider });

    try {
      await app.ready();
      const socket = await app.injectWS('/v1/voice-assistant/sessions', {
        headers: { authorization: 'Bearer test' },
      });

      socket.send(JSON.stringify({
        protocolVersion: 'voice-assistant/mvp',
        type: 'session_start',
        payload: { visitId: 'visit-1' },
      }));

      expect((await nextMessage(socket)).type).toBe('ready');
      expect(connected).toEqual({ subjectId: 'user-1', visitId: 'visit-1' });

      socket.send(JSON.stringify({
        protocolVersion: 'voice-assistant/mvp',
        type: 'text_input',
        payload: { text: 'Tell me about tire balance.' },
      }));
      socket.send(Buffer.alloc(320, 0x7f), { binary: true });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(provider.upstream.sentText).toEqual(['Tell me about tire balance.']);
      expect(provider.upstream.sentAudio).toHaveLength(1);
      expect(provider.upstream.sentAudio[0]?.length).toBe(320);

      const outputPromise = new Promise<void>((resolve) => {
        socket.once('message', (raw, isBinary) => {
          expect(isBinary).toBe(true);
          const bytes = Array.isArray(raw)
            ? Buffer.concat(raw)
            : raw instanceof ArrayBuffer
              ? Buffer.from(raw)
              : Buffer.from(raw);
          expect(bytes.length).toBe(480);
          resolve();
        });
      });
      provider.upstream.emit({ kind: 'outputAudio', data: Buffer.alloc(480, 0x20) });
      await outputPromise;

      socket.close();
    } finally {
      await app.close();
    }
  });

  it('rejects a second session_start on the same connection', async () => {
    const provider = createFakeVoiceUpstreamProvider();
    const app = buildApp(config, { authenticator, voiceUpstreamProvider: provider });

    try {
      await app.ready();
      const socket = await app.injectWS('/v1/voice-assistant/sessions', {
        headers: { authorization: 'Bearer test' },
      });
      socket.send(JSON.stringify({
        protocolVersion: 'voice-assistant/mvp',
        type: 'session_start',
        payload: { visitId: 'visit-1' },
      }));
      expect((await nextMessage(socket)).type).toBe('ready');

      socket.send(JSON.stringify({
        protocolVersion: 'voice-assistant/mvp',
        type: 'session_start',
        payload: { visitId: 'visit-2' },
      }));
      expect((await nextMessage(socket)).payload).toMatchObject({ code: 'ALREADY_STARTED' });
      socket.close();
    } finally {
      await app.close();
    }
  });

  it('returns a typed provider setup failure', async () => {
    const provider: VoiceUpstreamProvider = {
      async connect() {
        return err({ code: 'SETUP_FAILED', message: 'Gemini Live could not establish the voice session.' });
      },
    };
    const app = buildApp(config, { authenticator, voiceUpstreamProvider: provider });

    try {
      await app.ready();
      const socket = await app.injectWS('/v1/voice-assistant/sessions', {
        headers: { authorization: 'Bearer test' },
      });
      socket.send(JSON.stringify({
        protocolVersion: 'voice-assistant/mvp',
        type: 'session_start',
        payload: { visitId: 'visit-failure' },
      }));

      expect((await nextMessage(socket)).payload).toMatchObject({ code: 'SETUP_FAILED' });
    } finally {
      await app.close();
    }
  });

  it('rejects invalid MVP control frames', async () => {
    const provider = createFakeVoiceUpstreamProvider();
    const app = buildApp(config, { authenticator, voiceUpstreamProvider: provider });

    try {
      await app.ready();
      const socket = await app.injectWS('/v1/voice-assistant/sessions', {
        headers: { authorization: 'Bearer test' },
      });
      socket.send('{bad json');
      expect((await nextMessage(socket)).type).toBe('error');
      socket.close();
    } finally {
      await app.close();
    }
  });

  it('rejects an unauthenticated HTTP upgrade before provider setup', async () => {
    const provider = createFakeVoiceUpstreamProvider();
    const app = buildApp(config, { authenticator, voiceUpstreamProvider: provider });

    try {
      await app.ready();
      const response = await app.inject({
        method: 'GET',
        url: '/v1/voice-assistant/sessions',
        headers: {
          authorization: 'Bearer wrong',
          connection: 'upgrade',
          upgrade: 'websocket',
        },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
      expect(provider.upstream.sentAudio).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
