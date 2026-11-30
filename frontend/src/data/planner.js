(() => {
  const changes = new EventTarget();
  const empty = { tasks: [], projects: [], people: [], today: null };
  let state = { snapshot: null, entries: empty, loading: true, error: '' };
  let latest = 0;
  let activeRead = null;
  let appliedRead = 0;
  let requiredTaskRead = 0;
  let dayTimer;
  let dayEndsAt = Infinity;

  function publish(next) {
    state = next;
    changes.dispatchEvent(new Event('change'));
  }

  function present(snapshot) {
    const projects = new Map(snapshot.projects.map(project => [
      project.id, { ...project, name: project.title },
    ]));
    const people = new Map(snapshot.people.map(person => [person.id, person]));
    return {
      ...snapshot,
      projects: [...projects.values()],
      tasks: snapshot.tasks.map(task => ({
        ...task,
        short: task.title,
        project: projects.get(task.projectId)?.name,
        owner: people.get(task.ownerId)?.name,
      })),
    };
  }

  async function request(url, options) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(15_000), ...options });
    } catch {
      throw new Error('Не удалось связаться с сервером ежедневника.');
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const problem = new Error(body?.error?.message || 'Сервер ежедневника вернул ошибку.');
      const code = body?.error?.code;
      if (response.status === 412 && code === 'version_conflict' && body.current !== undefined) {
        problem.current = body.current;
        problem.rejected = true;
        throw problem;
      }
      if (response.status === 410 && code === 'creation_deleted') problem.deletedId = body.id;
      problem.rejected = (response.status === 400 && code === 'invalid_json') ||
        (response.status === 409 && code === 'duplicate_name') ||
        (response.status === 422 && ['invalid_task', 'invalid_directory', 'unavailable_reference'].includes(code));
      throw problem;
    }
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      throw new Error('Сервер прислал нечитаемый ответ.');
    }
  }

  function scheduleRead(delay) {
    clearTimeout(dayTimer);
    dayTimer = setTimeout(refresh, Math.max(250, delay));
  }

  function refresh() {
    activeRead = readSnapshot(++latest, performance.now());
    return activeRead;
  }

  async function readSnapshot(started, startedAt) {
    if (!state.snapshot) publish({ ...state, loading: true, error: '' });
    try {
      const snapshot = await request('/api/planner', { cache: 'no-store' });
      if (started !== latest) return;
      dayEndsAt = startedAt + snapshot.nextDayInMs;
      const remaining = dayEndsAt - performance.now();
      scheduleRead(remaining);
      if (remaining <= 0) return;
      appliedRead = started;
      const entries = JSON.stringify({ ...snapshot, nextDayInMs: 0 }) ===
        JSON.stringify({ ...state.snapshot, nextDayInMs: 0 })
        ? state.entries : present(snapshot);
      publish({ snapshot, entries, loading: false, error: '' });
    } catch (error) {
      if (started !== latest) return;
      if (state.snapshot && performance.now() >= dayEndsAt) scheduleRead(30_000);
      publish({ ...state, loading: false, error: error.message });
    } finally {
      if (latest === started) activeRead = null;
    }
  }

  function isCurrentDate(date) {
    return state.snapshot?.today === date && performance.now() < dayEndsAt;
  }

  async function chooseDailyCard(position) {
    const selection = await request('/api/daily-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position }),
    });
    if (!isCurrentDate(selection.date)) await refresh();
    if (!isCurrentDate(selection.date)) return null;
    if (state.snapshot.dailyCardId !== selection.cardId) {
      applyWrite({ ...state.snapshot, dailyCardId: selection.cardId });
    }
    return selection;
  }

  function applyWrite(snapshot) {
    const refreshAfterWrite = activeRead !== null;
    ++latest;
    publish({ ...state, snapshot, entries: present(snapshot), loading: false });
    if (refreshAfterWrite) void refresh();
  }

  function storedRecord(collection, id) {
    return state.snapshot[collection].find(record => record.id === id) ?? null;
  }

  function applyRecord(collection, id, entry, existing = false) {
    const previous = storedRecord(collection, id);
    if (entry && (existing && !previous || previous?.version > entry.version)) return previous;

    const records = state.snapshot[collection].filter(record => record.id !== id);
    if (entry) records.push(entry);
    records.sort((a, b) => a.id.localeCompare(b.id));
    applyWrite({ ...state.snapshot, [collection]: records });
    return entry;
  }

  async function readAfterWrite(requiredRead) {
    await refresh();
    while (appliedRead < requiredRead && activeRead) await activeRead;
    return appliedRead >= requiredRead;
  }

  async function confirmCreated(collection, id) {
    if (!await readAfterWrite(latest + 1)) {
      const problem = new Error('Запись сохранена. Обновите список, чтобы её увидеть.');
      problem.confirmedId = id;
      throw problem;
    }
    return storedRecord(collection, id);
  }

  async function reconcileMissingRecord(collection, id) {
    if (collection === 'tasks') return applyRecord(collection, id, null);

    requiredTaskRead = latest + 1;
    if (await readAfterWrite(requiredTaskRead)) return null;

    // Keep the confirmed removal visible while a new snapshot is unavailable.
    const records = state.snapshot[collection].filter(record => record.id !== id);
    const snapshot = { ...state.snapshot, [collection]: records };
    publish({ ...state, snapshot, entries: present(snapshot) });
    return null;
  }

  function ensureTaskVersions() {
    if (appliedRead >= requiredTaskRead) return true;
    if (!activeRead) void refresh();
    return false;
  }

  async function writeRecord(collection, payload, original) {
    const id = original?.id;
    const readBeforeWrite = appliedRead;
    const path = '/api/' + collection + (id ? '/' + id : '');
    const headers = {};
    if (payload) headers['Content-Type'] = 'application/json';
    if (original) headers['If-Match'] = '"' + original.version + '"';
    try {
      const entry = await request(path, {
        method: id ? (payload ? 'PATCH' : 'DELETE') : 'POST',
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!original && entry && appliedRead !== readBeforeWrite && !storedRecord(collection, entry.id)) {
        return await confirmCreated(collection, entry.id);
      }
      if (!payload) return await reconcileMissingRecord(collection, id);
      return applyRecord(collection, entry?.id ?? id, entry, Boolean(original));
    } catch (problem) {
      if ('current' in problem) {
        if (problem.current === null) await reconcileMissingRecord(collection, id);
        else problem.current = applyRecord(collection, id, problem.current, true);
        if (!problem.current) problem.message = 'Запись удалена или недоступна.';
      }
      if (problem.deletedId) await reconcileMissingRecord(collection, problem.deletedId);
      throw problem;
    }
  }

  window.plannerData = {
    state: () => state,
    entries: () => state.entries,
    subscribe: listener => changes.addEventListener('change', listener),
    refresh,
    writeRecord,
    confirmCreated,
    ensureTaskVersions,
    chooseDailyCard,
    isCurrentDate,
  };
})();
