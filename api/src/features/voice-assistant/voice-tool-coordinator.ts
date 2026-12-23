import type { AuthenticatedSubject } from '#core/auth';
import type { VoiceUpstreamSession } from './types/voice-upstream.js';
import type { VoiceDiagnostics } from './types/voice-diagnostics.js';
import { voiceDiagnosticKinds, voiceDiagnosticOutcomes } from './types/voice-diagnostics.js';
import {
  raceAnomaliesToolInputSchema,
  raceAnomaliesToolName,
  type RaceAnomaliesTool,
} from '#features/agent-tools/anomalies/race-anomalies-tool';

export type VoiceToolOutcome =
  | typeof voiceDiagnosticOutcomes.success
  | typeof voiceDiagnosticOutcomes.timeout
  | typeof voiceDiagnosticOutcomes.cancelled
  | typeof voiceDiagnosticOutcomes.failed;

export type VoiceToolCoordinatorOptions = {
  readonly subject: AuthenticatedSubject;
  readonly timeoutMs: number;
  readonly raceAnomaliesTool?: RaceAnomaliesTool;
  readonly getUpstream: () => VoiceUpstreamSession | null;
  readonly isClosed: () => boolean;
  readonly getVisitId: () => string;
  readonly getRaceSessionId: () => string | null;
  readonly getDiagnostics: () => VoiceDiagnostics | null;
};

export type VoiceToolCoordinator = {
  readonly execute: (
    callId: string,
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  readonly cancel: (callIds: readonly string[]) => void;
  readonly dispose: () => void;
};

type PendingTool = {
  readonly timeout: ReturnType<typeof setTimeout>;
  readonly startedAt: number;
  readonly name: string;
};

export const createVoiceToolCoordinator = (
  options: VoiceToolCoordinatorOptions,
): VoiceToolCoordinator => {
  const pendingTools = new Map<string, PendingTool>();
  const cancelledTools = new Set<string>();
  const completedTools = new Set<string>();

  const recordStarted = (toolName: string): void => {
    options.getDiagnostics()?.emit({
      kind: voiceDiagnosticKinds.toolStarted,
      visitId: options.getVisitId(),
      toolName,
    });
  };

  const recordCompleted = (
    toolName: string,
    outcome: VoiceToolOutcome,
    elapsedMs: number,
  ): void => {
    options.getDiagnostics()?.emit({
      kind: voiceDiagnosticKinds.toolCompleted,
      visitId: options.getVisitId(),
      toolName,
      outcome,
      elapsedMs,
    });
  };

  const execute = async (
    callId: string,
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    if (
      cancelledTools.has(callId)
      || completedTools.has(callId)
      || pendingTools.has(callId)
    ) return;

    recordStarted(name);
    const startedAt = Date.now();
    let timedOut = false;

    const timeout = setTimeout(() => {
      if (
        options.isClosed()
        || cancelledTools.has(callId)
        || completedTools.has(callId)
      ) return;

      timedOut = true;
      completedTools.add(callId);
      pendingTools.delete(callId);
      options.getUpstream()?.sendToolResponse?.({
        callId,
        name,
        response: {
          status: 'failed',
          code: 'TOOL_TIMEOUT',
          message: 'Race anomaly lookup timed out.',
        },
      });
      recordCompleted(name, voiceDiagnosticOutcomes.timeout, Date.now() - startedAt);
    }, options.timeoutMs);

    pendingTools.set(callId, { timeout, startedAt, name });
    let failureCode: 'INVALID_INPUT' | 'STORE_UNAVAILABLE' | 'UNSUPPORTED_TOOL' = 'STORE_UNAVAILABLE';

    try {
      if (name !== raceAnomaliesToolName) {
        failureCode = 'UNSUPPORTED_TOOL';
        throw new Error(failureCode);
      }

      const raceSessionId = options.getRaceSessionId();
      const effectiveArgs = args.raceSessionId === undefined && raceSessionId !== null
        ? { ...args, raceSessionId }
        : args;
      const parsed = raceAnomaliesToolInputSchema.safeParse(effectiveArgs);
      if (!parsed.success) {
        failureCode = 'INVALID_INPUT';
        throw new Error(failureCode);
      }

      const raceAnomaliesTool = options.raceAnomaliesTool;
      if (raceAnomaliesTool === undefined) throw new Error(failureCode);

      const result = await raceAnomaliesTool.execute(options.subject, parsed.data);
      if (
        timedOut
        || cancelledTools.has(callId)
        || completedTools.has(callId)
        || options.isClosed()
      ) return;

      completedTools.add(callId);
      if (!result.ok) {
        options.getUpstream()?.sendToolResponse?.({
          callId,
          name,
          response: { status: 'failed', code: result.error.code, message: result.error.message },
        });
        recordCompleted(name, voiceDiagnosticOutcomes.failed, Date.now() - startedAt);
        return;
      }

      options.getUpstream()?.sendToolResponse?.({
        callId,
        name,
        response: { ...result.data },
      });
      recordCompleted(name, voiceDiagnosticOutcomes.success, Date.now() - startedAt);
    } catch {
      if (
        timedOut
        || cancelledTools.has(callId)
        || completedTools.has(callId)
        || options.isClosed()
      ) return;

      completedTools.add(callId);
      const message = failureCode === 'INVALID_INPUT'
        ? 'Race anomaly tool arguments are invalid.'
        : failureCode === 'UNSUPPORTED_TOOL'
          ? 'The requested voice tool is unsupported.'
          : 'Race anomaly lookup is unavailable.';

      options.getUpstream()?.sendToolResponse?.({
        callId,
        name,
        response: { status: 'failed', code: failureCode, message },
      });
      recordCompleted(name, voiceDiagnosticOutcomes.failed, Date.now() - startedAt);
    } finally {
      clearTimeout(timeout);
      pendingTools.delete(callId);
    }
  };

  const cancel = (callIds: readonly string[]): void => {
    for (const callId of callIds) {
      cancelledTools.add(callId);
      completedTools.add(callId);
      const pending = pendingTools.get(callId);
      if (pending !== undefined) {
        clearTimeout(pending.timeout);
        pendingTools.delete(callId);
        recordCompleted(pending.name, voiceDiagnosticOutcomes.cancelled, Date.now() - pending.startedAt);
      } else {
        recordCompleted('unknown', voiceDiagnosticOutcomes.cancelled, 0);
      }
    }
  };

  const dispose = (): void => {
    for (const pending of pendingTools.values()) clearTimeout(pending.timeout);
    pendingTools.clear();
  };

  return { execute, cancel, dispose };
};
