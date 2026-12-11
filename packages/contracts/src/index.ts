import { z } from 'zod';

export const localDateSchema = z.iso.date({ error: 'Проверьте дату задачи.' }).refine(date => !date.startsWith('0000-'), 'Проверьте дату задачи.');
export const localTimeSchema = z.iso.time({ precision: -1, error: 'Проверьте время задачи.' });
export const cardIdSchema = z.string().regex(/^card-(00[1-9]|0[1-9][0-9]|100)$/);
export const avatarSchema = z.enum([
  'durga', 'ganesha', 'hanuman', 'kali', 'krishna',
  'lakshmi', 'parvati', 'saraswati', 'shiva', 'vishnu',
]);

export const recordIdSchema = z.uuid();

const record = {
  id: recordIdSchema,
  version: z.int().min(1),
  description: z.string(),
};

export const taskSchema = z.object({
  ...record,
  completed: z.boolean(),
  title: z.string(),
  date: localDateSchema.nullable(),
  time: localTimeSchema.nullable(),
  tags: z.array(z.string()),
  projectId: z.uuid().nullable(),
  ownerId: z.uuid().nullable(),
});

export const projectSchema = z.object({ ...record, title: z.string() });
export const personSchema = z.object({
  ...record,
  name: z.string(),
  role: z.string(),
  avatar: avatarSchema.nullable(),
});

export const plannerSnapshotSchema = z.object({
  timeZone: z.string(),
  today: localDateSchema,
  nextDayInMs: z.int().min(1).max(86400000),
  tasks: z.array(taskSchema),
  projects: z.array(projectSchema),
  people: z.array(personSchema),
  dailyCardId: cardIdSchema.nullable(),
});

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export const creationDeletedSchema = apiErrorSchema.extend({
  error: apiErrorSchema.shape.error.extend({ code: z.literal('creation_deleted') }),
  id: recordIdSchema,
});

const versionConflictSchema = apiErrorSchema.extend({
  error: apiErrorSchema.shape.error.extend({ code: z.literal('version_conflict') }),
});

export const taskConflictSchema = versionConflictSchema.extend({ current: taskSchema.nullable() });
export const projectConflictSchema = versionConflictSchema.extend({ current: projectSchema.nullable() });
export const personConflictSchema = versionConflictSchema.extend({ current: personSchema.nullable() });

export type Task = z.infer<typeof taskSchema>;
export type PlannerSnapshot = z.infer<typeof plannerSnapshotSchema>;

const requestIdSchema = z.uuid({ error: 'Некорректный идентификатор запроса.' });
export const versionTagSchema = z.string().regex(/^"[1-9][0-9]*"$/)
  .transform(value => Number(value.slice(1, -1)))
  .pipe(z.int().max(2147483647));

const hasNoNul = (value: string) => !value.includes('\0');

const taskFields = z.object({
  title: z.string({ error: 'Укажите название задачи.' }).trim()
    .min(1, 'Укажите название задачи.').max(120, 'В названии должно быть не более 120 символов.')
    .refine(hasNoNul, 'Уберите нулевой символ из названия задачи.'),
  description: z.string().trim().max(1200, 'В описании должно быть не более 1200 символов.')
    .refine(hasNoNul, 'Уберите нулевой символ из описания.'),
  date: localDateSchema.nullable(),
  time: localTimeSchema.nullable(),
  tags: z.array(z.string().trim().min(1, 'Укажите непустую метку.')
    .refine(hasNoNul, 'Уберите нулевой символ из метки.'))
    .refine(tags => tags.join(',').length <= 150, 'В метках должно быть не более 150 символов.'),
  projectId: z.uuid({ error: 'Некорректный проект.' }).nullable(),
  ownerId: z.uuid({ error: 'Некорректный ответственный.' }).nullable(),
});

const requiresDate = (task: { time: string | null; date: string | null }) => !task.time || task.date;
const missingDateError = { path: ['time'], error: 'Укажите дату, если задано время.' };

const editableTaskFields = taskFields.extend({ completed: z.boolean() });
export const taskValuesSchema = editableTaskFields.refine(requiresDate, missingDateError);
export const patchTaskSchema = editableTaskFields.partial().strict()
  .refine(patch => Object.keys(patch).length > 0, 'Укажите поля задачи, которые нужно изменить.');

export const createTaskSchema = taskFields.extend({
  requestId: requestIdSchema,
  description: taskFields.shape.description.default(''),
  date: taskFields.shape.date.default(null),
  time: taskFields.shape.time.default(null),
  tags: taskFields.shape.tags.default([]),
  projectId: taskFields.shape.projectId.default(null),
  ownerId: taskFields.shape.ownerId.default(null),
}).refine(requiresDate, missingDateError);

const directoryName = z.string({ error: 'Укажите название или имя.' }).trim().normalize()
  .min(1, 'Укажите название или имя.').max(120, 'Укажите не более 120 символов.')
  .refine(hasNoNul, 'Уберите нулевой символ из названия или имени.');
const role = z.string().trim().max(120, 'В роли должно быть не более 120 символов.')
  .refine(hasNoNul, 'Уберите нулевой символ из роли.');
const projectFields = z.object({ title: directoryName, description: taskFields.shape.description });
const personFields = z.object({
  name: directoryName, description: taskFields.shape.description, role, avatar: avatarSchema.nullable(),
});

export const createProjectSchema = projectFields.extend({
  requestId: requestIdSchema, description: projectFields.shape.description.default(''),
});
export const createPersonSchema = personFields.extend({
  requestId: requestIdSchema,
  description: personFields.shape.description.default(''),
  role: role.default(''),
  avatar: personFields.shape.avatar.default(null),
});

export const patchProjectSchema = projectFields.partial().strict()
  .refine(patch => Object.keys(patch).length > 0, 'Укажите поля проекта, которые нужно изменить.');
export const patchPersonSchema = personFields.partial().strict()
  .refine(patch => Object.keys(patch).length > 0, 'Укажите поля человека, которые нужно изменить.');

export const chooseCardSchema = z.object({
  position: z.union([z.literal(0), z.literal(1), z.literal(2)]),
}).strict();

export const dailyCardSchema = z.object({ date: localDateSchema, cardId: cardIdSchema });
