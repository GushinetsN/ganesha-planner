import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { createApp } from '../../backend/src/app';
import { createDatabase } from '../../backend/src/db/client';
import { testDatabase } from '../../backend/tests/database';

const database = testDatabase();
const today = '2026-11-28';
const date = '2026-11-29';
let serverTime = new Date('2026-11-27T18:00:00Z');
const now = () => serverTime;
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
  serverTime = new Date('2026-11-27T18:00:00Z');
  await databaseClient.dailyCard.deleteMany();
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

async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 20; step++) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Keyboard navigation did not reach the expected control');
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

test.each([
  ['hidden', 'visibility: hidden'],
  ['outside the viewport', 'transform: translateX(100vw)'],
])('animation layers wait for the portrait to be painted when initially %s', async (_, style) => {
  const page = await newPage();
  const layerPath = /\/assets\/ganesha-(underpainting|expressions)\./;
  const requests: string[] = [];
  page.on('request', request => {
    if (layerPath.test(request.url())) requests.push(request.url());
  });
  await page.route('**/styles/style.css*', async route => {
    const response = await route.fetch();
    const body = await response.text() + `\n#ganesha img:not([data-revealed]) { ${style}; }`;
    await route.fulfill({ response, body });
  });

  await openPlanner(page);
  const figure = page.locator('#ganesha img');
  await figure.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  expect(requests).toEqual([]);

  await figure.evaluate(image => { image.dataset.revealed = ''; });
  await page.locator('.ganesha-portrait').waitFor();
  const paintedAt = await page.evaluate(() => new Promise<number>(resolve => {
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const { identifier, renderTime, intersectionRect } = entry.toJSON();
        if (identifier === 'ganesha-portrait' && intersectionRect.width > 0 && intersectionRect.height > 0) {
          observer.disconnect();
          resolve(renderTime);
        }
      }
    });
    observer.observe({ type: 'element', buffered: true });
  }));
  expect(paintedAt).toBeGreaterThan(0);
  expect(requests).toHaveLength(2);
  for (const url of requests) {
    const requestStart = await page.evaluate(url =>
      (performance.getEntriesByName(url, 'resource')[0] as PerformanceResourceTiming).requestStart, url);
    expect(requestStart).toBeGreaterThanOrEqual(paintedAt);
  }
}, 30_000);

test('the Ganesha animation still starts without Element Timing', async () => {
  const page = await newPage();
  await page.addInitScript(() => {
    Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', {
      value: PerformanceObserver.supportedEntryTypes.filter(type => type !== 'element'),
    });
  });
  await openPlanner(page);
  await page.locator('.ganesha-portrait').waitFor();
  await page.locator('#ganesha').click();
  await page.locator('.planner[data-view="menu"]').waitFor();
}, 30_000);

test('the current section has one accessible top-level heading', async () => {
  const page = await newPage();
  await openPlanner(page);
  const headings = page.getByRole('heading', { level: 1 });
  const month = (name: string) => page.getByRole('button', { name, exact: true });

  expect(await headings.count()).toBe(1);
  expect(await page.getByRole('heading', { level: 1, name: 'Ноябрь 2026', exact: true }).count()).toBe(1);
  await month('Ноябрь 2026').press('Enter');
  const jump = page.getByRole('dialog', { name: 'Выбрать месяц и год', exact: true });
  const monthField = jump.getByRole('combobox', { name: 'Месяц' });
  expect(await monthField.evaluate(field => field === document.activeElement)).toBe(true);
  await monthField.selectOption({ label: 'Декабрь' });
  await jump.getByRole('button', { name: 'Показать' }).press('Enter');
  expect(await month('Декабрь 2026').evaluate(button => button === document.activeElement)).toBe(true);

  for (const name of ['Задачи', 'Проекты', 'Люди', 'Календарь']) {
    await section(page, name);
    const heading = page.getByRole('heading', {
      level: 1, name: name === 'Календарь' ? 'Декабрь 2026' : name, exact: true,
    });
    expect(await headings.count()).toBe(1);
    expect(await heading.evaluate(element => element === document.activeElement)).toBe(true);
  }
}, 30_000);

test('the Today button loads a different ornament on hover and keyboard focus', async () => {
  const page = await newPage();
  await openPlanner(page);
  const todayButton = page.getByRole('button', { name: 'Сегодня', exact: true });
  const ornament = async () => {
    const image = await todayButton.evaluate(button => getComputedStyle(button, '::after').backgroundImage);
    const url = new URL(image.slice(5, -2));
    expect({ path: url.pathname, status: (await page.request.get(url.href)).status() }).toEqual({
      path: '/assets/control-rosette.svg', status: 200,
    });
    expect(url.hash).toMatch(/^#ornament-[1-5]$/);
    return url.hash;
  };

  await todayButton.hover();
  const hover = await ornament();
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: 'Следующий месяц', exact: true }).press('Tab');
  expect(await todayButton.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await ornament()).not.toBe(hover);
}, 30_000);

test('completion syncs across task views and reveals only fully completed days', async () => {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const project = await databaseClient.project.create({ data: { plannerId, title: 'Отчётный концерт' } });
  const person = await databaseClient.person.create({ data: { plannerId, name: 'Ирина' } });
  const titles = ['Проверить сцену', 'Проверить свет', 'Открыть двери', 'Собрать труппу', 'Дать звонок'];
  await databaseClient.task.createMany({ data: titles.map((title, index) => ({
    plannerId, title, date: new Date(today), projectId: project.id, ownerId: person.id,
    completed: index > 1,
  })) });
  await databaseClient.task.create({ data: { plannerId, title: 'Вернуть ключ', date: new Date(date), completed: true } });
  const page = await newPage();
  await openPlanner(page);
  const day = page.locator(`[data-calendar-day="${today}"]`);
  const otherDay = page.locator(`[data-calendar-day="${date}"]`);
  const progress = page.locator('#preview-progress');
  const agenda = page.locator('#preview-agenda');
  const check = (scope: Locator, title: string) => scope.getByRole('checkbox', { name: 'Выполнено — ' + title, exact: true });
  await day.locator('.calendar-day').hover({ position: { x: 8, y: 6 } });
  const hovered = await day.screenshot();
  await progress.hover();
  expect(await progress.textContent()).toBe('Выполнено 3 из 5');
  expect(await day.evaluate(el => el.classList.contains('day-complete'))).toBe(false);
  await check(agenda, titles[0]).click();
  await page.getByText('Выполнено 4 из 5', { exact: true }).waitFor();
  expect(await page.locator('#task-card').isVisible()).toBe(false);
  await agenda.getByRole('button', { name: new RegExp(titles[1]) }).click();
  const card = page.getByRole('dialog', { name: titles[1], exact: true });
  await check(card, titles[1]).click();
  await day.locator('.calendar-day[aria-description="Все задачи выполнены"]').waitFor();
  await card.getByRole('button', { name: 'Закрыть карточку' }).click();
  await progress.hover();
  expect(await progress.textContent()).toBe('Выполнено 5 из 5');
  expect((await day.screenshot()).equals(hovered)).toBe(true);
  expect(await otherDay.evaluate(el => el.classList.contains('day-complete'))).toBe(true);
  await page.reload();
  await page.getByText('Выполнено 5 из 5', { exact: true }).waitFor();
  await otherDay.locator('.calendar-number').click();
  await page.getByText('Выполнено 1 из 1', { exact: true }).waitFor();
  const emptyDay = page.locator('[data-calendar-day="2026-11-30"]');
  await emptyDay.locator('.calendar-day').click();
  await page.getByText('Выполнено 0 из 0', { exact: true }).waitFor();
  expect(await emptyDay.evaluate(el => el.classList.contains('day-complete'))).toBe(false);
  for (const [name, list] of [['projects', '.projects-task-list'], ['people', '.people-related-tasks'], ['tasks', '.tasks-list']]) {
    await page.goto(new URL('?section=' + name, server.url).href);
    if (name === 'projects') await page.getByRole('button', { name: project.title, exact: true }).click();
    if (name === 'people') await page.locator('.people-list [data-record-id="' + person.id + '"]').click();
    expect(await check(page.locator(list), titles[0]).isChecked()).toBe(true);
  }
  await page.locator('.tasks-list').getByRole('button', { name: new RegExp(titles[0]) }).click();
  await check(page.locator('#tasks-details'), titles[0]).click();
  await page.locator('.tasks-list .task-check[aria-checked="false"]').waitFor();
  await page.goto(server.url.href);
  await page.getByText('Выполнено 4 из 5', { exact: true }).waitFor();
  expect(await day.evaluate(el => el.classList.contains('day-complete'))).toBe(false);
}, 45_000);

test('a calendar task card fits horizontally with its action tooltips', async () => {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const title = 'Задача из календаря';
  await databaseClient.task.create({ data: { plannerId, title, date: new Date(date) } });

  const page = await newPage();
  await page.setViewportSize({ width: 1024, height: 768 });
  await openPlanner(page);
  await page.locator('.calendar-entry').getByText(title, { exact: true }).click();
  const card = page.getByRole('dialog', { name: title, exact: true });

  const horizontalOverflow = () => card.evaluate(dialog => dialog.scrollWidth - dialog.clientWidth);
  expect(await horizontalOverflow()).toBe(0);
  await card.getByRole('button', { name: 'Редактировать задачу' }).hover();
  expect(await horizontalOverflow()).toBe(0);
}, 30_000);

test('a narrow task editor gives date and time their own rows', async () => {
  for (const width of [710, 860]) {
    const page = await newPage();
    await page.setViewportSize({ width, height: 850 });
    await openPlanner(page);
    const form = await openTaskForm(page, 'Задача в узкой форме');
    const formBox = (await form.boundingBox())!;
    const dateBox = (await form.getByLabel('Дата', { exact: true }).boundingBox())!;
    const timeBox = (await form.getByLabel('Время').boundingBox())!;

    expect(dateBox.width).toBeCloseTo(formBox.width, 0);
    expect(timeBox.width).toBeCloseTo(formBox.width, 0);
    expect(timeBox.y).toBeGreaterThanOrEqual(dateBox.y + dateBox.height);
  }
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

async function createRemoteCalendarTask(page: Page, title: string, date: string) {
  const response = await page.request.post(new URL('/api/tasks', server.url).href, {
    data: { requestId: crypto.randomUUID(), title, date },
  });
  expect(response.status()).toBe(201);
  return await response.json() as { id: string; version: number };
}

function isVisibleInScrollport(locator: Locator, scrollport: string) {
  return locator.evaluate((element, selector) => {
    const container = element.closest<HTMLElement>(selector)!;
    const bounds = container.getBoundingClientRect();
    const top = bounds.top + container.clientTop;
    const left = bounds.left + container.clientLeft;
    const item = element.getBoundingClientRect();
    return item.top >= Math.max(0, top) - 1 && item.left >= Math.max(0, left) - 1 &&
      item.bottom <= Math.min(innerHeight, top + container.clientHeight) + 1 &&
      item.right <= Math.min(innerWidth, left + container.clientWidth) + 1;
  }, scrollport);
}

test('keeps the rescheduled agenda button visible on refresh and after Escape', async () => {
  const other = await newPage();
  const page = await newPage(true);
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const fields = { plannerId, date: new Date(date) };
  const title = 'Заказать бумагу';
  const task = await databaseClient.task.create({ data: {
    ...fields, title, time: new Date('1970-01-01T07:00:00Z'),
  } });
  await databaseClient.task.createMany({ data: Array.from({ length: 12 }, (_, index) => ({
    ...fields, title: `Поручение ${index + 1}`, time: new Date(Date.UTC(1970, 0, 1, index + 8)),
  })) });
  const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
  async function changeTime(time: string, version: number) {
    const changed = await other.request.patch(taskUrl, {
      headers: { 'If-Match': `"${version}"` }, data: { time },
    });
    expect(changed.status()).toBe(200);
    return (await changed.json()).version as number;
  }

  await openPlanner(page);
  await selectDay(page);
  const preview = page.locator('#calendar-preview');
  const trigger = preview.getByRole('button', { name: new RegExp(title) });
  const scrollTop = () => preview.evaluate(element => element.scrollTop);
  await page.getByRole('button', { name: 'Выбрать правую карту' }).press('Tab');
  await tabTo(page, trigger);
  await trigger.and(page.locator(':focus')).waitFor();
  expect(await isVisibleInScrollport(trigger, '#calendar-preview')).toBe(true);
  const before = await scrollTop();

  await createRemoteCalendarTask(other, 'Смета на сегодня', today);
  await returnToTab(page);
  await page.locator('.calendar-entry').getByText('Смета на сегодня', { exact: true }).waitFor();
  expect(await scrollTop()).toBe(before);

  const laterVersion = await changeTime('23:00', task.version);
  await returnToTab(page);
  await trigger.getByText('23:00', { exact: true }).waitFor();
  expect(await trigger.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(trigger, '#calendar-preview')).toBe(true);
  const bottom = await scrollTop();
  expect(bottom).toBeGreaterThan(before);

  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: title, exact: true });
  await card.waitFor();
  await changeTime('07:00', laterVersion);
  await returnToTab(page);
  await card.getByText(/07:00/).waitFor();
  expect(await scrollTop()).toBe(bottom);
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
  expect(await isVisibleInScrollport(trigger, '#calendar-preview')).toBe(true);
}, 30_000);

test('saving an agenda task edit returns keyboard focus to the visible updated task', async () => {
  const title = 'Сверить описание';
  const task = await seedTask(title);
  await databaseClient.task.create({
    data: { plannerId: task.plannerId, title, date: task.date, time: new Date('1970-01-01T08:00:00Z') },
  });
  const page = await newPage();
  await openPlanner(page);
  await selectDay(page);
  const trigger = page.locator(`#preview-agenda [data-task="${task.id}"]`);
  await page.getByRole('button', { name: 'Выбрать правую карту' }).press('Tab');
  await tabTo(page, trigger);
  expect(await trigger.evaluate(button => button === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: title, exact: true });
  await card.getByRole('button', { name: 'Редактировать задачу' }).press('Enter');
  const edit = page.getByRole('dialog', { name: 'Редактировать задачу' });
  const description = 'Описание после сверки';
  await edit.getByLabel('Описание').fill(description);
  await edit.getByRole('button', { name: 'Сохранить' }).press('Enter');
  await edit.waitFor({ state: 'hidden' });

  expect(await trigger.evaluate(button => button === document.activeElement)).toBe(true);
  expect(await trigger.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(trigger, '#calendar-preview')).toBe(true);
  await page.keyboard.press('Enter');
  await card.getByText(description, { exact: true }).waitFor();
}, 30_000);

test('discarding a conflicting agenda edit returns to the day after the task moved', async () => {
  const title = 'Встреча с автором';
  const task = await seedTask(title);
  const page = await newPage();
  await openPlanner(page);
  await selectDay(page);
  await page.locator(`#preview-agenda [data-task="${task.id}"]`).press('Enter');
  const card = page.getByRole('dialog', { name: title, exact: true });
  await card.getByRole('button', { name: 'Редактировать задачу' }).press('Enter');
  const edit = page.getByRole('dialog', { name: 'Редактировать задачу' });
  await edit.getByLabel('Описание').fill('Черновик повестки');
  const remote = await page.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
    headers: { 'If-Match': `"${task.version}"` }, data: { date: today },
  });
  expect(remote.status()).toBe(200);
  await edit.getByRole('button', { name: 'Сохранить' }).press('Enter');
  await edit.getByText('Актуальная запись', { exact: true }).and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  const discard = page.getByRole('dialog', { name: 'Несохранённые изменения' });
  await discard.getByRole('button', { name: 'Продолжить редактирование' }).press('Enter');
  await edit.getByLabel('Название').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await discard.getByRole('button', { name: 'Выйти без сохранения' }).press('Enter');
  const day = page.locator(`.calendar-day[data-day="${date}"]`);
  await edit.waitFor({ state: 'hidden' });
  await day.and(page.locator(':focus')).waitFor();
  expect(await page.locator('#preview-agenda [data-task]').count()).toBe(0);
}, 30_000);

test('removing a task from its agenda card returns keyboard focus to the day', async () => {
  const title = 'Записать встречу';
  const task = await seedTask(title);
  const page = await newPage();
  await openPlanner(page);
  await selectDay(page);
  await page.locator(`#preview-agenda [data-task="${task.id}"]`).press('Enter');
  const card = page.getByRole('dialog', { name: title, exact: true });
  await card.getByRole('button', { name: 'Удалить задачу' }).press('Enter');
  const removal = page.getByRole('dialog', { name: `Удалить задачу «${title}»?` });
  await removal.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
  await removal.waitFor({ state: 'hidden' });
  const day = page.locator(`.calendar-day[data-day="${date}"]`);
  expect(await day.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await page.locator('#preview-agenda [data-task]').count()).toBe(0);
}, 30_000);

test.each(['Отмена', 'Escape', 'Закрыть форму'])('returns focus from agenda removal with %s', async exit => {
  const task = await seedTask('Сверить повестку');
  const page = await newPage();
  await openPlanner(page);
  await selectDay(page);
  const trigger = page.locator(`#preview-agenda [data-task="${task.id}"]`);
  await trigger.press('Enter');
  await page.getByRole('button', { name: 'Удалить задачу' }).press('Enter');
  const removal = page.getByRole('dialog', { name: /Удалить задачу/ });
  const url = new URL('/api/tasks/' + task.id, server.url).href;
  const headers = { 'If-Match': `"${task.version}"` };
  const title = 'Уточнить повестку';
  const deleted = exit === 'Закрыть форму';
  const change = deleted ? await page.request.delete(url, { headers })
    : await page.request.patch(url, { headers, data: { title } });
  expect(change.status()).toBe(deleted ? 204 : 200);
  await returnToTab(page);
  if (deleted) await trigger.waitFor({ state: 'detached' });
  else await trigger.getByText(title, { exact: true }).waitFor({ state: 'attached' });

  if (exit === 'Escape') {
    const [conflict] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'DELETE'),
      removal.getByRole('button', { name: 'Удалить', exact: true }).press('Enter'),
    ]);
    expect(conflict.status()).toBe(412);
    await removal.getByRole('button', { name: 'Удалить актуальную версию' }).waitFor();
    await page.keyboard.press('Escape');
  } else await removal.getByRole('button', { name: exit, exact: true }).press('Enter');
  await removal.waitFor({ state: 'hidden' });
  if (deleted) {
    expect(await page.locator(`.calendar-day[data-day="${date}"]`).evaluate(day => day.matches(':focus-visible'))).toBe(true);
  } else {
    expect(await trigger.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(trigger, '#calendar-preview')).toBe(true);
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: title, exact: true }).waitFor();
  }
}, 30_000);

