(() => {
  const edge = 12;

  function positionNearPointer(point, card, viewport) {
    return {
      left: Math.max(edge, Math.min(point.x, viewport.width - card.width - edge)),
      top: Math.max(edge, Math.min(point.y, viewport.height - card.height - edge)),
    };
  }

  if (typeof module === 'object') {
    module.exports = { positionNearPointer };
    return;
  }

  const formatDate = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  const taskCheckIcon = document.querySelector('#task-check-icon').content;
  window.taskCompletionButton = (task, button = document.createElement('button')) => {
    button.type = 'button';
    button.className = 'task-check';
    button.dataset.completionId = task.id;
    button.setAttribute('role', 'checkbox');
    button.setAttribute('aria-checked', String(task.completed));
    button.setAttribute('aria-label', 'Выполнено — ' + task.title);
    button.title = task.completed ? 'Снять отметку' : 'Отметить выполненной';
    if (!button.firstElementChild) button.append(taskCheckIcon.cloneNode(true));
    return button;
  };

  window.printPlannerTags = (list, values, onTag) => {
    list.replaceChildren();
    for (const value of values ?? []) {
      const tag = value.trim().replace(/^#+\s*/, '');
      if (!tag) continue;
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'planner-tag';
      button.dataset.actionId = 'tag:' + tag;
      button.textContent = '#' + tag;
      button.setAttribute('aria-label', 'Отобрать по метке ' + tag);
      button.addEventListener('click', () => onTag(tag));
      item.append(button);
      list.append(item);
    }
    list.closest('.task-labels').hidden = !list.children.length;
  };

  window.createPlannerTaskCard = (planner, ganesha, onTag, onEdit, onRemove, navigate) => {
    const dialog = planner.querySelector('#task-card');
    const closeButton = dialog.querySelector('.task-close');
    const title = dialog.querySelector('#task-title');
    const time = dialog.querySelector('time');
    const undated = dialog.querySelector('.task-undated');
    const owner = dialog.querySelector('#task-owner');
    const project = dialog.querySelector('#task-project');
    const description = dialog.querySelector('#task-description');
    const tags = dialog.querySelector('#task-tags');
    const sectionTitle = planner.querySelector('#section-title');
    let returnFocus;
    let openingPoint;
    let activeTask;
    let backdropPressed = false;

    function isBackdrop(event) {
      if (event.target !== dialog) return false;
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      return event.clientX < left || event.clientX >= right ||
        event.clientY < top || event.clientY >= bottom;
    }

    function position() {
      const viewport = document.documentElement;
      if (openingPoint) {
        const position = positionNearPointer(openingPoint,
          { width: dialog.offsetWidth, height: dialog.offsetHeight },
          { width: viewport.clientWidth, height: viewport.clientHeight });
        dialog.style.setProperty('--task-left', `${position.left}px`);
        dialog.style.setProperty('--task-top', `${position.top}px`);
        return;
      }
      const right = planner.getBoundingClientRect().right;
      const bottom = ganesha.getBoundingClientRect().bottom;
      dialog.style.setProperty('--task-right', Math.max(edge, viewport.clientWidth - right) + 'px');
      dialog.style.setProperty('--task-bottom', Math.max(edge, viewport.clientHeight - bottom) + 'px');
    }

    function link(node, label, empty, kind, field, id) {
      node.textContent = label || empty;
      if (!label || !id) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'records-link';
      button.dataset.actionId = kind + ':' + id;
      button.textContent = label;
      button.addEventListener('click', () => {
        returnFocus = undefined;
        dialog.close();
        navigate(kind, { [field]: id });
      });
      node.replaceChildren(button);
    }

    function showTask(task) {
      activeTask = task;
      window.taskCompletionButton(task, dialog.querySelector('.task-check'));
      title.textContent = task.title;
      time.hidden = !task.date;
      undated.hidden = Boolean(task.date);
      if (task.date) {
        time.dateTime = task.time ? task.date + 'T' + task.time : task.date;
        const date = formatDate.format(new Date(task.date)).replace(/\sг\.$/u, '');
        time.textContent = task.time ? date + ' · ' + task.time : date;
      }
      link(owner, task.owner, 'Не назначен', 'people', 'person', task.ownerId);
      link(project, task.project, 'Без проекта', 'projects', 'project', task.projectId);
      description.textContent = task.description ?? '';
      description.parentElement.hidden = !task.description;
      window.printPlannerTags(tags, task.tags, tag => {
        returnFocus = undefined;
        dialog.close();
        onTag(tag, task);
      });
    }

    function open(task, trigger, back, point, restoreCalendarFocus) {
      dialog.querySelector('.completion-error').textContent = '';
      const section = trigger.closest('#section-body');
      returnFocus = (closingDialog = dialog) => {
        const active = document.activeElement;
        if (active !== document.body && active !== trigger && !closingDialog.contains(active)) return;
        if (restoreCalendarFocus) {
          restoreCalendarFocus();
          return;
        }
        const source = section?.querySelector(`button[data-task="${CSS.escape(task.id)}"]`);
        if (!source || source.closest('[hidden], [inert]')) {
          sectionTitle.focus();
          return;
        }
        source.focus({ preventScroll: true });
        if (document.activeElement === source) source.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      };
      openingPoint = point;
      dialog.toggleAttribute('data-near-pointer', Boolean(point));
      closeButton.setAttribute('aria-description', back);
      showTask(task);
      dialog.showModal();
      position();
      dialog.scrollTop = 0;
    }

    function refresh(tasks) {
      if (!dialog.open) return;
      const task = tasks.find(entry => entry.id === activeTask.id);
      if (!task) {
        dialog.close();
        return;
      }
      const active = document.activeElement;
      const actionId = dialog.contains(active) ? active.dataset.actionId : undefined;
      const selector = actionId ? `[data-action-id="${CSS.escape(actionId)}"]` : null;
      const actionIndex = selector ? [...dialog.querySelectorAll(selector)].indexOf(active) : -1;
      showTask(task);
      position();
      if (actionIndex < 0 || active.isConnected) return;
      const focused = document.activeElement;
      if (focused === document.body || focused === dialog) {
        const actions = dialog.querySelectorAll(selector);
        const target = actions[actionIndex] ?? actions[0] ?? closeButton;
        target.focus({ preventScroll: true });
        if (document.activeElement === target) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }

    closeButton.addEventListener('click', () => dialog.close());
    for (const [selector, action] of [['.task-edit', onEdit], ['.task-remove', onRemove]]) {
      dialog.querySelector(selector).addEventListener('click', () => {
        const task = activeTask;
        const restoreFocus = returnFocus;
        returnFocus = undefined;
        dialog.close();
        action(task, restoreFocus);
      });
    }
    dialog.addEventListener('pointerdown', event => {
      backdropPressed = isBackdrop(event);
    });
    dialog.addEventListener('click', event => {
      if (backdropPressed && isBackdrop(event)) dialog.close();
      backdropPressed = false;
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      returnFocus?.();
      returnFocus = openingPoint = activeTask = undefined;
      backdropPressed = false;
    });
    window.addEventListener('resize', () => {
      if (dialog.open) requestAnimationFrame(() => { if (dialog.open) position(); });
    });

    return { open, refresh, isOpen: () => dialog.open };
  };
})();
