import { voiceUpstreamKinds, type VoiceUpstreamEvent, type VoiceUpstreamSession } from './types/voice-upstream.js';
import { voiceProtocol } from './protocol.js';
import { createVoiceSessionTimers, type VoiceSessionTimers } from './voice-session-timers.js';
import { createVoiceToolCoordinator, type VoiceToolCoordinator } from './voice-tool-coordinator.js';
import { createVoiceDiagnostics } from './voice-diagnostics.js';
import {
  voiceDiagnosticKinds,
  voiceDiagnosticOutcomes,
  type VoiceDiagnostics,
} from './types/voice-diagnostics.js';
import type { VoiceSessionOptions } from './types/voice-session.js';

export const voiceSessionMessages = {
  alreadyStarted: 'This voice session is already started.',
  audioNotReady: 'Start the voice session before sending audio.',
  controlNotReady: 'Start the voice session before sending control input.',
  cancelTurn: 'Stop the current response and wait for my next input.',
  idleTimeout: 'The voice session has expired due to inactivity. Please start a new session.',
  connectionLimit: 'The voice session exceeded the MVP connection limit.',
} as const;

export class VoiceSession {
  private upstream: VoiceUpstreamSession | null = null;
  private closed = false;
  private interrupted = false;
  private visitId: string | null = null;
  private raceSessionId: string | null = null;
  private diagnostics: VoiceDiagnostics | null = null;

  private readonly timers: VoiceSessionTimers;
  private readonly tools: VoiceToolCoordinator;

  constructor(private readonly options: VoiceSessionOptions) {
    this.timers = createVoiceSessionTimers(options.idleTimeoutMs, options.maxConnectionMs);
    this.tools = createVoiceToolCoordinator({
      subject: options.subject,
      timeoutMs: options.toolTimeoutMs ?? 5_000,
      raceAnomaliesTool: options.raceAnomaliesTool,
      getUpstream: () => this.upstream,
      isClosed: () => this.closed,
      getVisitId: () => this.visitId ?? 'unknown',
      getRaceSessionId: () => this.raceSessionId,
      getDiagnostics: () => this.diagnostics,
    });
  }

  async start(visitId: string, raceSessionId?: string): Promise<void> {
    if (this.upstream !== null) {
      const { control } = this.options;
      control.sendControl(voiceProtocol.server.error, {
        code: voiceProtocol.errorCodes.alreadyStarted,
        message: voiceSessionMessages.alreadyStarted,
      });
      return;
    }

    const { provider, subject, socket, control, diagnosticsLogger } = this.options;
    this.visitId = visitId;
    this.raceSessionId = raceSessionId ?? null;
    if (diagnosticsLogger) {
      this.diagnostics = createVoiceDiagnostics(diagnosticsLogger, visitId);
    }
    const setupStartedAt = Date.now();

    this.diagnostics?.emit({
      kind: voiceDiagnosticKinds.sessionStarted,
      visitId,
      outcome: voiceDiagnosticOutcomes.started,
      elapsedMs: 0,
      raceSessionAttached: raceSessionId !== undefined && raceSessionId.trim().length > 0,
    });

    const result = await provider.connect(
      subject,
      visitId,
      (event) => this.handleUpstreamEvent(event),
    );

    if (this.closed) {
      if (result.ok) result.data.close();
      return;
    }

    if (!result.ok) {
      this.diagnostics?.emit({
        kind: voiceDiagnosticKinds.sessionFailed,
        visitId,
        errorCode: result.error.code,
      });
      control.sendControl(voiceProtocol.server.error, {
        code: result.error.code,
        message: result.error.message,
      });
      socket.close(1011, voiceProtocol.errorCodes.providerUnavailable);
      return;
    }

    this.upstream = result.data;
    control.sendControl(voiceProtocol.server.ready);
    this.diagnostics?.emit({
      kind: voiceDiagnosticKinds.sessionReady,
      visitId,
      outcome: voiceDiagnosticOutcomes.ready,
      elapsedMs: Date.now() - setupStartedAt,
    });
    this.startTimers();
  }

  sendAudio(data: Buffer): void {
    if (this.upstream === null) {
      this.sendNotReady(voiceSessionMessages.audioNotReady);
      return;
    }
    this.resetIdleTimer();
    this.upstream.sendAudio(data);
  }

  sendText(text: string): void {
    if (this.upstream === null) {
      this.sendNotReady(voiceSessionMessages.controlNotReady);
      return;
    }
    this.interrupted = false;
    this.resetIdleTimer();
    this.upstream.sendText(text);
  }