test('an agenda task stays focused when stale versions prevent opening removal', async () => {
  const { plannerId, project } = await seedLinks();
  const task = await databaseClient.task.create({
    data: { plannerId, projectId: project.id, title: 'Разобрать записи', date: new Date(date) },
  });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  await page.route('**/api/planner', route => route.abort());
  await removeFromSection(page, 'Удалить проект');
  await section(page, 'Календарь');
  await selectDay(page);
  const trigger = page.locator(`#preview-agenda [data-task="${task.id}"]`);
  await trigger.press('Enter');
  const card = page.getByRole('dialog', { name: task.title, exact: true });
  await card.getByRole('button', { name: 'Удалить задачу' }).press('Enter');
  await page.getByText('Обновляем список задач. После загрузки повторите действие.').waitFor();
  expect(await page.getByRole('dialog').count()).toBe(0);
  expect(await trigger.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await page.keyboard.press('Enter');
  await card.waitFor();
}, 30_000);

for (const surface of ['grid', 'agenda']) {
  test(`keeps calendar ${surface} task focus during refresh and returns to its trigger`, async () => {
    const other = await newPage();
    const page = await newPage();
    const taskTitle = 'Встреча с редактором';
    const task = await createRemoteCalendarTask(other, taskTitle, date);
    await openPlanner(page);
    await selectDay(page);
    const day = page.locator(`.calendar-day[data-day="${date}"]`);
    const area = page.locator(surface === 'grid' ? '.calendar-grid' : '#preview-agenda');
    const trigger = area.getByRole('button', { name: new RegExp('^' + taskTitle) });
    if (surface === 'grid') await page.keyboard.press('Tab');
    else {
      await page.getByRole('button', { name: 'Выбрать правую карту' }).press('Tab');
      await tabTo(page, trigger);
    }
    expect(await trigger.evaluate(button => button === document.activeElement)).toBe(true);

    const remote = await createRemoteCalendarTask(other, 'Черновик отчёта', today);
    await returnToTab(page);
    await page.locator('.calendar-entry').getByText('Черновик отчёта', { exact: true }).waitFor();
    expect(await trigger.evaluate(button => button === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    const card = page.getByRole('dialog', { name: taskTitle, exact: true });
    await card.waitFor();

    const changed = await other.request.patch(new URL('/api/tasks/' + remote.id, server.url).href, {
      headers: { 'If-Match': `"${remote.version}"` }, data: { title: 'Отчёт готов' },
    });
    expect(changed.status()).toBe(200);
    await returnToTab(page);
    await page.locator('.calendar-entry').getByText('Отчёт готов', { exact: true }).waitFor();
    const close = card.getByRole('button', { name: 'Закрыть карточку' });
    expect(await close.evaluate(button => button === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    await trigger.and(page.locator(':focus')).waitFor();

    if (surface === 'grid') {
      await page.keyboard.press('Enter');
      await card.waitFor();
    }
    const deleted = await other.request.delete(new URL('/api/tasks/' + task.id, server.url).href, {
      headers: { 'If-Match': `"${task.version}"` },
    });
    expect(deleted.status()).toBe(204);
    await returnToTab(page);
    await card.waitFor({ state: 'hidden' });
    await trigger.waitFor({ state: 'detached' });
    await day.and(page.locator(':focus')).waitFor();
  }, 30_000);
}

for (const pinned of [true, false]) {
  test(`keeps the moved grid task in the Tab order with a ${pinned ? 'pinned' : 'current'} day`, async () => {
    const other = await newPage();
    const page = await newPage();
    const initialDate = pinned ? '2026-11-20' : today;
    const title = 'Проверить тираж';
    const task = await createRemoteCalendarTask(other, title, initialDate);
    const day = (key: string) => page.locator(`.calendar-day[data-day="${key}"]`);
    const trigger = (key: string) => page.locator(`.calendar-entry[data-task-day="${key}"]`)
      .getByText(title, { exact: true });
    const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
    async function moveTask(date: string, version: number) {
      const changed = await other.request.patch(taskUrl, {
        headers: { 'If-Match': `"${version}"` }, data: { date },
      });
      expect(changed.status()).toBe(200);
      await returnToTab(page);
      return (await changed.json()).version as number;
    }
    async function checkTabOrder(key: string) {
      expect(await trigger(key).evaluate(button => button === document.activeElement)).toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(await day(key).evaluate(button => button === document.activeElement)).toBe(true);
      await page.keyboard.press('Tab');
      expect(await trigger(key).evaluate(button => button === document.activeElement)).toBe(true);
    }

    await openPlanner(page);
    if (pinned) await day(initialDate).press('Enter');
    else await page.getByRole('button', { name: 'Сегодня', exact: true }).press('Tab');
    await page.keyboard.press('Tab');
    await trigger(initialDate).and(page.locator(':focus')).waitFor();

    const moved = '2026-11-24';
    const movedVersion = await moveTask(moved, task.version);
    await trigger(moved).waitFor();
    await checkTabOrder(moved);
    await page.keyboard.press('Enter');
    const card = page.getByRole('dialog', { name: title, exact: true });
    await card.waitFor();

    const movedAgain = '2026-11-25';
    await moveTask(movedAgain, movedVersion);
    await card.getByText(/25 ноября/).waitFor();
    await page.keyboard.press('Escape');
    await trigger(movedAgain).and(page.locator(':focus')).waitFor();
    await checkTabOrder(movedAgain);
    expect(await day(initialDate).getAttribute('aria-pressed')).toBe(String(pinned));

    await createRemoteCalendarTask(other, 'Согласовать обложку', movedAgain);
    await returnToTab(page);
    const group = page.getByRole('button', { name: /^2 задачи ·/ });
    await group.waitFor();
    expect(await day(movedAgain).evaluate(button => button === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab');
    expect(await group.evaluate(button => button === document.activeElement)).toBe(true);
  }, 30_000);
}

test('keeps calendar group and day focus during refresh without moving focus from the month dialog', async () => {
  const other = await newPage();
  const page = await newPage();
  await createRemoteCalendarTask(other, 'Встреча с редактором', date);
  await createRemoteCalendarTask(other, 'Сборка выпуска', date);
  await openPlanner(page);
  await selectDay(page);
  const day = page.locator(`.calendar-day[data-day="${date}"]`);
  const group = page.getByRole('button', { name: /^2 задачи ·/ });
  await page.keyboard.press('Tab');
  expect(await group.evaluate(button => button === document.activeElement)).toBe(true);

  await createRemoteCalendarTask(other, 'Проверка анонса', date);
  await returnToTab(page);
  const updatedGroup = page.getByRole('button', { name: /^3 задачи ·/ });
  await updatedGroup.waitFor();
  expect(await updatedGroup.evaluate(button => button === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  expect(await day.evaluate(button => button === document.activeElement)).toBe(true);

  await createRemoteCalendarTask(other, 'Отчёт за субботу', today);
  await returnToTab(page);
  await page.locator('.calendar-entry').getByText('Отчёт за субботу', { exact: true }).waitFor();
  expect(await day.evaluate(button => button === document.activeElement)).toBe(true);

  await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
  const month = page.getByRole('combobox', { name: 'Месяц', exact: true });
  expect(await month.evaluate(select => select === document.activeElement)).toBe(true);
  await createRemoteCalendarTask(other, 'Сверка сметы', today);
  await returnToTab(page);
  await page.locator('.calendar-entry').getByText('2 задачи', { exact: true }).waitFor();
  expect(await month.evaluate(select => select === document.activeElement)).toBe(true);
}, 30_000);

test('restoring calendar day focus leaves the unpinned month following today', async () => {
  const page = await newPage();
  serverTime = new Date('2026-10-30T12:00:00Z');
  await openPlanner(page);
  const todayButton = page.getByRole('button', { name: 'Сегодня', exact: true });
  const firstDay = page.locator('.calendar-day[data-day="2026-10-30"]');
  await todayButton.press('Tab');
  await firstDay.and(page.locator(':focus')).waitFor();

  serverTime = new Date('2026-10-31T12:00:00Z');
  await returnToTab(page);
  await page.locator('.calendar-day[data-day="2026-10-31"][aria-current="date"]').waitFor();
  expect(await firstDay.evaluate(button => button === document.activeElement)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await todayButton.and(page.locator(':focus')).waitFor();

  serverTime = new Date('2026-11-01T12:00:00Z');
  await returnToTab(page);
  await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).waitFor();
  const currentDay = page.locator('.calendar-day[data-day="2026-11-01"][aria-current="date"]');
  expect(await currentDay.getAttribute('tabindex')).toBe('0');
  expect(await todayButton.evaluate(button => button === document.activeElement)).toBe(true);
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
    plannerId: planner.id, title: 'Проверка фильтра',
  } });
  const owner = await databaseClient.person.create({ data: {
    plannerId: planner.id, name: 'Мария',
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
  const draftTitle = draft.getByLabel('Название');
  await draftTitle.fill('Незаконченный текст');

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
  expect(await draftTitle.inputValue()).toBe('Незаконченный текст');
  expect(await draftTitle.evaluate(field => field === document.activeElement)).toBe(true);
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

for (const removing of [false, true]) {
  for (const deleted of [false, true]) {
    const action = removing ? 'removal' : 'edit';
    test(`a task ${action} conflict follows a snapshot with ${deleted ? 'a deletion' : 'a newer version'}`, async () => {
      const task = await seedTask('Задача до конфликта');
      const page = await newPage();
      await openPlanner(page);
      await section(page, 'Задачи');
      if (removing) await page.getByRole('button', { name: 'Удалить задачу', exact: true }).click();
      const dialog = removing ? page.getByRole('dialog', { name: /Удалить задачу/ }) : await editTask(page);
      const description = dialog.getByLabel('Описание');
      const accept = dialog.getByRole('button', { name: 'Использовать актуальную версию' });
      const save = dialog.getByRole('button', { name: 'Сохранить', exact: true });
      const remove = dialog.getByRole('button', { name: 'Удалить актуальную версию' });
      if (!removing) await description.fill('Мой черновик');

      const url = new URL('/api/tasks/' + task.id, server.url);
      async function updateTitle(version: number, title: string) {
        const response = await page.request.patch(url.href, {
          headers: { 'If-Match': '"' + version + '"' }, data: { title },
        });
        expect(response.status()).toBe(200);
      }
      await updateTitle(1, 'Версия из ответа о конфликте');
      const method = removing ? 'DELETE' : 'PATCH';
      const [conflict] = await Promise.all([
        page.waitForResponse(response => response.request().method() === method),
        removing ? dialog.getByRole('button', { name: 'Удалить', exact: true }).click() : save.click(),
      ]);
      expect(conflict.status()).toBe(412);
      await dialog.getByText('Актуальная запись', { exact: true }).click();
      const values = dialog.locator('.entry-current');
      await values.getByText('Версия из ответа о конфликте', { exact: true }).waitFor();

      const updatedTitle = 'Версия из нового снимка';
      if (deleted) {
        expect((await page.request.delete(url.href, { headers: { 'If-Match': '"2"' } })).status()).toBe(204);
      } else {
        await updateTitle(2, updatedTitle);
      }
      const snapshot = page.waitForResponse('**/api/planner');
      await returnToTab(page);
      expect((await snapshot).status()).toBe(200);

      const list = page.locator('.tasks-list');
      if (deleted) {
        await list.locator('[data-task-id]').waitFor({ state: 'detached' });
        expect(await dialog.getByRole('alert').textContent()).toBe('Запись удалена или недоступна.');
        expect(await values.isVisible()).toBe(false);
        expect(await (removing ? remove : save).isDisabled()).toBe(true);
        if (!removing) {
          expect(await description.inputValue()).toBe('Мой черновик');
          expect(await accept.isVisible()).toBe(false);
        }
        return;
      }

      await list.getByText(updatedTitle, { exact: true }).waitFor({ state: 'attached' });
      const shown = await values.locator('dd').allTextContents();
      expect(shown).toContain(updatedTitle);
      expect(shown).not.toContain('Версия из ответа о конфликте');
      expect((await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } })).version).toBe(3);
      if (!removing) {
        await accept.click();
        expect(await dialog.getByLabel('Название').inputValue()).toBe(updatedTitle);
        expect(await description.inputValue()).toBe('Мой черновик');
      }
      const [written] = await Promise.all([
        page.waitForResponse(response => response.request().method() === method),
        (removing ? remove : save).click(),
      ]);
      expect(written.request().headers()['if-match']).toBe('"3"');
      expect(written.status()).toBe(removing ? 204 : 200);
      await dialog.waitFor({ state: 'hidden' });
      const saved = await databaseClient.task.findUnique({ where: { id: task.id } });
      if (removing) expect(saved).toBeNull();
      else expect(saved).toMatchObject({ title: updatedTitle, description: 'Мой черновик', version: 4 });
    }, 30_000);
  }
}

for (const last of [false, true]) {
  test(`canceling removal of a remotely deleted task returns focus to the ${last ? 'empty list' : 'neighbor'}`, async () => {
    const records = await seedPrimaryList('tasks', last ? ['Бета'] : ['Альфа', 'Бета', 'Гамма']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, 'Задачи');
    const list = page.getByRole('region', { name: 'Список задач' });
    await list.getByRole('button', { name: 'Бета' }).press('Enter');
    await page.getByRole('button', { name: 'Удалить задачу', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Удалить задачу «Бета»?' });
    await dialog.waitFor();
    const removed = records.find(record => record.name === 'Бета')!;
    const url = new URL('/api/tasks/' + removed.id, server.url).href;
    expect((await page.request.delete(url, { headers: { 'If-Match': '"1"' } })).status()).toBe(204);
    if (last) {
      const rejected = page.waitForResponse(url);
      await dialog.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
      expect((await rejected).status()).toBe(412);
      await dialog.getByRole('alert').waitFor();
      await page.keyboard.press('Escape');
    } else {
      await returnToTab(page);
      await page.locator(`.tasks-list [data-task-id="${removed.id}"]`).waitFor({ state: 'detached' });
      await dialog.getByRole('button', { name: 'Отмена' }).press('Enter');
    }
    await dialog.waitFor({ state: 'hidden' });
    const target = last ? list : list.getByRole('button', { name: 'Гамма', pressed: true });
    expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.getByRole('dialog', { name: /Удалить задачу/ }).count()).toBe(0);
  }, 30_000);
}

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

for (const last of [false, true]) {
  test(`keyboard task removal returns focus to the ${last ? 'empty list' : 'selected row'}`, async () => {
    await seedPrimaryList('tasks', last ? ['Бета'] : ['Альфа', 'Бета', 'Гамма']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, 'Задачи');
    const list = page.getByRole('region', { name: 'Список задач' });
    const remove = page.getByRole('button', { name: 'Удалить задачу', exact: true });
    await list.focus();
    await tabTo(page, list.getByRole('button', { name: 'Бета' }));
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Бета' }).waitFor();
    await tabTo(page, remove);
    expect(await remove.evaluate(button => button.matches(':focus-visible'))).toBe(true);

    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Удалить задачу «Бета»?' });
    await dialog.waitFor();
    await page.keyboard.press('Enter'); // Отмена
    await dialog.waitFor({ state: 'hidden' });
    expect(await remove.evaluate(button => button.matches(':focus-visible'))).toBe(true);

    await page.keyboard.press('Enter');
    await dialog.waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter'); // Удалить
    await dialog.waitFor({ state: 'hidden' });
    expect(await list.getByRole('button', { name: 'Бета' }).count()).toBe(0);
    const target = last ? list : list.getByRole('button', { name: 'Гамма' });
    if (!last) expect(await target.getAttribute('aria-pressed')).toBe('true');
    expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(target, '.tasks-scroll')).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.getByRole('dialog', { name: /Удалить задачу/ }).count()).toBe(0);
    expect(await databaseClient.task.count()).toBe(last ? 0 : 2);
  }, 30_000);
}

test('task removal keeps a neighboring filtered row visible and handles its disappearance', async () => {
  const titles = Array.from({ length: 30 }, (_, index) => 'Дело ' + String(index + 1).padStart(2, '0'));
  const records = await seedPrimaryList('tasks', ['Архив', ...titles]);
  const page = await newPage();
  await page.setViewportSize({ width: 1024, height: 720 });
  await openPlanner(page);
  await section(page, 'Задачи');
  await page.getByRole('searchbox').fill('Дело');
  const list = page.getByRole('region', { name: 'Список задач' });
  const row = (name: string) => list.getByRole('button', { name, exact: true });
  const remove = page.getByRole('button', { name: 'Удалить задачу', exact: true });
  const dialog = page.getByRole('dialog', { name: /Удалить задачу/ });
  const confirm = dialog.getByRole('button', { name: 'Удалить', exact: true });
  await row('Дело 30').press('Enter');
  await remove.press('Enter');
  await confirm.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  expect(await row('Дело 29').getAttribute('aria-pressed')).toBe('true');
  expect(await row('Дело 29').evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(row('Дело 29'), '.tasks-scroll')).toBe(true);

  await remove.press('Enter');
  const neighbor = records.find(record => record.name === 'Дело 28')!;
  expect((await page.request.delete(new URL('/api/tasks/' + neighbor.id, server.url).href, {
    headers: { 'If-Match': '"1"' },
  })).status()).toBe(204);
  await returnToTab(page);
  await page.locator(`.tasks-list [data-task-id="${neighbor.id}"]`).waitFor({ state: 'detached' });
  const cancel = dialog.getByRole('button', { name: 'Отмена' });
  expect(await cancel.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await confirm.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  const selected = list.getByRole('button', { pressed: true });
  expect(await selected.innerText()).toBe('Дело 27');
  expect(await selected.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(selected, '.tasks-scroll')).toBe(true);
  expect(await list.getByRole('button').count()).toBe(27);
}, 30_000);

for (const change of ['removed', 'renamed', 'inserted'] as const) {
  test(`task removal follows the updated visible order after a neighbor is ${change}`, async () => {
    const records = await seedPrimaryList('tasks', ['Альфа', 'Бета', 'Гамма', 'Дельта', 'Эпсилон']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, 'Задачи');
    const list = page.getByRole('region', { name: 'Список задач' });
    await list.getByRole('button', { name: 'Гамма' }).press('Enter');
    await page.getByRole('button', { name: 'Удалить задачу', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Удалить задачу «Гамма»?' });
    await dialog.waitFor();

    const original = records.find(record => record.name === 'Дельта')!;
    const url = new URL('/api/tasks/' + original.id, server.url).href;
    const headers = { 'If-Match': '"1"' };
    if (change === 'removed') {
      expect((await page.request.delete(url, { headers })).status()).toBe(204);
    } else if (change === 'renamed') {
      expect((await page.request.patch(url, { headers, data: { title: 'Январь' } })).status()).toBe(200);
    } else {
      await seedPrimaryList('tasks', ['Гамма 2']);
    }
    await returnToTab(page);
    const rows = page.locator('.tasks-list');
    if (change === 'inserted') await rows.getByText('Гамма 2', { exact: true }).waitFor({ state: 'attached' });
    else await rows.getByText('Дельта', { exact: true }).waitFor({ state: 'detached' });
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    const selected = list.getByRole('button', { pressed: true });
    expect(await selected.innerText()).toBe(change === 'inserted' ? 'Гамма 2' : 'Эпсилон');
    expect(await selected.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  }, 30_000);
}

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
        expect(await page.locator('#planner-status').textContent()).toBe('Сохранённая запись уже удалена.');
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
    plannerId, title: projectTitle,
  } });
  const person = await databaseClient.person.create({ data: {
    plannerId, name: personName,
  } });
  return { plannerId, project, person };
}

const focusTag = 'полка "А"';
for (const action of ['person', 'project', 'tag']) {
  test(`keeps task card ${action} focus during refresh and activates the current action with Enter`, async () => {
    const other = await newPage();
    const page = await newPage();
    const { plannerId, project, person } = await seedLinks();
    const task = await databaseClient.task.create({ data: {
      plannerId, title: 'Проверить библиотеку', date: new Date(date),
      projectId: project.id, ownerId: person.id, tags: [focusTag, 'архив', focusTag],
    } });
    await openPlanner(page);
    await page.locator('.calendar-entry').press('Enter');
    const card = page.getByRole('dialog', { name: task.title, exact: true });
    const tagName = 'Отобрать по метке ' + focusTag;
    const initialName = action === 'person' ? person.name : action === 'project' ? project.title : tagName;
    const target = card.getByRole('button', { name: initialName, exact: true }).last();
    const tabs = action === 'person' ? 2 : action === 'project' ? 4 : 7;
    for (let step = 0; step < tabs; step++) await page.keyboard.press('Tab');
    expect(await target.evaluate(button => button === document.activeElement)).toBe(true);

    await createRemoteCalendarTask(other, 'Отчёт за субботу', today);
    await returnToTab(page);
    await page.locator('.calendar-entry').getByText('Отчёт за субботу', { exact: true }).waitFor();
    expect(await target.evaluate(button => button === document.activeElement)).toBe(true);

    const updatedName = action === 'person' ? 'Тамара Сергеевна' : action === 'project' ? 'Библиотека' : tagName;
    const endpoint = action === 'person' ? 'people/' + person.id
      : action === 'project' ? 'projects/' + project.id : 'tasks/' + task.id;
    const data = action === 'person' ? { name: updatedName }
      : action === 'project' ? { title: updatedName }
        : { tags: ['архив', focusTag, focusTag], description: 'Порядок меток обновился' };
    const changed = await other.request.patch(new URL('/api/' + endpoint, server.url).href, {
      headers: { 'If-Match': '"1"' }, data,
    });
    expect(changed.status()).toBe(200);
    await returnToTab(page);
    if (action === 'tag') await card.getByText('Порядок меток обновился', { exact: true }).waitFor();
    const updated = card.getByRole('button', { name: updatedName, exact: true }).last();
    await updated.waitFor();
    expect(await updated.evaluate(button => button === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await card.waitFor({ state: 'hidden' });
    if (action === 'tag') await page.getByRole('button', { name: 'Снять отбор по метке ' + focusTag, exact: true }).waitFor();
    else await page.getByRole('heading', { name: updatedName, exact: true }).waitFor();
  }, 30_000);
}

test('moves focus to close when the focused task card action disappears during refresh', async () => {
  const other = await newPage();
  const page = await newPage();
  const { plannerId, person } = await seedLinks();
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Проверить библиотеку', date: new Date(date), ownerId: person.id,
  } });
  await openPlanner(page);
  const trigger = page.locator('.calendar-entry');
  await trigger.press('Enter');
  const card = page.getByRole('dialog', { name: task.title, exact: true });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await card.getByRole('button', { name: person.name }).evaluate(button => button === document.activeElement)).toBe(true);

  const deleted = await other.request.delete(new URL('/api/people/' + person.id, server.url).href, {
    headers: { 'If-Match': `"${person.version}"` },
  });
  expect(deleted.status()).toBe(204);
  await returnToTab(page);
  await card.getByText('Не назначен', { exact: true }).waitFor();
  const close = card.getByRole('button', { name: 'Закрыть карточку' });
  expect(await close.evaluate(button => button === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  await trigger.and(page.locator(':focus')).waitFor();
}, 30_000);

test('keeps the focused tag visible when new text grows the open task card', async () => {
  const other = await newPage();
  const page = await newPage(true);
  const viewport = { width: 320, height: 510 };
  await page.setViewportSize(viewport);
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Проверить библиотеку', date: new Date(date), tags: ['зал'],
  } });
  await openPlanner(page);
  await page.locator('.calendar-entry').press('Enter');
  const card = page.getByRole('dialog', { name: task.title, exact: true });
  const tag = card.getByRole('button', { name: 'Отобрать по метке зал', exact: true });
  for (let step = 0; step < 3; step++) await page.keyboard.press('Tab');
  expect(await tag.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(tag, '#task-card')).toBe(true);

  const description = 'Проверить книги в дальнем зале. '.repeat(36).trim();
  const changed = await other.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
    headers: { 'If-Match': `"${task.version}"` }, data: { description },
  });
  expect(changed.status()).toBe(200);
  await returnToTab(page);
  await card.getByText(description, { exact: true }).waitFor();
  await card.evaluate(async element => {
    await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
  });
  expect(await tag.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  const bounds = (await card.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  expect(await isVisibleInScrollport(tag, '#task-card')).toBe(true);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Снять отбор по метке зал', exact: true }).waitFor();
}, 30_000);

for (const { name, list, linkField } of [
  { name: 'Проекты', list: '.projects-task-list', linkField: 'projectId' },
  { name: 'Люди', list: '.people-related-tasks', linkField: 'ownerId' },
]) {
  test(`returns to the visible rescheduled task after Escape in ${name}`, async () => {
    const other = await newPage();
    const page = await newPage();
    const { plannerId, project, person } = await seedLinks();
    const fields = { plannerId, projectId: project.id, ownerId: person.id, date: new Date(date) };
    const title = 'Заказать бумагу';
    const task = await databaseClient.task.create({ data: {
      ...fields, title, time: new Date('1970-01-01T07:00:00Z'),
    } });
    await databaseClient.task.createMany({ data: Array.from({ length: 14 }, (_, index) => ({
      ...fields, title: `Поручение ${index + 1}`, time: new Date(Date.UTC(1970, 0, 1, index + 8)),
    })) });
    const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
    let version = task.version;
    async function updateTask(data: Record<string, string | null>) {
      const changed = await other.request.patch(taskUrl, { headers: { 'If-Match': `"${version}"` }, data });
      expect(changed.status()).toBe(200);
      version = (await changed.json()).version;
      await returnToTab(page);
    }

    await openPlanner(page);
    await section(page, name);
    const taskList = page.locator(list);
    const trigger = taskList.getByRole('button', { name: new RegExp(title) });
    const focusedTrigger = trigger.and(page.locator(':focus-visible'));
    const card = page.getByRole('dialog', { name: title, exact: true });
    const scrollTop = () => taskList.evaluate(element => element.scrollTop);
    await trigger.press('Enter');
    await card.waitFor();
    const before = await scrollTop();
    await updateTask({ description: 'Согласовать тираж' });
    await card.getByText('Согласовать тираж', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await focusedTrigger.waitFor();
    expect(await isVisibleInScrollport(trigger, list)).toBe(true);
    expect(await scrollTop()).toBe(before);

    await page.keyboard.press('Enter');
    await updateTask({ time: '23:00' });
    await card.getByText(/23:00/).waitFor();
    expect(await scrollTop()).toBe(before);
    await page.keyboard.press('Escape');
    await focusedTrigger.waitFor();
    expect(await isVisibleInScrollport(trigger, list)).toBe(true);

    await page.keyboard.press('Enter');
    await card.getByText(/23:00/).waitFor();
    await updateTask({ [linkField]: null, description: 'Связь удалена' });
    await card.getByText('Связь удалена', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name, level: 1, exact: true }).and(page.locator(':focus')).waitFor();
  }, 30_000);
}

async function openDirectoryEditor(page: Page, label: 'Редактировать проект' | 'Редактировать человека') {
  await page.getByRole('button', { name: label, exact: true }).click();
  return page.getByRole('dialog', { name: label, exact: true });
}

for (const { collection, sectionName, formName, field, label, removeLabel } of [
  { collection: 'tasks', sectionName: 'Задачи', formName: 'Новая задача', field: 'title', label: 'Название', removeLabel: 'Удалить задачу' },
  { collection: 'projects', sectionName: 'Проекты', formName: 'Новый проект', field: 'title', label: 'Название', removeLabel: 'Удалить проект' },
  { collection: 'people', sectionName: 'Люди', formName: 'Новый человек', field: 'name', label: 'Имя', removeLabel: 'Удалить человека' },
]) {
  for (const deleted of [true, false]) {
    test(`deferred selection in ${collection} handles a ${deleted ? 'deleted' : 'renamed'} target`, async () => {
      const other = await newPage();
      const page = await newPage();
      const collectionUrl = new URL(`/api/${collection}`, server.url);
      const originalName = 'Бета';
      const remainingName = 'Альфа';
      const updatedName = 'Гамма';
      const first = await other.request.post(collectionUrl.href, {
        data: { requestId: crypto.randomUUID(), [field]: remainingName },
      });
      expect(first.status()).toBe(201);
      const second = await other.request.post(collectionUrl.href, {
        data: { requestId: crypto.randomUUID(), [field]: originalName },
      });
      expect(second.status()).toBe(201);
      const { id, version } = await second.json();

      await openPlanner(page);
      await section(page, sectionName);
      const list = page.locator('.records-index');
      const target = list.getByText(originalName, { exact: true });
      await page.getByRole('button', { name: 'Создать', exact: true }).click();
      const draft = page.getByRole('form', { name: formName, exact: true });
      await draft.getByLabel(label).fill('Незаконченная запись');
      await target.click();
      const confirm = page.getByRole('dialog', { name: 'Несохранённые изменения' });
      await confirm.waitFor();

      const url = `${collectionUrl.href}/${id}`;
      const headers = { 'If-Match': `"${version}"` };
      const changed = deleted ? await other.request.delete(url, { headers })
        : await other.request.patch(url, { headers, data: { [field]: updatedName } });
      expect(changed.status()).toBe(deleted ? 204 : 200);
      await returnToTab(page);
      await target.waitFor({ state: 'detached' });
      if (!deleted) await list.getByText(updatedName, { exact: true }).waitFor({ state: 'attached' });

      await confirm.getByRole('button', { name: 'Выйти без сохранения' }).click();
      await draft.waitFor({ state: 'hidden' });
      const name = deleted ? remainingName : updatedName;
      const selected = list.getByRole('button', { name, exact: true });
      expect(await page.getByRole('heading', { name, exact: true }).isVisible()).toBe(true);
      expect(await selected.getAttribute('aria-pressed')).toBe('true');
      expect(await list.getByRole('button', { pressed: true }).count()).toBe(1);
      if (!deleted) expect(await selected.evaluate(button => button === document.activeElement)).toBe(true);
      await page.getByRole('button', { name: removeLabel, exact: true }).click();
      await page.getByRole('dialog', { name: `${removeLabel} «${name}»?`, exact: true }).waitFor();
    }, 30_000);
  }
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

const longTaskTitle = 'Подготовить и согласовать программу конференции с участниками и партнёрами, проверить материалы и отправить приглашения';

for (const [width, height, title] of [
  [320, 568, longTaskTitle],
  [375, 667, longTaskTitle],
  [390, 844, 'Ш'.repeat(120)],
  [690, 375, longTaskTitle],
  [691, 650, longTaskTitle],
  [740, 320, longTaskTitle],
  [740, 360, longTaskTitle],
  [844, 390, longTaskTitle],
  [1024, 768, 'Ш'.repeat(120)],
] as const) {
  test(`a dated task with a long title can be opened in the calendar by touch at ${width}x${height}`, async () => {
    const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
    const task = await databaseClient.task.create({ data: {
      plannerId, title, date: new Date(today), description: 'Подробности встречи.\n'.repeat(40).trim(),
    } });
    const phone = await newPage(true);
    await phone.setViewportSize({ width, height });
    await openPlanner(phone);
    await section(phone, 'Задачи');
    await phone.locator(`[data-task-id="${task.id}"]`).tap();

    const url = new URL(`/api/tasks/${task.id}`, server.url).href;
    expect((await phone.request.patch(url, { headers: { 'If-Match': '"1"' }, data: { date } })).status()).toBe(200);
    await returnToTab(phone);
    const card = phone.locator('.tasks-detail-body');
    const link = card.getByRole('button', { name: 'Показать в календаре' });
    await card.getByText('29 ноября', { exact: true }).waitFor({ state: 'attached' });
    if (width < height) {
      expect(await isVisibleInScrollport(link, '.planner-tasks')).toBe(true);
      expect(await isVisibleInScrollport(link, '.records-copy')).toBe(true);
      expect(await receivesTapAtCenter(link)).toBe(true);
    }
    await card.getByRole('button', { name: 'Удалить задачу' }).press('Tab');
    expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    if (width >= height) await link.scrollIntoViewIfNeeded();
    expect(await isVisibleInScrollport(link, '.records-copy')).toBe(true);
    expect(await isVisibleInScrollport(link, '.records-core')).toBe(true);
    expect(await isVisibleInScrollport(link, '.planner-tasks')).toBe(true);
    const button = (await link.boundingBox())!;
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(await receivesTapAtCenter(link)).toBe(true);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const { x, y, width: linkWidth, height: linkHeight } = (await link.boundingBox())!;
    await phone.touchscreen.tap(x + linkWidth / 2, y + linkHeight / 2);
    await phone.locator(`.calendar-day[data-day="${date}"][aria-pressed="true"]`).waitFor();
    await phone.locator('#preview-agenda').getByText(title, { exact: true }).waitFor();
  }, 30_000);
}

function receivesTapAtCenter(control: Locator) {
  return control.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
}

for (const [width, height] of [[320, 568], [375, 667]]) {
  test(`task filters stay above a long card at ${width}px`, async () => {
    const { plannerId, project } = await seedLinks();
    await seedTask(longTaskTitle);
    const linked = await databaseClient.task.create({ data: {
      plannerId, projectId: project.id, title: 'Встреча проекта', date: new Date(date),
    } });
    const phone = await newPage(true);
    await phone.setViewportSize({ width, height });
    await openPlanner(phone);
    await section(phone, 'Задачи');
    await phone.locator('.tasks-list').getByText(longTaskTitle, { exact: true }).tap();
    const filters = phone.getByText('Фильтры', { exact: true });
    await filters.tap();
    const projectFilter = phone.getByRole('combobox', { name: 'Проект', exact: true });
    for (const name of ['Просмотр задач', 'Ответственный', 'Проект']) {
      const field = phone.getByRole('combobox', { name, exact: true });
      expect(await receivesTapAtCenter(field)).toBe(true);
    }
    await projectFilter.tap();
    await projectFilter.selectOption(project.id);
    await phone.getByRole('heading', { name: linked.title, exact: true }).waitFor();
    expect(await phone.locator('.tasks-row').count()).toBe(1);
    const reset = phone.getByRole('button', { name: 'Сбросить' });
    expect(await receivesTapAtCenter(reset)).toBe(true);
    await reset.tap();
    expect(await phone.locator('.tasks-row').count()).toBe(2);
    await filters.tap();
    await projectFilter.waitFor({ state: 'hidden' });
    const link = phone.getByRole('button', { name: 'Показать в календаре' });
    expect(await receivesTapAtCenter(link)).toBe(true);
  }, 30_000);
}

for (const [width, height] of [[320, 568], [740, 360]]) {
  test(`a task card preserves its scroll only for the same task at ${width}px`, async () => {
    const description = 'Подробности для проверки прокрутки.\n'.repeat(30).trim();
    const previous = await seedTask('А' + 'Ш'.repeat(119), description);
    const remaining = await seedTask('Б' + 'Щ'.repeat(119), description);
    const other = await newPage();
    const phone = await newPage(true);
    await phone.setViewportSize({ width, height });
    await openPlanner(phone);
    await section(phone, 'Задачи');
    await phone.locator(`[data-task-id="${previous.id}"]`).tap();
    const panel = phone.locator('.planner-records');
    const card = panel.locator('.tasks-detail-body');
    const copy = card.locator('.records-copy');
    const list = panel.locator('.tasks-scroll');
    const scrollport = width < height ? panel : card;
    const listTop = await list.evaluate(el => { el.scrollTop = 25; return el.scrollTop; });
    const copyTop = await copy.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    const top = await scrollport.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    expect(top).toBeGreaterThan(0);
    expect(copyTop).toBeGreaterThan(0);
    const url = new URL(`/api/tasks/${previous.id}`, server.url).href;
    const updated = description + ' Готово.';
    expect((await other.request.patch(url, { headers: { 'If-Match': '"1"' }, data: { description: updated } })).status()).toBe(200);
    await returnToTab(phone);
    await copy.getByText(updated, { exact: true }).waitFor({ state: 'attached' });
    expect(await scrollport.evaluate(el => el.scrollTop)).toBe(top);
    expect(await copy.evaluate(el => el.scrollTop)).toBe(copyTop);
    expect(await list.evaluate(el => el.scrollTop)).toBe(listTop);

    expect((await other.request.delete(url, { headers: { 'If-Match': '"2"' } })).status()).toBe(204);
    await returnToTab(phone);
    const heading = card.getByRole('heading', { name: remaining.title, exact: true });
    await heading.waitFor();
    expect(await copy.evaluate(el => el.scrollTop)).toBe(0);
    expect(await card.evaluate(el => el.scrollTop)).toBe(0);
    expect(await heading.evaluate(title => {
      const y = title.getBoundingClientRect().top;
      const panel = title.closest('.planner-records')!.getBoundingClientRect();
      return y >= panel.top - 1 && y < panel.bottom;
    })).toBe(true);
  }, 30_000);
}

const longProjectTitle = 'Подготовка материалов и согласование программы конференции для участников и партнёров проекта осенью 2026 года';

for (const { kind, sectionName, names, card, edit, remove } of [
  {
    kind: 'project', sectionName: 'Проекты',
    names: ['Репетиции', longProjectTitle],
    card: '.projects-detail-body', edit: 'Редактировать проект', remove: 'Удалить проект',
  },
  {
    kind: 'person', sectionName: 'Люди',
    names: ['Анна', 'Александра Константиновна Волконская-Кропоткина-Рождественская-Оболенская'],
    card: '.people-profile', edit: 'Редактировать человека', remove: 'Удалить человека',
  },
] as const) {
  test(`a ${kind} card keeps its full heading and actions at 320px`, async () => {
    const phone = await newPage(true);
    await phone.setViewportSize({ width: 320, height: 568 });
    await openPlanner(phone);
    for (const name of names) await createDirectoryEntry(phone, kind, name);
    await section(phone, sectionName);

    for (const name of names) {
      await phone.locator('.records-index').getByRole('button', { name, exact: true }).tap();
      const detail = phone.locator(card);
      const heading = detail.getByRole('heading', { name, exact: true });
      const overflow = await heading.evaluate((title, card) => {
        const bounds = title.closest(card)!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(title);
        return Math.max(0, ...Array.from(range.getClientRects(), line => Math.max(
          bounds.left - line.left, line.right - bounds.right,
          bounds.top - line.top, line.bottom - bounds.bottom,
        )));
      }, card);
      expect(overflow).toBeLessThanOrEqual(1);
      const cardBounds = (await detail.boundingBox())!;
      const createBounds = (await phone.getByRole('button', { name: 'Создать', exact: true }).boundingBox())!;
      const relatedBounds = (await phone.locator('.records-related').boundingBox())!;
      expect(cardBounds.y + cardBounds.height).toBeLessThanOrEqual(createBounds.y);
      expect(createBounds.y + createBounds.height).toBeLessThanOrEqual(relatedBounds.y);
      expect(await detail.evaluate(card => card.scrollWidth - card.clientWidth)).toBe(0);
      expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

      await detail.getByRole('button', { name: edit, exact: true }).tap();
      const editor = phone.getByRole('dialog', { name: edit, exact: true });
      await editor.getByRole('button', { name: 'Отмена', exact: true }).tap();
      await detail.getByRole('button', { name: remove, exact: true }).tap();
      const confirm = phone.getByRole('dialog', { name: `${remove} «${name}»?`, exact: true });
      await confirm.getByRole('button', { name: 'Отмена', exact: true }).tap();
    }
  }, 30_000);
}

for (const [width, height, title] of [
  [740, 360, longProjectTitle], [844, 390, longProjectTitle], [691, 650, 'Ш'.repeat(120)],
] as const) {
  test(`a long project heading leaves its actions tappable at ${width}x${height}`, async () => {
    const phone = await newPage(true);
    await openPlanner(phone);
    await createDirectoryEntry(phone, 'project', title);
    await phone.setViewportSize({ width, height });
    await section(phone, 'Проекты');
    await phone.locator('.records-index').getByRole('button', { name: title, exact: true }).tap();

    for (const [label, dialogName] of [
      ['Редактировать проект', 'Редактировать проект'], ['Удалить проект', `Удалить проект «${title}»?`],
    ]) {
      const action = phone.getByRole('button', { name: label, exact: true });
      expect(await action.evaluate(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      })).toBe(true);
      await action.tap();
      const dialog = phone.getByRole('dialog', { name: dialogName, exact: true });
      await dialog.getByRole('button', { name: 'Отмена', exact: true }).tap();
    }
  }, 30_000);
}

for (const { kind, sectionName, collection, field, firstName, nextName, card, edit } of [
  {
    kind: 'project', sectionName: 'Проекты', collection: 'projects', field: 'title',
    firstName: longProjectTitle,
    nextName: 'Разработка и обсуждение программы следующей конференции с участниками и партнёрами проекта',
    card: '.projects-detail-body', edit: 'Редактировать проект',
  },
  {
    kind: 'person', sectionName: 'Люди', collection: 'people', field: 'name',
    firstName: 'Александра Константиновна Волконская-Кропоткина-Рождественская-Оболенская',
    nextName: 'Екатерина Александровна Трубецкая-Салтыкова-Преображенская-Волконская',
    card: '.people-profile', edit: 'Редактировать человека',
  },
] as const) {
  test(`a ${kind} card preserves scroll for the same record and resets it for a different record`, async () => {
    const phone = await newPage(true);
    await phone.setViewportSize({ width: 740, height: 360 });
    const previous = await seedLinks(firstName, firstName);
    const next = await seedLinks(nextName, nextName);
    const linkedTask = 'Связь новой записи';
    await databaseClient.task.create({ data: {
      plannerId: next.plannerId, title: linkedTask, projectId: next.project.id, ownerId: next.person.id,
    } });

    await openPlanner(phone);
    await section(phone, sectionName);
    const index = phone.locator('.records-index');
    const detail = phone.locator(card);
    const previousButton = index.getByRole('button', { name: firstName, exact: true });
    await previousButton.tap();
    const scrolled = await detail.evaluate(card => {
      card.scrollTop = 100;
      return card.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    await previousButton.tap();
    expect(await detail.evaluate(card => card.scrollTop)).toBe(scrolled);

    const refreshedName = `${firstName}!`;
    const response = await phone.request.patch(new URL(`/api/${collection}/${previous[kind].id}`, server.url).href, {
      headers: { 'If-Match': '"1"' }, data: { [field]: refreshedName },
    });
    expect(response.status()).toBe(200);
    await returnToTab(phone);
    await detail.getByRole('heading', { name: refreshedName, exact: true }).waitFor();
    expect(await detail.evaluate(card => card.scrollTop)).toBe(scrolled);

    await index.getByRole('button', { name: nextName, exact: true }).tap();
    expect(await detail.evaluate(card => card.scrollTop)).toBe(0);
    const heading = detail.getByRole('heading', { name: nextName, exact: true });
    expect(await heading.evaluate(title => title.getBoundingClientRect().top <
      title.closest('.records-core')!.getBoundingClientRect().bottom)).toBe(true);
    await detail.getByRole('button', { name: edit, exact: true }).tap();
    const editor = phone.getByRole('dialog', { name: edit, exact: true });
    await editor.getByRole('button', { name: 'Отмена', exact: true }).tap();
    await phone.locator('.records-related').getByRole('button', { name: new RegExp(linkedTask) }).tap();
    await phone.getByRole('dialog', { name: linkedTask, exact: true }).waitFor();
  }, 30_000);

  test(`a mobile ${kind} card brought in by a deletion starts in view`, async () => {
    const phone = await newPage(true);
    const other = await newPage();
    await phone.setViewportSize({ width: 320, height: 568 });
    const previousName = 'А' + 'Ш'.repeat(119);
    const remainingName = 'Б' + 'Щ'.repeat(119);
    const description = 'Подробное описание записи для проверки прокрутки. '.repeat(20).trim();
    const collectionUrl = new URL(`/api/${collection}`, server.url);
    async function addRecord(name: string) {
      const response = await phone.request.post(collectionUrl.href, {
        data: { requestId: crypto.randomUUID(), [field]: name, description },
      });
      expect(response.status()).toBe(201);
      return await response.json();
    }
    const previous = await addRecord(previousName);
    const remaining = await addRecord(remainingName);
    const linkedTask = 'Задача оставшейся записи';
    const taskResponse = await phone.request.post(new URL('/api/tasks', server.url).href, {
      data: {
        requestId: crypto.randomUUID(), title: linkedTask,
        [kind === 'project' ? 'projectId' : 'ownerId']: remaining.id,
      },
    });
    expect(taskResponse.status()).toBe(201);

    await Promise.all([openPlanner(phone), openPlanner(other)]);
    await section(phone, sectionName);
    await section(other, sectionName);
    const panel = phone.locator('.planner-records');
    const index = panel.locator('.records-index');
    await index.getByRole('button', { name: previousName, exact: true }).tap();
    const list = index.getByRole('region');
    const initialTop = await panel.evaluate(panel => panel.scrollTop);
    expect(await list.evaluate(list => {
      list.scrollTop = 25;
      return list.scrollTop;
    })).toBeGreaterThan(0);
    expect(await panel.evaluate(panel => panel.scrollTop)).toBe(initialTop);

    const detail = panel.locator(card);
    const copy = detail.locator('.records-copy');
    const position = await copy.evaluate(copy => {
      copy.scrollTop = 80;
      return copy.scrollTop;
    });
    expect(position).toBeGreaterThan(0);
    const panelPosition = await panel.evaluate(panel => {
      panel.scrollTop = panel.scrollHeight;
      return panel.scrollTop;
    });
    const distanceFromPanelTop = () => detail.evaluate(card => card.getBoundingClientRect().top -
      card.closest('.planner-records')!.getBoundingClientRect().top);
    expect(await distanceFromPanelTop()).toBeLessThan(-1);

    const updatedDescription = `${description} Обновлено.`;
    const update = await phone.request.patch(`${collectionUrl.href}/${previous.id}`, {
      headers: { 'If-Match': `"${previous.version}"` }, data: { description: updatedDescription },
    });
    expect(update.status()).toBe(200);
    await returnToTab(phone);
    await copy.getByText(updatedDescription, { exact: true }).waitFor({ state: 'attached' });
    expect(await panel.evaluate(panel => panel.scrollTop)).toBe(panelPosition);
    expect(await copy.evaluate(copy => copy.scrollTop)).toBe(position);

    await returnToTab(other);
    await other.locator('.records-index').getByRole('button', { name: previousName, exact: true }).click();
    await other.locator(card).getByText(updatedDescription, { exact: true }).waitFor({ state: 'attached' });
    await removeFromSection(other, kind === 'project' ? 'Удалить проект' : 'Удалить человека');
    await returnToTab(phone);
    await detail.getByRole('heading', { name: remainingName, exact: true }).waitFor();
    expect(Math.abs(await distanceFromPanelTop())).toBeLessThanOrEqual(1);
    expect(await copy.evaluate(copy => copy.scrollTop)).toBe(0);
    await detail.getByRole('button', { name: edit, exact: true }).tap();
    const editor = phone.getByRole('dialog', { name: edit, exact: true });
    await editor.getByRole('button', { name: 'Отмена', exact: true }).tap();
    await panel.locator('.records-related').getByRole('button', { name: linkedTask }).tap();
    const task = phone.getByRole('dialog', { name: linkedTask, exact: true });
    await task.getByRole('button', { name: 'Закрыть карточку' }).tap();
    const search = index.getByRole('searchbox');
    await search.tap();
    await search.fill(remainingName.slice(0, 1));
    expect(await index.getByRole('button', { name: remainingName, exact: true }).count()).toBe(1);
  }, 30_000);
}

test('task search and filters persist by ID and a taskless project shows zero results', async () => {
  const { plannerId, project, person } = await seedLinks();
  const empty = await databaseClient.project.create({
    data: { plannerId, title: 'Пустой проект' },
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
    where: { id: project.id }, data: { title: 'Проект после возврата', version: 2 },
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

test('an empty project search stays empty on refresh until a matching project arrives', async () => {
  await seedPrimaryList('projects', ['Альфа', 'Бета']);
  const page = await newPage();
  const other = await newPage();
  await Promise.all([openPlanner(page), openPlanner(other)]);
  await section(page, 'Проекты');
  const list = page.getByRole('region', { name: 'Список проектов' });
  const search = page.getByRole('searchbox', { name: 'Название проекта' });
  const edit = page.getByRole('button', { name: 'Редактировать проект' });
  const remove = page.getByRole('button', { name: 'Удалить проект' });
  const beta = page.getByRole('heading', { name: 'Бета', exact: true });
  await list.getByRole('button', { name: 'Бета' }).click();
  await beta.waitFor();
  await search.fill('Архив');
  await list.getByText('По этому запросу проектов нет.').waitFor();
  expect(await beta.isVisible()).toBe(false);

  await createDirectoryEntry(other, 'person', 'Анна');
  await returnToTab(page);
  await page.waitForFunction('window.plannerData.entries().people.some(person => person.name === "Анна")');
  expect(await list.getByRole('button').count()).toBe(0);
  expect(await beta.isVisible()).toBe(false);
  expect(await edit.isVisible()).toBe(false);
  expect(await remove.isVisible()).toBe(false);
  expect(await page.getByRole('combobox', { name: 'Дата задач проекта' }).isDisabled()).toBe(true);

  await createDirectoryEntry(other, 'project', 'Архив');
  await returnToTab(page);
  await list.getByRole('button', { name: 'Архив', pressed: true }).waitFor();
  await page.getByRole('heading', { name: 'Архив', exact: true }).waitFor();
  await createDirectoryEntry(other, 'project', 'Архив за лето');
  await returnToTab(page);
  await list.getByRole('button', { name: 'Архив за лето', pressed: false }).waitFor();
  expect(await search.inputValue()).toBe('Архив');
  await search.fill('');
  expect(await list.getByRole('button', { name: 'Бета', pressed: true }).count()).toBe(1);
  expect(await beta.isVisible()).toBe(true);
}, 30_000);

test('project search keeps the automatic selection after a rename changes its order', async () => {
  const [alpha] = await seedPrimaryList('projects', ['Alpha', 'Beta']);
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  await page.getByRole('heading', { name: 'Alpha', exact: true }).waitFor();
  await databaseClient.project.update({ where: { id: alpha.id }, data: { title: 'Zebra', version: 2 } });
  await returnToTab(page);
  const zebra = page.getByRole('heading', { name: 'Zebra', exact: true });
  await zebra.waitFor();

  await page.getByRole('searchbox', { name: 'Название проекта' }).fill('a');
  const list = page.getByRole('region', { name: 'Список проектов' });
  expect(await list.getByRole('button').allTextContents()).toEqual(['Beta', 'Zebra']);
  expect(await list.getByRole('button', { name: 'Zebra', pressed: true }).count()).toBe(1);
  expect(await zebra.isVisible()).toBe(true);
}, 30_000);

test('refresh keeps an open project when its renamed title leaves the search results', async () => {
  const [, beta] = await seedPrimaryList('projects', ['Альфа', 'Бета']);
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  const search = page.getByRole('searchbox', { name: 'Название проекта' });
  await search.fill('Бета');
  await page.getByRole('button', { name: 'Бета', exact: true }).click();
  await databaseClient.project.update({ where: { id: beta.id }, data: { title: 'Гамма', version: 2 } });
  await returnToTab(page);
  await page.getByRole('heading', { name: 'Гамма', exact: true }).waitFor();
  await page.getByText('По этому запросу проектов нет.').waitFor();
  expect(await search.inputValue()).toBe('Бета');
  expect(await page.getByRole('button', { name: 'Редактировать проект' }).isVisible()).toBe(true);
  await search.fill('');
  expect(await page.getByRole('button', { name: 'Гамма', pressed: true }).count()).toBe(1);
}, 30_000);

async function openProjectActionProfiles(action: string) {
  const { plannerId, project, person } = await seedLinks('Альфа');
  const [neighbor] = await seedPrimaryList('projects', ['Бета']);
  await databaseClient.task.createMany({ data: [project, neighbor].map(({ id }) => ({
    plannerId, projectId: id, ownerId: person.id, title: 'Подготовить отчёт',
  })) });
  const [page, other] = await Promise.all([newPage(), newPage()]);
  await Promise.all([page, other].map(async profile => {
    await openPlanner(profile);
    await section(profile, 'Проекты');
    await profile.getByRole('button', { name: project.title, exact: true }).press('Enter');
  }));
  const link = page.getByRole('button', { name: action, exact: true });
  await link.focus();
  expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  return { page, other, link, project, neighbor };
}

for (const [action, destination] of [['Все задачи проекта', 'Задачи'], ['Открыть команду проекта', 'Люди']]) {
  test.each(['neighbor', 'empty filtered list'])(`project navigation ${action} returns focus to the %s after deletion`, async result => {
    const { page, other, link, project, neighbor } = await openProjectActionProfiles(action);
    const list = page.getByRole('region', { name: 'Список проектов' });
    const search = page.getByRole('searchbox');
    const empty = result === 'empty filtered list';
    if (empty) {
      await search.fill(project.title);
      await link.focus();
    }
    await removeFromSection(other, 'Удалить проект');
    await returnToTab(page);
    await list.getByRole('button', { name: project.title, exact: true }).waitFor({ state: 'detached' });
    const target = empty ? list : list.getByRole('button', { name: neighbor.name, pressed: true });
    const focused = await target.evaluate(element => element.matches(':focus-visible'));
    const visible = await isVisibleInScrollport(target, '.planner-projects');
    await page.keyboard.press('Enter');
    expect(await page.locator('#section-title-label').textContent()).toBe('Проекты');
    expect(focused).toBe(true);
    expect(visible).toBe(true);
    expect(await search.inputValue()).toBe(empty ? project.title : '');
    expect(await list.getByRole('button').count()).toBe(empty ? 0 : 1);
  }, 30_000);

  test(`project navigation ${action} opens the same project after a rename`, async () => {
    const { page, other, link, project } = await openProjectActionProfiles(action);
    const title = 'Январь';
    const renamed = await other.request.patch(new URL('/api/projects/' + project.id, server.url).href, {
      headers: { 'If-Match': '"1"' }, data: { title },
    });
    expect(renamed.status()).toBe(200);
    await returnToTab(page);
    await page.getByRole('heading', { name: title, exact: true }).waitFor();
    expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { level: 1, name: destination, exact: true }).waitFor();
    const filter = page.locator('.records-filters select[name="project"]');
    expect(await filter.inputValue()).toBe(project.id);
    expect(await filter.locator('option:checked').textContent()).toBe(title);
  }, 30_000);
}

test('project navigation returns focus to the project when its last team member disappears', async () => {
  const { page, other, link, project } = await openProjectActionProfiles('Открыть команду проекта');
  await section(other, 'Люди');
  await removeFromSection(other, 'Удалить человека');
  await returnToTab(page);
  await link.waitFor({ state: 'hidden' });
  const row = page.getByRole('button', { name: project.title, exact: true, pressed: true });
  expect(await row.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await page.keyboard.press('Enter');
  expect(await page.locator('#section-title-label').textContent()).toBe('Проекты');
}, 30_000);

test('project navigation respects focus moved to search while a deletion refresh is pending', async () => {
  const { page, other, neighbor } = await openProjectActionProfiles('Все задачи проекта');
  await removeFromSection(other, 'Удалить проект');
  const release = Promise.withResolvers<void>();
  await page.route('**/api/planner', async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const search = page.getByRole('searchbox');
  try {
    await Promise.all([page.waitForRequest('**/api/planner'), returnToTab(page)]);
    await search.click();
  } finally {
    release.resolve();
  }
  await page.getByRole('heading', { name: neighbor.name, exact: true }).waitFor();
  expect(await search.evaluate(input => input === document.activeElement)).toBe(true);
}, 30_000);

test('keeps a task section tag focused across refresh and returns to the task when it disappears', async () => {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const label = 'полка "А"';
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Проверить библиотеку', tags: [label, 'архив'],
  } });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  const tag = page.getByRole('button', { name: 'Отобрать по метке ' + label, exact: true });
  await tag.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  expect(await tag.evaluate(button => button.matches(':focus-visible'))).toBe(true);

  const title = 'Проверить опись библиотеки';
  await databaseClient.task.update({
    where: { id: task.id }, data: { title, tags: ['архив', label], version: 2 },
  });
  await returnToTab(page);
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  expect(await tag.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await page.keyboard.press('Enter');
  const clear = page.getByRole('button', { name: 'Снять отбор по метке ' + label, exact: true });
  expect(await clear.evaluate(button => button === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');

  await tag.focus();
  await databaseClient.task.update({
    where: { id: task.id }, data: { tags: ['архив'], version: 3 },
  });
  await returnToTab(page);
  await tag.waitFor({ state: 'hidden' });
  const selected = page.locator('.tasks-list [aria-pressed="true"]');
  expect(await selected.evaluate(button => button.matches(':focus-visible'))).toBe(true);
}, 30_000);

async function openTaskLinkProfiles(selector: string) {
  const { plannerId, project, person } = await seedLinks();
  const next = await seedLinks('Абонемент', 'Анна');
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Книга для читателя', projectId: project.id, ownerId: person.id, date: new Date(date),
  } });
  const neighbor = await databaseClient.task.create({ data: {
    plannerId, title: 'Книга для архива', projectId: next.project.id, ownerId: next.person.id, date: new Date(today),
  } });
  const pages = await Promise.all([newPage(), newPage()]);
  await Promise.all(pages.map(async page => {
    await openPlanner(page);
    await section(page, 'Задачи');
    await page.locator(`[data-task-id="${task.id}"]`).press('Enter');
  }));
  const [page, other] = pages;
  const link = page.locator(selector);
  await link.focus();
  expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  const list = page.getByRole('region', { name: 'Список задач' });
  return { page, other, list, link, task, neighbor, project, person, next };
}

for (const { field, selector } of [
  { field: 'projectId', selector: '.tasks-project-link' },
  { field: 'ownerId', selector: '.tasks-owner-link' },
  { field: 'date', selector: '.tasks-calendar-link' },
] as const) {
  test.each(['neighbor', 'empty filtered list'])(`task section ${field} link gives focus to the %s after deletion`, async destination => {
    const { page, other, list, link, task, neighbor } = await openTaskLinkProfiles(selector);
    const empty = destination === 'empty filtered list';
    if (empty) {
      await page.getByRole('searchbox').fill(task.title);
      await link.focus();
    }
    await removeFromSection(other, 'Удалить задачу');
    await returnToTab(page);
    await list.locator(`[data-task-id="${task.id}"]`).waitFor({ state: 'detached' });
    const target = empty ? list : list.locator(`[data-task-id="${neighbor.id}"][aria-pressed="true"]`);
    expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(target, '.tasks-scroll')).toBe(true);
    await page.keyboard.press('Enter');
    expect(await list.isVisible()).toBe(true);
    expect(await list.getByRole('button').count()).toBe(empty ? 0 : 1);
  }, 30_000);

  test.each(['removed', 'reassigned', 'removed under filter'])(`task section ${field} link gives up focus when %s`, async change => {
    const { page, other, list, link, task, next } = await openTaskLinkProfiles(selector);
    const filtered = change === 'removed under filter';
    if (filtered) {
      await page.getByRole('searchbox').fill(task.title);
      await link.focus();
    }
    const replacement = { projectId: next.project.id, ownerId: next.person.id, date: today };
    const title = 'Обновлённая запись';
    const response = await other.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
      headers: { 'If-Match': '"1"' }, data: { title, [field]: change === 'reassigned' ? replacement[field] : null },
    });
    expect(response.status()).toBe(200);
    await returnToTab(page);
    await page.getByRole('heading', { name: title, exact: true }).waitFor();
    const target = filtered ? list : list.locator(`[data-task-id="${task.id}"][aria-pressed="true"]`);
    expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(target, '.tasks-scroll')).toBe(true);
    await page.keyboard.press('Enter');
    expect(await list.isVisible()).toBe(true);
    expect(await link.isVisible()).toBe(change === 'reassigned');
  }, 30_000);

  test(`task section ${field} link keeps focus and opens its destination when the task is renamed`, async () => {
    const { page, other, link, task, project, person } = await openTaskLinkProfiles(selector);
    const title = 'Обновлённая книга';
    const response = await other.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
      headers: { 'If-Match': '"1"' }, data: { title },
    });
    expect(response.status()).toBe(200);
    await returnToTab(page);
    await page.getByRole('heading', { name: title, exact: true }).waitFor();
    expect(await link.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    if (field === 'date') {
      await page.locator(`.calendar-day[data-day="${date}"][aria-pressed="true"]`).waitFor();
      await page.locator('#preview-agenda').getByText(title, { exact: true }).waitFor();
    } else {
      await page.getByRole('heading', { name: field === 'projectId' ? project.title : person.name, exact: true }).waitFor();
      await page.locator('.records-related').getByText(title, { exact: true }).waitFor();
    }
  }, 30_000);
}

test('task section link refresh respects focus moved to search while the snapshot is pending', async () => {
  const { page, other, task, link } = await openTaskLinkProfiles('.tasks-project-link');
  const changed = await other.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
    headers: { 'If-Match': '"1"' }, data: { projectId: null },
  });
  expect(changed.status()).toBe(200);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/planner', async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const search = page.getByRole('searchbox');
  try {
    await Promise.all([page.waitForRequest('**/api/planner'), returnToTab(page)]);
    await search.click();
  } finally {
    release.resolve();
  }
  await link.waitFor({ state: 'hidden' });
  expect(await search.evaluate(input => input === document.activeElement)).toBe(true);
}, 30_000);

test.each(['desktop', 'mobile'])('reveals the selected task on %s when its scrolled-away calendar link disappears', async viewport => {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Дело 26', description: 'Сверить запись с описью.\n'.repeat(45).trim(), date: new Date(date),
  } });
  await databaseClient.task.createMany({ data: Array.from({ length: 31 }, (_, index) => ({
    plannerId, title: 'Дело ' + String(index).padStart(2, '0') + ' из описи', date: new Date(date),
  })) });
  const page = await newPage(viewport === 'mobile');
  if (viewport === 'desktop') await page.setViewportSize({ width: 900, height: 670 });
  const other = await newPage();
  await Promise.all([openPlanner(page), openPlanner(other)]);
  await section(page, 'Задачи');
  const list = page.getByRole('region', { name: 'Список задач' });
  const row = list.locator(`[data-task-id="${task.id}"]`);
  await row.press('Enter');
  const link = page.getByRole('button', { name: 'Показать в календаре' });
  await link.focus();
  await list.evaluate(element => { element.scrollTop = 0; });
  const copy = page.locator('.tasks-detail-body .records-copy');
  await copy.hover();
  await page.mouse.wheel(0, 220);
  await page.waitForFunction(element => element.scrollTop >= 200, await copy.elementHandle());
  const offset = await copy.evaluate(element => element.scrollTop);
  expect(await link.evaluate(button => button.matches(':focus-visible') &&
    button.getBoundingClientRect().bottom <= button.closest('.records-copy')!.getBoundingClientRect().top)).toBe(true);

  const url = new URL('/api/tasks/' + task.id, server.url).href;
  const title = 'Дело 26 обновлено';
  expect((await other.request.patch(url, { headers: { 'If-Match': '"1"' }, data: { title } })).status()).toBe(200);
  await returnToTab(page);
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await copy.evaluate(element => element.scrollTop)).toBe(offset);

  expect((await other.request.patch(url, { headers: { 'If-Match': '"2"' }, data: { date: null } })).status()).toBe(200);
  await returnToTab(page);
  await link.waitFor({ state: 'hidden' });
  expect(await row.evaluate(button => button.matches('[aria-pressed="true"]:focus-visible'))).toBe(true);
  expect(await isVisibleInScrollport(row, '.tasks-scroll')).toBe(true);
}, 30_000);

