import { z } from "zod";

export const downloadSchema = z.strictObject({
  selectionId: z.uuid(),
  pinIds: z.array(z.string().min(1).max(128)).min(1),
});

export type DownloadInput = z.infer<typeof downloadSchema>;
