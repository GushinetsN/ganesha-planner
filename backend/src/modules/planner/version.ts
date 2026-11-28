import { recordIdSchema, versionTagSchema } from '@ganesha-planner/contracts';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';

export const withVersion = createMiddleware<{ Variables: { id: string; version: number } }>(
  async (context, next) => {
    const id = recordIdSchema.safeParse(context.req.param('id'));
    if (!id.success) {
      return context.json({ error: { code: 'invalid_id', message: 'Некорректный идентификатор записи.' } }, 400);
    }
    const header = context.req.header('If-Match');
    if (!header) {
      return context.json({ error: { code: 'version_required', message: 'Укажите версию записи.' } }, 428);
    }
    const version = versionTagSchema.safeParse(header);
    if (!version.success) {
      return context.json({ error: { code: 'invalid_version', message: 'Некорректная версия записи.' } }, 400);
    }
    context.set('id', id.data);
    context.set('version', version.data);
    await next();
  },
);

export function versionConflict(context: Context, current: { id: string; version: number } | null) {
  return context.json({
    error: {
      code: 'version_conflict',
      message: current ? 'Запись уже изменилась.' : 'Запись удалена или недоступна.',
    },
    current,
  }, 412);
}