const primaryLists = [
  { sectionName: 'Задачи', collection: 'tasks', regionName: 'Список задач', field: 'title', recordLabel: 'задачу' },
  { sectionName: 'Проекты', collection: 'projects', regionName: 'Список проектов', field: 'title', recordLabel: 'проект' },
  { sectionName: 'Люди', collection: 'people', regionName: 'Список людей', field: 'name', recordLabel: 'человека' },
] as const;

async function seedPrimaryList(collection: typeof primaryLists[number]['collection'], names: string[]) {
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  const records = names.map(name => ({ id: crypto.randomUUID(), plannerId, name }));
  if (collection === 'people') {
    await databaseClient.person.createMany({ data: records });
  } else {
    const data = records.map(({ id, name }) => ({ id, plannerId, title: name }));
    if (collection === 'tasks') await databaseClient.task.createMany({ data });
    else await databaseClient.project.createMany({ data });
  }
  return records;
}

async function wheelDown(page: Page, list: Locator) {
  await list.hover();
  await page.mouse.wheel(0, 760);
  await page.waitForFunction(element => element.scrollTop > 500, await list.elementHandle());
  return list.evaluate(element => element.scrollTop);
}

for (const { sectionName, collection, regionName, recordLabel } of primaryLists) {
  const action = 'Удалить ' + recordLabel;
  for (const empty of [false, true]) {
    const destination = empty ? 'empty filtered list' : 'neighbor';
    test.each(['Удалить', 'Редактировать'])(`remote removal with %s focused moves to the ${destination} in ${sectionName}`, async verb => {
      await seedPrimaryList(collection, [
        ...Array.from({ length: 25 }, (_, index) => 'Архив ' + index), 'Бета', 'Гамма',
      ]);
      const page = await newPage();
      const other = await newPage();
      await openPlanner(page);
      await section(page, sectionName);
      const list = page.getByRole('region', { name: regionName });
      const selected = list.getByRole('button', { name: 'Бета', exact: true });
      if (empty) await page.getByRole('searchbox').fill('Бета');
      await selected.press('Enter');
      const trigger = page.getByRole('button', { name: verb + ' ' + recordLabel, exact: true });
      await trigger.focus();
      expect(await trigger.evaluate(button => button.matches(':focus-visible'))).toBe(true);
      await list.evaluate(region => { region.scrollTop = 0; });

      await openPlanner(other);
      await section(other, sectionName);
      await other.getByRole('region', { name: regionName }).getByRole('button', { name: 'Бета', exact: true }).click();
      await removeFromSection(other, action);
      await returnToTab(page);
      await selected.waitFor({ state: 'detached' });

      const target = empty ? list : list.getByRole('button', { name: 'Гамма', pressed: true });
      const focused = await target.evaluate(element => element.matches(':focus-visible'));
      await page.keyboard.press('Enter');
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(focused).toBe(true);
      expect(await isVisibleInScrollport(target, '.records-index .records-scroll')).toBe(true);
    }, 30_000);
  }

  test.each(['neighbor', 'empty filtered list'])(`Escape from a remotely deleted editor returns to the %s in ${sectionName}`, async destination => {
    const filtered = destination === 'empty filtered list';
    await seedPrimaryList(collection, [
      ...Array.from({ length: 25 }, (_, index) => 'Архив ' + index), 'Бета', 'Гамма',
    ]);
    const page = await newPage();
    const other = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.getByRole('region', { name: regionName });
    if (filtered) await page.getByRole('searchbox').fill('Бета');
    const beta = page.locator('.records-index button').filter({ hasText: 'Бета' });
    await beta.press('Enter');
    const edit = page.getByRole('button', { name: 'Редактировать ' + recordLabel, exact: true });
    const editor = page.getByRole('dialog', { name: 'Редактировать ' + recordLabel, exact: true });
    await edit.press('Enter');
    await editor.waitFor();
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    expect(await edit.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    await editor.waitFor();

    await openPlanner(other);
    await section(other, sectionName);
    await other.getByRole('region', { name: regionName }).getByRole('button', { name: 'Бета', exact: true }).click();
    await removeFromSection(other, action);
    await returnToTab(page);
    await beta.waitFor({ state: 'detached' });
    await page.locator('.records-index .records-scroll').evaluate(region => { region.scrollTop = 0; });
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });

    const target = filtered ? list : list.getByRole('button', { name: 'Гамма', pressed: true });
    expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(target, '.records-index .records-scroll')).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.getByRole('dialog').count()).toBe(0);
  }, 30_000);

  if (collection === 'tasks') continue;
  test(`keyboard directory removal selects and focuses a visible neighbor or the empty list in ${sectionName}`, async () => {
    await seedPrimaryList(collection, ['Альфа', 'Бета', 'Гамма']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.getByRole('region', { name: regionName });
    const remove = page.getByRole('button', { name: action, exact: true });
    const dialog = page.getByRole('dialog', { name: new RegExp(action) });
    await list.getByRole('button', { name: 'Бета' }).press('Enter');
    await remove.press('Enter');
    await dialog.getByRole('button', { name: 'Отмена' }).press('Enter');
    expect(await remove.evaluate(button => button.matches(':focus-visible'))).toBe(true);

    for (const [removed, neighbor] of [['Бета', 'Гамма'], ['Гамма', 'Альфа'], ['Альфа', '']]) {
      await page.getByRole('heading', { name: removed, exact: true }).waitFor();
      await remove.press('Enter');
      await dialog.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
      await dialog.waitFor({ state: 'hidden' });
      const target = neighbor ? list.getByRole('button', { name: neighbor, exact: true }) : list;
      expect(await target.evaluate(element => element.matches(':focus-visible'))).toBe(true);
      if (neighbor) expect(await target.getAttribute('aria-pressed')).toBe('true');
      expect(await isVisibleInScrollport(target, '.records-index .records-scroll')).toBe(true);
      await page.keyboard.press('Enter');
      expect(await dialog.count()).toBe(0);
    }
    expect(await list.getByRole('button').count()).toBe(0);
  }, 30_000);

  test(`directory removal conflict returns focus to the latest visible neighbor in ${sectionName}`, async () => {
    const [, removed] = await seedPrimaryList(collection, ['Альфа', 'Бета', 'Дельта']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.getByRole('region', { name: regionName });
    await list.getByRole('button', { name: removed.name }).press('Enter');
    await page.getByRole('button', { name: action, exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: new RegExp(action) });
    await seedPrimaryList(collection, ['Гамма']);
    await returnToTab(page);
    await page.locator('.records-index').getByText('Гамма', { exact: true }).waitFor({ state: 'attached' });
    const url = new URL(`/api/${collection}/${removed.id}`, server.url).href;
    expect((await page.request.delete(url, { headers: { 'If-Match': '"1"' } })).status()).toBe(204);
    const rejected = page.waitForResponse(url);
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
    expect((await rejected).status()).toBe(412);
    await dialog.getByRole('alert').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    const neighbor = list.getByRole('button', { name: 'Гамма', exact: true });
    expect(await neighbor.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await neighbor.getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Enter');
    expect(await dialog.count()).toBe(0);
  }, 30_000);
}

test.each(['Удалить', 'Редактировать'])('directory action %s preserves focus returned to the search box', async verb => {
  await seedPrimaryList('projects', ['Альфа', 'Бета']);
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  const search = page.getByRole('searchbox');
  await search.focus();
  // Activation without moving DOM focus leaves search as the dialog's native return target.
  await page.getByRole('button', { name: verb + ' проект', exact: true }).dispatchEvent('click');
  const dialog = page.getByRole('dialog', { name: new RegExp(verb + ' проект') });
  await dialog.waitFor();
  if (verb === 'Удалить') {
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).press('Enter');
    await page.getByRole('heading', { name: 'Бета', exact: true }).waitFor();
  } else await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  expect(await search.evaluate(input => input.matches(':focus-visible'))).toBe(true);
}, 30_000);

for (const { sectionName, collection, regionName, field } of primaryLists) {
  test(`keeps a main list row visible after it moves down in ${sectionName}`, async () => {
    const name = 'Бумага';
    const [, record] = await seedPrimaryList(collection, ['Архив', name,
      ...Array.from({ length: 30 }, (_, index) => `Папка ${index + 1}`)]);
    const page = await newPage();
    await page.setViewportSize({ width: 1024, height: 720 });
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.getByRole('region', { name: regionName, exact: true });
    const row = list.getByRole('button', { name, exact: true });
    await list.focus();
    await tabTo(page, row);
    expect(await row.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await row.getAttribute('aria-pressed')).toBe('false');

    const renamed = 'Ярлык';
    const response = await page.request.patch(new URL(`/api/${collection}/${record.id}`, server.url).href, {
      headers: { 'If-Match': '"1"' }, data: { [field]: renamed },
    });
    expect(response.status()).toBe(200);
    await returnToTab(page);
    const moved = list.getByRole('button', { name: renamed, exact: true });
    await moved.waitFor();
    expect(await moved.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(moved, '.records-index .records-scroll')).toBe(true);
    expect(await moved.getAttribute('aria-pressed')).toBe('false');
    await page.keyboard.press('Enter');
    expect(await moved.getAttribute('aria-pressed')).toBe('true');
  }, 30_000);

  for (const input of ['mouse', 'keyboard']) {
    test(`preserves main list scrolling after a ${input} selection and remote refresh in ${sectionName}`, async () => {
      const [first, changed] = await seedPrimaryList(collection, ['Архив', 'Бумага',
        ...Array.from({ length: 30 }, (_, index) => `Папка ${index + 1}`)]);
      const page = await newPage();
      await page.setViewportSize({ width: 1024, height: 720 });
      await openPlanner(page);
      await section(page, sectionName);
      const list = page.getByRole('region', { name: regionName, exact: true });
      const row = list.getByRole('button', { name: first.name, exact: true });
      if (input === 'mouse') await row.click();
      else {
        await list.focus();
        await tabTo(page, row);
        await page.keyboard.press('Enter');
      }
      const offset = await wheelDown(page, list);
      expect(await row.evaluate(button => button === document.activeElement)).toBe(true);
      expect(await row.evaluate(button => button.matches(':focus-visible'))).toBe(input === 'keyboard');
      expect(await isVisibleInScrollport(row, '.records-index .records-scroll')).toBe(false);
      const oldRow = await row.elementHandle();

      const response = await page.request.patch(new URL(`/api/${collection}/${changed.id}`, server.url).href, {
        headers: { 'If-Match': '"1"' }, data: { description: 'Обновлённое описание другой записи' },
      });
      expect(response.status()).toBe(200);
      await returnToTab(page);
      await oldRow.waitForElementState('hidden');
      expect(await row.evaluate(button => button === document.activeElement)).toBe(true);
      expect(await list.evaluate(element => element.scrollTop)).toBe(offset);
    }, 30_000);
  }

  test(`moves main list focus to a neighboring row and then the empty list in ${sectionName}`, async () => {
    const [first, removed, next] = await seedPrimaryList(collection, ['Архив', 'Бумага', 'Договор']);
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.getByRole('region', { name: regionName, exact: true });
    const row = list.getByRole('button', { name: removed.name, exact: true });
    await list.focus();
    await tabTo(page, row);
    expect(await row.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await row.getAttribute('aria-pressed')).toBe('false');

    async function deleteRecord(id: string) {
      const response = await page.request.delete(new URL(`/api/${collection}/${id}`, server.url).href, {
        headers: { 'If-Match': '"1"' },
      });
      expect(response.status()).toBe(204);
    }
    await deleteRecord(removed.id);
    await returnToTab(page);
    await row.waitFor({ state: 'detached' });
    const neighbor = list.getByRole('button', { name: next.name, exact: true });
    expect(await neighbor.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    expect(await neighbor.getAttribute('aria-pressed')).toBe('false');

    await deleteRecord(first.id);
    await deleteRecord(next.id);
    await returnToTab(page);
    await neighbor.waitFor({ state: 'detached' });
    expect(await list.evaluate(region => region.matches(':focus-visible'))).toBe(true);
    expect(await list.evaluate(region => region.clientHeight)).toBeGreaterThan(4);
    expect(await list.evaluate(region => getComputedStyle(region).outlineStyle)).toBe('solid');
  }, 30_000);

  test(`moves detail focus to the empty list when the last record is deleted in ${sectionName}`, async () => {
    const { plannerId, project, person } = await seedLinks();
    const task = await databaseClient.task.create({ data: {
      plannerId, title: 'Связанная запись', projectId: project.id, ownerId: person.id, tags: ['опись'],
    } });
    const record = collection === 'tasks' ? task : collection === 'projects' ? project : person;
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const detailAction = collection === 'tasks'
      ? page.getByRole('button', { name: 'Отобрать по метке опись', exact: true })
      : page.locator(`.records-related [data-task="${task.id}"]`);
    await detailAction.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await detailAction.evaluate(button => button.matches(':focus-visible'))).toBe(true);

    const deleted = await page.request.delete(new URL(`/api/${collection}/${record.id}`, server.url).href, {
      headers: { 'If-Match': '"1"' },
    });
    expect(deleted.status()).toBe(204);
    await returnToTab(page);
    await detailAction.waitFor({ state: 'hidden' });
    const list = page.getByRole('region', { name: regionName, exact: true });
    expect(await list.evaluate(region => region.matches(':focus-visible'))).toBe(true);
  }, 30_000);
}

test('preserves outer panel scrolling after a keyboard selection and remote refresh', async () => {
  const [first, changed] = await seedPrimaryList('projects', ['А' + 'Ш'.repeat(119), 'Б' + 'Щ'.repeat(119)]);
  await databaseClient.project.update({ where: { id: first.id }, data: {
    description: 'Описание проекта для проверки прокрутки. '.repeat(20).trim(),
  } });
  await databaseClient.task.create({
    data: { plannerId: first.plannerId, projectId: first.id, title: 'Связанная задача' },
  });
  const page = await newPage();
  await page.setViewportSize({ width: 320, height: 568 });
  await openPlanner(page);
  await section(page, 'Проекты');
  const panel = page.locator('.planner-projects');
  const list = page.getByRole('region', { name: 'Список проектов', exact: true });
  const row = list.getByRole('button', { name: first.name, exact: true });
  await list.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await panel.hover({ position: { x: 4, y: 260 } });
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(element => element.scrollTop > 150, await panel.elementHandle());
  const offset = await panel.evaluate(element => element.scrollTop);
  expect(await row.evaluate(button => {
    const { top, bottom } = button.getBoundingClientRect();
    const list = button.closest('.records-scroll')!.getBoundingClientRect();
    const panel = button.closest('.planner-records')!.getBoundingClientRect();
    return {
      keyboardFocus: button.matches(':focus-visible'),
      insideList: bottom > list.top && top < list.bottom,
      abovePanel: Math.min(bottom, list.bottom) <= panel.top,
    };
  })).toEqual({ keyboardFocus: true, insideList: true, abovePanel: true });
  const oldRow = await row.elementHandle();

  await databaseClient.project.update({
    where: { id: changed.id }, data: { description: 'Обновлённое описание другого проекта', version: 2 },
  });
  await returnToTab(page);
  await oldRow.waitForElementState('hidden');
  expect(await row.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  expect(await panel.evaluate(element => element.scrollTop)).toBe(offset);
}, 30_000);

for (const [sectionName, collection, selector] of [
  ['Проекты', 'people', '.projects-people'],
  ['Люди', 'projects', '.people-projects'],
] as const) {
  test(`preserves wheel scrolling in the related directory list after refresh in ${sectionName}`, async () => {
    const { plannerId, project, person } = await seedLinks();
    const records = await seedPrimaryList(collection, Array.from({ length: 30 }, (_, index) => `Связь ${index + 1}`));
    const [changed] = await databaseClient.task.createManyAndReturn({ data: records.map(({ id }, index) => ({
      plannerId, title: `Связанная задача ${index + 1}`,
      projectId: collection === 'projects' ? id : project.id,
      ownerId: collection === 'people' ? id : person.id,
    })) });
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const list = page.locator(selector);
    const offset = await wheelDown(page, list);
    const oldRow = await list.getByRole('button').first().elementHandle();

    await databaseClient.task.update({
      where: { id: changed.id }, data: { description: 'Обновлённое описание', version: 2 },
    });
    await returnToTab(page);
    await oldRow.waitForElementState('hidden');
    expect(await list.evaluate(element => element.scrollTop)).toBe(offset);
  }, 30_000);
}

for (const [name, scrollport] of [['Проекты', '.projects-task-list'], ['Люди', '.people-related-tasks']]) {
  test(`keeps a related task focused and visible on refresh in ${name}`, async () => {
    const { plannerId, project, person } = await seedLinks();
    const links = { plannerId, projectId: project.id, ownerId: person.id };
    const task = await databaseClient.task.create({ data: { ...links, title: 'Альбом' } });
    await databaseClient.task.createMany({ data: Array.from({ length: 24 }, (_, index) => ({
      ...links, title: `Проверить книгу ${index + 1}`,
    })) });
    const page = await newPage();
    await openPlanner(page);
    await section(page, name);
    const button = page.locator(`${scrollport} [data-task="${task.id}"]`);
    await button.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await button.evaluate(element => element.matches(':focus-visible'))).toBe(true);

    const title = 'Ярлык альбома';
    await databaseClient.task.update({ where: { id: task.id }, data: { title, version: 2 } });
    await returnToTab(page);
    await button.getByText(title, { exact: true }).waitFor();
    expect(await button.evaluate(element => element.matches(':focus-visible'))).toBe(true);
    expect(await isVisibleInScrollport(button, scrollport)).toBe(true);
    await page.keyboard.press('Enter');
    const card = page.locator('#task-card');
    const close = card.getByRole('button', { name: 'Закрыть карточку' });
    await card.getByRole('heading', { name: title, exact: true }).waitFor();
    expect(await close.evaluate(element => element === document.activeElement)).toBe(true);

    const finalTitle = 'Ярлык обновлён';
    await databaseClient.task.update({ where: { id: task.id }, data: { title: finalTitle, version: 3 } });
    await returnToTab(page);
    await card.getByRole('heading', { name: finalTitle, exact: true }).waitFor();
    expect(await close.evaluate(element => element === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await card.waitFor({ state: 'hidden' });

    await button.focus();
    await databaseClient.task.delete({ where: { id: task.id } });
    await returnToTab(page);
    await button.waitFor({ state: 'detached' });
    const selected = page.locator('.records-index [aria-pressed="true"]');
    expect(await selected.evaluate(element => element.matches(':focus-visible'))).toBe(true);
  }, 30_000);
}

test('keeps the related person and project buttons focused as names refresh', async () => {
  const { plannerId, project, person } = await seedLinks();
  await databaseClient.task.create({ data: {
    plannerId, title: 'Связать проект и человека', projectId: project.id, ownerId: person.id,
  } });
  const [projects, people] = await Promise.all([newPage(), newPage()]);
  await Promise.all([openPlanner(projects), openPlanner(people)]);
  await Promise.all([section(projects, 'Проекты'), section(people, 'Люди')]);
  const personName = 'Тамара Сергеевна';
  const projectName = 'Общий проект';
  const actions = [
    { page: projects, list: '.projects-people', original: person.name, renamed: personName },
    { page: people, list: '.people-projects', original: project.title, renamed: projectName },
  ];
  for (const { page, list, original } of actions) {
    const link = page.locator(list).getByRole('button', { name: original, exact: true });
    await link.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await link.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  }
  await Promise.all([
    databaseClient.person.update({ where: { id: person.id }, data: { name: personName, version: 2 } }),
    databaseClient.project.update({ where: { id: project.id }, data: { title: projectName, version: 2 } }),
  ]);
  const focused = [];
  for (const { page, list, renamed } of actions) {
    await returnToTab(page);
    const link = page.locator(list).getByRole('button', { name: renamed, exact: true });
    await link.waitFor();
    focused.push(await link.evaluate(button => button.matches(':focus-visible')));
  }
  expect(focused).toEqual([true, true]);
  for (const { page, renamed } of actions) {
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: renamed, exact: true }).waitFor();
  }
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
  await stale.getByRole('button', { name: 'Использовать актуальную версию' }).click();
  expect(await stale.getByLabel('Имя').inputValue()).toBe('Новое имя');
  expect(await stale.getByLabel('Роль').inputValue()).toBe('Мой черновик');
  await stale.locator('.people-avatar-trigger img[src$="ganesha-soft.png"]').waitFor();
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


for (const failedRead of [false, true]) {
  test(failedRead ? 'confirmed person deletion keeps stale tasks read-only until the snapshot comes back'
    : 'project deletion waits for the new task version before closing the dialog', async () => {
    const { plannerId, project, person } = await seedLinks();
    const task = await databaseClient.task.create({
      data: { plannerId, title: 'Задача со связями', projectId: project.id, ownerId: person.id },
    });
    const page = await newPage();
    await openPlanner(page);
    await section(page, failedRead ? 'Люди' : 'Проекты');

    const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
    const changed = await page.request.patch(taskUrl, {
      headers: { 'If-Match': '"1"' }, data: { description: 'Правка в другом профиле' },
    });
    expect(changed.status()).toBe(200);

    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    await page.route('**/api/planner', async route => {
      readStarted.resolve();
      await releaseRead.promise;
      if (failedRead) await route.abort();
      else await route.continue();
    }, { times: 1 });

    const action = failedRead ? 'Удалить человека' : 'Удалить проект';
    await page.getByRole('button', { name: action, exact: true }).click();
    const confirm = page.getByRole('dialog', { name: new RegExp(action) });
    const submit = confirm.getByRole('button', { name: 'Удалить', exact: true });
    let deletes = 0;
    page.on('request', request => { if (request.method() === 'DELETE') deletes++; });

    try {
      await submit.click();
      await readStarted.promise;
      expect(await confirm.isVisible()).toBe(true);
      expect(await submit.isDisabled()).toBe(true);
    } finally {
      releaseRead.resolve();
    }
    await confirm.waitFor({ state: 'hidden' });
    await page.getByText(failedRead ? 'Человек удалён' : 'Проект удалён', { exact: true }).waitFor();
    await section(page, 'Задачи');
    await page.locator('.tasks-list').getByText(task.title, { exact: true }).click();

    if (failedRead) {
      const retry = page.getByRole('button', { name: 'Повторить загрузку' });
      await retry.waitFor();
      const nextRead = Promise.withResolvers<void>();
      await page.route('**/api/planner', async route => {
        nextRead.resolve();
        await route.abort();
      }, { times: 1 });
      await page.getByRole('button', { name: 'Редактировать задачу', exact: true }).click();
      await nextRead.promise;
      expect(await page.getByRole('dialog', { name: 'Редактировать задачу' }).isVisible()).toBe(false);
      await retry.click();
      await page.locator('#planner-load').waitFor({ state: 'hidden' });
    }

    const editor = await editTask(page);
    expect(await editor.getByLabel('Проект', { exact: true }).inputValue()).toBe(failedRead ? project.id : '');
    expect(await editor.getByLabel('Ответственный', { exact: true }).inputValue()).toBe(failedRead ? '' : person.id);
    expect(await editor.getByLabel('Описание').inputValue()).toBe('Правка в другом профиле');
    await editor.getByLabel('Название').fill('Задача после удаления связи');
    const saved = page.waitForResponse(response => response.url() === taskUrl && response.request().method() === 'PATCH');
    await editor.getByRole('button', { name: 'Сохранить' }).click();
    expect((await saved).status()).toBe(200);
    await editor.waitFor({ state: 'hidden' });
    expect(deletes).toBe(1);
    expect(await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      title: 'Задача после удаления связи', description: 'Правка в другом профиле', version: 4,
      projectId: failedRead ? project.id : null, ownerId: failedRead ? null : person.id,
    });
  }, 30_000);
}

test('retrying a lost project deletion keeps its task read-only until a fresh snapshot arrives', async () => {
  const { plannerId, project } = await seedLinks();
  const task = await databaseClient.task.create({
    data: { plannerId, title: 'Задача после потерянного ответа', projectId: project.id },
  });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  await page.getByRole('button', { name: 'Удалить проект', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: /Удалить проект/ });
  const submit = confirm.getByRole('button', { name: 'Удалить', exact: true });

  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  await page.route('**/api/planner', async route => {
    reads++;
    if (reads === 2) return route.abort();
    if (reads > 2) return route.continue();
    const snapshot = await route.fetch();
    captured.resolve();
    await release.promise;
    await route.fulfill({ response: snapshot, headers: { ...snapshot.headers(), 'x-test-snapshot': 'pre-delete' } });
  });

  const projectUrl = new URL('/api/projects/' + project.id, server.url).href;
  await page.route(projectUrl, async route => {
    const deleted = await route.fetch();
    expect(deleted.status()).toBe(204);
    await route.abort();
  }, { times: 1 });

  try {
    await returnToTab(page);
    await captured.promise;
    await submit.click();
    await confirm.getByRole('alert').waitFor();

    const rejected = page.waitForResponse(projectUrl);
    await submit.click();
    const conflict = await rejected;
    expect(conflict.status()).toBe(412);
    expect((await conflict.json()).current).toBeNull();
    await confirm.getByText('Запись удалена или недоступна.', { exact: true }).waitFor();
    expect(await submit.isDisabled()).toBe(true);

    const stale = page.waitForResponse(response => response.headers()['x-test-snapshot'] === 'pre-delete');
    release.resolve();
    await (await stale).finished();
    await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

    await confirm.getByRole('button', { name: 'Отмена', exact: true }).click();
    await page.getByText('Проектов пока нет.', { exact: true }).waitFor();
    expect(await page.getByText('Проект удалён', { exact: true }).isVisible()).toBe(false);
    await section(page, 'Задачи');
    await page.locator('.tasks-list').getByText(task.title, { exact: true }).waitFor();

    await page.getByRole('button', { name: 'Редактировать задачу', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Редактировать задачу' });
    expect(await editor.isVisible()).toBe(false);
    await page.locator('#planner-load').waitFor({ state: 'hidden' });

    await editTask(page);
    expect(await editor.getByLabel('Проект', { exact: true }).inputValue()).toBe('');
    await editor.getByLabel('Описание').fill('Сохранено после обновления');
    await editor.getByRole('button', { name: 'Сохранить' }).click();
    await editor.waitFor({ state: 'hidden' });
    expect(await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      projectId: null, version: 3, description: 'Сохранено после обновления',
    });
  } finally {
    release.resolve();
  }
}, 30_000);


test('a directory edit conflict preserves the draft when its linked record was deleted', async () => {
  const { plannerId, person } = await seedLinks();
  await databaseClient.task.create({ data: { plannerId, title: 'Задача без прежнего ответственного', ownerId: person.id } });
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Люди');
  const form = await openDirectoryEditor(page, 'Редактировать человека');
  await form.getByLabel('Роль').fill('Незавершённая правка');

  const personUrl = new URL('/api/people/' + person.id, server.url).href;
  expect((await page.request.delete(personUrl, { headers: { 'If-Match': '"1"' } })).status()).toBe(204);
  await page.route('**/api/planner', route => route.abort(), { times: 1 });

  const rejected = page.waitForResponse(personUrl);
  await form.getByRole('button', { name: 'Сохранить' }).click();
  expect((await rejected).status()).toBe(412);
  await form.getByText('Запись удалена или недоступна.', { exact: true }).waitFor();
  expect(await form.getByLabel('Роль').inputValue()).toBe('Незавершённая правка');
  expect(await form.getByRole('button', { name: 'Сохранить' }).isDisabled()).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Выйти без сохранения' }).press('Enter');
  await form.waitFor({ state: 'hidden' });
  const list = page.getByRole('region', { name: 'Список людей' });
  expect(await list.evaluate(region => region.matches(':focus-visible'))).toBe(true);

  await section(page, 'Задачи');
  await page.getByRole('button', { name: 'Редактировать задачу', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Редактировать задачу' });
  expect(await editor.isVisible()).toBe(false);
  await page.locator('#planner-load').waitFor({ state: 'hidden' });
  await editTask(page);
  expect(await editor.getByLabel('Ответственный', { exact: true }).inputValue()).toBe('');
}, 30_000);

test('a deleted directory creation receipt keeps its linked task read-only pending refresh', async () => {
  const task = await seedTask('Задача при повторе создания проекта');
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Проекты');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  const form = page.getByRole('form', { name: 'Новый проект' });
  const title = 'Проект с потерянным ответом';
  await form.getByLabel('Название').fill(title);

  const created = Promise.withResolvers<string>();
  await page.route('**/api/projects', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    created.resolve((await response.json()).id);
    await route.abort();
  }, { times: 1 });
  await form.getByRole('button', { name: 'Создать' }).click();
  const retry = form.getByRole('button', { name: 'Повторить сохранение' });
  await retry.waitFor();

  const projectId = await created.promise;
  const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
  expect((await page.request.patch(taskUrl, {
    headers: { 'If-Match': '"1"' }, data: { projectId },
  })).status()).toBe(200);
  await returnToTab(page);
  await page.locator('.projects-list').getByText(title, { exact: true }).waitFor();

  const projectUrl = new URL('/api/projects/' + projectId, server.url).href;
  expect((await page.request.delete(projectUrl, { headers: { 'If-Match': '"1"' } })).status()).toBe(204);
  await page.route('**/api/planner', route => route.abort(), { times: 1 });
  const replay = page.waitForResponse('**/api/projects');
  await retry.click();
  expect((await replay).status()).toBe(410);
  await form.waitFor({ state: 'hidden' });
  await page.getByText('Запись была сохранена, а затем удалена.', { exact: true }).waitFor();
  await page.getByText('Проектов пока нет.', { exact: true }).waitFor();

  await section(page, 'Задачи');
  await page.getByRole('button', { name: 'Редактировать задачу', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Редактировать задачу' });
  expect(await editor.isVisible()).toBe(false);
  await page.locator('#planner-load').waitFor({ state: 'hidden' });
  await editTask(page);
  expect(await editor.getByLabel('Проект', { exact: true }).inputValue()).toBe('');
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

test('deleted original links do not block saving only the task description', async () => {
  const { plannerId, project, person } = await seedLinks('Исходный проект', 'Исходный ответственный');
  const task = await databaseClient.task.create({ data: {
    plannerId, title: 'Задача со сменой связей', projectId: project.id, ownerId: person.id,
  } });
  const first = await newPage();
  const second = await newPage();
  await openPlanner(first);
  await section(first, 'Задачи');
  const editor = await editTask(first);
  const description = editor.getByLabel('Описание');
  const projectSelect = editor.getByLabel('Проект', { exact: true });
  const ownerSelect = editor.getByLabel('Ответственный', { exact: true });
  const save = editor.getByRole('button', { name: 'Сохранить' });
  const draft = { description: 'Описание из черновика' };
  await description.fill(draft.description);

  const { project: replacementProject, person: replacementOwner } = await seedLinks('Новый проект', 'Новый ответственный');
  const taskUrl = new URL('/api/tasks/' + task.id, server.url).href;
  const removedProject = await second.request.delete(new URL('/api/projects/' + project.id, server.url).href, {
    headers: { 'If-Match': '"1"' },
  });
  expect(removedProject.status()).toBe(204);
  const removedOwner = await second.request.delete(new URL('/api/people/' + person.id, server.url).href, {
    headers: { 'If-Match': '"1"' },
  });
  expect(removedOwner.status()).toBe(204);
  const links = { projectId: replacementProject.id, ownerId: replacementOwner.id };
  const reassigned = await second.request.patch(taskUrl, { headers: { 'If-Match': '"3"' }, data: links });
  expect(reassigned.status()).toBe(200);
  await returnToTab(first);
  await projectSelect.locator('option').filter({ hasText: 'Новый проект' }).waitFor({ state: 'attached' });
  await ownerSelect.locator('option').filter({ hasText: 'Новый ответственный' }).waitFor({ state: 'attached' });
  expect(await projectSelect.inputValue()).toBe(project.id);
  expect(await ownerSelect.inputValue()).toBe(person.id);

  const waitForPatch = () => first.waitForResponse(response =>
    response.url() === taskUrl && response.request().method() === 'PATCH');
  const [conflict] = await Promise.all([waitForPatch(), save.click()]);
  expect(conflict.status()).toBe(412);
  expect(conflict.request().headers()['if-match']).toBe('"1"');
  expect(conflict.request().postDataJSON()).toEqual(draft);

  await editor.getByText('Актуальная запись', { exact: true }).click();
  await editor.getByRole('button', { name: 'Использовать актуальную версию' }).click();
  expect(await description.inputValue()).toBe(draft.description);
  expect(await projectSelect.inputValue()).toBe(links.projectId);
  expect(await ownerSelect.inputValue()).toBe(links.ownerId);

  const [saved] = await Promise.all([waitForPatch(), save.click()]);
  expect(saved.status()).toBe(200);
  expect(saved.request().headers()['if-match']).toBe('"4"');
  expect(saved.request().postDataJSON()).toEqual(draft);
  await editor.waitFor({ state: 'hidden' });
  expect(await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } }))
    .toMatchObject({ version: 5, ...draft, ...links });
}, 30_000);

const beforeMidnight = new Date('2026-11-28T16:59:58Z');
const afterMidnight = new Date('2026-11-28T17:00:02Z');

function pickCard(page: Page, side: 'левую' | 'среднюю' | 'правую') {
  return page.getByRole('button', { name: 'Выбрать ' + side + ' карту', exact: true });
}

async function chooseCard(page: Page, side: 'левую' | 'среднюю' | 'правую') {
  const [result] = await Promise.all([page.waitForResponse('**/api/daily-card'), pickCard(page, side).click()]);
  expect(result.status()).toBe(200);
  return await result.json() as { date: string; cardId: string };
}

test('the deck explains how to draw with keyboard or mouse and sizes the card for each screen', async () => {
  const desktop = await newPage();
  const phone = await newPage(true);
  await desktop.setViewportSize({ width: 1440, height: 900 });
  await phone.setViewportSize({ width: 430, height: 932 });
  await openPlanner(desktop);

  const deck = desktop.getByRole('group', { name: 'Колода «Сто образов дня»' });
  expect(await deck.getAttribute('aria-describedby')).toBe('deck-draw-hint');
  const hint = desktop.locator('#deck-draw-hint');
  const middle = pickCard(desktop, 'среднюю');
  await hint.waitFor({ state: 'hidden' });
  await middle.hover();
  await hint.waitFor();
  expect(await hint.innerText()).toContain('почувствуй ответ на свой вопрос внутри себя');
  await desktop.mouse.move(0, 0);
  await hint.waitFor({ state: 'hidden' });

  await pickCard(desktop, 'левую').focus();
  await desktop.keyboard.press('Tab');
  expect(await middle.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await hint.waitFor();

  const release = Promise.withResolvers<void>();
  await desktop.route('**/api/daily-card', async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await desktop.keyboard.press('Enter');
    await desktop.getByText('Открываем карту…', { exact: true }).waitFor();
    expect(await hint.isVisible()).toBe(false);
  } finally {
    release.resolve();
  }

  await desktop.getByRole('dialog', { name: 'Метафорическая карта' }).waitFor();
  await openPlanner(phone);
  await phone.getByRole('button', { name: /Открыть карту дня/ }).tap();

  for (const [page, thumbnailWidth, dialogWidth] of [[desktop, 200, 560], [phone, 68.64, 384]] as const) {
    const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
    await dialog.waitFor();
    expect((await dialog.boundingBox())?.width).toBe(dialogWidth);
    await page.getByRole('button', { name: 'Закрыть карту' }).click();
    const thumbnail = page.getByRole('button', { name: /Открыть карту дня/ });
    expect(await thumbnail.evaluate(button => parseFloat(getComputedStyle(button).inlineSize)))
      .toBeCloseTo(thumbnailWidth, 1);
  }
}, 30_000);

test('a failed daily card can be retried from the same card back with Enter', async () => {
  const page = await newPage();
  await openPlanner(page);
  const middle = pickCard(page, 'среднюю');
  const release = Promise.withResolvers<void>();
  const positions: number[] = [];
  await page.route('**/api/daily-card', async route => {
    positions.push(route.request().postDataJSON().position);
    if (positions.length === 1) {
      await release.promise;
      await route.abort();
    } else {
      await route.continue();
    }
  });

  await pickCard(page, 'левую').focus();
  await page.keyboard.press('Tab');
  expect(await middle.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  try {
    await Promise.all([page.waitForRequest('**/api/daily-card'), page.keyboard.press('Enter')]);
    await page.getByText('Открываем карту…', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
  } finally {
    release.resolve();
  }

  await page.getByText('Не удалось связаться с сервером ежедневника.', { exact: true }).waitFor();
  expect(positions).toEqual([1]);
  expect(await middle.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Метафорическая карта' }).waitFor();
  expect(positions).toEqual([1, 1]);
}, 30_000);

test.each(['catalog ready', 'catalog pending', 'month picker', 'catalog unavailable'] as const)(
  'a snapshot confirms a lost daily card response with %s', async scenario => {
    const page = await newPage();
    await openPlanner(page);
    const saved = Promise.withResolvers<string>();
    const releasePost = Promise.withResolvers<void>();
    const releaseCatalog = Promise.withResolvers<void>();
    let posts = 0;
    await page.route('**/api/daily-card', async route => {
      ++posts;
      const response = await route.fetch();
      saved.resolve((await response.json()).cardId);
      await releasePost.promise;
      await route.abort();
    });
    await page.route('**/cards.json', async route => {
      await releaseCatalog.promise;
      if (scenario === 'catalog unavailable') await route.abort();
      else await route.continue();
    });

    const thumbnail = page.locator('.deck-daily-card');
    const status = page.locator('#deck-status');
    const month = page.getByRole('combobox', { name: 'Месяц' });
    try {
      await pickCard(page, 'среднюю').press('Enter');
      const cardId = await saved.promise;
      const [snapshot] = await Promise.all([
        page.waitForResponse('**/api/planner'), page.waitForRequest('**/cards.json'), returnToTab(page),
      ]);
      expect((await snapshot.json()).dailyCardId).toBe(cardId);
      if (scenario === 'catalog ready' || scenario === 'catalog unavailable') {
        releaseCatalog.resolve();
        if (scenario === 'catalog ready') await thumbnail.waitFor();
        else await page.getByText('Не удалось загрузить колоду. Обновите страницу.').waitFor();
      }
      releasePost.resolve();
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('.calendar-deck button')!.disabled);
      if (scenario === 'month picker') {
        await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
        await month.selectOption({ label: 'Декабрь' });
      }
      releaseCatalog.resolve();
      if (scenario === 'catalog unavailable') {
        expect(await status.innerText()).toBe('Не удалось загрузить колоду. Обновите страницу.');
      } else {
        await thumbnail.waitFor();
        expect(await status.textContent()).toBe('');
        expect(await thumbnail.getAttribute('data-card')).toBe(cardId);
        if (scenario === 'month picker') {
          expect(await month.evaluate(field => field === document.activeElement)).toBe(true);
          expect(await month.inputValue()).toBe('11');
        } else {
          expect(await thumbnail.evaluate(button => button.matches(':focus-visible'))).toBe(true);
          await page.keyboard.press('Enter');
          await page.getByRole('dialog', { name: 'Метафорическая карта' }).waitFor();
        }
      }
      expect(posts).toBe(1);
    } finally {
      releaseCatalog.resolve();
      releasePost.resolve();
    }
  }, 30_000,
);

test('a confirmed daily card reports a missing catalog entry', async () => {
  const page = await newPage();
  await openPlanner(page);
  await page.route('**/cards.json', route => route.fulfill({ json: [] }));
  const picked = await chooseCard(page, 'левую');
  expect(picked.date).toBe(today);
  await page.getByText('Карты нет в каталоге.', { exact: true }).waitFor();
}, 30_000);

test('a later snapshot clears the daily card error when the catalog is already loaded', async () => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  await chooseCard(page, 'правую');
  const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
  await dialog.waitFor();
  serverTime = afterMidnight;
  await page.clock.runFor(4000);
  await dialog.waitFor({ state: 'hidden' });

  await page.route('**/api/daily-card', async route => {
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  }, { times: 1 });
  await pickCard(page, 'среднюю').press('Enter');
  await page.getByText('Не удалось связаться с сервером ежедневника.').waitFor();
  await returnToTab(page);
  const thumbnail = page.getByRole('button', { name: /Открыть карту дня/ });
  await thumbnail.waitFor();
  expect(await page.locator('#deck-status').textContent()).toBe('');
  expect(await thumbnail.evaluate(button => button.matches(':focus-visible'))).toBe(true);
}, 30_000);

test('a failed daily card preserves the month chosen while the request was pending', async () => {
  const page = await newPage();
  await openPlanner(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/daily-card', async route => {
    await release.promise;
    await route.abort();
  }, { times: 1 });

  try {
    await Promise.all([page.waitForRequest('**/api/daily-card'), pickCard(page, 'среднюю').press('Enter')]);
    await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
    const jump = page.getByRole('dialog', { name: 'Выбрать месяц и год' });
    await jump.getByRole('combobox', { name: 'Месяц' }).selectOption({ label: 'Декабрь' });
    await jump.getByRole('button', { name: 'Показать' }).press('Enter');
  } finally {
    release.resolve();
  }

  await page.getByText('Не удалось связаться с сервером ежедневника.', { exact: true }).waitFor();
  const december = page.getByRole('button', { name: 'Декабрь 2026', exact: true });
  expect(await december.evaluate(button => button === document.activeElement)).toBe(true);
}, 30_000);

test('different picks in two profiles open one saved illustration and story', async () => {
  const phone = await newPage(true);
  const desktop = await newPage();
  await Promise.all([openPlanner(phone), openPlanner(desktop)]);
  const [a, b] = await Promise.all([chooseCard(phone, 'левую'), chooseCard(desktop, 'правую')]);
  expect(a).toEqual(b);
  expect(a.date).toBe(today);

  async function shownCard(page: Page) {
    const picture = page.locator('#deck-viewer[data-revealed="true"] img');
    await picture.waitFor();
    const artwork = await picture.getAttribute('src');
    await page.locator('#deck-viewer').click();
    const story = page.locator('#deck-card-story');
    await story.waitFor();
    return { artwork, story: await story.innerText() };
  }
  const [phoneCard, desktopCard] = await Promise.all([shownCard(phone), shownCard(desktop)]);
  expect(phoneCard).toEqual(desktopCard);
  expect(phoneCard.artwork).toContain('/assets/metaphor-cards/');
  expect(phoneCard.story.length).toBeGreaterThan(0);
  expect(await databaseClient.dailyCard.findMany({ select: { cardId: true } })).toEqual([{ cardId: a.cardId }]);
  await desktop.reload();
  await desktop.locator(`.deck-daily-card[data-card="${a.cardId}"]`).waitFor();
}, 30_000);

async function installBeforeMidnight(page: Page) {
  await page.clock.install({ time: new Date(beforeMidnight.getTime() - 60_000) });
  await page.clock.pauseAt(beforeMidnight);
}

test('open and sleeping profiles switch dates in Novosibirsk and can pick while viewing yesterday', async () => {
  serverTime = beforeMidnight;
  const active = await newPage();
  const sleeping = await newPage(true);
  await Promise.all([installBeforeMidnight(active), installBeforeMidnight(sleeping)]);
  const { id: plannerId } = await databaseClient.planner.findFirstOrThrow();
  await databaseClient.task.createMany({ data: [
    { plannerId, title: 'Дело 28 ноября', date: new Date(today) },
    { plannerId, title: 'Дело 29 ноября', date: new Date(date) },
  ] });
  await Promise.all([openPlanner(active), openPlanner(sleeping)]);
  await sleeping.locator(`.calendar-day[data-day="${today}"][aria-current="date"]`).waitFor();
  const oldCard = await chooseCard(active, 'среднюю');
  expect(oldCard.date).toBe(today);
  await active.getByRole('button', { name: 'Закрыть карту' }).click();
  for (const page of [active, sleeping]) {
    await section(page, 'Задачи');
    await page.getByText('Фильтры', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Просмотр задач' }).selectOption('today');
    await page.locator('.tasks-list').getByText('Дело 28 ноября').waitFor();
  }

  serverTime = afterMidnight;
  await active.clock.runFor(4000);
  await active.locator('.tasks-list').getByText('Дело 29 ноября').waitFor();
  expect(await active.locator('.tasks-list').getByText('Дело 28 ноября').count()).toBe(0);
  await returnToTab(sleeping);
  await sleeping.locator('.tasks-list').getByText('Дело 29 ноября').waitFor();
  expect(await sleeping.locator('.tasks-list').getByText('Дело 28 ноября').count()).toBe(0);
  await section(sleeping, 'Календарь');
  await sleeping.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
  await section(active, 'Календарь');
  await active.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
  await active.locator(`.calendar-day[data-day="${today}"]`).press('Enter');

  const newCard = await chooseCard(active, 'правую');
  expect(newCard.date).toBe(date);
  expect(await databaseClient.dailyCard.findMany({ orderBy: { date: 'asc' }, select: { date: true, cardId: true } }))
    .toEqual([{ date: new Date(today), cardId: oldCard.cardId }, { date: new Date(date), cardId: newCard.cardId }]);
  const fresh = await newPage();
  await openPlanner(fresh);
  await fresh.locator(`.deck-daily-card[data-card="${newCard.cardId}"]`).waitFor();
}, 30_000);

test('a delayed daily card leaves the month dialog and its focused selection in place', async () => {
  const page = await newPage();
  await openPlanner(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/daily-card', async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });

  try {
    await Promise.all([page.waitForRequest('**/api/daily-card'), pickCard(page, 'левую').press('Enter')]);
    await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
    const jump = page.getByRole('dialog', { name: 'Выбрать месяц и год', exact: true });
    const month = jump.getByRole('combobox', { name: 'Месяц' });
    await month.selectOption({ label: 'Декабрь' });
    expect(await month.evaluate(select => select === document.activeElement)).toBe(true);

    const delivered = page.waitForResponse('**/api/daily-card');
    release.resolve();
    const response = await delivered;
    expect(response.status()).toBe(200);
    const { cardId } = await response.json();
    const thumbnail = page.locator(`.deck-daily-card[data-card="${cardId}"]`);
    await thumbnail.waitFor();
    const viewer = page.getByRole('dialog', { name: 'Метафорическая карта' });
    expect(await viewer.isVisible()).toBe(false);
    expect(await month.evaluate(select => select === document.activeElement)).toBe(true);
    expect(await month.inputValue()).toBe('11');

    await jump.getByRole('button', { name: 'Показать' }).press('Enter');
    await page.getByRole('heading', { name: 'Декабрь 2026', exact: true }).waitFor();
    await thumbnail.press('Enter');
    await viewer.waitFor();
  } finally {
    release.resolve();
  }
}, 30_000);

test.each(['updated', 'offline', 'month picker'])('a failed draw precedes a delayed midnight snapshot with %s', async state => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  const draw = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  let posts = 0;
  await page.route('**/api/daily-card', async route => {
    if (++posts > 1) return route.continue();
    await draw.promise;
    await route.abort();
  });
  await page.route('**/api/planner', async route => {
    await read.promise;
    if (state === 'offline') await route.abort();
    else await route.continue();
  });

  const middle = pickCard(page, 'среднюю');
  const month = page.getByRole('combobox', { name: 'Месяц' });
  try {
    await Promise.all([page.waitForRequest('**/api/daily-card'), middle.press('Enter')]);
    serverTime = afterMidnight;
    await Promise.all([page.waitForRequest('**/api/planner'), page.clock.runFor(4000)]);
    if (state === 'month picker') {
      await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
      await month.selectOption({ label: 'Декабрь' });
    }
    draw.resolve();
    await page.getByText('Не удалось связаться с сервером ежедневника.', { exact: true }).waitFor();
    read.resolve();
    if (state === 'offline') await page.getByRole('button', { name: 'Повторить загрузку' }).waitFor();
    else await page.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
    await page.unroute('**/api/planner');

    if (state === 'month picker') {
      expect(await month.evaluate(field => field === document.activeElement)).toBe(true);
      expect(await month.inputValue()).toBe('11');
    } else {
      expect(await middle.isEnabled()).toBe(true);
      expect(await middle.evaluate(button => button.matches(':focus-visible'))).toBe(true);
      const [retry] = await Promise.all([page.waitForResponse('**/api/daily-card'), page.keyboard.press('Enter')]);
      expect(retry.request().postDataJSON()).toEqual({ position: 1 });
      const saved = await retry.json();
      expect(saved.date).toBe(date);
      const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
      await dialog.waitFor();
      const thumbnail = page.locator('.deck-daily-card');
      expect(await thumbnail.getAttribute('data-card')).toBe(saved.cardId);
      expect(await dialog.locator('.deck-picture img').getAttribute('src')).toBe(await thumbnail.locator('img').getAttribute('src'));
    }
    expect(posts).toBe(state === 'month picker' ? 1 : 2);
  } finally {
    draw.resolve();
    read.resolve();
  }
}, 30_000);

test.each(['unpicked', 'already picked', 'month picker'])('a delayed selection for yesterday crosses midnight with %s', async state => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const releaseToday = Promise.withResolvers<void>();
  let posts = 0;
  await page.route('**/api/daily-card', async route => {
    if (++posts > 1) {
      await releaseToday.promise;
      return route.continue();
    }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect((await response.json()).date).toBe(today);
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  });

  try {
    const middle = pickCard(page, 'среднюю');
    const month = page.getByRole('combobox', { name: 'Месяц' });
    const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
    const thumbnail = page.locator('.deck-daily-card');
    await middle.press('Enter');
    await held.promise;
    if (state === 'month picker') {
      await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
      await month.selectOption({ label: 'Декабрь' });
    }
    serverTime = afterMidnight;
    if (state === 'already picked') {
      const saved = await page.request.post(new URL('/api/daily-card', server.url).href, { data: { position: 2 } });
      expect((await saved.json()).date).toBe(date);
    }
    await page.clock.runFor(4000);
    await page.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
    if (state !== 'month picker') {
      const control = state === 'already picked' ? thumbnail : middle;
      await control.waitFor();
      expect(await control.evaluate(button => button.matches(':focus-visible'))).toBe(true);
      if (state === 'unpicked') {
        await Promise.all([page.waitForRequest('**/api/daily-card'), page.keyboard.press('Enter')]);
      } else {
        await page.keyboard.press('Enter');
        await dialog.waitFor();
      }
    }
    const reread = page.waitForResponse('**/api/planner');
    release.resolve();
    expect((await (await reread).json()).today).toBe(date);
    if (state === 'month picker') {
      expect(await month.evaluate(field => field === document.activeElement)).toBe(true);
      expect(await month.inputValue()).toBe('11');
      expect(await dialog.isVisible()).toBe(false);
    } else {
      if (state === 'unpicked') {
        expect(await middle.isDisabled()).toBe(true);
        expect(await dialog.isVisible()).toBe(false);
        await page.keyboard.press('Enter');
        releaseToday.resolve();
      }
      await dialog.waitFor();
      const saved = await databaseClient.dailyCard.findFirstOrThrow({ where: { date: new Date(date) } });
      expect(await thumbnail.getAttribute('data-card')).toBe(saved.cardId);
      const title = await dialog.locator('#deck-card-title').textContent();
      expect(await thumbnail.getAttribute('aria-label')).toBe(`Открыть карту дня «${title}»`);
    }
    expect(posts).toBe(state === 'unpicked' ? 2 : 1);
    expect(await databaseClient.dailyCard.count()).toBe(state === 'month picker' ? 1 : 2);
  } finally {
    release.resolve();
    releaseToday.resolve();
  }
}, 30_000);

test.each(['unpicked', 'picked by another client'] as const)(
  'closing yesterday’s card at midnight focuses today’s card control when %s', async state => {
    serverTime = beforeMidnight;
    const page = await newPage();
    await installBeforeMidnight(page);
    await openPlanner(page);
    await pickCard(page, 'среднюю').press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
    await dialog.waitFor();

    serverTime = afterMidnight;
    let nextControl = pickCard(page, 'левую');
    if (state === 'picked by another client') {
      const result = await page.request.post(new URL('/api/daily-card', server.url).href, { data: { position: 0 } });
      expect(result.status()).toBe(200);
      const { cardId } = await result.json();
      nextControl = page.locator(`.deck-daily-card[data-card="${cardId}"]`);
    }
    await page.clock.runFor(4000);
    await dialog.waitFor({ state: 'hidden' });
    await nextControl.waitFor();
    expect(await nextControl.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    await dialog.waitFor();
  }, 30_000,
);

test('midnight moves focus from yesterday’s closed thumbnail to a card back', async () => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  await pickCard(page, 'среднюю').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const thumbnail = page.getByRole('button', { name: /Открыть карту дня/ });
  expect(await thumbnail.evaluate(button => button.matches(':focus-visible'))).toBe(true);

  serverTime = afterMidnight;
  await page.clock.runFor(4000);
  const back = pickCard(page, 'левую');
  await back.waitFor();
  expect(await back.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await page.keyboard.press('Enter');
  await dialog.waitFor();
}, 30_000);

test.each(['deck', 'month picker'] as const)(
  'a remote daily card respects keyboard focus in the %s when its catalog arrives', async focused => {
    const page = await newPage();
    await openPlanner(page);
    await pickCard(page, 'левую').press('Tab');
    expect(await pickCard(page, 'среднюю').evaluate(button => button.matches(':focus-visible'))).toBe(true);
    const result = await page.request.post(new URL('/api/daily-card', server.url).href, { data: { position: 2 } });
    expect(result.status()).toBe(200);

    const release = Promise.withResolvers<void>();
    await page.route('**/cards.json', async route => {
      await release.promise;
      await route.continue();
    });
    const month = page.getByRole('combobox', { name: 'Месяц' });
    try {
      await Promise.all([page.waitForRequest('**/cards.json'), returnToTab(page)]);
      if (focused === 'month picker') {
        await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
        await month.selectOption({ label: 'Декабрь' });
      }
    } finally {
      release.resolve();
    }
    const thumbnail = page.locator('.deck-daily-card');
    await thumbnail.waitFor();
    if (focused === 'month picker') {
      expect(await month.evaluate(field => field === document.activeElement)).toBe(true);
      expect(await month.inputValue()).toBe('11');
    } else {
      expect(await thumbnail.evaluate(button => button.matches(':focus-visible'))).toBe(true);
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: 'Метафорическая карта' }).waitFor();
    }
  }, 30_000,
);

test.each(['deck', 'month picker'])('midnight keeps focus in the %s while yesterday’s catalog loads', async focused => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  await pickCard(page, 'левую').press('Tab');
  const middle = pickCard(page, 'среднюю');
  expect(await middle.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  const result = await page.request.post(new URL('/api/daily-card', server.url).href, { data: { position: 2 } });
  expect((await result.json()).date).toBe(today);

  const release = Promise.withResolvers<void>();
  await page.route('**/cards.json', async route => {
    await release.promise;
    await route.continue();
  });
  try {
    await Promise.all([page.waitForRequest('**/cards.json'), returnToTab(page)]);
    await middle.waitFor({ state: 'hidden' });
    const month = page.getByRole('combobox', { name: 'Месяц' });
    if (focused === 'month picker') {
      await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
      await month.selectOption({ label: 'Декабрь' });
    }
    serverTime = afterMidnight;
    await page.clock.runFor(4000);
    await page.locator('.calendar-deck').waitFor();
    const target = focused === 'month picker' ? month : middle;
    expect(await target.evaluate(control => control.matches(':focus-visible'))).toBe(true);

    const catalog = page.waitForResponse('**/cards.json');
    release.resolve();
    await (await catalog).finished();
    await page.clock.runFor(32);
    const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
    expect(await dialog.isVisible()).toBe(false);
    expect(await target.evaluate(control => control.matches(':focus-visible'))).toBe(true);
    if (focused === 'month picker') {
      expect(await month.inputValue()).toBe('11');
      return;
    }
    const [draw] = await Promise.all([page.waitForResponse('**/api/daily-card'), page.keyboard.press('Enter')]);
    expect((await draw.json()).date).toBe(date);
    await dialog.waitFor();
  } finally {
    release.resolve();
  }
}, 30_000);

test('yesterday’s catalog failure preserves today’s failed card draw message', async () => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  const result = await page.request.post(new URL('/api/daily-card', server.url).href, { data: { position: 0 } });
  expect((await result.json()).date).toBe(today);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/daily-card', route => route.abort());
  await page.route('**/cards.json', async route => {
    await release.promise;
    await route.fulfill({ status: 503, body: '' });
  });
  try {
    await Promise.all([page.waitForRequest('**/cards.json'), openPlanner(page)]);
    serverTime = afterMidnight;
    await page.clock.runFor(4000);
    await pickCard(page, 'среднюю').press('Enter');
    const error = page.getByText('Не удалось связаться с сервером ежедневника.', { exact: true });
    await error.waitFor();

    const catalog = page.waitForResponse('**/cards.json');
    release.resolve();
    await (await catalog).finished();
    await page.clock.runFor(32);
    expect(await error.isVisible()).toBe(true);
  } finally {
    release.resolve();
  }
}, 30_000);

test('closing the card with Escape lets the month picker keep focus across midnight', async () => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  await pickCard(page, 'правую').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Метафорическая карта' });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const thumbnail = page.getByRole('button', { name: /Открыть карту дня/ });
  expect(await thumbnail.evaluate(button => button === document.activeElement)).toBe(true);

  await page.getByRole('button', { name: 'Ноябрь 2026', exact: true }).press('Enter');
  const month = page.getByRole('combobox', { name: 'Месяц' });
  await month.selectOption({ label: 'Декабрь' });
  serverTime = afterMidnight;
  await page.clock.runFor(4000);
  await page.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
  expect(await month.evaluate(field => field === document.activeElement)).toBe(true);
  expect(await month.inputValue()).toBe('11');
}, 30_000);

test('the open planner retries a failed midnight refresh after a task is saved', async () => {
  serverTime = beforeMidnight;
  const page = await newPage();
  await installBeforeMidnight(page);
  await openPlanner(page);
  const yesterday = page.locator(`.calendar-day[data-day="${today}"][aria-current="date"]`);
  await yesterday.waitFor();

  let online = false;
  let reads = 0;
  await page.route('**/api/planner', async route => {
    ++reads;
    if (online) await route.continue();
    else await route.abort();
  });

  serverTime = afterMidnight;
  await page.clock.runFor(4000);
  const retry = page.getByRole('button', { name: 'Повторить загрузку' });
  await retry.waitFor();
  await page.clock.runFor(5000);
  expect(reads).toBe(1);

  online = true;
  const form = await openTaskForm(page, 'Задача после полуночи');
  await form.getByRole('button', { name: 'Создать' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.getByText('Задача сохранена', { exact: true }).waitFor();
  expect(await retry.isVisible()).toBe(true);
  await section(page, 'Календарь');
  await yesterday.waitFor();

  await page.clock.runFor(30_000);
  await page.locator(`.calendar-day[data-day="${date}"][aria-current="date"]`).waitFor();
  await page.locator('#planner-load').waitFor({ state: 'hidden' });
  expect(reads).toBe(2);
}, 30_000);

test('adopting a current project version rebases visible fields and lets the user restore its old name', async () => {
  const { project } = await seedLinks('Старое название', 'Участник');
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  await Promise.all([section(first, 'Проекты'), section(second, 'Проекты')]);
  const draft = await openDirectoryEditor(second, 'Редактировать проект');
  await draft.getByLabel('Описание').fill('Моё описание');
  const change = await openDirectoryEditor(first, 'Редактировать проект');
  await change.getByLabel('Название').fill('Название из первого профиля');
  await change.getByRole('button', { name: 'Сохранить' }).click();
  await change.waitFor({ state: 'hidden' });

  await draft.getByRole('button', { name: 'Сохранить' }).click();
  await draft.getByText('Актуальная запись', { exact: true }).click();
  await draft.getByRole('button', { name: 'Использовать актуальную версию' }).click();
  expect(await draft.getByLabel('Название').inputValue()).toBe('Название из первого профиля');
  expect(await draft.getByLabel('Описание').inputValue()).toBe('Моё описание');
  await draft.getByLabel('Название').fill('Старое название');
  await draft.getByRole('button', { name: 'Сохранить' }).click();
  await draft.waitFor({ state: 'hidden' });
  expect(await databaseClient.project.findUniqueOrThrow({ where: { id: project.id } }))
    .toMatchObject({ title: 'Старое название', description: 'Моё описание', version: 3 });
}, 30_000);

test('a task conflict shows unknown reference IDs then resolves names and keeps local tags on rebase', async () => {
  const task = await seedTask('Задача со свежими связями');
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  await section(first, 'Задачи');
  const form = await editTask(first);
  await form.getByLabel('Метки через запятую').fill('мой тег, важное');
  const release = Promise.withResolvers<void>();
  await first.route('**/api/planner', async route => {
    await release.promise;
    await route.continue();
  });

  try {
    await createDirectoryEntry(second, 'project', 'Свежий проект');
    await createDirectoryEntry(second, 'person', 'Свежий ответственный');
    const project = await databaseClient.project.findFirstOrThrow({ where: { title: 'Свежий проект' } });
    const owner = await databaseClient.person.findFirstOrThrow({ where: { name: 'Свежий ответственный' } });
    const patch = await second.request.patch(new URL('/api/tasks/' + task.id, server.url).href, {
      headers: { 'If-Match': '"1"' },
      data: { projectId: project.id, ownerId: owner.id, description: 'Свежий текст' },
    });
    expect(patch.status()).toBe(200);

    await form.getByRole('button', { name: 'Сохранить' }).click();
    await form.getByText('Актуальная запись', { exact: true }).click();
    const values = form.locator('.entry-current dd');
    expect(await values.allTextContents()).toContain(project.id);
    expect(await values.allTextContents()).toContain(owner.id);
    release.resolve();
    await form.locator('.entry-current').getByText('Свежий проект', { exact: true }).waitFor();
    await form.locator('.entry-current').getByText('Свежий ответственный', { exact: true }).waitFor();
    expect(await form.getByLabel('Метки через запятую').inputValue()).toBe('мой тег, важное');

    await form.getByRole('button', { name: 'Использовать актуальную версию' }).click();
    expect(await form.getByLabel('Описание').inputValue()).toBe('Свежий текст');
    expect(await form.getByLabel('Проект', { exact: true }).inputValue()).toBe(project.id);
    expect(await form.getByLabel('Ответственный', { exact: true }).inputValue()).toBe(owner.id);
    await form.getByLabel('Метки через запятую').fill('');
    await form.getByRole('button', { name: 'Отмена', exact: true }).click();
    await form.waitFor({ state: 'hidden' });
    expect(await first.getByRole('dialog', { name: 'Несохранённые изменения' }).isVisible()).toBe(false);
  } finally {
    release.resolve();
  }
}, 30_000);

test('a task rebase preserves server title and tags when only the description changes', async () => {
  const task = await seedTask('Задача с метками из API');
  const page = await newPage();
  await openPlanner(page);
  await section(page, 'Задачи');
  const form = await editTask(page);
  const description = 'Уточнение из черновика';
  await form.getByLabel('Описание').fill(description);

  const title = 'План\nРепетиция';
  const tags = ['План, этап 1', 'срочно', 'срочно'];
  const url = new URL('/api/tasks/' + task.id, server.url).href;
  const remote = await page.request.patch(url, { headers: { 'If-Match': '"1"' }, data: { title, tags } });
  expect(remote.status()).toBe(200);

  const save = form.getByRole('button', { name: 'Сохранить', exact: true });
  const [conflict] = await Promise.all([
    page.waitForResponse(response => response.url() === url && response.request().method() === 'PATCH'),
    save.click(),
  ]);
  expect(conflict.status()).toBe(412);
  await form.getByText('Актуальная запись', { exact: true }).click();
  await form.getByRole('button', { name: 'Использовать актуальную версию' }).click();
  expect(await form.getByLabel('Название').inputValue()).toBe('ПланРепетиция');
  expect(await form.getByLabel('Метки через запятую').inputValue()).toBe('"План, этап 1", срочно, срочно');
  expect(await form.getByLabel('Описание').inputValue()).toBe(description);

  const [saved] = await Promise.all([
    page.waitForResponse(response => response.url() === url && response.request().method() === 'PATCH'),
    save.click(),
  ]);
  expect(saved.status()).toBe(200);
  expect(saved.request().postDataJSON()).toEqual({ description });
  await form.waitFor({ state: 'hidden' });
  expect(await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } }))
    .toMatchObject({ title, description, tags });
}, 30_000);

test('appending a task tag preserves imported tags through a conflict and retry', async () => {
  const task = await seedTask('Задача с составными метками');
  const page = await newPage();
  const url = new URL('/api/tasks/' + task.id, server.url).href;
  const tags = ['План, этап 1', 'срочно', 'срочно', '"сдать"', 'первая\r\nвторая',
    'CR\rи LF\nв одной метке', 'буквально "␍ и "␊', '␊␍'];
  const seeded = await page.request.patch(url, { headers: { 'If-Match': '"1"' }, data: { tags } });
  expect(seeded.status()).toBe(200);

  await openPlanner(page);
  await section(page, 'Задачи');
  const form = await editTask(page);
  const field = form.getByLabel('Метки через запятую');
  await field.press('End');
  await field.pressSequentially(', документы, "A\\u0000B", "Сдать ""версию"", сегодня"');
  const expectedTags = [...tags, 'документы', String.raw`A\u0000B`, 'Сдать "версию", сегодня'];
  const edited = await field.inputValue();

  await form.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Продолжить редактирование' }).click();
  expect(await field.inputValue()).toBe(edited);

  const description = 'Актуальное описание из другого профиля';
  const remote = await page.request.patch(url, { headers: { 'If-Match': '"2"' }, data: { description } });
  expect(remote.status()).toBe(200);

  const save = form.getByRole('button', { name: 'Сохранить', exact: true });
  const patchResponse = () => page.waitForResponse(response =>
    response.url() === url && response.request().method() === 'PATCH');
  const [conflict] = await Promise.all([patchResponse(), save.click()]);
  expect(conflict.status()).toBe(412);
  expect(conflict.request().postDataJSON()).toEqual({ tags: expectedTags });
  expect(await field.inputValue()).toBe(edited);

  await form.getByText('Актуальная запись', { exact: true }).click();
  await form.getByRole('button', { name: 'Использовать актуальную версию' }).click();
  expect(await form.getByLabel('Описание').inputValue()).toBe(description);
  const [saved] = await Promise.all([patchResponse(), save.click()]);
  expect(saved.status()).toBe(200);
  expect(saved.request().postDataJSON()).toEqual({ tags: expectedTags });
  await form.waitFor({ state: 'hidden' });
  expect(await databaseClient.task.findUniqueOrThrow({ where: { id: task.id } }))
    .toMatchObject({ description, tags: expectedTags });
}, 30_000);

test('task tags can be entered up to the API limit with a quoted path and comma', async () => {
  const page = await newPage(true);
  await openPlanner(page);
  const title = 'Метки на границе лимита';
  const form = await openTaskForm(page, title);
  const field = form.getByLabel('Метки через запятую');
  expect(await field.evaluate(input =>
    document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent))
    .toContain('Кавычку внутри метки удвойте');
  const plain = 'а'.repeat(134);
  await field.fill(plain);
  await field.press('End');
  await field.pressSequentially(String.raw`, "C:\new, stage 1"`);
  await form.getByRole('button', { name: 'Создать', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  const task = await databaseClient.task.findFirstOrThrow({ where: { title } });
  expect(task.tags).toEqual([plain, String.raw`C:\new, stage 1`]);
}, 30_000);

for (const [collection, sectionName, editor, field, label] of [
  ['projects', 'Проекты', 'Редактировать проект', 'title', 'Название'],
  ['people', 'Люди', 'Редактировать человека', 'name', 'Имя'],
] as const) {
  test(`renaming in ${collection} preserves server description line endings after rebasing`, async () => {
    const { project, person } = await seedLinks();
    const entry = collection === 'projects' ? project : person;
    const page = await newPage();
    await openPlanner(page);
    await section(page, sectionName);
    const form = await openDirectoryEditor(page, editor);
    const name = 'Уточнённое название';
    const rename = { [field]: name };
    await form.getByLabel(label).fill(name);

    const description = 'Первая строка\r\nВторая строка';
    const fields = collection === 'people' ? { description, role: 'Руководитель\nсмены' } : { description };
    const url = new URL('/api/' + collection + '/' + entry.id, server.url).href;
    const remote = await page.request.patch(url, { headers: { 'If-Match': '"1"' }, data: fields });
    expect(remote.status()).toBe(200);

    const save = form.getByRole('button', { name: 'Сохранить', exact: true });
    const [conflict] = await Promise.all([
      page.waitForResponse(response => response.url() === url && response.request().method() === 'PATCH'),
      save.click(),
    ]);
    expect(conflict.status()).toBe(412);
    await form.getByText('Актуальная запись', { exact: true }).click();
    await form.getByRole('button', { name: 'Использовать актуальную версию' }).click();
    expect(await form.getByLabel('Описание').inputValue()).toBe('Первая строка\nВторая строка');

    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url() === url && response.request().method() === 'PATCH'),
      save.click(),
    ]);
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON()).toEqual(rename);
    expect(await saved.json()).toMatchObject({ ...fields, ...rename });
    await form.waitFor({ state: 'hidden' });
  }, 30_000);
}

