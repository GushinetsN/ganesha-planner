import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  apiErrorSchema, creationDeletedSchema, personConflictSchema, plannerSnapshotSchema, projectConflictSchema,
  taskConflictSchema, taskSchema, type PlannerSnapshot,
} from '@ganesha-planner/contracts';
import { createApp } from '../src/app';
import { createDatabase } from '../src/db/client';
import { testDatabase } from './database';

const database = testDatabase();
let serverTime = new Date('2026-11-27T18:00:00Z');
const now = () => serverTime;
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

test('only content-versioned artwork gets immutable caching', async () => {
  const page = await fetch(new URL('/', api.url));
  const portrait = (await page.text()).match(/src="(assets\/ganesha-writing\.[a-f0-9]{12}\.webp)"/)?.[1];
  if (!portrait) throw new Error('Missing versioned portrait in HTML');
  const image = await fetch(new URL(portrait, page.url));
  expect(image.status).toBe(200);
  expect(image.headers.get('Content-Type')).toBe('image/webp');
  expect(image.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  const digest = new Bun.CryptoHasher('sha256').update(await image.arrayBuffer()).digest('hex');
  expect(portrait).toContain(`.${digest.slice(0, 12)}.webp`);

  const source = await fetch(new URL('/assets/ganesha-writing.png', api.url), { method: 'HEAD' });
  expect(source.status).toBe(200);
  expect(source.headers.get('Cache-Control') ?? '').not.toContain('immutable');
  const missing = await fetch(new URL('/assets/missing.000000000000.webp', api.url));
  expect(missing.status).toBe(404);
  expect(missing.headers.get('Cache-Control') ?? '').not.toContain('immutable');
});

test('GET returns a valid empty snapshot on the local day of the initialized planner', async () => {
  const response = await fetch(api.url);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(plannerSnapshotSchema.parse(await response.json())).toEqual({
    tasks: [], projects: [], people: [],
    timeZone: 'Asia/Novosibirsk', today: '2026-11-28', dailyCardId: null, nextDayInMs: 82800000,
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
    plannerId: primary.id, title: 'Проект',
  } });
  const person = await api.db.person.create({ data: {
    plannerId: primary.id, name: 'Лидия', avatar: 'parvati',
  } });
  const task = await api.db.task.create({ data: {
    plannerId: primary.id, title: 'Репетиция', date: new Date('2026-11-28'),
    time: new Date('1970-01-01T14:10:00Z'), projectId: project.id, ownerId: person.id,
  } });
  const foreignProject = await api.db.project.create({ data: {
    plannerId: other.id, title: 'Чужой проект',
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
    id: task.id, version: 1, title: 'Репетиция', description: '', completed: false,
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
    plannerId: planner.id, title: 'Локальный проект',
  } });
  const person = await api.db.person.create({ data: {
    plannerId: planner.id, name: 'Локальный человек',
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
    id: a.id, version: 1, title: 'Только название', date: null, time: null, completed: false,
    description: '', tags: [], projectId: null, ownerId: null,
  });
  expect(snapshot.tasks.find(task => task.id === b.id)).toEqual({ ...fields, id: b.id, version: 1, completed: false });
});

test('POST rejects invalid fields and both links from another planner without inserting a task', async () => {
  const foreignPlanner = await api.db.planner.create({ data: {
    id: crypto.randomUUID(), timeZone: 'UTC',
  } });
  const project = await api.db.project.create({ data: {
    plannerId: foreignPlanner.id, title: 'Другой проект',
  } });
  const owner = await api.db.person.create({ data: {
    plannerId: foreignPlanner.id, name: 'Другой человек',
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

test('task writes reject a NUL in a tag without changing stored data', async () => {
  const body = { requestId: crypto.randomUUID(), title: 'Проверка символов метки' };
  const invalidTags = ['A\0B'];
  const create = await postTask({ ...body, tags: invalidTags });
  expect(create.status).toBe(422);
  expect(apiErrorSchema.parse(await create.json()).error.code).toBe('invalid_task');
  expect(await api.db.task.count({ where: { title: body.title } })).toBe(0);

  const tags = [String.raw`A\u0000B`];
  const valid = await postTask({ ...body, tags });
  expect(valid.status).toBe(201);
  const task = taskSchema.parse(await valid.json());
  const patch = await changeTask(task.id, task.version, { tags: invalidTags });
  expect(patch.status).toBe(422);
  expect(apiErrorSchema.parse(await patch.json()).error.code).toBe('invalid_task');
  expect(await api.db.task.findUniqueOrThrow({ where: { id: task.id } }))
    .toMatchObject({ tags, version: task.version });
});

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

test('completion survives replay and editing, and can be undone', async () => {
  const body = { requestId: crypto.randomUUID(), title: 'Проверить сцену' };
  const task = taskSchema.parse(await (await postTask(body)).json());
  expect((await changeTask(task.id, 1, { completed: 'true' })).status).toBe(422);
  expect(await (await changeTask(task.id, 1, { completed: true })).json()).toMatchObject({ completed: true, version: 2 });
  expect((await changeTask(task.id, 1, { completed: false })).status).toBe(412);
  expect(await (await postTask(body)).json()).toMatchObject({ id: task.id, completed: true });
  expect(await (await changeTask(task.id, 2, { title: 'Проверить свет' })).json()).toMatchObject({ completed: true, version: 3 });
  expect(await (await changeTask(task.id, 3, { completed: false })).json()).toMatchObject({ completed: false, version: 4 });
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
  const conflict = taskConflictSchema.parse(await responses.find(response => response.status === 412)!.json());
  expect(conflict).toMatchObject({ current, error: { code: 'version_conflict' } });
  expect(current.version).toBe(2);
  const staleDelete = await changeTask(task.id, task.version);
  expect(staleDelete.status).toBe(412);
  expect(taskConflictSchema.parse(await staleDelete.json()).current).toEqual(current);
  expect(await api.db.task.count({ where: { id: task.id } })).toBe(1);

  expect((await changeTask(task.id, current.version)).status).toBe(204);
  expect(await api.db.task.count({ where: { id: task.id } })).toBe(0);
  expect(taskConflictSchema.safeParse({ ...conflict, error: { ...conflict.error, code: 'invalid_task' } }).success)
    .toBe(false);
});

type Directory = 'projects' | 'people';
type DirectoryRecord = { id: string; version: number; description: string; title?: string; name?: string; role?: string; avatar?: string | null };

function directoryRequest(kind: Directory, payload?: Record<string, unknown>, record?: DirectoryRecord) {
  const operation = record ? (payload ? 'PATCH' : 'DELETE') : 'POST';
  return fetch(new URL('/api/' + kind + (record ? '/' + record.id : ''), api.url), {
    method: operation,
    headers: {
      'Content-Type': 'application/json',
      ...(record ? { 'If-Match': `"${record.version}"` } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
}

async function addDirectory(kind: Directory, fields: Record<string, unknown>): Promise<DirectoryRecord> {
  const response = await directoryRequest(kind, { requestId: crypto.randomUUID(), ...fields });
  expect(response.status).toBe(201);
  return await response.json();
}

const savedTextFields = [
  ['tasks', 'title', 'invalid_task'],
  ['tasks', 'description', 'invalid_task'],
  ['projects', 'title', 'invalid_directory'],
  ['projects', 'description', 'invalid_directory'],
  ['people', 'name', 'invalid_directory'],
  ['people', 'description', 'invalid_directory'],
  ['people', 'role', 'invalid_directory'],
] as const;

test.each(savedTextFields)('POST /api/%s rejects a NUL in %s and allows a corrected retry', async (kind, field, code) => {
  const label = 'Создание записи: ' + field;
  const body = { requestId: crypto.randomUUID(), ...(kind === 'people' ? { name: label } : { title: label }) };
  const post = (value: string) => kind === 'tasks'
    ? postTask({ ...body, [field]: value })
    : directoryRequest(kind, { ...body, [field]: value });
  const before = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());

  const invalid = await post('A\0B');
  expect(invalid.status).toBe(422);
  expect(apiErrorSchema.parse(await invalid.json()).error.code).toBe(code);
  const after = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(after[kind]).toEqual(before[kind]);

  const text = String.raw`Создание A\u0000B`;
  const corrected = await post(text);
  expect(corrected.status).toBe(201);
  expect(await corrected.json()).toMatchObject({ [field]: text, version: 1 });
});

test.each(savedTextFields)('PATCH /api/%s rejects a NUL in %s and preserves the version for retry', async (kind, field, code) => {
  const label = 'Изменение записи: ' + field;
  const created = kind === 'tasks'
    ? await postTask({ requestId: crypto.randomUUID(), title: label })
    : await directoryRequest(kind, { requestId: crypto.randomUUID(), [kind === 'people' ? 'name' : 'title']: label });
  expect(created.status).toBe(201);
  const record: PlannerSnapshot[typeof kind][number] = await created.json();
  const patch = (value: string) => kind === 'tasks'
    ? changeTask(record.id, record.version, { [field]: value })
    : directoryRequest(kind, { [field]: value }, record);

  const invalid = await patch('A\0B');
  expect(invalid.status).toBe(422);
  expect(apiErrorSchema.parse(await invalid.json()).error.code).toBe(code);
  const snapshot = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(snapshot[kind].find(entry => entry.id === record.id)).toEqual(record);

  const text = String.raw`Изменение A\u0000B`;
  const corrected = await patch(text);
  expect(corrected.status).toBe(200);
  expect(await corrected.json()).toEqual({ ...record, [field]: text, version: 2 });
});

test('directories normalize names independently and retry concurrent creates by UUID', async () => {
  const label = 'Ёлка';
  const project = { requestId: crypto.randomUUID(), title: ' ' + label + ' ', description: 'План' };
  const people = {
    requestId: crypto.randomUUID(), name: label, description: 'Ответственность', role: 'Режиссёр', avatar: 'kali',
  };
  for (const [kind, payload, nameField] of [
    ['projects', project, 'title'], ['people', people, 'name'],
  ] as const) {
    const responses = await Promise.all([directoryRequest(kind, payload), directoryRequest(kind, payload)]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
    const records = await Promise.all(responses.map(response => response.json()));
    expect(records[0]).toEqual(records[1]);
    expect(records[0]).toMatchObject({ [nameField]: label, version: 1, description: payload.description });
    expect((await directoryRequest(kind, { ...payload, description: 'Другая запись' })).status).toBe(409);
    const duplicate = await directoryRequest(kind, {
      ...payload, requestId: crypto.randomUUID(), [nameField]: '   Е\u0308ЛКА ',
    });
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error.code).toBe('duplicate_name');
  }
  expect((await directoryRequest('people', { requestId: crypto.randomUUID(), name: 'Имя', avatar: 'unknown' })).status)
    .toBe(422);
  const snapshot = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(snapshot.projects.filter(project => project.title === label)).toHaveLength(1);
  expect(snapshot.people.filter(person => person.name === label))
    .toEqual([expect.objectContaining({ role: people.role, description: people.description, avatar: 'kali' })]);
});

test.each([
  ['projects', 'title', 'Neue Straße', 'NEUE STRASSE'],
  ['people', 'name', 'ταξις', 'ταξισ'],
] as const)('directory %s rejects Unicode caseless twins on create and rename', async (kind, nameField, name, twin) => {
  const requestId = crypto.randomUUID();
  const payload = { requestId, [nameField]: name };
  const response = await directoryRequest(kind, payload);
  expect(response.status).toBe(201);
  const record: DirectoryRecord = await response.json();
  expect(record[nameField]).toBe(name);

  const duplicate = await directoryRequest(kind, { requestId: crypto.randomUUID(), [nameField]: twin });
  expect(duplicate.status).toBe(409);
  expect((await duplicate.json()).error.code).toBe('duplicate_name');

  const other = await addDirectory(kind, { [nameField]: name + ' 2' });
  const conflictingRename = await directoryRequest(kind, { [nameField]: twin }, other);
  expect(conflictingRename.status).toBe(409);
  expect((await conflictingRename.json()).error.code).toBe('duplicate_name');

  const sameRequestDifferentSpelling = await directoryRequest(kind, { ...payload, [nameField]: twin });
  expect(sameRequestDifferentSpelling.status).toBe(409);
  expect((await sameRequestDifferentSpelling.json()).error.code).toBe('request_conflict');

  const rename = await directoryRequest(kind, { [nameField]: twin }, record);
  expect(rename.status).toBe(200);
  expect(await rename.json()).toMatchObject({ id: record.id, [nameField]: twin, version: 2 });
});

test('directory changes retain links, stale deletion rolls back, and deletion versions detached tasks', async () => {
  const project = await addDirectory('projects', { title: 'Для привязки' });
  const person = await addDirectory('people', { name: 'Для привязки', avatar: 'hanuman' });
  const fields = {
    title: 'Задача со связями', date: '2026-11-29', time: '09:05', projectId: project.id, ownerId: person.id,
  };
  const task = taskSchema.parse(await (await postTask({ requestId: crypto.randomUUID(), ...fields })).json());
  const projectChange = await directoryRequest('projects', { title: 'Проект переименован' }, project);
  const personChange = await directoryRequest('people', { name: 'Человек переименован', avatar: null }, person);
  expect(projectChange.status).toBe(200);
  expect(personChange.status).toBe(200);
  const newProject: DirectoryRecord = await projectChange.json();
  const newPerson: DirectoryRecord = await personChange.json();
  expect(newProject).toMatchObject({ id: project.id, version: 2, title: 'Проект переименован' });
  expect(newPerson).toMatchObject({ id: person.id, version: 2, name: 'Человек переименован', avatar: null });

  const before = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(before.projects.find(entry => entry.id === newProject.id)).toMatchObject({ title: 'Проект переименован', version: 2 });
  expect(before.people.find(entry => entry.id === newPerson.id)).toMatchObject({ name: 'Человек переименован', version: 2 });
  expect(before.tasks.find(entry => entry.id === task.id)).toEqual(task);
  for (const [kind, old, current] of [['projects', project, newProject], ['people', person, newPerson]] as const) {
    const stalePatch = await directoryRequest(kind, { description: 'Устаревший текст' }, old);
    const staleDelete = await directoryRequest(kind, undefined, old);
    const conflictSchema = kind === 'projects' ? projectConflictSchema : personConflictSchema;
    for (const response of [stalePatch, staleDelete]) {
      expect(response.status).toBe(412);
      expect(conflictSchema.parse(await response.json())).toMatchObject({
        current, error: { code: 'version_conflict' },
      });
    }
    const error = { code: 'version_conflict', message: 'Конфликт версий' };
    expect(conflictSchema.safeParse({ error }).success).toBe(false);
    expect(conflictSchema.safeParse({ error, current: { id: old.id, version: old.version } }).success).toBe(false);
    expect(conflictSchema.safeParse({ current, error: { ...error, code: 'invalid_directory' } }).success).toBe(false);
  }
  const unchanged = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(unchanged).toEqual(before);

  expect((await directoryRequest('projects', undefined, newProject)).status).toBe(204);
  const afterProject = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(afterProject.projects.some(entry => entry.id === project.id)).toBe(false);
  expect(afterProject.tasks.find(entry => entry.id === task.id)).toEqual({ ...task, projectId: null, version: 2 });
  expect((await changeTask(task.id, task.version, { title: 'Конфликт после проекта' })).status).toBe(412);

  expect((await directoryRequest('people', undefined, newPerson)).status).toBe(204);
  const afterPerson = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
  expect(afterPerson.people.some(entry => entry.id === person.id)).toBe(false);
  expect(afterPerson.tasks.find(entry => entry.id === task.id))
    .toEqual({ ...task, projectId: null, ownerId: null, version: 3 });
  expect((await changeTask(task.id, 2, { title: 'Конфликт после человека' })).status).toBe(412);
  for (const [kind, entry, schema] of [
    ['projects', newProject, projectConflictSchema], ['people', newPerson, personConflictSchema],
  ] as const) {
    const alreadyDeleted = await directoryRequest(kind, undefined, entry);
    expect(alreadyDeleted.status).toBe(412);
    expect(schema.parse(await alreadyDeleted.json())).toMatchObject({
      current: null, error: { code: 'version_conflict' },
    });
  }
});

test('directory IDs and task links cannot cross planner boundaries', async () => {
  const foreign = await api.db.planner.create({ data: { id: crypto.randomUUID(), timeZone: 'UTC' } });
  const project = await api.db.project.create({ data: { plannerId: foreign.id, title: 'Чужой' } });
  const person = await api.db.person.create({ data: { plannerId: foreign.id, name: 'Чужой' } });
  for (const [kind, entry] of [['projects', project], ['people', person]] as const) {
    const deletion = await directoryRequest(kind, undefined, entry);
    expect(deletion.status).toBe(412);
    expect((await deletion.json()).current).toBe(null);
  }
  const task = taskSchema.parse(await (await postTask({ requestId: crypto.randomUUID(), title: 'Своя задача' })).json());
  for (const link of [{ projectId: project.id }, { ownerId: person.id }]) {
    expect((await changeTask(task.id, task.version, link)).status).toBe(422);
    await expect(Promise.resolve(api.db.task.update({ where: { id: task.id }, data: link })))
      .rejects.toMatchObject({ code: 'P2003' });
  }
  expect(await api.db.project.count({ where: { id: project.id } })).toBe(1);
  expect(await api.db.person.count({ where: { id: person.id } })).toBe(1);
}, 30_000);

test('concurrent replay of a deleted task keeps the original receipt and does not recreate the row', async () => {
  const payload = { requestId: crypto.randomUUID(), title: 'Удалённая задача с квитанцией' };
  const entry = taskSchema.parse(await (await postTask(payload)).json());
  expect((await changeTask(entry.id, entry.version)).status).toBe(204);

  const retries = await Promise.all([postTask(payload), postTask(payload)]);
  expect(retries.map(response => response.status)).toEqual([410, 410]);
  for (const retry of retries) expect(creationDeletedSchema.parse(await retry.json())).toMatchObject({
    id: entry.id, error: { code: 'creation_deleted' },
  });
  expect(await api.db.task.count({ where: { title: payload.title } })).toBe(0);
});

test('directory delete wins cleanly against a concurrent new link', async () => {
  const project = await addDirectory('projects', { title: 'Проект при одновременном удалении' });
  const title = 'Задача при одновременном удалении';
  const [newTask, deleted] = await Promise.all([
    postTask({ requestId: crypto.randomUUID(), title, projectId: project.id }),
    directoryRequest('projects', undefined, project),
  ]);
  expect(deleted.status).toBe(204);
  expect([201, 422]).toContain(newTask.status);
  const row = await api.db.task.findFirst({ where: { title } });
  if (newTask.status === 201) expect(row).toMatchObject({ projectId: null, version: 2 });
  else expect(row).toBeNull();
});

test('replay after deleting a project or person does not recreate the directory record', async () => {
  for (const [kind, property] of [['projects', 'title'], ['people', 'name']] as const) {
    const payload = { requestId: crypto.randomUUID(), [property]: 'Удалённая запись справочника' };
    const created = await directoryRequest(kind, payload);
    expect(created.status).toBe(201);
    const record: DirectoryRecord = await created.json();
    expect((await directoryRequest(kind, undefined, record)).status).toBe(204);
    const retried = await directoryRequest(kind, payload);
    expect(retried.status).toBe(410);
    expect(creationDeletedSchema.parse(await retried.json())).toMatchObject({
      id: record.id, error: { code: 'creation_deleted' },
    });
    const snapshot = plannerSnapshotSchema.parse(await (await fetch(api.url)).json());
    expect(snapshot[kind].some(entry => entry.id === record.id)).toBe(false);
  }
  const error = { code: 'creation_deleted', message: 'Запись удалена' };
  expect(creationDeletedSchema.safeParse({ error }).success).toBe(false);
  expect(creationDeletedSchema.safeParse({ error, id: 'invalid' }).success).toBe(false);
  expect(creationDeletedSchema.safeParse({
    id: crypto.randomUUID(), error: { ...error, code: 'request_conflict' },
  }).success).toBe(false);
});

function drawCard(position: number) {
  return fetch(new URL('/api/daily-card', api.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position }),
  });
}

test('concurrent picks agree, and the same slot can draw on a new local date', async () => {
  serverTime = new Date('2026-11-29T16:59:58Z');
  try {
    expect((await drawCard(3)).status).toBe(422);
    const responses = await Promise.all([drawCard(0), drawCard(2)]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(responses.map(response => response.json()));
    expect(first).toEqual(second);
    expect(first).toMatchObject({ date: '2026-11-29', cardId: expect.stringMatching(/^card-\d{3}$/) });
    const before = await (await fetch(api.url)).json();
    expect(before).toMatchObject({ today: '2026-11-29', dailyCardId: first.cardId, nextDayInMs: 2000 });

    serverTime = new Date('2026-11-29T17:00:02Z');
    const after = await (await fetch(api.url)).json();
    expect(after).toMatchObject({ today: '2026-11-30', dailyCardId: null });
    const next = await drawCard(0);
    expect(next.status).toBe(200);
    const following = await next.json();
    expect(following.date).toBe('2026-11-30');
    const rows = await api.db.dailyCard.findMany({
      where: { date: { in: [new Date(first.date), new Date(following.date)] } },
      orderBy: { date: 'asc' }, select: { date: true, cardId: true },
    });
    expect(rows).toEqual([
      { date: new Date(first.date), cardId: first.cardId },
      { date: new Date(following.date), cardId: following.cardId },
    ]);
  } finally {
    serverTime = new Date('2026-11-27T18:00:00Z');
  }
}, 30_000);
