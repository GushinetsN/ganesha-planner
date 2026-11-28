import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { createApp } from '../../backend/src/app';
import { createDatabase } from '../../backend/src/db/client';
import { testDatabase } from '../../backend/tests/database';

const database = testDatabase();
const today = '2026-11-28';
const date = '2026-11-29';
const now = () => new Date('2026-11-27T18:00:00Z');
const contexts: BrowserContext[] = [];
let browser: Browser;
let databaseClient: ReturnType<typeof createDatabase>;
let server: ReturnType<typeof Bun.serve>;

function startServer(port = 0) {
  databaseClient = createDatabase(database.connectionString);
  const app = createApp(databaseClient, now);
  return Bun.serve({ hostname: '127.0.0.1', port, fetch: app.fetch });
}

beforeAll(async () => {
  await database.migrate();
  server = startServer();
  browser = await chromium.launch();
}, 30_000);

beforeEach(async () => {
  await databaseClient.task.deleteMany();
  await databaseClient.project.deleteMany();
  await databaseClient.person.deleteMany();
}, 30_000);

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.close()));
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await databaseClient?.$disconnect();
  await database.close();
}, 30_000);

async function newPage(mobile = false) {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    ...(mobile ? {
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      timezoneId: 'America/Los_Angeles',
    } : { timezoneId: 'Asia/Novosibirsk' }),
  });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return page;
}

async function openPlanner(page: Page, awaitSnapshot = true) {
  expect((await page.goto(server.url.href))?.status()).toBe(200);
  if (awaitSnapshot) await page.locator('#planner-load').waitFor({ state: 'hidden' });
}

async function section(page: Page, name: string) {
  await page.locator('#ganesha').click();
  await page.getByRole('button', { name, exact: true }).click();
}

async function openTaskForm(page: Page, title: string) {
  await page.locator('#ganesha').click();
  await page.locator('[data-create="task"]').click();
  const form = page.getByRole('form', { name: 'Новая задача' });
  await form.getByLabel('Название').fill(title);
  await form.getByLabel('Дата', { exact: true }).fill(date);
  await form.getByLabel('Время').fill('14:10');
  return form;
}

async function selectDay(page: Page) {
  await page.locator(`.calendar-day[data-day="${date}"]`).press('Enter');
}

