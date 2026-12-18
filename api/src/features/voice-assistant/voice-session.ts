import type { AuthenticatedSubject } from '#core/auth';
import { voiceUpstreamKinds, type VoiceUpstreamEvent, type VoiceUpstreamProvider, type VoiceUpstreamSession } from './types/voice-upstream.js';
import { voiceProtocol, type VoiceControlSender } from './protocol.js';
import { createVoiceDiagnostics } from './voice-diagnostics.js';
import {
  raceAnomaliesToolInputSchema,
  raceAnomaliesToolName,
  type RaceAnomaliesTool,
} from '#features/agent-tools/anomalies/race-anomalies-tool';
import {
  voiceDiagnosticKinds,
  voiceDiagnosticOutcomes,
  type VoiceDiagnostics,
  type VoiceDiagnosticsLogger,
} from './types/voice-diagnostics.js';

export const voiceSessionMessages = {
  alreadyStarted: 'This voice session is already started.',
  audioNotReady: 'Start the voice session before sending audio.',
  controlNotReady: 'Start the voice session before sending control input.',
  cancelTurn: 'Stop the current response and wait for my next input.',
  idleTimeout: 'The voice session has expired due to inactivity. Please start a new session.',
  connectionLimit: 'The voice session exceeded the MVP connection limit.',
} as const;

export type VoiceWebSocket = {
  readonly OPEN: number;
  readyState: number;
  sendText: (data: string) => void;
  sendBinary: (data: Buffer) => void;
  close: (code?: number, reason?: string) => void;
};

export type VoiceSessionOptions = {
  readonly provider: VoiceUpstreamProvider;
  readonly subject: AuthenticatedSubject;
  readonly socket: VoiceWebSocket;
  readonly control: VoiceControlSender;
  readonly idleTimeoutMs: number;
  readonly maxConnectionMs: number;
  readonly diagnosticsLogger?: VoiceDiagnosticsLogger;
  readonly toolTimeoutMs?: number;
  readonly raceAnomaliesTool?: RaceAnomaliesTool;
};

export class VoiceSession {
  private upstream: VoiceUpstreamSession | null = null;
  private closed = false;
  private interrupted = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private visitId: string | null = null;
  private diagnostics: VoiceDiagnostics | null = null;
  private readonly pendingTools = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly cancelledTools = new Set<string>();

  constructor(private readonly options: VoiceSessionOptions) {}

  async start(visitId: string): Promise<void> {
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
    if (diagnosticsLogger) {
      this.diagnostics = createVoiceDiagnostics(diagnosticsLogger, visitId);
    }
    const setupStartedAt = Date.now();

    this.diagnostics?.emit({
      kind: voiceDiagnosticKinds.sessionStarted,
      visitId,
      outcome: voiceDiagnosticOutcomes.started,
      elapsedMs: 0,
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

  recordToolStarted(toolName: string): void {
    const diagnostics = this.diagnostics;
    diagnostics?.emit({
      kind: voiceDiagnosticKinds.toolStarted,
      visitId: this.visitId ?? 'unknown',
      toolName,
    });
  }

  recordToolCompleted(
    toolName: string,
    outcome: 'success' | 'timeout' | 'cancelled' | 'failed',
    elapsedMs: number,
  ): void {
    const diagnostics = this.diagnostics;
    diagnostics?.emit({
      kind: voiceDiagnosticKinds.toolCompleted,
      visitId: this.visitId ?? 'unknown',
      toolName,
      outcome,
      elapsedMs,
    });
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
      const diagnostics = this.diagnostics;
      if (diagnostics) {
        diagnostics.emit({
          kind: voiceDiagnosticKinds.sessionInterrupted,
          visitId: this.visitId ?? 'unknown',
        });
      }
    } else if (event.kind === voiceUpstreamKinds.turnCompleted) {
      this.interrupted = false;
      this.resetIdleTimer();
      control.sendControl(voiceProtocol.server.turnCompleted);
    } else if (event.kind === voiceUpstreamKinds.toolRequested) {
      void this.executeTool(event.callId, event.name, event.arguments);
    } else if (event.kind === voiceUpstreamKinds.toolCancelled) {
      for (const callId of event.callIds) {
        this.cancelledTools.add(callId);
        const timeout = this.pendingTools.get(callId);
        if (timeout !== undefined) clearTimeout(timeout);
        this.pendingTools.delete(callId);
        this.recordToolCompleted('unknown', 'cancelled', 0);
      }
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

  private async executeTool(
    callId: string,
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (this.cancelledTools.has(callId) || this.pendingTools.has(callId)) return;

    this.recordToolStarted(name);
    const startedAt = Date.now();
    const timeoutMs = this.options.toolTimeoutMs ?? 5_000;

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
    }, timeoutMs);
    this.pendingTools.set(callId, timeout);

    try {
      if (name !== raceAnomaliesToolName) {
        throw new Error(`Unsupported voice tool: ${name}`);
      }

      const parsed = raceAnomaliesToolInputSchema.safeParse(args);
      if (!parsed.success) {
        throw new Error('INVALID_INPUT');
      }

      const raceAnomaliesTool = this.options.raceAnomaliesTool;
      if (raceAnomaliesTool === undefined) {
        throw new Error('STORE_UNAVAILABLE');
      }

      const result = await raceAnomaliesTool.execute(this.options.subject, parsed.data);
      if (timedOut || this.cancelledTools.has(callId) || this.closed) {
        this.recordToolCompleted(name, 'timeout', Date.now() - startedAt);
        return;
      }

      if (!result.ok) {
        this.upstream?.sendToolResponse?.({
          callId,
          name,
          response: { status: 'failed', code: result.error.code, message: result.error.message },
        });
        this.recordToolCompleted(name, 'failed', Date.now() - startedAt);
        return;
      }

      this.upstream?.sendToolResponse?.({
        callId,
        name,
        response: { ...result.data },
      });
      this.recordToolCompleted(name, 'success', Date.now() - startedAt);
    } catch (error) {
      if (timedOut || this.cancelledTools.has(callId) || this.closed) {
        this.recordToolCompleted(name, 'timeout', Date.now() - startedAt);
        return;
      }
      const message = error instanceof Error ? error.message : 'STORE_UNAVAILABLE';
      this.upstream?.sendToolResponse?.({
        callId,
        name,
        response: { status: 'failed', code: message, message },
      });
      this.recordToolCompleted(name, 'failed', Date.now() - startedAt);
    } finally {
      clearTimeout(timeout);
      this.pendingTools.delete(callId);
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
    const { control, maxConnectionMs } = this.options;
    this.resetIdleTimer();
    this.connectionTimer = setTimeout(() => {
      if (this.closed) return;
      control.sendControl(voiceProtocol.server.error, {
        code: voiceProtocol.errorCodes.connectionLimit,
        message: voiceSessionMessages.connectionLimit,
      });
      this.closeSession(1008, voiceProtocol.errorCodes.connectionLimit);
    }, maxConnectionMs);
  }

  private resetIdleTimer(): void {
    const { control, idleTimeoutMs } = this.options;
    if (this.closed) return;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.closed) return;
      control.sendControl(voiceProtocol.server.error, {
        code: voiceProtocol.errorCodes.idleTimeout,
        message: voiceSessionMessages.idleTimeout,
      });
      this.closeSession(1008, voiceProtocol.errorCodes.idleTimeout);
    }, idleTimeoutMs);
  }

  private clearTimers(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.connectionTimer !== null) clearTimeout(this.connectionTimer);
  }
}
