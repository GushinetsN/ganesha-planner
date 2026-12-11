(() => {
  const compare = new Intl.Collator('ru').compare;
  const normalize = text => text.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const shortDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const longDate = new Intl.DateTimeFormat('ru', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
  const direction = document.querySelector('#agenda-arrow').content.firstElementChild;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function buttonRow(title, className = 'tasks-row') {
    const row = element('li');
    const button = element('button', className);
    button.type = 'button';
    button.append(element('span', 'tasks-row-title', title), direction.cloneNode(true));
    row.append(button);
    return { row, button };
  }

  const avatars = window.plannerAvatars;

  function taskRow(task, today) {
    const { row, button } = buttonRow(task.title);
    row.prepend(window.taskCompletionButton(task));
    button.dataset.task = task.id;
    button.dataset.taskBack = 'К подробностям о человеке';
    button.setAttribute('aria-haspopup', 'dialog');
    if (task.project) button.append(element('small', 'tasks-row-meta', task.project));
    if (task.date) {
      const formatter = task.date.slice(0, 4) === today.slice(0, 4) ? shortDate : longDate;
      const label = formatter.format(new Date(task.date));
      const date = element('time', 'tasks-row-date', [label, task.time].filter(Boolean).join(', '));
      date.dateTime = task.time ? task.date + 'T' + task.time : task.date;
      button.append(date);
    }
    return row;
  }

  window.plannerSections ??= {};
  window.plannerSections.people = (root, {
    tasks, people, projects, today, selection = {}, navigate, leaveDraft, mountInlineEntry, editEntry,
    removeEntry, selectionAfterRemoval,
  }) => {
    let directory;
    let assigned;
    let projectDirectory;
    let selected = selection.person;

    root.innerHTML = `
      <div class="planner-tasks people-view planner-records">
        <div class="records-index">
          <form class="planner-section-controls records-filters" role="search" aria-label="Поиск и фильтры по людям">
            <input type="search" name="query" aria-label="Имя человека" placeholder="Поиск по имени" autocomplete="off">
            <select name="project" aria-label="Проект"><option value="">Все проекты</option></select>
            <button class="planner-action planner-action--quiet tasks-reset" type="button" hidden>Сбросить</button>
          </form>
          <div class="tasks-scroll people-scroll records-scroll" role="region" aria-label="Список людей" tabindex="0">
            <p class="tasks-result" role="status"></p>
            <ul class="tasks-list people-list" data-refresh-focus="data-record-id"></ul>
          </div>
        </div>
        <section id="people-details" class="records-summary" aria-label="Сведения о человеке">
          <div class="records-core people-profile" hidden>
            <div class="people-portrait" aria-hidden="true" hidden><img alt=""></div>
            <header class="records-card-heading">
              <h2 class="records-title people-name" aria-live="polite"></h2>
              <div class="planner-card-actions" role="group" aria-label="Действия с записью" data-refresh-focus="data-action-id">
                <button class="planner-icon-action records-card-action people-edit" type="button" aria-label="Редактировать человека" aria-haspopup="dialog" data-action-id="edit">
                  <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-edit"/></svg>
                </button>
                <button class="planner-icon-action records-card-action people-delete" type="button" aria-label="Удалить человека" aria-haspopup="dialog" data-action-id="delete">
                  <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-delete"/></svg>
                </button>
              </div>
            </header>
            <div class="records-copy records-scroll">
              <p class="people-role" hidden></p>
              <p class="people-description records-description" hidden></p>
            </div>
          </div>
          <div class="records-actions">
            <button class="planner-action planner-action--primary section-create" type="button" aria-controls="people-entry" aria-description="Новый человек">
              <svg aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=card-actions#record-create"/></svg>
              Создать
            </button>
          </div>
        </section>
        <aside class="records-related" aria-label="Связи человека" hidden>
          <section class="records-relation" aria-labelledby="people-related-projects">
            <h3 id="people-related-projects"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#pavilion"/></svg>Проекты</h3>
            <p class="records-empty people-no-projects">Пока нет проектов.</p>
            <ul class="records-scroll records-links people-projects" data-refresh-focus="data-record-id"></ul>
          </section>
          <section class="records-relation" aria-labelledby="people-related-tasks">
            <h3 id="people-related-tasks"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#tasks"/></svg>Задачи</h3>
            <p class="records-empty people-no-tasks">Пока нет задач.</p>
            <ul class="tasks-list records-scroll people-related-tasks" data-refresh-focus="data-task"></ul>
          </section>
        </aside>
        <section class="records-editor" aria-labelledby="people-entry-title" hidden>
          <h2 id="people-entry-title">Новый человек</h2>
          <div class="records-scroll" id="people-entry"></div>
        </section>
      </div>`;

    const panel = root.querySelector('.people-view');
    const form = root.querySelector('form');
    const query = form.elements.namedItem('query');
    const project = form.elements.namedItem('project');
    const reset = form.querySelector('.tasks-reset');
    const list = root.querySelector('.people-list');
    const listScroll = root.querySelector('.people-scroll');
    const result = root.querySelector('.tasks-result');
    const profile = root.querySelector('.people-profile');
    const nameTitle = profile.querySelector('.people-name');
    const roleText = profile.querySelector('.people-role');
    const copy = profile.querySelector('.records-copy');
    const description = copy.querySelector('.people-description');
    const related = root.querySelector('.records-related');
    const links = related.querySelector('.people-projects');
    const rows = related.querySelector('.people-related-tasks');
    const noProjects = related.querySelector('.people-no-projects');
    const noTasks = related.querySelector('.people-no-tasks');
    const portrait = root.querySelector('.people-portrait');
    const portraitImage = portrait.firstElementChild;
    const entryForm = root.querySelector('#people-entry');
    const entryPanel = entryForm.closest('.records-editor');
    const openNewEntry = mountInlineEntry({
      collection: 'people', panel,
      editor: entryForm, trigger: root.querySelector('[aria-controls="people-entry"]'), onToggle: () => showDetails(selected),
    });
    root.querySelector('.people-edit').addEventListener('click', event =>
      editEntry('people', directory.get(selected), event.currentTarget));
    root.querySelector('.people-delete').addEventListener('click', event =>
      removeEntry('people', directory.get(selected), event.currentTarget));

    function showPortrait(avatar) {
      if (avatar) portraitImage.src = avatars.source(avatar);
      else portraitImage.removeAttribute('src');
      portrait.hidden = !avatar;
    }

    function showDetails(id) {
      const selectionChanged = id !== selected;
      selected = id;
      panel.dataset.selectedRecord = selected ?? '';
      const person = directory.get(selected);
      profile.hidden = !person;
      profile.inert = !entryPanel.hidden;
      related.hidden = profile.hidden || profile.inert;
      showPortrait(person?.avatar);
      if (!person) return;

      const personTasks = assigned.get(selected);
      const projectIds = [...new Set(personTasks.map(task => task.projectId).filter(Boolean))];
      const personProjects = projectIds.map(id => projectDirectory.get(id)).filter(Boolean)
        .sort((a, b) => compare(a.name, b.name));
      nameTitle.textContent = person.name;
      roleText.textContent = person.role;
      roleText.hidden = !person.role;
      description.textContent = person.description;
      description.hidden = !person.description;
      links.replaceChildren(...personProjects.map(entry => {
        const { row, button } = buttonRow(entry.name, 'records-link');
        button.dataset.recordId = entry.id;
        button.addEventListener('click', () => navigate('projects', { project: entry.id }));
        return row;
      }));
      links.scrollTop = 0;
      noProjects.hidden = Boolean(personProjects.length);
      const visibleTasks = project.value ? personTasks.filter(task => task.projectId === project.value) : personTasks;
      rows.replaceChildren(...window.plannerSchedule(visibleTasks, today).map(task => taskRow(task, today)));
      rows.scrollTop = 0;
      noTasks.hidden = Boolean(visibleTasks.length);
      if (selectionChanged) {
        profile.scrollTop = 0;
        copy.scrollTop = 0;
        if (panel.scrollTop > 0) {
          const hiddenAbove = panel.getBoundingClientRect().top - profile.getBoundingClientRect().top;
          if (hiddenAbove > 0) panel.scrollTop -= Math.ceil(hiddenAbove);
        }
      }
    }

    function render({ keepSelection = false } = {}) {
      const search = normalize(query.value);
      const matches = [...directory.values()].filter(person => normalize(person.name).includes(search) &&
        (!project.value || assigned.get(person.id).some(task => task.projectId === project.value)));
      const nextSelected = keepSelection
        ? (directory.get(selected) ?? selectionAfterRemoval(list, matches))?.id
        : matches.find(person => person.id === selected)?.id ?? matches[0]?.id;
      list.replaceChildren(...matches.map(person => {
        const { row, button } = buttonRow(person.name, 'tasks-row people-name-row');
        const { id } = person;
        button.dataset.recordId = id;
        button.prepend(avatars.badge(person.name, person.avatar));
        button.setAttribute('aria-controls', 'people-details');
        button.setAttribute('aria-pressed', String(id === nextSelected));
        button.addEventListener('click', () => leaveDraft(() => {
          const currentButton = list.querySelector(`[data-record-id="${id}"]`);
          if (!currentButton) return;
          currentButton.focus({ preventScroll: true });
          if (id === selected) return;
          list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
          currentButton.setAttribute('aria-pressed', 'true');
          showDetails(id);
        }));
        return row;
      }));
      reset.hidden = !(query.value || project.value);
      result.classList.toggle('sr-only', matches.length > 0);
      result.textContent = matches.length ? 'Людей в списке: ' + matches.length
        : search || project.value ? 'По этим условиям никого не найдено. Измените поиск или сбросьте фильтры.'
          : 'В ежедневнике пока нет людей.';
      listScroll.scrollTop = 0;
      showDetails(nextSelected);
    }

    function refresh(entries, projectId = project.value) {
      const listTop = listScroll.scrollTop;
      const taskTop = rows.scrollTop;
      const projectTop = links.scrollTop;
      const previousPerson = selected;
      today = entries.today;
      directory = new Map(entries.people.slice().sort((a, b) => compare(a.name, b.name))
        .map(person => [person.id, person]));
      projectDirectory = new Map(entries.projects.slice().sort((a, b) => compare(a.name, b.name))
        .map(entry => [entry.id, entry]));
      assigned = new Map(entries.people.map(person => [person.id, []]));
      for (const task of entries.tasks) assigned.get(task.ownerId)?.push(task);

      project.replaceChildren(project.options[0], ...[...projectDirectory.values()]
        .map(entry => new Option(entry.name, entry.id)));
      project.value = projectDirectory.has(projectId) ? projectId : '';
      render({ keepSelection: true });
      listScroll.scrollTop = listTop;
      rows.scrollTop = taskTop;
      if (selected === previousPerson) links.scrollTop = projectTop;
    }

    form.addEventListener('submit', event => event.preventDefault());
    query.addEventListener('input', render);
    project.addEventListener('change', render);
    reset.addEventListener('click', () => {
      form.reset();
      query.focus({ preventScroll: true });
      render();
    });
    refresh({ tasks, people, projects, today }, selection.project ?? '');
    const selectedRow = list.querySelector('[aria-pressed="true"]');
    if (selectedRow) listScroll.scrollTop = selectedRow.getBoundingClientRect().top - listScroll.getBoundingClientRect().top;
    return { refresh, openNewEntry };
  };
})();
