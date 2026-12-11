import { createTaskSchema, patchTaskSchema, taskValuesSchema, type Task } from '@ganesha-planner/contracts';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { Prisma, type PrismaClient } from '../../db/generated/client';
import { createOnce, creationResponse } from './creation';
import { plannerId, toTask } from './snapshot';
import { versionConflict, withVersion } from './version';

function taskData(values: Omit<Task, 'id' | 'version'>) {
  const { date, time, ...fields } = values;
  return { ...fields, date: date ? new Date(date) : null, time: time ? new Date(`1970-01-01T${time}:00Z`) : null };
}

function invalidTask(context: Context, message: string) {
  return context.json({ error: { code: 'invalid_task', message } }, 422);
}

function invalidJson(context: Context) {
  return context.json({ error: {
    code: 'invalid_json', message: 'Не удалось прочитать данные задачи.',
  } }, 400);
}

export function taskRoutes(db: PrismaClient) {
  const routes = new Hono();

  routes.onError((error, context) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return context.json({ error: {
        code: 'unavailable_reference', message: 'Проект или ответственный недоступен в этом ежедневнике.',
      } }, 422);
    }
    throw error;
  });

  routes.post('/', async context => {
    const body: unknown = await context.req.json().catch(() => undefined);
    if (body === undefined) return invalidJson(context);
    const parsed = createTaskSchema.safeParse(body);
    if (!parsed.success) return invalidTask(context, parsed.error.issues[0].message);

    const { requestId, ...task } = parsed.data;
    const { title, description, date, time, tags, projectId, ownerId } = task;
    const result = await createOnce(
      db, 'tasks', requestId, [title, description, date, time, tags, projectId, ownerId],
      async (transaction, id) => toTask(await transaction.task.create({ data: { ...taskData({ ...task, completed: false }), id, plannerId } })),
      async (transaction, id) => {
        const entry = await transaction.task.findUnique({ where: { id, plannerId } });
        return entry && toTask(entry);
      },
    );
    return creationResponse(context, result);
  });

  routes.patch('/:id', withVersion, async context => {
    const where = { id: context.var.id, plannerId };
    const current = await db.task.findUnique({ where });
    if (!current || current.version !== context.var.version) {
      return versionConflict(context, current && toTask(current));
    }

    const body: unknown = await context.req.json().catch(() => undefined);
    if (body === undefined) return invalidJson(context);
    const patch = patchTaskSchema.safeParse(body);
    if (!patch.success) return invalidTask(context, patch.error.issues[0].message);
    const values = taskValuesSchema.safeParse({ ...toTask(current), ...patch.data });
    if (!values.success) return invalidTask(context, values.error.issues[0].message);

    const [updated] = await db.task.updateManyAndReturn({
      where: { ...where, version: context.var.version },
      data: { ...taskData(values.data), version: { increment: 1 } },
    });
    if (updated) return context.json(toTask(updated));

    const latest = await db.task.findUnique({ where });
    return versionConflict(context, latest && toTask(latest));
  });

  routes.delete('/:id', withVersion, async context => {
    const where = { id: context.var.id, plannerId };
    const removed = await db.task.deleteMany({ where: { ...where, version: context.var.version } });
    if (removed.count) return context.body(null, 204);

    const current = await db.task.findUnique({ where });
    return versionConflict(context, current && toTask(current));
  });

  return routes;
}
