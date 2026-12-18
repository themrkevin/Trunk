import { z } from 'zod';

export const geminiFunctionCallSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  args: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

export const geminiToolCallMessageSchema = z.object({
  toolCall: z.object({
    functionCalls: z.array(geminiFunctionCallSchema).optional(),
  }).optional(),
  toolCallCancellation: z.object({
    ids: z.array(z.string().min(1)).optional(),
  }).optional(),
}).passthrough();

export type GeminiFunctionCall = z.infer<typeof geminiFunctionCallSchema>;
export type GeminiToolCallMessage = z.infer<typeof geminiToolCallMessageSchema>;
