import { afterAll, beforeAll, expect, test } from 'bun:test';
import { apiErrorSchema, plannerSnapshotSchema, taskSchema } from '@ganesha-planner/contracts';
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


function postTask(body: Record<string, unknown>) {
  return fetch(new URL('/api/tasks', api.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST saves title-only and dated tasks and GET returns their exact fields', async () => {
  const planner = await api.db.planner.findFirstOrThrow({
    where: { timeZone: 'Asia/Novosibirsk' },
  });
  const project = await api.db.project.create({ data: {
    plannerId: planner.id, title: 'Локальный проект', nameKey: 'локальный проект',
  } });
  const person = await api.db.person.create({ data: {
    plannerId: planner.id, name: 'Локальный человек', nameKey: 'локальный человек',
  } });
  const basic = await postTask({ requestId: crypto.randomUUID(), title: 'Только название' });
  expect(basic.status).toBe(201);
  const a = taskSchema.parse(await basic.json());

  const fields = {
    title: 'Забрать документы', date: '2026-12-02', time: '09:05',
    description: 'Принести паспорт', tags: ['офис', 'важно'],
    projectId: project.id, ownerId: person.id,
  };
  const dated = await postTask({ requestId: crypto.randomUUID(), ...fields });
  expect(dated.status).toBe(201);
  const b = taskSchema.parse(await dated.json());

  const snapshot = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(snapshot.tasks.find(task => task.id === a.id)).toEqual({
    id: a.id, version: 1, title: 'Только название', date: null, time: null,
    description: '', tags: [], projectId: null, ownerId: null,
  });
  expect(snapshot.tasks.find(task => task.id === b.id)).toEqual({ ...fields, id: b.id, version: 1 });
});

test('POST rejects invalid fields and both links from another planner without inserting a task', async () => {
  const foreignPlanner = await api.db.planner.create({ data: {
    id: crypto.randomUUID(), timeZone: 'UTC',
  } });
  const project = await api.db.project.create({ data: {
    plannerId: foreignPlanner.id, title: 'Другой проект', nameKey: 'другой проект',
  } });
  const owner = await api.db.person.create({ data: {
    plannerId: foreignPlanner.id, name: 'Другой человек', nameKey: 'другой человек',
  } });

  const before = await api.db.task.count();
  for (const fields of [
    { title: '  ' }, { title: 'а'.repeat(121) }, { date: '2026-02-30' },
    { time: '10:00' }, { date: '2026-11-28', time: '24:00' },
    { description: 'а'.repeat(1201) }, { tags: ['а'.repeat(151)] },
    { projectId: project.id }, { ownerId: owner.id },
  ]) {
    const response = await postTask({ requestId: crypto.randomUUID(), title: 'Ошибка', ...fields });
    expect(response.status).toBe(422);
    expect(apiErrorSchema.safeParse(await response.json()).success).toBe(true);
  }
  expect(await api.db.task.count()).toBe(before);
});

test('repeating a confirmed POST returns the same task and rejects a changed payload', async () => {
  const body = { requestId: crypto.randomUUID(), title: 'Последовательный повтор' };
  const first = await postTask(body);
  expect(first.status).toBe(201);
  const saved = taskSchema.parse(await first.json());

  const retry = await postTask(body);
  expect(retry.status).toBe(200);
  expect(taskSchema.parse(await retry.json())).toEqual(saved);

  const changed = await postTask({ ...body, title: 'Другое название' });
  expect(changed.status).toBe(409);
  expect(await api.db.task.count({ where: { title: body.title } })).toBe(1);
  expect(await api.db.task.count({ where: { title: 'Другое название' } })).toBe(0);
});

test('two concurrent POST requests with one UUID insert exactly one row', async () => {
  const body = { requestId: crypto.randomUUID(), title: 'Одновременный повтор' };
  const responses = await Promise.all([postTask(body), postTask(body)]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 201]);

  const tasks = await Promise.all(responses.map(async response => taskSchema.parse(await response.json())));
  expect(tasks[0]).toEqual(tasks[1]);
  expect(await api.db.task.findMany({ where: { title: body.title }, select: { id: true } }))
    .toEqual([{ id: tasks[0].id }]);
});

function changeTask(id: string, version: number, patch?: Record<string, unknown>) {
  return fetch(new URL('/api/tasks/' + id, api.url), {
    method: patch ? 'PATCH' : 'DELETE',
    headers: { 'If-Match': `"${version}"`, 'Content-Type': 'application/json' },
    body: patch ? JSON.stringify(patch) : undefined,
  });
}

test('PATCH applies only supplied fields and validates the resulting schedule', async () => {
  const fields = { title: 'Изменить задачу', date: '2026-11-29', time: '15:05', tags: ['метка'] };
  const task = taskSchema.parse(await (await postTask({ requestId: crypto.randomUUID(), ...fields })).json());

  expect((await changeTask(task.id, task.version, { date: null })).status).toBe(422);
  const response = await changeTask(task.id, task.version, { description: 'Новый текст' });
  expect(response.status).toBe(200);
  expect(taskSchema.parse(await response.json())).toEqual({
    ...task, ...fields, description: 'Новый текст', version: 2,
  });
});

test('one concurrent PATCH wins, stale PATCH and DELETE return the current task', async () => {
  const task = taskSchema.parse(await (await postTask({
    requestId: crypto.randomUUID(), title: 'Сравнение версий',
  })).json());
  const responses = await Promise.all([
    changeTask(task.id, task.version, { title: 'Первая правка' }),
    changeTask(task.id, task.version, { title: 'Вторая правка' }),
  ]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 412]);
  const current = taskSchema.parse(await responses.find(response => response.status === 200)!.json());
  const conflict = await responses.find(response => response.status === 412)!.json();
  expect(conflict.current).toEqual(current);
  expect(current.version).toBe(2);
  const staleDelete = await changeTask(task.id, task.version);
  expect(staleDelete.status).toBe(412);
  expect((await staleDelete.json()).current).toEqual(current);
  expect(await api.db.task.count({ where: { id: task.id } })).toBe(1);

  expect((await changeTask(task.id, current.version)).status).toBe(204);
  expect(await api.db.task.count({ where: { id: task.id } })).toBe(0);
});
