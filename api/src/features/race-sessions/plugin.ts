import { z } from 'zod';
import type { FastifyPluginAsync } from 'fastify';
import type { Authenticator } from '#core/auth';
import type { RaceSessionService } from './service.js';

export type RaceSessionsPluginOptions = {
  readonly authenticator: Authenticator;
  readonly service: RaceSessionService;
};

const resolveRequestSchema = z.object({ blobKey: z.string() }).strict();

const statusForError = (code: string): number => {
  if (code === 'INVALID_REQUEST') return 400;
  if (code === 'BLOB_NOT_FOUND') return 404;
  if (code === 'ENQUEUE_FAILED' || code === 'BLOB_UNAVAILABLE') return 502;
  return 503;
};

export const raceSessionsPlugin: FastifyPluginAsync<RaceSessionsPluginOptions> = async (fastify, options): Promise<void> => {
  fastify.post('/v1/race-sessions/resolve', async (request, reply) => {
    const authentication = options.authenticator.authenticate(request.headers.authorization);
    if (!authentication.ok) {
      return reply.code(401).send({ ok: false, error: authentication.error });
    }

    const body = resolveRequestSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        ok: false,
        error: { code: 'INVALID_REQUEST', message: 'Request body must contain a blobKey string.' },
      });
    }

    const result = await options.service.resolve(authentication.data, body.data.blobKey);
    if (!result.ok) {
      return reply.code(statusForError(result.error.code)).send({ ok: false, error: result.error });
    }

    if (result.data.kind === 'completed') {
      return reply.code(200).send({ ok: true, data: result.data.session });
    }

    return reply.code(202).send({
      ok: true,
      data: {
        jobId: result.data.jobId,
        statusUrl: `/v1/race-sessions/jobs/${result.data.jobId}`,
      },
    });
  });

  fastify.get<{ Params: { jobId: string } }>('/v1/race-sessions/jobs/:jobId', async (request, reply) => {
    const authentication = options.authenticator.authenticate(request.headers.authorization);
    if (!authentication.ok) {
      return reply.code(401).send({ ok: false, error: authentication.error });
    }

    const result = await options.service.getJob(authentication.data, request.params.jobId);
    if (!result.ok) {
      return reply.code(statusForError(result.error.code)).send({ ok: false, error: result.error });
    }
    if (result.data === null) {
      return reply.code(404).send({ ok: false, error: { code: 'JOB_NOT_FOUND', message: 'Job was not found.' } });
    }
    return reply.code(200).send({ ok: true, data: result.data });
  });

  fastify.get<{ Params: { raceSessionId: string } }>('/v1/race-sessions/:raceSessionId', async (request, reply) => {
    const authentication = options.authenticator.authenticate(request.headers.authorization);
    if (!authentication.ok) {
      return reply.code(401).send({ ok: false, error: authentication.error });
    }

    const result = await options.service.getSession(authentication.data, request.params.raceSessionId);
    if (!result.ok) {
      return reply.code(statusForError(result.error.code)).send({ ok: false, error: result.error });
    }
    if (result.data === null) {
      return reply.code(404).send({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Session was not found.' } });
    }
    return reply.code(200).send({ ok: true, data: result.data });
  });
};