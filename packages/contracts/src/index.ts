import { z } from 'zod';

export const localDateSchema = z.iso.date();
export const localTimeSchema = z.iso.time({ precision: -1 });
export const cardIdSchema = z.string().regex(/^card-(00[1-9]|0[1-9][0-9]|100)$/);
export const avatarSchema = z.enum([
  'durga', 'ganesha', 'hanuman', 'kali', 'krishna',
  'lakshmi', 'parvati', 'saraswati', 'shiva', 'vishnu',
]);

const record = {
  id: z.uuid(),
  version: z.int().min(1),
  description: z.string(),
};

export const taskSchema = z.object({
  ...record,
  title: z.string(),
  date: localDateSchema.nullable(),
  time: localTimeSchema.nullable(),
  tags: z.array(z.string()),
  projectId: z.uuid().nullable(),
  ownerId: z.uuid().nullable(),
});

export const plannerSnapshotSchema = z.object({
  timeZone: z.string(),
  today: localDateSchema,
  tasks: z.array(taskSchema),
  projects: z.array(z.object({ ...record, title: z.string() })),
  people: z.array(z.object({
    ...record,
    name: z.string(),
    role: z.string(),
    avatar: avatarSchema.nullable(),
  })),
  dailyCardId: cardIdSchema.nullable(),
});

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type Task = z.infer<typeof taskSchema>;
export type PlannerSnapshot = z.infer<typeof plannerSnapshotSchema>;
