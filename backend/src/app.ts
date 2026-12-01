import { Hono } from 'hono';
import { serveStatic } from 'hono/bun';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from './db/generated/client';
import { readPlanner } from './modules/planner/snapshot';
import { dailyCardRoutes } from './modules/planner/daily-card';
import { directoryRoutes } from './modules/planner/directories';
import { taskRoutes } from './modules/planner/tasks';

export function createApp(db: PrismaClient, now = () => new Date()) {
  const app = new Hono();

  app.use('/api/*', async (context, next) => {
    await next();
    context.header('Cache-Control', 'no-store');
  });
  app.get('/api/planner', async (context) => context.json(await readPlanner(db, now())));
  app.route('/api/tasks', taskRoutes(db));
  app.route('/api/projects', directoryRoutes(db, 'projects'));
  app.route('/api/people', directoryRoutes(db, 'people'));
  app.route('/api/daily-card', dailyCardRoutes(db, now));
  app.onError((error, context) => {
    console.error(error);
    return context.json({
      error: { code: 'planner_unavailable', message: 'Сервер не смог обработать запрос ежедневника.' },
    }, 500);
  });

  const frontend = serveStatic({
    root: fileURLToPath(new URL('../../frontend/', import.meta.url)),
    onFound: (path, context) => {
      if (/\.[a-f0-9]{12}\.webp$/.test(path)) {
        context.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });
  app.get('/', frontend);
  for (const assets of ['/src/*', '/styles/*', '/assets/*']) app.get(assets, frontend);

  return app;
}
