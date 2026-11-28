import { z } from 'zod';

export const localDateSchema = z.iso.date({ error: 'Проверьте дату задачи.' }).refine(date => !date.startsWith('0000-'), 'Проверьте дату задачи.');
export const localTimeSchema = z.iso.time({ precision: -1, error: 'Проверьте время задачи.' });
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


export const createTaskSchema = z.object({
  requestId: z.uuid({ error: 'Некорректный идентификатор запроса.' }),
  title: z.string({ error: 'Укажите название задачи.' }).trim()
    .min(1, 'Укажите название задачи.').max(120, 'В названии должно быть не более 120 символов.'),
  description: z.string().trim().max(1200, 'В описании должно быть не более 1200 символов.').default(''),
  date: localDateSchema.nullable().default(null),
  time: localTimeSchema.nullable().default(null),
  tags: z.array(z.string().trim().min(1, 'Укажите непустую метку.'))
    .refine(tags => tags.join(',').length <= 150, 'В метках должно быть не более 150 символов.')
    .default([]),
  projectId: z.uuid({ error: 'Некорректный проект.' }).nullable().default(null),
  ownerId: z.uuid({ error: 'Некорректный ответственный.' }).nullable().default(null),
}).refine(task => !task.time || task.date, {
  path: ['time'], error: 'Укажите дату, если задано время.',
});
