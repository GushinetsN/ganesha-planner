import { Hono } from 'hono';
import type { PrismaClient } from './db/generated/client';
import { readPlanner } from './modules/planner/snapshot';
import { taskRoutes } from './modules/planner/tasks';

export function createApp(db: PrismaClient, now = () => new Date()) {
  const app = new Hono();

  app.use('/api/*', async (context, next) => {
    await next();
    context.header('Cache-Control', 'no-store');
  });
  app.get('/api/planner', async (context) => context.json(await readPlanner(db, now())));
  app.route('/api/tasks', taskRoutes(db));
  app.onError((error, context) => {
    console.error(error);
    return context.json({
      error: { code: 'planner_unavailable', message: 'Сервер не смог обработать запрос ежедневника.' },
    }, 500);
  });

  return app;
}
