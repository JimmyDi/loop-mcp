import { z } from "zod";

export const collection = <T extends z.ZodType>(item: T) =>
  z.object({ value: z.array(item), "@odata.nextLink": z.string().optional() });

export const resultId = z.object({ id: z.string() });
export const itemId = z
  .string()
  .min(1)
  .max(2_048)
  .refine((id) => id !== "." && id !== "..");
export const subject = z.string().trim().min(1).max(255);
export const listLimit = z.number().int().min(1).max(100).default(25);