async function returnToTab(page: Page) {
  await page.bringToFront();
  // Chromium emulates focus independently in each isolated headless context.
  // Dispatch the same event a foreground window emits to exercise refresh deterministically.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

test('initial API error can be retried and the snapshot ignores old browser data', async () => {
  const page = await newPage();
  await page.addInitScript(() => {
    localStorage.setItem('ganesha.entry.v1:task:legacy',
      JSON.stringify({ id: 'legacy', title: 'Старая задача', date: '2026-11-28' }));
    localStorage.setItem('ganesha.entry.v1:project:legacy', JSON.stringify({ name: 'Старый проект' }));
    localStorage.setItem('ganesha.entry.v1:person:legacy', JSON.stringify({ name: 'Старый человек' }));
    localStorage.setItem('ganesha-planner.day-card', JSON.stringify({ date: '2026-11-28', id: 'card-001' }));
  });
  const loading = Promise.withResolvers<void>();
  await page.route('**/api/planner', async route => {
    await loading.promise;
    await route.abort();
  }, { times: 1 });

  await openPlanner(page, false);
  await page.getByText('Загружаем ежедневник…').waitFor();
  loading.resolve();
  await page.getByText('Не удалось связаться с сервером ежедневника.').waitFor();
  await page.getByRole('button', { name: 'Повторить загрузку' }).click();
  await page.locator('#planner-load').waitFor({ state: 'hidden' });

  await page.locator(`.calendar-day[data-day="${today}"][aria-current="date"]`).waitFor();
  await page.locator('.calendar-deck').waitFor();
  expect(await page.locator('#preview-agenda [data-task]').count()).toBe(0);
  await section(page, 'Задачи');
  await page.getByText('В списке 0 задач').waitFor();
  await section(page, 'Проекты');
  await page.getByText('Проектов пока нет.').waitFor();
  await section(page, 'Люди');
  await page.getByText('В ежедневнике пока нет людей.').waitFor();
}, 30_000);

test('an already-open profile sees one timed task on return and after API restart', async () => {
  const phone = await newPage(true);
  const desktop = await newPage();
  await Promise.all([openPlanner(phone), openPlanner(desktop)]);
  expect(await desktop.locator('#preview-agenda [data-task]').count()).toBe(0);

  const title = 'Задача с телефона';
  const form = await openTaskForm(phone, title);
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.waitFor({ state: 'hidden' });
  await phone.getByRole('heading', { name: title }).waitFor();

  const response = desktop.waitForResponse('**/api/planner');
  await returnToTab(desktop);
  expect((await response).status()).toBe(200);
  await selectDay(desktop);
  const agenda = desktop.locator('#preview-agenda [data-task]');
  await agenda.getByText(title, { exact: true }).waitFor();
  expect(await agenda.count()).toBe(1);
  expect(await agenda.locator('time').innerText()).toBe('14:10');
  await agenda.click();
  await desktop.getByRole('dialog', { name: title }).waitFor();

  const port = server.port;
  await server.stop(true);
  await databaseClient.$disconnect();
  server = startServer(port);
  const afterRestart = desktop.waitForResponse('**/api/planner');
  await returnToTab(desktop);
  expect((await afterRestart).status()).toBe(200);
  const openCard = desktop.getByRole('dialog', { name: title });
  expect(await openCard.isVisible()).toBe(true);
  await databaseClient.task.updateMany({
    where: { title, date: new Date(date) }, data: { description: 'Запись обновилась', version: 2 },
  });
  await returnToTab(desktop);
  await openCard.getByText('Запись обновилась').waitFor();
  expect(await desktop.locator(`.calendar-day[data-day="${date}"]`).getAttribute('aria-pressed')).toBe('true');
  await desktop.reload();
  await desktop.locator('#planner-load').waitFor({ state: 'hidden' });
  await selectDay(desktop);
  await desktop.locator('#preview-agenda').getByText(title, { exact: true }).waitFor();
}, 30_000);

test('a delayed GET cannot erase a task after its POST is acknowledged', async () => {
  const page = await newPage();
  await openPlanner(page);
  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/planner', async route => {
    const old = await route.fetch();
    captured.resolve();
    await release.promise;
    await route.fulfill({ response: old, headers: { ...old.headers(), 'x-test-snapshot': 'delayed' } });
  }, { times: 1 });

  await returnToTab(page);
  await captured.promise;
  const title = 'Задача после старого снимка';
  const form = await openTaskForm(page, title);
  try {
    await form.getByRole('button', { name: 'Создать' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    const delivered = page.waitForResponse(response => response.headers()['x-test-snapshot'] === 'delayed');
    release.resolve();
    expect((await delivered).status()).toBe(200);
    await section(page, 'Календарь');
    await selectDay(page);
    await page.locator('#preview-agenda').getByText(title, { exact: true }).waitFor();
  } finally {
    release.resolve();
  }
}, 30_000);

for (const receivedByServer of [false, true]) {
  test(receivedByServer ? 'retry after a lost POST response reuses the UUID and existing row'
    : 'retry after a disconnected POST keeps the draft and writes once', async () => {
    const page = await newPage();
    await openPlanner(page);
    const title = receivedByServer ? 'Ответ потерялся' : 'До записи оборвалась сеть';
    const form = await openTaskForm(page, title);
    await form.getByLabel('Описание').fill('Текст черновика');
    const submitted = Promise.withResolvers<Record<string, unknown>>();
    await page.route('**/api/tasks', async route => {
      const payload = route.request().postDataJSON();
      if (receivedByServer) expect((await route.fetch()).status()).toBe(201);
      await route.abort();
      submitted.resolve(payload);
    }, { times: 1 });

    await form.getByRole('button', { name: 'Создать' }).click();
    await form.getByRole('alert').waitFor();
    expect(await form.getByLabel('Название').inputValue()).toBe(title);
    expect(await form.getByLabel('Описание').inputValue()).toBe('Текст черновика');
    expect(await form.getByLabel('Название').isEditable()).toBe(false);
    expect(await form.getByLabel('Описание').isEditable()).toBe(false);
    expect(await databaseClient.task.count({ where: { title } })).toBe(receivedByServer ? 1 : 0);

    const retry = page.waitForRequest('**/api/tasks');
    await form.getByRole('button', { name: 'Повторить сохранение' }).click();
    expect((await retry).postDataJSON()).toEqual(await submitted.promise);
    await form.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: title }).waitFor();
    expect(await databaseClient.task.count({ where: { title } })).toBe(1);
  }, 30_000);
}


