import { afterAll, beforeAll, expect, test } from 'bun:test';
import { plannerSnapshotSchema } from '@ganesha-planner/contracts';
import { createApp } from '../src/app';
import { createDatabase } from '../src/db/client';
import { testDatabase } from './database';

const database = testDatabase();
const now = () => new Date('2026-11-27T18:00:00Z');
const start = () => {
  const db = createDatabase(database.connectionString);
  const app = createApp(db, now);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  return {
    db,
    url: new URL('/api/planner', server.url),
    async close() {
      await server.stop(true);
      await db.$disconnect();
    },
  };
};
let api: ReturnType<typeof start>;

beforeAll(async () => {
  await database.migrate();
  api = start();
}, 30_000);

afterAll(async () => {
  await api?.close();
  await database.close();
});

test('GET returns a valid empty snapshot on the local day of the initialized planner', async () => {
  const response = await fetch(api.url);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(plannerSnapshotSchema.parse(await response.json())).toEqual({
    tasks: [], projects: [], people: [],
    timeZone: 'Asia/Novosibirsk', today: '2026-11-28', dailyCardId: null,
  });
});

test('migration and API restart keep one planner with the same ID', async () => {
  const before = await api.db.planner.findMany();
  expect(before).toHaveLength(1);
  await api.close();
  await database.migrate();
  api = start();

  expect((await fetch(api.url)).status).toBe(200);
  expect(await api.db.planner.findMany()).toEqual(before);
}, 30_000);

test('GET returns only the selected planner records and local-day card', async () => {
  const primary = await api.db.planner.findFirstOrThrow();
  const other = await api.db.planner.create({ data: {
    id: crypto.randomUUID(), timeZone: 'UTC',
  } });
  const project = await api.db.project.create({ data: {
    plannerId: primary.id, title: 'Проект', nameKey: 'проект',
  } });
  const person = await api.db.person.create({ data: {
    plannerId: primary.id, name: 'Лидия', nameKey: 'лидия', avatar: 'parvati',
  } });
  const task = await api.db.task.create({ data: {
    plannerId: primary.id, title: 'Репетиция', date: new Date('2026-11-28'),
    time: new Date('1970-01-01T14:10:00Z'), projectId: project.id, ownerId: person.id,
  } });
  const foreignProject = await api.db.project.create({ data: {
    plannerId: other.id, title: 'Чужой проект', nameKey: 'чужой проект',
  } });
  await api.db.task.create({ data: {
    plannerId: other.id, title: 'Чужая задача', projectId: foreignProject.id,
  } });
  await api.db.dailyCard.createMany({ data: [
    { plannerId: primary.id, date: new Date('2026-11-27'), cardId: 'card-001' },
    { plannerId: primary.id, date: new Date('2026-11-28'), cardId: 'card-002' },
    { plannerId: other.id, date: new Date('2026-11-28'), cardId: 'card-003' },
  ] });
  await expect(Promise.resolve(api.db.task.create({ data: {
    plannerId: primary.id, title: 'Недопустимая ссылка', projectId: foreignProject.id,
  } }))).rejects.toMatchObject({ code: 'P2003' });

  const response = await fetch(api.url);
  expect(response.status).toBe(200);
  const snapshot = plannerSnapshotSchema.parse(await response.json());
  expect(snapshot.projects.map(record => record.id)).toEqual([project.id]);
  expect(snapshot.people.map(record => record.id)).toEqual([person.id]);
  expect(snapshot.dailyCardId).toBe('card-002');
  expect(snapshot.tasks).toEqual([{
    id: task.id, version: 1, title: 'Репетиция', description: '',
    date: '2026-11-28', time: '14:10', tags: [], projectId: project.id, ownerId: person.id,
  }]);
});
