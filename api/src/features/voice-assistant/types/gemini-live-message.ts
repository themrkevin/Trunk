import { z } from 'zod';

const transcriptionSchema = z.object({
  text: z.string().optional(),
}).passthrough();

const inlineDataSchema = z.object({
  mimeType: z.string().optional(),
  data: z.string().optional(),
}).passthrough();

const modelTurnPartSchema = z.object({
  inlineData: inlineDataSchema.optional(),
  text: z.string().optional(),
}).passthrough();

const modelTurnSchema = z.object({
  parts: z.array(modelTurnPartSchema).optional(),
}).passthrough();

const serverContentSchema = z.object({
  interrupted: z.boolean().optional(),
  turnComplete: z.boolean().optional(),
  inputTranscription: transcriptionSchema.optional(),
  outputTranscription: transcriptionSchema.optional(),
  modelTurn: modelTurnSchema.optional(),
}).passthrough();

export const geminiLiveMessageSchema = z.object({
  serverContent: serverContentSchema.optional(),
}).passthrough();

export type GeminiLiveMessage = z.infer<typeof geminiLiveMessageSchema>;