test('refresh keeps current task filters, selection and an unsaved draft', async () => {
  const planner = await databaseClient.planner.findFirstOrThrow();
  const project = await databaseClient.project.create({ data: {
    plannerId: planner.id, title: 'Проверка фильтра', nameKey: 'проверка фильтра',
  } });
  const owner = await databaseClient.person.create({ data: {
    plannerId: planner.id, name: 'Мария', nameKey: 'мария',
  } });
  const saved = await databaseClient.task.create({ data: {
    plannerId: planner.id, title: 'Контрольная задача', projectId: project.id, ownerId: owner.id,
  } });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  const search = page.getByRole('searchbox', { name: 'Название задачи или метка' });
  await search.fill('Контрольная');
  await page.getByText('Фильтры', { exact: true }).click();
  const projectFilter = page.getByRole('combobox', { name: 'Проект', exact: true });
  const ownerFilter = page.getByRole('combobox', { name: 'Ответственный', exact: true });
  await projectFilter.selectOption(project.id);
  await ownerFilter.selectOption(owner.id);
  await page.locator('.tasks-new-button').click();
  const draft = page.getByRole('form', { name: 'Новая задача' });
  await draft.getByLabel('Название').fill('Незаконченный текст');

  await databaseClient.task.update({ where: { id: saved.id }, data: {
    title: 'Контрольная задача обновилась', version: 2,
  } });
  await databaseClient.task.create({ data: { plannerId: planner.id, title: 'Контрольная без связей' } });
  await returnToTab(page);

  await page.getByRole('heading', { name: 'Контрольная задача обновилась' }).waitFor();
  expect(await page.getByText('В списке 1 задача', { exact: true }).isVisible()).toBe(true);
  expect(await search.inputValue()).toBe('Контрольная');
  expect(await page.locator('.records-filters select[name="project"]').inputValue()).toBe(project.id);
  expect(await page.locator('.records-filters select[name="person"]').inputValue()).toBe(owner.id);
  expect(await draft.getByLabel('Название').inputValue()).toBe('Незаконченный текст');
}, 30_000);


test('a validation rejection leaves task fields editable for a corrected submission', async () => {
  const page = await newPage();
  await openPlanner(page);
  const title = 'Исправлена дата';
  const form = await openTaskForm(page, title);
  await form.getByLabel('Дата', { exact: true }).fill('');
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.getByText('Укажите дату, если задано время.').waitFor();
  expect(await form.getByLabel('Название').isEditable()).toBe(true);
  expect(await databaseClient.task.count({ where: { title } })).toBe(0);
  await form.getByLabel('Дата', { exact: true }).fill(date);
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.waitFor({ state: 'hidden' });
  expect(await databaseClient.task.count({ where: { title } })).toBe(1);
}, 30_000);


test('a POST during refresh preserves the remote task in the missed snapshot', async () => {
  const phone = await newPage(true);
  const desktop = await newPage();
  await Promise.all([openPlanner(phone), openPlanner(desktop)]);
  const remoteTitle = 'Задача из первого профиля';
  const localTitle = 'Задача из второго профиля';
  const remoteForm = await openTaskForm(phone, remoteTitle);
  await remoteForm.getByRole('button', { name: 'Создать' }).click();
  await phone.getByRole('heading', { name: remoteTitle }).waitFor();

  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await desktop.route('**/api/planner', async route => {
    const snapshot = await route.fetch();
    captured.resolve();
    await release.promise;
    await route.fulfill({
      response: snapshot,
      headers: { ...snapshot.headers(), 'x-test-snapshot': 'delayed' },
    });
  }, { times: 1 });

  try {
    await returnToTab(desktop);
    await captured.promise;
    const localForm = await openTaskForm(desktop, localTitle);
    await localForm.getByRole('button', { name: 'Создать' }).click();
    await desktop.getByRole('heading', { name: localTitle }).waitFor();

    const delayed = desktop.waitForResponse(response => response.headers()['x-test-snapshot'] === 'delayed');
    release.resolve();
    expect((await delayed).status()).toBe(200);
    await section(desktop, 'Календарь');
    await selectDay(desktop);
    const agenda = desktop.locator('#preview-agenda');
    await agenda.getByText(localTitle, { exact: true }).waitFor();
    await agenda.getByText(remoteTitle, { exact: true }).waitFor();
    expect(await agenda.locator('[data-task]').count()).toBe(2);
  } finally {
    release.resolve();
  }
}, 30_000);