for (const failedRead of [false, true]) {
  test(failedRead ? 'confirmed creation can retry a failed snapshot and still select the record'
    : 'confirmed creation waits for the superseding snapshot before selecting the record', async () => {
    const page = await newPage();
    await openPlanner(page);
    let posts = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/tasks') posts++;
    });
    const title = 'Только что создана';
    const form = await openTaskForm(page, title);
    const posting = Promise.withResolvers<void>();
    const forwardPost = Promise.withResolvers<void>();
    await page.route('**/api/tasks', async route => {
      posting.resolve();
      await forwardPost.promise;
      await route.continue();
    }, { times: 1 });

    const checkStarted = Promise.withResolvers<void>();
    const laterStarted = Promise.withResolvers<void>();
    const releaseCheck = Promise.withResolvers<void>();
    const releaseLater = Promise.withResolvers<void>();
    let stage = 'check';
    try {
      await form.getByRole('button', { name: 'Создать' }).click();
      await posting.promise;
      await seedTask('Отдельная задача из снимка');
      await returnToTab(page);
      await page.locator('.tasks-list').getByText('Отдельная задача из снимка').waitFor();
      await page.route('**/api/planner', async route => {
        if (stage === 'check') {
          checkStarted.resolve();
          if (failedRead) {
            await route.abort();
            return;
          }
          await releaseCheck.promise;
        } else {
          laterStarted.resolve();
          await releaseLater.promise;
        }
        await route.continue();
      });

      forwardPost.resolve();
      await checkStarted.promise;
      stage = 'later';
      if (failedRead) {
        await page.getByText('Не удалось связаться с сервером ежедневника.', { exact: true }).waitFor();
        const retry = form.getByRole('button', { name: 'Обновить список', exact: true });
        expect(await retry.isVisible()).toBe(true);
        releaseLater.resolve();
        await retry.click();
      } else {
        await returnToTab(page);
        await laterStarted.promise;
        const checked = page.waitForResponse('**/api/planner');
        releaseCheck.resolve();
        await (await checked).finished();
        await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
        releaseLater.resolve();
      }
      await form.waitFor({ state: 'hidden' });
      const list = page.locator('.tasks-list');
      await list.getByText(title, { exact: true }).waitFor();
      expect((await list.locator('[aria-pressed="true"]').innerText()).split('\n')[0]).toBe(title);
      expect(posts).toBe(1);
      expect(await databaseClient.task.count({ where: { title } })).toBe(1);
    } finally {
      forwardPost.resolve();
      releaseCheck.resolve();
      releaseLater.resolve();
    }
  }, 30_000);
}

