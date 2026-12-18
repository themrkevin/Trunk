import type { AuthenticatedSubject } from '#core/auth';
import { voiceUpstreamKinds, type VoiceUpstreamEvent, type VoiceUpstreamProvider, type VoiceUpstreamSession } from './types/voice-upstream.js';
import { voiceProtocol, type VoiceControlSender } from './protocol.js';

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
};

export class VoiceSession {
  private upstream: VoiceUpstreamSession | null = null;
  private closed = false;
  private interrupted = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: VoiceSessionOptions) {}

  async start(visitId: string): Promise<void> {
    const { provider, subject, socket, control } = this.options;

    if (this.upstream !== null) {
      control.sendControl(voiceProtocol.server.error, {
        code: voiceProtocol.errorCodes.alreadyStarted,
        message: 'This voice session is already started.',
      });
      return;
    }

    const result = await provider.connect(subject, visitId, (event) => this.handleUpstreamEvent(event));

    if (this.closed) {
      if (result.ok) result.data.close();
      return;
    }
    if (!result.ok) {
      control.sendControl(voiceProtocol.server.error, {
        code: result.error.code,
        message: result.error.message,
      });
      socket.close(1011, voiceProtocol.errorCodes.providerUnavailable);
      return;
    }

    this.upstream = result.data;
    control.sendControl(voiceProtocol.server.ready);
    this.startTimers();
  }

  sendAudio(data: Buffer): void {
    if (this.upstream === null) {
      this.sendNotReady('Start the voice session before sending audio.');
      return;
    }
    this.resetIdleTimer();
    this.upstream.sendAudio(data);
  }

  sendText(text: string): void {
    if (this.upstream === null) {
      this.sendNotReady('Start the voice session before sending control input.');
      return;
    }
    this.interrupted = false;
    this.resetIdleTimer();
    this.upstream.sendText(text);
  }

  endAudio(): void {
    if (this.upstream === null) {
      this.sendNotReady('Start the voice session before sending control input.');
      return;
    }
    this.resetIdleTimer();
    this.upstream.sendAudioEnd();
  }

  cancelTurn(): void {
    if (this.upstream === null) {
      this.sendNotReady('Start the voice session before sending control input.');
      return;
    }
    this.interrupted = true;
    this.resetIdleTimer();
    this.upstream.sendText('Stop the current response and wait for my next input.');
  }

  closeSession(code = 1000, reason: string = voiceProtocol.closeReasons.normal): void {
    if (this.closed) return;
    const { socket } = this.options;
    this.closed = true;
    this.interrupted = false;
    this.clearTimers();
    this.upstream?.close();
    socket.close(code, reason);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.interrupted = false;
    this.clearTimers();
    this.upstream?.close();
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
    } else if (event.kind === voiceUpstreamKinds.turnCompleted) {
      this.interrupted = false;
      this.resetIdleTimer();
      control.sendControl(voiceProtocol.server.turnCompleted);
    } else if (event.kind === voiceUpstreamKinds.closed) {
      control.sendControl(voiceProtocol.server.closed, { reason: event.reason });
      socket.close(1011, voiceProtocol.closeReasons.upstreamClosed);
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
        message: 'The voice session exceeded the MVP connection limit.',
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
        message: 'The voice session exceeded the idle limit.',
      });
      this.closeSession(1008, voiceProtocol.errorCodes.idleTimeout);
    }, idleTimeoutMs);
  }

  private clearTimers(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.connectionTimer !== null) clearTimeout(this.connectionTimer);
  }
}