async function seedTask(title: string, description = 'Исходное описание') {
  const planner = await databaseClient.planner.findFirstOrThrow();
  return databaseClient.task.create({
    data: {
      plannerId: planner.id, title, description, date: new Date(date),
      time: new Date('1970-01-01T14:10:00Z'),
    },
  });
}

async function editTask(page: Page) {
  await page.getByRole('button', { name: 'Редактировать задачу' }).click();
  return page.getByRole('dialog', { name: 'Редактировать задачу' });
}

test('a stale task edit keeps the draft and lets the owner compare the saved version', async () => {
  const task = await seedTask('Задача для двух правок');
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  await Promise.all([section(first, 'Задачи'), section(second, 'Задачи')]);

  const draft = await editTask(second);
  await draft.getByLabel('Описание').fill('Черновик второго профиля');
  const edit = await editTask(first);
  await edit.getByLabel('Описание').fill('Сохранено первым профилем');
  await edit.getByRole('button', { name: 'Сохранить' }).click();
  await edit.waitFor({ state: 'hidden' });

  const snapshot = second.waitForResponse('**/api/planner');
  await returnToTab(second);
  expect((await snapshot).status()).toBe(200);
  const conflict = second.waitForResponse(response => response.request().method() === 'PATCH');
  await draft.getByRole('button', { name: 'Сохранить' }).click();
  expect((await conflict).status()).toBe(412);
  expect(await draft.getByLabel('Описание').inputValue()).toBe('Черновик второго профиля');
  await draft.getByText('Актуальная запись', { exact: true }).click();
  await draft.getByText('Сохранено первым профилем', { exact: true }).waitFor();
  expect((await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } })).description)
    .toBe('Сохранено первым профилем');
}, 30_000);

test('task editor discards only after confirmation and confirmed delete clears views', async () => {
  const task = await seedTask('Отмена и удаление');
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  const edit = await editTask(page);
  await edit.getByLabel('Описание').fill('Оставить как черновик');
  await edit.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Продолжить редактирование' }).click();
  expect(await edit.getByLabel('Описание').inputValue()).toBe('Оставить как черновик');

  await edit.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти без сохранения' }).click();
  await edit.waitFor({ state: 'hidden' });
  await editTask(page);
  expect(await edit.getByLabel('Описание').inputValue()).toBe('Исходное описание');
  await edit.getByRole('button', { name: 'Отмена', exact: true }).click();

  const clickDelete = () => page.getByRole('button', { name: 'Удалить задачу', exact: true }).click();
  await clickDelete();
  const confirm = page.getByRole('dialog', { name: /Удалить задачу/ });
  await confirm.getByRole('button', { name: 'Отмена', exact: true }).click();
  expect(await databaseClient.task.count({ where: { id: task.id } })).toBe(1);
  await clickDelete();
  await confirm.getByRole('button', { name: 'Удалить', exact: true }).click();
  await confirm.waitFor({ state: 'hidden' });
  await page.getByText('В списке 0 задач', { exact: true }).waitFor();
  await section(page, 'Календарь');
  await selectDay(page);
  expect(await page.locator('#preview-agenda [data-task]').count()).toBe(0);
  expect(await databaseClient.task.count({ where: { id: task.id } })).toBe(0);
}, 30_000);

