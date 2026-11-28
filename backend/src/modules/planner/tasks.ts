import { createTaskSchema, patchTaskSchema, taskValuesSchema, type Task } from '@ganesha-planner/contracts';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { Prisma, type PrismaClient } from '../../db/generated/client';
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
    const creationSignature = Bun.CryptoHasher.hash('sha256',
      JSON.stringify([title, description, date, time, tags, projectId, ownerId])).toString('hex');
    const where = { plannerId_creationKey: { plannerId, creationKey: requestId } };
    const [created] = await db.task.createManyAndReturn({
      data: { ...taskData(task), plannerId, creationKey: requestId, creationSignature },
      skipDuplicates: true,
    });
    if (created) return context.json(toTask(created), 201);

    const saved = await db.task.findUniqueOrThrow({ where });
    if (saved.creationSignature !== creationSignature) {
      return context.json({ error: {
        code: 'request_conflict', message: 'Запрос с этим идентификатором уже сохранил другие данные.',
      } }, 409);
    }
    return context.json(toTask(saved), 200);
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
