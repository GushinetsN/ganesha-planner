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

  function avatarSource(avatar) {
    return 'assets/people-avatar-' + avatar + '-soft.png';
  }

  function avatarBadge(name, avatar) {
    const badge = element('span', 'people-avatar');
    badge.setAttribute('aria-hidden', 'true');
    if (avatar) {
      const image = element('img');
      image.src = avatarSource(avatar);
      image.alt = '';
      badge.append(image);
    } else {
      badge.textContent = name.trim().split(/\s+/).slice(0, 2)
        .map(part => [...part][0]).join('').toLocaleUpperCase('ru');
    }
    return badge;
  }

  function taskRow(task, today) {
    const { row, button } = buttonRow(task.title);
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
    tasks, people, projects, today, selection = {}, navigate, leaveDraft,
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
            <ul class="tasks-list people-list"></ul>
          </div>
        </div>
        <section id="people-details" class="records-summary" aria-label="Сведения о человеке">
          <div class="records-core people-profile" hidden>
            <div class="people-portrait" aria-hidden="true" hidden><img alt=""></div>
            <header class="records-card-heading">
              <h3 class="records-title people-name" aria-live="polite"></h3>
            </header>
            <div class="records-copy records-scroll">
              <p class="people-role" hidden></p>
              <p class="people-description records-description" hidden></p>
            </div>
          </div>
        </section>
        <aside class="records-related" aria-label="Связи человека" hidden>
          <section class="records-relation" aria-labelledby="people-related-projects">
            <h4 id="people-related-projects"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#pavilion"/></svg>Проекты</h4>
            <p class="records-empty people-no-projects">Пока нет проектов.</p>
            <ul class="records-scroll records-links people-projects"></ul>
          </section>
          <section class="records-relation" aria-labelledby="people-related-tasks">
            <h4 id="people-related-tasks"><svg class="planner-subheading-icon" aria-hidden="true" viewBox="0 0 40 40"><use href="assets/planner-icons.svg?v=clear-icons#tasks"/></svg>Задачи</h4>
            <p class="records-empty people-no-tasks">Пока нет задач.</p>
            <ul class="tasks-list records-scroll people-related-tasks"></ul>
          </section>
        </aside>
      </div>`;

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
    const description = profile.querySelector('.people-description');
    const related = root.querySelector('.records-related');
    const links = related.querySelector('.people-projects');
    const rows = related.querySelector('.people-related-tasks');
    const noProjects = related.querySelector('.people-no-projects');
    const noTasks = related.querySelector('.people-no-tasks');
    const portrait = root.querySelector('.people-portrait');
    const portraitImage = portrait.firstElementChild;
    function showPortrait(avatar) {
      if (avatar) portraitImage.src = avatarSource(avatar);
      else portraitImage.removeAttribute('src');
      portrait.hidden = !avatar;
    }

    function showDetails() {
      const person = directory.get(selected);
      profile.hidden = related.hidden = !person;
      showPortrait(person?.avatar);
      if (!person) return;

      const personTasks = assigned.get(selected);
      const projectIds = [...new Set(personTasks.map(task => task.projectId).filter(Boolean))];
      const personProjects = projectIds.map(id => projectDirectory.get(id))
        .sort((a, b) => compare(a.name, b.name));
      nameTitle.textContent = person.name;
      roleText.textContent = person.role;
      roleText.hidden = !person.role;
      description.textContent = person.description;
      description.hidden = !person.description;
      links.replaceChildren(...personProjects.map(entry => {
        const { row, button } = buttonRow(entry.name, 'records-link');
        button.addEventListener('click', () => navigate('projects', { project: entry.id }));
        return row;
      }));
      links.scrollTop = 0;
      noProjects.hidden = Boolean(personProjects.length);
      const visibleTasks = project.value ? personTasks.filter(task => task.projectId === project.value) : personTasks;
      rows.replaceChildren(...window.plannerSchedule(visibleTasks, today).map(task => taskRow(task, today)));
      rows.scrollTop = 0;
      noTasks.hidden = Boolean(visibleTasks.length);
    }

    function render({ keepSelection = false } = {}) {
      const search = normalize(query.value);
      const matches = [...directory.values()].filter(person => normalize(person.name).includes(search) &&
        (!project.value || assigned.get(person.id).some(task => task.projectId === project.value)));
      if (!matches.some(person => person.id === selected) && !(keepSelection && directory.has(selected))) {
        selected = matches[0]?.id;
      }
      list.replaceChildren(...matches.map(person => {
        const { row, button } = buttonRow(person.name, 'tasks-row people-name-row');
        button.prepend(avatarBadge(person.name, person.avatar));
        button.setAttribute('aria-controls', 'people-details');
        button.setAttribute('aria-pressed', String(person.id === selected));
        button.addEventListener('click', () => leaveDraft(() => {
          button.focus({ preventScroll: true });
          if (person.id === selected) return;
          list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
          button.setAttribute('aria-pressed', 'true');
          selected = person.id;
          showDetails();
        }));
        return row;
      }));
      reset.hidden = !(query.value || project.value);
      result.classList.toggle('sr-only', matches.length > 0);
      result.textContent = matches.length ? 'Людей в списке: ' + matches.length
        : search || project.value ? 'По этим условиям никого не найдено. Измените поиск или сбросьте фильтры.'
          : 'В ежедневнике пока нет людей.';
      listScroll.scrollTop = 0;
      showDetails();
    }

    function refresh(entries, projectId = project.value) {
      const listTop = listScroll.scrollTop;
      const taskTop = rows.scrollTop;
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
    return { refresh };
  };
})();
