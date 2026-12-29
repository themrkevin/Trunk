export type VoiceSessionTimers = {
  readonly start: (
    onIdleTimeout: () => void,
    onConnectionLimit: () => void,
  ) => void;
  readonly resetIdle: (onIdleTimeout: () => void) => void;
  readonly clear: () => void;
};

export const createVoiceSessionTimers = (
  idleTimeoutMs: number,
  maxConnectionMs: number,
): VoiceSessionTimers => {
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let connectionTimer: ReturnType<typeof setTimeout> | null = null;

  return {
    start(onIdleTimeout, onConnectionLimit) {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(onIdleTimeout, idleTimeoutMs);

      if (connectionTimer !== null) clearTimeout(connectionTimer);
      connectionTimer = setTimeout(onConnectionLimit, maxConnectionMs);
    },
    resetIdle(onIdleTimeout) {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(onIdleTimeout, idleTimeoutMs);
    },
    clear() {
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (connectionTimer !== null) clearTimeout(connectionTimer);
      idleTimer = null;
      connectionTimer = null;
    },
  };
};
