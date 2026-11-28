import { createTaskSchema } from '@ganesha-planner/contracts';
import { Hono } from 'hono';
import { Prisma, type PrismaClient } from '../../db/generated/client';
import { plannerId, toTask } from './snapshot';

export function taskRoutes(db: PrismaClient) {
  const routes = new Hono();

  routes.post('/', async (context) => {
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json({ error: {
        code: 'invalid_json', message: 'Не удалось прочитать данные задачи.',
      } }, 400);
    }
    const parsed = createTaskSchema.safeParse(body);
    if (!parsed.success) {
      return context.json({ error: {
        code: 'invalid_task', message: parsed.error.issues[0].message,
      } }, 422);
    }

    const { requestId, title, description, date, time, tags, projectId, ownerId } = parsed.data;
    const creationSignature = Bun.CryptoHasher.hash('sha256',
      JSON.stringify([title, description, date, time, tags, projectId, ownerId])).toString('hex');
    const where = { plannerId_creationKey: { plannerId, creationKey: requestId } };

    try {
      const [created] = await db.task.createManyAndReturn({
        data: {
          plannerId, title, description, tags, projectId, ownerId,
          date: date ? new Date(date) : null,
          time: time ? new Date(`1970-01-01T${time}:00Z`) : null,
          creationKey: requestId,
          creationSignature,
        },
        skipDuplicates: true,
      });
      if (created) return context.json(toTask(created), 201);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        return context.json({ error: {
          code: 'unavailable_reference', message: 'Проект или ответственный недоступен в этом ежедневнике.',
        } }, 422);
      }
      throw error;
    }

    const saved = await db.task.findUniqueOrThrow({ where });
    if (saved.creationSignature !== creationSignature) {
      return context.json({ error: {
        code: 'request_conflict', message: 'Запрос с этим идентификатором уже сохранил другие данные.',
      } }, 409);
    }
    return context.json(toTask(saved), 200);
  });

  return routes;
}
