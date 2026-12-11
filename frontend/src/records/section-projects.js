(() => {
  const collator = new Intl.Collator('ru');
  const plural = new Intl.PluralRules('ru');
  const projectForms = { one: 'проект', few: 'проекта', many: 'проектов', other: 'проекта' };
  const dateFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const yearFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const normalize = text => text.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const direction = document.querySelector('#agenda-arrow').content.firstElementChild;
  const periods = {
    today: ['Сегодня', 'Нет задач на сегодня.'],
    unscheduled: ['Без срока', 'Нет задач без срока.'],
    past: ['Прошедшие даты', 'Нет задач с прошедшими датами.'],
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function icon(name) {
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const use = document.createElementNS(namespace, 'use');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 40 40');
    use.setAttribute('href', `assets/planner-icons.svg?v=clear-icons#${name}`);
    svg.append(use);
    return svg;
  }

  function button(className, text) {
    const node = element('button', className, text);
    node.type = 'button';
    return node;
  }

  function taskButton(task, today) {
    const trigger = button('projects-task');
    trigger.dataset.task = task.id;
    trigger.dataset.taskBack = `К проекту «${task.project}»`;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.append(element('span', 'projects-task-title', task.title));

    if (task.owner) trigger.append(element('small', 'projects-task-owner', task.owner));
    if (task.date || task.time) {
      const format = task.date?.slice(0, 4) === today.slice(0, 4) ? dateFormat : yearFormat;
      const date = task.date && format.format(new Date(task.date));
      const time = element('time', 'projects-task-date', [date, task.time].filter(Boolean).join(', '));
      time.dateTime = task.date && task.time ? `${task.date}T${task.time}` : task.date || task.time;
      trigger.append(time);
    }
    trigger.append(direction.cloneNode(true));
    return trigger;
  }

  function listItem(...content) {
    const item = element('li');
    item.append(...content);
    return item;
  }

  window.plannerSections ??= {};
  window.plannerSections.projects = (root, {
    tasks, projects, today, selection = {}, navigate, leaveDraft, mountInlineEntry, editEntry,
    removeEntry, selectionAfterRemoval,
  }) => {
    root.innerHTML = `
      <div class="planner-projects planner-records">
        <div class="records-index">
          <form class="planner-section-controls records-filters projects-controls" role="search" aria-label="Поиск проектов и фильтр задач">
            <input type="search" name="query" aria-label="Название проекта" placeholder="Поиск проекта" autocomplete="off">
            <select name="period" aria-label="Дата задач проекта"><option value="">Все даты задач</option></select>
            <button class="planner-action planner-action--quiet projects-reset" type="button" hidden>Сбросить</button>
          </form>
          <div class="projects-scroll records-scroll" role="region" aria-label="Список проектов" tabindex="0">
            <p class="projects-message projects-result" role="status"></p>
            <ul class="projects-list" data-refresh-focus="data-record-id"></ul>
          </div>
        </div>
        <section id="projects-details" class="records-summary" aria-label="Сведения о проекте">
            <div class="records-core projects-detail-body" hidden>
              <header class="records-card-heading">
                <h2 class="records-title" id="projects-details-title" aria-live="polite"></h2>
                <div class="planner-card-actions" role="group" aria-label="Действия с записью" data-refresh-focus="data-action-id">
                  <button class="planner-icon-action records-card-action projects-edit" type="button" aria-label="Редактировать проект" aria-haspopup="dialog" data-action-id="edit">
                    <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-edit"/></svg>
                  </button>
                  <button class="planner-icon-action records-card-action projects-delete" type="button" aria-label="Удалить проект" aria-haspopup="dialog" data-action-id="delete">
                    <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-delete"/></svg>
                  </button>
                </div>
              </header>
              <div class="records-copy records-scroll">
                <p class="projects-description records-description" hidden></p>
              </div>
            </div>
          <div class="records-actions">
            <button class="planner-action planner-action--primary section-create" type="button" aria-controls="projects-entry" aria-description="Новый проект">
              <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-create"/></svg>
              Создать
            </button>
          </div>
        </section>
        <aside class="records-related" aria-label="Связи проекта" data-refresh-focus="data-action-id" hidden>
              <section class="records-relation" aria-labelledby="projects-team-title">
                <header class="projects-subheading">
                  <h3 id="projects-team-title"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#people"/></svg>Люди</h3>
                  <button class="planner-icon-action projects-team-link" type="button" aria-label="Открыть команду проекта" data-action-id="team">
                    <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#direction"/></svg>
                  </button>
                </header>
                <ul class="projects-people records-scroll records-links" aria-label="Ответственные по задачам" data-refresh-focus="data-record-id"></ul>
                <p class="projects-message projects-no-people" hidden>Ответственные не указаны.</p>
              </section>
              <section class="records-relation" aria-labelledby="projects-agenda-title">
                <header class="projects-subheading">
                  <h3 id="projects-agenda-title"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#tasks"/></svg>Задачи</h3>
                  <button class="planner-icon-action projects-all" type="button" aria-label="Все задачи проекта" data-action-id="tasks">
                    <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#direction"></use></svg>
                  </button>
                </header>
                <p class="projects-message projects-agenda-status" role="status"></p>
                <ul class="projects-task-list records-scroll" data-refresh-focus="data-task"></ul>
              </section>
        </aside>
        <section class="records-editor" aria-labelledby="projects-entry-title" hidden>
          <h2 id="projects-entry-title">Новый проект</h2>
          <div class="records-scroll" id="projects-entry"></div>
        </section>
      </div>`;

    let directory;
    let byProject;
    const panel = root.querySelector('.planner-projects');
    const form = root.querySelector('.projects-controls');
    const query = form.elements.namedItem('query');
    const period = form.elements.namedItem('period');
    const reset = form.querySelector('.projects-reset');
    const list = root.querySelector('.projects-list');
    const result = root.querySelector('.projects-result');
    const details = root.querySelector('#projects-details');
    const detailTitle = details.querySelector('#projects-details-title');
    const detailBody = details.querySelector('.projects-detail-body');
    const copy = detailBody.querySelector('.records-copy');
    const description = copy.querySelector('.projects-description');
    const related = root.querySelector('.records-related');
    const people = related.querySelector('.projects-people');
    const noPeople = related.querySelector('.projects-no-people');
    const teamLink = related.querySelector('.projects-team-link');
    const agendaStatus = related.querySelector('.projects-agenda-status');
    const taskList = related.querySelector('.projects-task-list');
    const all = related.querySelector('.projects-all');
    const entryForm = root.querySelector('#projects-entry');
    const entryPanel = entryForm.closest('.records-editor');
    const openNewEntry = mountInlineEntry({
      collection: 'projects', panel,
      editor: entryForm, trigger: root.querySelector('[aria-controls="projects-entry"]'), onToggle: showDetails,
    });
    root.querySelector('.projects-edit').addEventListener('click', event =>
      editEntry('projects', directory.get(activeProject), event.currentTarget));
    root.querySelector('.projects-delete').addEventListener('click', event =>
      removeEntry('projects', directory.get(activeProject), event.currentTarget));
    let preferred = selection.project;
    let selectionBeforeRefresh;
    let activeProject;

    function renderAgenda() {
      const entries = window.plannerSchedule(byProject.get(activeProject) ?? [], today, period.value);
      taskList.replaceChildren(...entries.map(task => listItem(window.taskCompletionButton(task), taskButton(task, today))));
      taskList.scrollTop = 0;
      const emptyMessage = period.value ? periods[period.value][1] : 'В проекте пока нет задач.';
      agendaStatus.textContent = entries.length ? '' : emptyMessage;
    }

    function showDetails() {
      panel.dataset.selectedRecord = activeProject ?? '';
      detailBody.hidden = !activeProject;
      detailBody.inert = !entryPanel.hidden;
      related.hidden = detailBody.hidden || detailBody.inert;
    }

    function showProject(id) {
      const selectionChanged = id !== activeProject;
      activeProject = id;
      const project = directory.get(id);
      showDetails();
      period.disabled = !project;
      if (!project) return;

      detailTitle.textContent = project.name;
      description.textContent = project.description;
      description.hidden = !project.description;

      const owners = new Map(byProject.get(id).filter(task => task.ownerId && task.owner)
        .map(task => [task.ownerId, task.owner]));
      noPeople.hidden = Boolean(owners.size);
      teamLink.hidden = people.hidden = !owners.size;
      people.replaceChildren(...[...owners].sort((a, b) => collator.compare(a[1], b[1]))
        .map(([person, name]) => {
          const link = button('records-link', name);
          link.dataset.recordId = person;
          link.append(direction.cloneNode(true));
          link.addEventListener('click', () => navigate('people', { person }));
          return listItem(link);
        }));
      people.scrollTop = 0;
      renderAgenda();
      if (selectionChanged) {
        detailBody.scrollTop = 0;
        copy.scrollTop = 0;
        if (panel.scrollTop > 0) {
          const hiddenAbove = panel.getBoundingClientRect().top - detailBody.getBoundingClientRect().top;
          if (hiddenAbove > 0) panel.scrollTop -= Math.ceil(hiddenAbove);
        }
      }
    }

    function renderProjects({ keepSelection = false } = {}) {
      const search = normalize(query.value);
      const matches = [...directory.values()].filter(project => normalize(project.name).includes(search));
      const selected = keepSelection && activeProject
        ? (directory.get(activeProject) ?? selectionAfterRemoval(list, matches))?.id
        : (matches.find(project => project.id === preferred)
          ?? matches.find(project => project.id === selectionBeforeRefresh)
          ?? matches[0])?.id;
      list.replaceChildren(...matches.map(({ id, name }) => {
        const choice = button('projects-choice', name);
        const indicator = icon('direction');
        indicator.classList.add('projects-current');
        choice.prepend(icon('pavilion'));
        choice.append(indicator);
        choice.dataset.recordId = id;
        choice.setAttribute('aria-controls', details.id);
        choice.setAttribute('aria-pressed', String(id === selected));
        choice.addEventListener('click', () => leaveDraft(() => {
          const currentChoice = list.querySelector(`[data-record-id="${id}"]`);
          if (!currentChoice) return;
          currentChoice.focus({ preventScroll: true });
          preferred = id;
          selectionBeforeRefresh = undefined;
          if (id === activeProject) return;
          list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
          currentChoice.setAttribute('aria-pressed', 'true');
          showProject(id);
        }));
        return listItem(choice);
      }));
      const count = matches.length;
      result.classList.toggle('sr-only', count > 0);
      result.textContent = count ? `В списке ${count} ${projectForms[plural.select(count)]}`
        : directory.size ? 'По этому запросу проектов нет.' : 'Проектов пока нет.';
      showProject(selected);
    }

    function refresh(entries) {
      const taskTop = taskList.scrollTop;
      const peopleTop = people.scrollTop;
      const previousProject = activeProject;
      today = entries.today;
      directory = new Map(entries.projects.slice().sort((a, b) => collator.compare(a.name, b.name))
        .map(project => [project.id, project]));
      byProject = new Map(entries.projects.map(project => [project.id, []]));
      for (const task of entries.tasks) byProject.get(task.projectId)?.push(task);
      query.hidden = period.hidden = !directory.size;
      selectionBeforeRefresh = previousProject ?? selectionBeforeRefresh;
      renderProjects({ keepSelection: true });
      taskList.scrollTop = taskTop;
      if (activeProject === previousProject) people.scrollTop = peopleTop;
    }

    function updateReset() {
      reset.hidden = !(query.value || period.value);
    }

    period.append(...Object.entries(periods).map(([key, [label]]) => new Option(label, key)));
    all.addEventListener('click', () => navigate('tasks', { project: activeProject }));
    teamLink.addEventListener('click', () => navigate('people', { project: activeProject }));
    form.addEventListener('submit', event => event.preventDefault());
    query.addEventListener('input', () => {
      renderProjects();
      updateReset();
    });
    period.addEventListener('change', () => {
      renderAgenda();
      updateReset();
    });
    reset.addEventListener('click', () => {
      form.reset();
      query.focus({ preventScroll: true });
      renderProjects();
      if (activeProject) renderAgenda();
      updateReset();
    });
    refresh({ tasks, projects, today });
    updateReset();
    return { refresh, openNewEntry };
  };
})();
