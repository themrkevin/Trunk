import { describe, expect, it } from 'vitest';
import { createVoiceDiagnostics } from './voice-diagnostics.js';
import type { VoiceDiagnosticEvent } from './types/voice-diagnostics.js';

describe('voice diagnostics', () => {
  it('creates a server-side session ID and adds it to sanitized events', () => {
    const info: VoiceDiagnosticEvent[] = [];
    const diagnostics = createVoiceDiagnostics({
      info: (event) => info.push(event),
      error: () => {},
    }, 'visit-1');

    diagnostics.emit({
      kind: 'voice_session_ready',
      visitId: 'visit-1',
      outcome: 'ready',
      elapsedMs: 42,
    });

    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({
      kind: 'voice_session_ready',
      visitId: 'visit-1',
      sessionId: expect.any(String),
      outcome: 'ready',
      elapsedMs: 42,
    });
  });

  it('routes failures to the error logger and never copies sensitive fields', () => {
    const errors: VoiceDiagnosticEvent[] = [];
    const diagnostics = createVoiceDiagnostics({
      info: () => {},
      error: (event) => errors.push(event),
    }, 'visit-2');

    diagnostics.emit({
      kind: 'voice_session_failed',
      visitId: 'visit-2',
      errorCode: 'SETUP_FAILED',
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      kind: 'voice_session_failed',
      errorCode: 'SETUP_FAILED',
    });
    expect(JSON.stringify(errors[0])).not.toContain('Bearer');
    expect(JSON.stringify(errors[0])).not.toContain('transcript');
  });

  it('records race-session attachment without payloads', () => {
    const info: VoiceDiagnosticEvent[] = [];
    const diagnostics = createVoiceDiagnostics({
      info: (event) => info.push(event),
      error: () => {},
    }, 'visit-1');
    diagnostics.emit({
      kind: 'voice_session_started',
      visitId: 'visit-1',
      outcome: 'started',
      elapsedMs: 0,
      raceSessionAttached: true,
    });
    expect(info[0]).toMatchObject({ raceSessionAttached: true });
    expect(info[0]).not.toHaveProperty('raceSessionId');
  });

  it('defines tool start and completion events without payloads', () => {
    const info: VoiceDiagnosticEvent[] = [];
    const diagnostics = createVoiceDiagnostics({
      info: (event) => info.push(event),
      error: () => {},
    }, 'visit-3');

    diagnostics.emit({ kind: 'voice_tool_started', visitId: 'visit-3', toolName: 'get_evidence' });
    diagnostics.emit({
      kind: 'voice_tool_completed',
      visitId: 'visit-3',
      toolName: 'get_evidence',
      outcome: 'success',
      elapsedMs: 25,
    });

    expect(info).toHaveLength(2);
    expect(info[0]).not.toHaveProperty('arguments');
    expect(info[1]).not.toHaveProperty('evidence');
  });
});