  endAudio(): void {
    if (this.upstream === null) {
      this.sendNotReady(voiceSessionMessages.controlNotReady);
      return;
    }
    this.resetIdleTimer();
    this.upstream.sendAudioEnd();
  }

  cancelTurn(): void {
    if (this.upstream === null) {
      this.sendNotReady(voiceSessionMessages.controlNotReady);
      return;
    }
    this.interrupted = true;
    this.resetIdleTimer();
    this.upstream.sendText(voiceSessionMessages.cancelTurn);
  }

  closeSession(code = 1000, reason: string = voiceProtocol.closeReasons.normal): void {
    if (this.closed) return;
    const { socket } = this.options;
    this.closed = true;
    this.interrupted = false;
    this.clearTimers();
    this.upstream?.close();
    this.diagnostics?.emit({
      kind: voiceDiagnosticKinds.sessionClosed,
      visitId: this.visitId ?? 'unknown',
      reason,
    });
    socket.close(code, reason);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.interrupted = false;
    this.clearTimers();
    this.upstream?.close();
    this.diagnostics?.emit({
      kind: voiceDiagnosticKinds.sessionClosed,
      visitId: this.visitId ?? 'unknown',
      reason: 'DISPOSED',
    });
  }

  private handleUpstreamEvent(event: VoiceUpstreamEvent): void {
    const { socket, control } = this.options;
    if (this.closed) return;

    if (event.kind === voiceUpstreamKinds.ready) {
      control.sendControl(voiceProtocol.server.ready);
    } else if (event.kind === voiceUpstreamKinds.inputTranscript) {
      this.resetIdleTimer();
      control.sendControl(voiceProtocol.server.inputTranscript, { text: event.text, isFinal: event.isFinal });
    } else if (event.kind === voiceUpstreamKinds.outputTranscript) {
      this.resetIdleTimer();
      control.sendControl(voiceProtocol.server.outputTranscript, { text: event.text, isFinal: event.isFinal });
    } else if (event.kind === voiceUpstreamKinds.outputAudio) {
      this.resetIdleTimer();
      if (!this.interrupted && socket.readyState === socket.OPEN) socket.sendBinary(event.data);
    } else if (event.kind === voiceUpstreamKinds.interrupted) {
      this.interrupted = true;
      control.sendControl(voiceProtocol.server.interrupted);
      this.diagnostics?.emit({
        kind: voiceDiagnosticKinds.sessionInterrupted,
        visitId: this.visitId ?? 'unknown',
      });
    } else if (event.kind === voiceUpstreamKinds.turnCompleted) {
      this.interrupted = false;
      this.resetIdleTimer();
      control.sendControl(voiceProtocol.server.turnCompleted);
    } else if (event.kind === voiceUpstreamKinds.toolRequested) {
      void this.tools.execute(event.callId, event.name, event.arguments);
    } else if (event.kind === voiceUpstreamKinds.toolCancelled) {
      this.tools.cancel(event.callIds);
    } else if (event.kind === voiceUpstreamKinds.closed) {
      control.sendControl(voiceProtocol.server.closed, { reason: event.reason });
      socket.close(1011, voiceProtocol.closeReasons.upstreamClosed);
      this.diagnostics?.emit({
        kind: 'voice_session_closed',
        visitId: this.visitId ?? 'unknown',
        reason: 'UPSTREAM_CLOSED',
      });
    }
  }

  private sendNotReady(message: string): void {
    const { control } = this.options;
    control.sendControl(voiceProtocol.server.error, {
      code: voiceProtocol.errorCodes.notReady,
      message,
    });
  }

  private startTimers(): void {
    this.timers.start(
      () => this.handleIdleTimeout(),
      () => this.handleConnectionLimit(),
    );
  }

  private resetIdleTimer(): void {
    this.timers.resetIdle(() => this.handleIdleTimeout());
  }

  private handleIdleTimeout(): void {
    if (this.closed) return;
    const { control } = this.options;
    control.sendControl(voiceProtocol.server.error, {
      code: voiceProtocol.errorCodes.idleTimeout,
      message: voiceSessionMessages.idleTimeout,
    });
    this.closeSession(1008, voiceProtocol.errorCodes.idleTimeout);
  }

  private handleConnectionLimit(): void {
    if (this.closed) return;
    const { control } = this.options;
    control.sendControl(voiceProtocol.server.error, {
      code: voiceProtocol.errorCodes.connectionLimit,
      message: voiceSessionMessages.connectionLimit,
    });
    this.closeSession(1008, voiceProtocol.errorCodes.connectionLimit);
  }

  private clearTimers(): void {
    this.tools.dispose();
    this.timers.clear();
  }
}
