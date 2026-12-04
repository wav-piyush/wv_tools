import { z } from "zod";

export const extractBoardSchema = z.strictObject({
  boardUrl: z.string().min(1).max(2048),
});

export type ExtractBoardInput = z.infer<typeof extractBoardSchema>;
