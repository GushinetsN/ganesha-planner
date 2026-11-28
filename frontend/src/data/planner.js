(() => {
  const changes = new EventTarget();
  const empty = { tasks: [], projects: [], people: [], today: null };
  let state = { snapshot: null, entries: empty, loading: true, error: '' };
  let latest = 0;
  let activeRead = null;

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
      problem.rejected = (response.status === 400 && code === 'invalid_json') ||
        (response.status === 422 && (code === 'invalid_task' || code === 'unavailable_reference'));
      throw problem;
    }
    try {
      return await response.json();
    } catch {
      throw new Error('Сервер прислал нечитаемый ответ.');
    }
  }

  async function refresh() {
    const started = ++latest;
    activeRead = started;
    if (!state.snapshot || state.error) publish({ ...state, loading: true, error: '' });
    try {
      const snapshot = await request('/api/planner', { cache: 'no-store' });
      if (started !== latest) return;
      const entries = JSON.stringify(snapshot) === JSON.stringify(state.snapshot)
        ? state.entries : present(snapshot);
      publish({ snapshot, entries, loading: false, error: '' });
    } catch (error) {
      if (started === latest) publish({ ...state, loading: false, error: error.message });
    } finally {
      if (activeRead === started) activeRead = null;
    }
  }

  async function createTask(payload) {
    const task = await request('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    // A read started before this write can contain older rows and new changes from another device.
    const refreshAfterWrite = activeRead !== null;
    ++latest;
    const snapshot = {
      ...state.snapshot,
      tasks: [...state.snapshot.tasks.filter(entry => entry.id !== task.id), task]
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
    publish({ snapshot, entries: present(snapshot), loading: false, error: '' });
    if (refreshAfterWrite) void refresh();
    return task;
  }

  window.plannerData = {
    state: () => state,
    entries: () => state.entries,
    subscribe: listener => changes.addEventListener('change', listener),
    refresh,
    createTask,
  };
})();
