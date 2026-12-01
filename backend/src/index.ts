import { createApp } from './app';
import { createDatabase } from './db/client';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Укажите DATABASE_URL для PostgreSQL.');

const db = createDatabase(databaseUrl);
const app = createApp(db);
const server = Bun.serve({
  hostname: process.env.BIND_HOST ?? '127.0.0.1',
  port: process.env.PORT ?? 3000,
  fetch: app.fetch,
});

console.log(`Ежедневник: ${server.url}`);