for (const changedElsewhere of [false, true]) {
  test(changedElsewhere ? 'a delayed 412 cannot restore a task removed by a newer snapshot'
    : 'a delayed PATCH cannot restore a task removed by a newer snapshot', async () => {
    const task = await seedTask('Задача перед удалением');
    const page = await newPage();
    await openPlanner(page);
    await section(page, 'Задачи');
    const form = await editTask(page);
    await form.getByLabel('Название').fill('Запоздавшая правка');
    const url = new URL('/api/tasks/' + task.id, server.url);
    if (changedElsewhere) {
      const updated = await fetch(url, {
        method: 'PATCH', headers: { 'If-Match': '"1"', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Удалённая правка' }),
      });
      expect(updated.status).toBe(200);
    }

    const captured = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    await page.route('**/api/tasks/*', async route => {
      const response = await route.fetch();
      captured.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await form.getByRole('button', { name: 'Сохранить' }).click();
      expect(await captured.promise).toBe(changedElsewhere ? 412 : 200);
      expect((await fetch(url, { method: 'DELETE', headers: { 'If-Match': '"2"' } })).status).toBe(204);
      const latest = page.waitForResponse('**/api/planner');
      await returnToTab(page);
      expect((await latest).status()).toBe(200);
      await page.locator('.tasks-list [data-task-id]').waitFor({ state: 'detached' });

      const delayed = page.waitForResponse(response => response.request().method() === 'PATCH');
      release.resolve();
      expect((await delayed).status()).toBe(changedElsewhere ? 412 : 200);
      if (changedElsewhere) {
        await form.getByRole('alert').waitFor();
        expect(await form.getByText('Актуальная запись', { exact: true }).isVisible()).toBe(false);
        expect(await form.getByLabel('Название').inputValue()).toBe('Запоздавшая правка');
      } else {
        await form.waitFor({ state: 'hidden' });
      }
      expect(await page.locator('.tasks-list [data-task-id]').count()).toBe(0);
      expect(await databaseClient.task.count({ where: { id: task.id } })).toBe(0);
    } finally {
      release.resolve();
    }
  }, 30_000);
}

test('retry after a lost POST and deletion closes the form without recreating its task', async () => {
  const page = await newPage();
  await openPlanner(page);
  const title = 'Уже удалённая задача';
  const form = await openTaskForm(page, title);
  const created = Promise.withResolvers<string>();
  await page.route('**/api/tasks', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    created.resolve((await response.json()).id);
    await route.abort();
  }, { times: 1 });
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.getByRole('alert').waitFor();
  const id = await created.promise;
  const url = new URL('/api/tasks/' + id, server.url);
  expect((await fetch(url, { method: 'DELETE', headers: { 'If-Match': '"1"' } })).status).toBe(204);
  await form.getByRole('button', { name: 'Повторить сохранение' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.getByText('Запись была сохранена, а затем удалена.').waitFor();
  expect(await databaseClient.task.count({ where: { title } })).toBe(0);
}, 30_000);

for (const deletedBeforeDelivery of [false, true]) {
  test(deletedBeforeDelivery ? 'a delayed POST cannot undo a deletion observed by a complete snapshot'
    : 'POST rereads a complete snapshot that was captured before creation', async () => {
    const page = await newPage();
    await openPlanner(page);
    const title = 'Отложенная отправка';
    const form = await openTaskForm(page, title);
    const captured = Promise.withResolvers<string | null>();
    const release = Promise.withResolvers<void>();
    await page.route('**/api/tasks', async route => {
      let response;
      if (deletedBeforeDelivery) {
        response = await route.fetch();
        expect(response.status()).toBe(201);
        captured.resolve((await response.json()).id);
      } else {
        captured.resolve(null);
      }
      await release.promise;
      await route.fulfill({ response: response ?? await route.fetch() });
    }, { times: 1 });

    try {
      await form.getByRole('button', { name: 'Создать' }).click();
      const id = await captured.promise;
      if (id) {
        const url = new URL('/api/tasks/' + id, server.url);
        expect((await fetch(url, { method: 'DELETE', headers: { 'If-Match': '"1"' } })).status).toBe(204);
      }
      await seedTask('Снимок получен до ответа POST');
      await returnToTab(page);
      await page.locator('.tasks-list').getByText('Снимок получен до ответа POST').waitFor();
      release.resolve();
      await form.waitFor({ state: 'hidden' });
      const count = deletedBeforeDelivery ? 0 : 1;
      expect(await page.locator('.tasks-list').getByText(title, { exact: true }).count()).toBe(count);
      expect(await databaseClient.task.count({ where: { title } })).toBe(count);
    } finally {
      release.resolve();
    }
  }, 30_000);
}

async function createDirectoryEntry(page: Page, kind: 'project' | 'person', title: string) {
  await page.locator('#ganesha').click();
  await page.locator('[data-create="' + kind + '"]').click();
  const form = page.getByRole('form', { name: kind === 'project' ? 'Новый проект' : 'Новый человек' });
  await form.getByLabel(kind === 'project' ? 'Название' : 'Имя').fill(title);
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
}

async function seedLinks(projectTitle = 'Рабочий проект', personName = 'Тамара') {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const project = await databaseClient.project.create({ data: {
    plannerId, title: projectTitle, nameKey: projectTitle.toLowerCase(),
  } });
  const person = await databaseClient.person.create({ data: {
    plannerId, name: personName, nameKey: personName.toLowerCase(),
  } });
  return { plannerId, project, person };
}

async function openDirectoryEditor(page: Page, label: 'Редактировать проект' | 'Редактировать человека') {
  await page.getByRole('button', { name: label, exact: true }).click();
  return page.getByRole('dialog', { name: label, exact: true });
}

test('mandala creates linked records and the same task opens across the three views', async () => {
  const phone = await newPage(true);
  const desktop = await newPage();
  await Promise.all([openPlanner(phone), openPlanner(desktop)]);
  await createDirectoryEntry(phone, 'project', 'Репетиции');
  await createDirectoryEntry(phone, 'person', 'Режиссёр');
  const title = 'Встреча команды';
  const form = await openTaskForm(phone, title);
  await form.getByLabel('Проект', { exact: true }).selectOption({ label: 'Репетиции' });
  await form.getByLabel('Ответственный').selectOption({ label: 'Режиссёр' });
  await form.getByLabel('Описание').fill('Встречаемся в зале');
  await form.getByLabel('Метки через запятую').fill('команда');
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.waitFor({ state: 'hidden' });
  await phone.locator('.tasks-list [aria-pressed="true"]').getByText(title, { exact: true }).waitFor();
  await phone.locator('.tasks-project-link').click();
  await phone.getByRole('heading', { name: 'Репетиции', exact: true }).waitFor();
  await phone.getByRole('button', { name: 'Режиссёр', exact: true }).click();
  await phone.getByRole('heading', { name: 'Режиссёр', exact: true }).waitFor();

  await returnToTab(desktop);
  await selectDay(desktop);
  await desktop.locator('#preview-agenda').getByText(title, { exact: true }).click();
  const card = desktop.getByRole('dialog', { name: title, exact: true });
  await card.getByText('Встречаемся в зале', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Репетиции', exact: true }).click();
  await desktop.locator('.projects-task-list').getByText(title, { exact: true }).click();
  await card.getByRole('button', { name: 'Режиссёр', exact: true }).click();
  await desktop.locator('.people-related-tasks').getByText(title, { exact: true }).click();
  await card.getByText('Встречаемся в зале', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Закрыть карточку' }).click();
  await section(desktop, 'Задачи');
  await desktop.getByRole('button', { name: 'Показать в календаре' }).click();
  expect(await desktop.locator(`.calendar-day[data-day="${date}"]`).getAttribute('aria-pressed')).toBe('true');
}, 30_000);

test('task search and filters persist by ID and a taskless project shows zero results', async () => {
  const { plannerId, project, person } = await seedLinks();
  const empty = await databaseClient.project.create({
    data: { plannerId, title: 'Пустой проект', nameKey: 'пустой проект' },
  });
  await databaseClient.task.createMany({ data: [
    { plannerId, title: 'Проверить свет', date: new Date(today), tags: ['зал'], projectId: project.id, ownerId: person.id },
    { plannerId, title: 'Задача без срока', tags: ['зал'] },
  ] });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  await page.locator('.tasks-list').getByText('Задача без срока').waitFor();
  const search = page.getByRole('searchbox', { name: 'Название задачи или метка' });
  await search.fill('свет');
  expect(await page.locator('.tasks-list [data-task-id]').count()).toBe(1);
  await search.fill('#зал');
  await page.getByText('Фильтры', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id);
  await page.getByRole('combobox', { name: 'Ответственный' }).selectOption(person.id);
  await page.getByRole('combobox', { name: 'Просмотр задач' }).selectOption('today');
  await databaseClient.project.update({
    where: { id: project.id }, data: { title: 'Проект после возврата', nameKey: 'проект после возврата', version: 2 },
  });
  await returnToTab(page);
  await page.getByText('Сегодня · Тамара · Проект после возврата', { exact: true }).waitFor();
  expect(await search.inputValue()).toBe('#зал');
  expect(await page.locator('.tasks-list [data-task-id]').count()).toBe(1);

  await section(page, 'Проекты');
  await page.getByRole('button', { name: 'Пустой проект', exact: true }).click();
  await page.getByRole('button', { name: 'Все задачи проекта' }).click();
  await page.getByText('В списке 0 задач', { exact: true }).waitFor();
  expect(await page.locator('.records-filters select[name="project"]').inputValue()).toBe(empty.id);
}, 30_000);

test('names, team and avatars refresh across profiles and a directory conflict preserves the draft', async () => {
  const { plannerId, project, person } = await seedLinks('Старая площадка', 'Старое имя');
  await databaseClient.task.create({ data: {
    plannerId, title: 'Связи после переименования', projectId: project.id, ownerId: person.id,
  } });
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  await section(second, 'Люди');
  const stale = await openDirectoryEditor(second, 'Редактировать человека');
  await stale.getByLabel('Роль').fill('Мой черновик');

  await section(first, 'Проекты');
  const editProject = await openDirectoryEditor(first, 'Редактировать проект');
  await editProject.getByLabel('Название').fill('Новая площадка');
  await editProject.getByRole('button', { name: 'Сохранить' }).click();
  await editProject.waitFor({ state: 'hidden' });
  await section(first, 'Люди');
  const editPerson = await openDirectoryEditor(first, 'Редактировать человека');
  await editPerson.getByLabel('Имя').fill('Новое имя');
  await editPerson.getByRole('button', { name: 'Выбрать аватар' }).click();
  await first.getByRole('dialog', { name: 'Выбрать аватар' }).getByRole('button', { name: 'Ганеша' }).click();
  await editPerson.getByRole('button', { name: 'Сохранить' }).click();
  await editPerson.waitFor({ state: 'hidden' });

  await returnToTab(second);
  const response = second.waitForResponse(req => req.request().method() === 'PATCH');
  await stale.getByRole('button', { name: 'Сохранить' }).click();
  expect((await response).status()).toBe(412);
  expect(await stale.getByLabel('Роль').inputValue()).toBe('Мой черновик');
  await stale.getByText('Актуальная запись', { exact: true }).click();
  await stale.getByText('Новое имя', { exact: true }).waitFor();
  await stale.getByRole('button', { name: 'Отмена', exact: true }).click();
  await second.getByRole('button', { name: 'Выйти без сохранения' }).click();
  await stale.waitFor({ state: 'hidden' });
  await second.locator('.people-portrait img[src$="ganesha-soft.png"]').waitFor();
  await section(second, 'Задачи');
  await second.locator('.tasks-project-link').getByText('Новая площадка').waitFor();
  await second.locator('.tasks-owner-link').getByText('Новое имя').waitFor();
  await second.locator('.tasks-project-link').click();
  await second.locator('.projects-people').getByRole('button', { name: 'Новое имя' }).waitFor();

  await openDirectoryEditor(first, 'Редактировать человека');
  await editPerson.getByRole('button', { name: 'Выбрать аватар' }).click();
  await first.getByRole('dialog', { name: 'Выбрать аватар' }).getByRole('button', { name: 'Инициалы' }).click();
  await editPerson.getByRole('button', { name: 'Сохранить' }).click();
  await editPerson.waitFor({ state: 'hidden' });
  await returnToTab(second);
  await second.locator('.projects-people').getByRole('button', { name: 'Новое имя' }).click();
  await second.locator('.people-name-row .people-avatar').getByText('НИ', { exact: true }).waitFor();
  expect(await second.locator('.people-portrait img').isVisible()).toBe(false);
}, 30_000);

async function removeFromSection(page: Page, action: string) {
  await page.getByRole('button', { name: action, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: new RegExp(action) });
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}

test('task deletion clears linked views and directory deletion preserves the timed task', async () => {
  const { plannerId, project, person } = await seedLinks();
  const fields = { plannerId, projectId: project.id, ownerId: person.id, date: new Date(date), time: new Date('1970-01-01T14:10:00Z') };
  await databaseClient.task.createMany({ data: [
    { ...fields, title: 'Задача для удаления' }, { ...fields, title: 'Оставшаяся задача' },
  ] });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  await page.locator('.tasks-list').getByText('Задача для удаления').click();
  await removeFromSection(page, 'Удалить задачу');
  expect(await page.locator('.tasks-list').getByText('Задача для удаления').count()).toBe(0);
  await section(page, 'Календарь');
  await selectDay(page);
  expect(await page.locator('#preview-agenda [data-task]').count()).toBe(1);
  await section(page, 'Проекты');
  expect(await page.locator('.projects-task-list [data-task]').count()).toBe(1);
  await section(page, 'Люди');
  expect(await page.locator('.people-related-tasks [data-task]').count()).toBe(1);

  await section(page, 'Проекты');
  await removeFromSection(page, 'Удалить проект');
  await section(page, 'Люди');
  await removeFromSection(page, 'Удалить человека');
  await section(page, 'Календарь');
  await selectDay(page);
  await page.locator('#preview-agenda').getByText('Оставшаяся задача').waitFor();
  expect(await page.locator('#preview-agenda time').innerText()).toBe('14:10');
  expect(await page.locator('#preview-agenda time').getAttribute('datetime')).toBe(date + 'T14:10');
  expect(await databaseClient.task.findFirst({ where: { title: 'Оставшаяся задача' } }))
    .toMatchObject({ projectId: null, ownerId: null, version: 3 });
}, 30_000);


test('a live task form refreshes reference options without dropping a deleted choice or the draft', async () => {
  const { project, person } = await seedLinks('Первый проект', 'Первый человек');
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  const task = await openTaskForm(first, 'Черновик со связями');
  const projectSelect = task.getByLabel('Проект', { exact: true });
  const ownerSelect = task.getByLabel('Ответственный', { exact: true });
  await projectSelect.selectOption(project.id);
  await ownerSelect.selectOption(person.id);
  await task.getByLabel('Описание').fill('Мой текст');

  await section(second, 'Проекты');
  const rename = await openDirectoryEditor(second, 'Редактировать проект');
  await rename.getByLabel('Название').fill('Свежее название');
  await rename.getByRole('button', { name: 'Сохранить' }).click();
  await rename.waitFor({ state: 'hidden' });
  await createDirectoryEntry(second, 'project', 'Другой проект');
  await createDirectoryEntry(second, 'person', 'Другой человек');
  await returnToTab(first);

  await projectSelect.locator('option').filter({ hasText: 'Другой проект' }).waitFor({ state: 'attached' });
  expect(await projectSelect.locator('option:checked').textContent()).toBe('Свежее название');
  expect(await ownerSelect.locator('option').filter({ hasText: 'Другой человек' }).count()).toBe(1);
  expect(await ownerSelect.inputValue()).toBe(person.id);

  await section(second, 'Проекты');
  await second.getByRole('button', { name: 'Свежее название', exact: true }).click();
  await removeFromSection(second, 'Удалить проект');
  await returnToTab(first);
  await task.getByText('Выбранный проект недоступен.', { exact: false }).waitFor();
  expect(await projectSelect.inputValue()).toBe(project.id);
  expect(await task.getByLabel('Описание').inputValue()).toBe('Мой текст');
  await task.getByRole('button', { name: 'Создать' }).click();
  expect(await databaseClient.task.count({ where: { title: 'Черновик со связями' } })).toBe(0);
  await projectSelect.selectOption({ label: 'Другой проект' });
  await ownerSelect.selectOption({ label: 'Другой человек' });
  await task.getByRole('button', { name: 'Создать' }).click();
  await task.waitFor({ state: 'hidden' });
  expect(await databaseClient.task.findFirst({ where: { title: 'Черновик со связями' }, include: { project: true, owner: true } }))
    .toMatchObject({ description: 'Мой текст', project: { title: 'Другой проект' }, owner: { name: 'Другой человек' } });
}, 30_000);
