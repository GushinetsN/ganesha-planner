(() => {
  window.createPlannerEntryCard = (planner, onSave) => {
    const dialog = planner.querySelector('#entry-card');
    const heading = dialog.querySelector('#entry-title');
    const discard = planner.querySelector('#draft-discard');
    const status = planner.querySelector('#planner-status');
    const template = document.querySelector('#entry-form-template');
    const removalTemplate = document.querySelector('#entry-removal-template');
    const conflictTemplate = document.querySelector('#entry-conflict-template');
    const names = new Intl.Collator('ru').compare;
    const avatars = window.plannerAvatars;
    const avatarDialog = planner.querySelector('#person-avatar-dialog');
    const gallery = avatarDialog.querySelector('.people-avatar-gallery');
    const initials = avatarDialog.querySelector('.people-avatar-initials');
    const captions = {
      tasks: { add: 'Новая задача', edit: 'Редактировать задачу', remove: 'Удалить задачу', saved: 'Задача сохранена', removed: 'Задача удалена' },
      projects: { add: 'Новый проект', edit: 'Редактировать проект', remove: 'Удалить проект', saved: 'Проект сохранён', removed: 'Проект удалён' },
      people: { add: 'Новый человек', edit: 'Редактировать человека', remove: 'Удалить человека', saved: 'Человек сохранён', removed: 'Человек удалён' },
    };
    let draft;
    let continueAfterDiscard;
    let statusTimer;
    let removing = false;

    const formState = form => new URLSearchParams(new FormData(form)).toString();
    const hasChanges = () => draft?.form.isConnected &&
      (draft.retryPayload || formState(draft.form) !== draft.initial);

    function warnBeforeUnload(event) {
      if (!hasChanges() && !draft?.pending) return;
      event.preventDefault();
      event.returnValue = true;
    }

    function trackDraft(form, dismiss) {
      draft = { form, dismiss, initial: formState(form), pending: false };
      const updateWarning = () => {
        if (hasChanges()) window.addEventListener('beforeunload', warnBeforeUnload);
        else window.removeEventListener('beforeunload', warnBeforeUnload);
      };
      form.addEventListener('input', updateWarning);
      form.addEventListener('change', updateWarning);
    }

    function finishDraft() {
      const dismiss = draft?.dismiss;
      draft = undefined;
      window.removeEventListener('beforeunload', warnBeforeUnload);
      dismiss?.();
    }

    function leaveDraft(next) {
      if (draft?.pending || discard.open) return;
      function leave() {
        finishDraft();
        next?.();
      }
      if (!hasChanges()) {
        leave();
        return;
      }
      continueAfterDiscard = leave;
      const uncertain = Boolean(draft.retryPayload);
      discard.querySelector('#draft-discard-description').textContent = uncertain
        ? 'Запись могла сохраниться. Повторите отправку из этой формы, чтобы узнать результат.'
        : 'Если выйти из формы, изменения пропадут.';
      discard.querySelector('[value="discard"]').textContent = uncertain
        ? 'Закрыть форму' : 'Выйти без сохранения';
      discard.querySelector('[value="keep"]').textContent = uncertain
        ? 'Вернуться к форме' : 'Продолжить редактирование';
      discard.returnValue = '';
      discard.showModal();
    }

    discard.addEventListener('close', () => {
      const next = continueAfterDiscard;
      continueAfterDiscard = undefined;
      if (discard.returnValue === 'discard') next?.();
      else if (draft?.retryPayload) draft.form.querySelector('[type="submit"]').focus();
      else draft?.form.elements.namedItem('title').focus();
    });

    function notify(message) {
      clearTimeout(statusTimer);
      status.textContent = message;
      statusTimer = setTimeout(() => { status.textContent = ''; }, 3500);
    }

    function refreshChoices(form) {
      const { people, projects } = window.plannerData.entries();
      const project = form.elements.namedItem('project');
      const owner = form.elements.namedItem('owner');
      const hint = form.querySelector('[data-reference-hint]');
      const groups = [
        [project, projects, 'Выбранный проект недоступен. Выберите другой проект или «Без проекта».'],
        [owner, people, 'Выбранный ответственный недоступен. Выберите другого человека или «Не назначен».'],
      ];

      const messages = [];
      for (const [select, entries, message] of groups) {
        const selected = select.selectedOptions[0];
        const value = select.value;
        const options = entries.slice().sort((a, b) => names(a.name, b.name))
          .map(entry => new Option(entry.name, entry.id));
        const missing = value && !entries.some(entry => entry.id === value);
        if (missing) {
          selected.dataset.name ??= selected.text;
          selected.textContent = 'Недоступно — ' + selected.dataset.name;
          options.push(selected);
          messages.push(message);
        }
        select.replaceChildren(select.options[0], ...options);
        select.value = value;
        select.setCustomValidity(missing ? message : '');
      }
      hint.textContent = messages.join(' ');
      hint.hidden = !messages.length;
    }

    function refreshDraftChoices() {
      if (draft?.form.dataset.collection !== 'tasks' || draft.pending || draft.retryPayload) return;
      refreshChoices(draft.form);
    }
    window.plannerData.subscribe(refreshDraftChoices);

    function valuesFor(collection, form) {
      const values = Object.fromEntries(new FormData(form));
      if (collection === 'projects') return { title: values.title, description: values.description };
      if (collection === 'people') return {
        name: values.title, description: values.description, role: values.role, avatar: values.avatar || null,
      };
      return {
        title: values.title,
        description: values.description,
        date: values.date || null,
        time: values.time || null,
        projectId: values.project || null,
        ownerId: values.owner || null,
        tags: [...new Set(values.tags.split(',').map(tag => tag.trim()).filter(Boolean))],
      };
    }

    function showCurrent(details, entry, collection) {
      const current = details.querySelector('dl');
      current.replaceChildren();
      details.hidden = !entry;
      if (!entry) return;
      const fields = [[collection === 'people' ? 'Имя' : 'Название', entry.name ?? entry.title],
        ['Описание', entry.description]];
      if (collection === 'tasks') {
        const { projects, people } = window.plannerData.entries();
        fields.push(
          ['Дата', entry.date], ['Время', entry.time],
          ['Проект', projects.find(project => project.id === entry.projectId)?.name],
          ['Ответственный', people.find(person => person.id === entry.ownerId)?.name],
          ['Метки', entry.tags.join(', ')],
        );
      }
      if (collection === 'people') fields.push(['Роль', entry.role], ['Аватар', avatars.labels[entry.avatar] ?? 'Инициалы']);
      for (const [name, value] of fields) {
        const label = document.createElement('dt');
        const content = document.createElement('dd');
        label.textContent = name;
        content.textContent = value || '—';
        current.append(label, content);
      }
    }

    function mountAvatar(form) {
      const field = form.elements.namedItem('avatar');
      const name = form.elements.namedItem('title');
      const trigger = form.querySelector('.people-avatar-trigger');
      function paint() {
        if (name.value.trim() || field.value) trigger.replaceChildren(avatars.badge(name.value, field.value));
        else trigger.textContent = 'Аватар';
      }
      const pick = avatar => {
        field.value = avatar;
        field.dispatchEvent(new Event('change', { bubbles: true }));
        paint();
        avatarDialog.close();
      };
      trigger.addEventListener('click', () => {
        gallery.replaceChildren(...Object.entries(avatars.labels).map(([avatar, label]) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'people-avatar-option';
          button.setAttribute('aria-pressed', String(field.value === avatar));
          button.append(avatars.badge(label, avatar), label);
          button.addEventListener('click', () => pick(avatar));
          return button;
        }));
        initials.setAttribute('aria-pressed', String(!field.value));
        initials.onclick = () => pick('');
        avatarDialog.showModal();
      });
      name.addEventListener('input', paint);
      paint();
    }

    function makeForm(collection, editing) {
      const form = template.content.firstElementChild.cloneNode(true);
      const caption = captions[collection];
      form.dataset.collection = collection;
      const person = collection === 'people';
      form.querySelector('[data-entry-name-label]').textContent = person ? 'Имя' : 'Название';
      for (const fieldset of form.querySelectorAll('[data-entry-kind]')) {
        fieldset.hidden = fieldset.disabled = fieldset.dataset.entryKind !== collection;
      }

      if (collection === 'tasks') {
        refreshChoices(form);
        for (const select of form.querySelectorAll('[name="project"], [name="owner"]')) {
          select.addEventListener('change', refreshDraftChoices);
        }
      }
      if (editing) {
        const values = { title: person ? editing.name : editing.title, description: editing.description };
        if (collection === 'tasks') Object.assign(values, {
          date: editing.date, time: editing.time, project: editing.projectId, owner: editing.ownerId,
          tags: editing.tags.join(', '),
        });
        if (person) Object.assign(values, { role: editing.role, avatar: editing.avatar });
        for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value ?? '';
      }
      if (person) mountAvatar(form);
      const original = valuesFor(collection, form);
      const error = form.querySelector('.entry-error');
      const submit = form.querySelector('[type="submit"]');
      const cancel = form.querySelector('[data-entry-cancel]');
      const fields = [...form.querySelectorAll('input, textarea, select, .people-avatar-trigger')];
      const details = conflictTemplate.content.firstElementChild.cloneNode(true);
      const accept = details.querySelector('[data-accept-version]');
      error.after(details);
      const saveLabel = editing ? 'Сохранить' : 'Создать';
      submit.textContent = saveLabel;
      let requestId;
      let expected = editing;
      let conflict;
      let unavailable = false;

      accept.hidden = false;
      accept.addEventListener('click', () => {
        expected = conflict;
        conflict = undefined;
        error.hidden = details.hidden = true;
        submit.disabled = false;
        submit.focus();
      });

      function lockFields(locked) {
        for (const field of fields) {
          if (field.matches('select, button')) field.disabled = locked;
          else field.readOnly = locked;
        }
      }

      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (draft?.form !== form || draft.pending || conflict || unavailable) return;
        let payload = draft.retryPayload;
        if (!payload) {
          const values = valuesFor(collection, form);
          payload = editing
            ? Object.fromEntries(Object.entries(values).filter(([key, value]) =>
              JSON.stringify(value) !== JSON.stringify(original[key])))
            : { ...values, requestId: requestId ??= crypto.randomUUID() };
          if (!Object.keys(payload).length) {
            error.textContent = 'Измените хотя бы одно поле.';
            error.hidden = false;
            return;
          }
        }
        draft.pending = true;
        lockFields(true);
        submit.disabled = cancel.disabled = true;
        error.hidden = true;
        submit.textContent = 'Сохраняем…';
        let entry;
        try {
          entry = await window.plannerData.writeRecord(collection, payload, expected);
        } catch (problem) {
          if (problem.deletedId) {
            finishDraft();
            notify(problem.message);
            return;
          }
          draft.pending = false;
          draft.retryPayload = problem.rejected ? undefined : payload;
          lockFields(Boolean(draft.retryPayload));
          refreshDraftChoices();
          cancel.disabled = false;
          if ('current' in problem) {
            conflict = problem.current;
            unavailable = !conflict;
            showCurrent(details, conflict, collection);
          }
          submit.disabled = Boolean(conflict) || unavailable;
          submit.textContent = draft.retryPayload ? 'Повторить сохранение' : saveLabel;
          error.textContent = draft.retryPayload
            ? problem.message + ' Повторите сохранение с теми же данными.' : problem.message;
          error.hidden = false;
          (conflict ? details.querySelector('summary') : unavailable ? cancel : submit).focus();
          return;
        }
        finishDraft();
        if (!editing && entry) onSave(collection, entry);
        notify(caption.saved);
      });
      cancel.addEventListener('click', () => leaveDraft());
      return form;
    }

    function showDialog(title, form, focus) {
      heading.textContent = title;
      dialog.querySelector('form')?.remove();
      dialog.append(form);
      dialog.showModal();
      dialog.scrollTop = 0;
      focus.focus({ preventScroll: true });
    }

    function openEdit(collection, entry) {
      leaveDraft(() => {
        const form = makeForm(collection, entry);
        trackDraft(form, () => dialog.close());
        showDialog(captions[collection].edit, form, form.elements.namedItem('title'));
      });
    }

    function openRemoval(collection, entry) {
      leaveDraft(() => {
        const form = removalTemplate.content.firstElementChild.cloneNode(true);
        const cancel = form.querySelector('[data-entry-cancel]');
        const submit = form.querySelector('[type="submit"]');
        const error = form.querySelector('.entry-error');
        const details = conflictTemplate.content.firstElementChild.cloneNode(true);
        error.after(details);
        const caption = captions[collection];
        if (collection !== 'tasks') form.querySelector('.entry-note').textContent =
          'У связанных задач очистится соответствующее поле.';
        let expected = entry;

        cancel.addEventListener('click', () => dialog.close());
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!expected || removing) return;
          removing = submit.disabled = cancel.disabled = true;
          try {
            await window.plannerData.writeRecord(collection, undefined, expected);
            dialog.close();
            notify(caption.removed);
          } catch (problem) {
            error.textContent = problem.message;
            error.hidden = false;
            if ('current' in problem) {
              expected = problem.current;
              showCurrent(details, expected, collection);
              if (expected) submit.textContent = 'Удалить актуальную версию';
            }
          } finally {
            removing = cancel.disabled = false;
            submit.disabled = !expected;
          }
        });
        showDialog(`${caption.remove} «${entry.title ?? entry.name}»?`, form, cancel);
      });
    }

    function mountInline({ collection, panel, editor, trigger, onToggle }) {
      const editorPanel = editor.closest('.records-editor');
      function setVisible(visible) {
        editorPanel.hidden = !visible;
        panel.toggleAttribute('data-creating', visible);
        onToggle();
      }

      function cancel() {
        editor.replaceChildren();
        setVisible(false);
        trigger.focus({ preventScroll: true });
      }

      function openInline() {
        if (!window.plannerData.state().snapshot) return;
        if (editorPanel.hidden) {
          const form = makeForm(collection);
          form.setAttribute('aria-label', captions[collection].add);
          form.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            leaveDraft();
          });
          editor.replaceChildren(form);
          setVisible(true);
          trackDraft(form, cancel);
        }
        editor.querySelector('[name="title"]').focus({ preventScroll: true });
      }

      trigger.addEventListener('click', openInline);
      return openInline;
    }

    function closeDialog(event) {
      event.preventDefault();
      if (removing) return;
      if (draft?.form.parentElement === dialog) leaveDraft();
      else dialog.close();
    }

    dialog.addEventListener('cancel', closeDialog);
    dialog.querySelector('[data-entry-close]').addEventListener('click', closeDialog);
    return { leaveDraft, mountInline, openEdit, openRemoval, isOpen: () => dialog.open || discard.open };
  };
})();
