import Fastify, { type FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import type { Authenticator } from '#core/auth';
import type { TrunkConfig } from '#core/config';
import { createRaceSessionFeature, type RaceSessionFeatureDependencies } from '#features/race-sessions/feature';
import type { RealtimeCredentialProvider } from '#core/types/realtime-credentials';
import { createGoogleGenAIProvider } from '#features/realtime-credentials/google-gen-ai-provider';
import { realtimeCredentialsPlugin } from '#features/realtime-credentials/plugin';
import { createIssueRealtimeCredentialService } from '#features/realtime-credentials/service';
import { raceSessionsPlugin } from '#features/race-sessions/plugin';
import { voiceAssistantPlugin } from '#features/voice-assistant/plugin';
import { createGoogleGeminiLiveProvider } from '#features/voice-assistant/google-gemini-live-provider';
import type { VoiceUpstreamProvider } from '#features/voice-assistant/types/voice-upstream';
import { createRaceAnomalyQuery } from '#features/race-sessions/anomalies/anomaly-query';
import { createRaceAnomaliesTool } from '#features/agent-tools/anomalies/race-anomalies-tool';

export type AppDependencies = {
  readonly authenticator?: Authenticator;
  readonly provider?: RealtimeCredentialProvider;
  readonly voiceUpstreamProvider?: VoiceUpstreamProvider;
} & RaceSessionFeatureDependencies;

export type TrunkApp = FastifyInstance & {
  readonly startBackgroundTasks: () => Promise<void>;
};

const createLocalAuthenticator = (expectedToken: string | undefined, authenticationRequired: boolean): Authenticator => ({
  authenticate(authorizationHeader: string | undefined) {
    if (!authenticationRequired) {
      return { ok: true, data: { id: 'local-development-user' } };
    }

    const expectedHeader = `Bearer ${expectedToken}`;
    return authorizationHeader === expectedHeader
      ? { ok: true, data: { id: 'local-development-user' } }
      : { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.' } };
  },
});

export const buildApp = (config: TrunkConfig, dependencies: AppDependencies = {}): TrunkApp => {
  const app = Fastify({ logger: true });
  const provider = dependencies.provider ?? createGoogleGenAIProvider({
    apiKey: config.geminiApiKey,
    model: config.geminiModel,
    credentialLifetimeMinutes: config.credentialLifetimeMinutes,
    newSessionLifetimeMinutes: config.newSessionLifetimeMinutes,
  });
  const service = createIssueRealtimeCredentialService(provider);
  const authenticator = dependencies.authenticator ?? createLocalAuthenticator(config.localAuthToken, config.authenticationRequired);
  const raceSessionFeature = createRaceSessionFeature(config, {
    ...dependencies,
    onError: dependencies.onError ?? ((message, error) => app.log.error({ err: error }, message)),
  });
  const voiceUpstreamProvider = dependencies.voiceUpstreamProvider ?? createGoogleGeminiLiveProvider({
    apiKey: config.geminiApiKey,
    model: config.geminiModel,
  });
  const anomalyQuery = createRaceAnomalyQuery(raceSessionFeature.service);
  const raceAnomaliesTool = createRaceAnomaliesTool(anomalyQuery);

  void app.register(fastifyWebsocket);
  void app.register(realtimeCredentialsPlugin, { authenticator, service });
  void app.register(raceSessionsPlugin, { authenticator, service: raceSessionFeature.service });
  void app.register(voiceAssistantPlugin, {
    authenticator,
    provider: voiceUpstreamProvider,
    raceAnomaliesTool,
  });
  app.addHook('onClose', async () => raceSessionFeature.close());
  return Object.assign(app, {
    startBackgroundTasks: () => raceSessionFeature.start(),
  });
};