test('a stale deletion resolves changed links without deleting until the user confirms again', async () => {
  const task = await seedTask('Задача перед конфликтом удаления');
  const first = await newPage();
  const second = await newPage(true);
  await Promise.all([openPlanner(first), openPlanner(second)]);
  await section(first, 'Задачи');
  await first.getByRole('button', { name: 'Удалить задачу', exact: true }).click();
  const confirm = first.getByRole('dialog', { name: /Удалить задачу/ });
  const release = Promise.withResolvers<void>();
  await first.route('**/api/planner', async route => {
    await release.promise;
    await route.continue();
  });

  try {
    await createDirectoryEntry(second, 'project', 'Новый проект для задачи');
    await createDirectoryEntry(second, 'person', 'Новый ответственный');
    const project = await databaseClient.project.findFirstOrThrow({ where: { title: 'Новый проект для задачи' } });
    const person = await databaseClient.person.findFirstOrThrow({ where: { name: 'Новый ответственный' } });
    const url = new URL('/api/tasks/' + task.id, server.url).href;
    const patch = await second.request.patch(url, {
      headers: { 'If-Match': '"1"' }, data: { projectId: project.id, ownerId: person.id },
    });
    expect(patch.status()).toBe(200);

    const [conflict] = await Promise.all([
      first.waitForResponse(response => response.request().method() === 'DELETE'),
      confirm.getByRole('button', { name: 'Удалить', exact: true }).click(),
    ]);
    expect(conflict.status()).toBe(412);
    await confirm.getByText('Актуальная запись', { exact: true }).click();
    const values = confirm.locator('.entry-current dd');
    expect(await values.allTextContents()).toContain(project.id);
    expect(await values.allTextContents()).toContain(person.id);

    const latest = first.waitForResponse('**/api/planner');
    release.resolve();
    await returnToTab(first);
    expect((await latest).status()).toBe(200);
    await first.locator('.tasks-project-link').getByText('Новый проект для задачи', { exact: true }).waitFor({ state: 'attached' });
    expect(await values.allTextContents()).toContain('Новый проект для задачи');
    expect(await values.allTextContents()).toContain('Новый ответственный');
    expect(await databaseClient.task.findUnique({ where: { id: task.id } }))
      .toMatchObject({ version: 2, projectId: project.id, ownerId: person.id });

    await confirm.getByRole('button', { name: 'Отмена', exact: true }).click();
    await confirm.waitFor({ state: 'hidden' });
    expect(await databaseClient.task.count({ where: { id: task.id } })).toBe(1);
    const [removed] = await Promise.all([
      first.waitForResponse(response => response.request().method() === 'DELETE'),
      removeFromSection(first, 'Удалить задачу'),
    ]);
    expect(removed.status()).toBe(204);
    expect(removed.request().headers()['if-match']).toBe('"2"');
    expect(await databaseClient.task.count({ where: { id: task.id } })).toBe(0);
  } finally {
    release.resolve();
  }
}, 30_000);
