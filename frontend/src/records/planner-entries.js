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
    let activeConflict;
    const renderedValues = new WeakMap();
    const controlNames = { name: 'title', projectId: 'project', ownerId: 'owner' };

    const data = window.plannerData;
    const formValues = form => valuesFor(form.dataset.collection, form);
    const hasChanges = () => draft?.form.isConnected && !draft.confirmedId &&
      (draft.retryPayload || Object.keys(changesSince(formValues(draft.form), draft.initial)).length > 0);

    function warnBeforeUnload(event) {
      if (!hasChanges() && !draft?.pending) return;
      event.preventDefault();
      event.returnValue = true;
    }

    function updateWarning() {
      if (hasChanges()) window.addEventListener('beforeunload', warnBeforeUnload);
      else window.removeEventListener('beforeunload', warnBeforeUnload);
    }

    function trackDraft(form, dismiss) {
      draft = { form, dismiss, initial: formValues(form), pending: false };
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

    function refreshChoices(form, baseline) {
      const { people, projects } = window.plannerData.entries();
      const project = form.elements.namedItem('project');
      const owner = form.elements.namedItem('owner');
      const hint = form.querySelector('[data-reference-hint]');
      const groups = [
        [project, projects, baseline?.projectId, 'Выбранный проект недоступен. Выберите другой проект или «Без проекта».'],
        [owner, people, baseline?.ownerId, 'Выбранный ответственный недоступен. Выберите другого человека или «Не назначен».'],
      ];

      const messages = [];
      for (const [select, entries, original, message] of groups) {
        const selected = select.selectedOptions[0];
        const value = select.value;
        const options = entries.slice().sort((a, b) => names(a.name, b.name))
          .map(entry => new Option(entry.name, entry.id));
        const missing = value && !entries.some(entry => entry.id === value);
        if (missing) {
          selected.dataset.name ??= selected.text;
          selected.textContent = 'Недоступно — ' + selected.dataset.name;
          options.push(selected);
        }
        select.replaceChildren(select.options[0], ...options);
        select.value = value;
        const invalid = missing && value !== original;
        if (invalid) messages.push(message);
        select.setCustomValidity(invalid ? message : '');
      }
      hint.textContent = messages.join(' ');
      hint.hidden = !messages.length;
    }

    function refreshDraftContext() {
      if (draft?.form.dataset.collection === 'tasks' && !draft.pending && !draft.retryPayload && !draft.confirmedId) {
        refreshChoices(draft.form, draft.initial);
      }
      if (activeConflict && dialog.open) refreshConflict(activeConflict);
    }
    data.subscribe(refreshDraftContext);

    // Text inputs strip CR and LF. Inside quotes, keep them as quote-prefixed control pictures.
    const tagEscapeCodes = { '"': '"', '\r': '␍', '\n': '␊' };
    const tagEscapeValues = { '"': '"', '␍': '\r', '␊': '\n' };

    function formatTags(tags) {
      return tags.map(tag => /[",\r\n]/.test(tag)
        ? '"' + tag.replace(/["\r\n]/g, char => '"' + tagEscapeCodes[char]) + '"'
        : tag).join(', ');
    }

    function parseTags(text) {
      const tags = [];
      const input = text.trim();
      const fields = /("(?:[^"]|"["␍␊])*"\s*|[^",\s][^,]*)?(?:,\s*|$)/gy;
      while (fields.lastIndex < input.length) {
        const match = fields.exec(input);
        if (!match) return null;
        const field = (match[1] ?? '').trim();
        const tag = field.startsWith('"')
          ? field.slice(1, -1).replace(/"(["␍␊])/g, (_, code) => tagEscapeValues[code]).trim()
          : field;
        if (tag) tags.push(tag);
      }
      return tags;
    }

    function valuesFor(collection, form) {
      const fields = new FormData(form);
      const rendered = renderedValues.get(form);
      function read(key) {
        const field = controlNames[key] ?? key;
        const text = fields.get(field);
        if (rendered?.fields.get(field) === text) return rendered.values[key];
        // Keep unfinished quoted input as text so it stays in the draft.
        if (key === 'tags') return parseTags(text) ?? text;
        return text;
      }
      if (collection === 'projects') return { title: read('title'), description: read('description') };
      if (collection === 'people') return {
        name: read('name'), description: read('description'), role: read('role'), avatar: read('avatar') || null,
      };
      return {
        title: read('title'),
        description: read('description'),
        date: read('date') || null,
        time: read('time') || null,
        projectId: read('projectId') || null,
        ownerId: read('ownerId') || null,
        tags: read('tags'),
      };
    }

    function changesSince(values, base) {
      return Object.fromEntries(Object.entries(values).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(base[key])));
    }

    function recordValues(collection, entry) {
      const { title, description, date, time, projectId, ownerId, tags, name, role, avatar } = entry;
      if (collection === 'tasks') return { title, description, date, time, projectId, ownerId, tags };
      if (collection === 'people') return { name, description, role, avatar };
      return { title, description };
    }

    function fillValues(collection, form, values, baseline = values) {
      for (const [key, value] of Object.entries(values)) {
        const control = form.elements.namedItem(controlNames[key] ?? key);
        if (control instanceof HTMLSelectElement && value &&
            ![...control.options].some(option => option.value === value)) {
          control.append(new Option(value, value));
        }
        control.value = key === 'tags' && Array.isArray(value) ? formatTags(value) : value ?? '';
      }
      if (collection === 'tasks') refreshChoices(form, baseline);
      // Form controls can normalize text when displaying a stored value.
      renderedValues.set(form, { fields: new FormData(form), values });
    }

    function showCurrent(details, entry, collection) {
      const current = details.querySelector('dl');
      current.replaceChildren();
      details.hidden = !entry;
      if (!entry) return false;
      let unresolved = false;
      function referenceLabel(entries, id) {
        if (!id) return null;
        const name = entries.find(record => record.id === id)?.name;
        if (!name) unresolved = true;
        return name ?? id;
      }
      const fields = [[collection === 'people' ? 'Имя' : 'Название', entry.name ?? entry.title],
        ['Описание', entry.description]];
      if (collection === 'tasks') {
        const { projects, people } = window.plannerData.entries();
        fields.push(
          ['Дата', entry.date], ['Время', entry.time],
          ['Проект', referenceLabel(projects, entry.projectId)],
          ['Ответственный', referenceLabel(people, entry.ownerId)],
          ['Метки', formatTags(entry.tags)],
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
      return unresolved;
    }

    function refreshConflict(conflict) {
      const { collection, id, details, error, submit, current } = conflict;
      const record = data.state().snapshot[collection].find(entry => entry.id === id);
      if (!record || (current && record.version > current.version)) conflict.current = record ?? null;
      if (!conflict.current) {
        activeConflict = undefined;
        submit.disabled = true;
        error.textContent = 'Запись удалена или недоступна.';
        error.hidden = false;
      }
      return showCurrent(details, conflict.current, collection);
    }

    function showConflict(conflict) {
      activeConflict = conflict;
      if (refreshConflict(conflict)) void data.refresh();
      return conflict;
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
      return paint;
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
        const hint = form.querySelector('[data-tags-hint]');
        hint.id = editing ? 'edit-task-tags-hint' : 'create-task-tags-hint';
        form.elements.namedItem('tags').setAttribute('aria-describedby', hint.id);
        refreshChoices(form);
        for (const select of form.querySelectorAll('[name="project"], [name="owner"]')) {
          select.addEventListener('change', refreshDraftContext);
        }
      }
      if (editing) fillValues(collection, form, recordValues(collection, editing));
      const paintAvatar = person ? mountAvatar(form) : undefined;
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

      accept.hidden = false;
      accept.addEventListener('click', () => {
        if (!conflict?.current) return;
        const localChanges = changesSince(formValues(form), draft.initial);
        expected = conflict.current;
        draft.initial = recordValues(collection, expected);
        fillValues(collection, form, { ...draft.initial, ...localChanges }, draft.initial);
        paintAvatar?.();
        conflict = activeConflict = undefined;
        updateWarning();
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
        if (draft?.form !== form || draft.pending || conflict) return;
        let payload = draft.retryPayload;
        if (!draft.confirmedId && !payload) {
          const values = formValues(form);
          if (typeof values.tags === 'string') {
            error.textContent = 'Проверьте, закрыты ли кавычки. Кавычку внутри метки удвойте.';
            error.hidden = false;
            form.elements.namedItem('tags').focus();
            return;
          }
          payload = editing
            ? changesSince(values, draft.initial)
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
        submit.textContent = draft.confirmedId ? 'Обновляем список…' : 'Сохраняем…';
        let entry;
        try {
          entry = draft.confirmedId ? await data.confirmCreated(collection, draft.confirmedId)
            : await data.writeRecord(collection, payload, expected);
        } catch (problem) {
          if (problem.deletedId) {
            finishDraft();
            notify(problem.message);
            return;
          }
          draft.pending = false;
          draft.confirmedId = problem.confirmedId;
          draft.retryPayload = problem.rejected || draft.confirmedId ? undefined : payload;
          lockFields(Boolean(draft.retryPayload || draft.confirmedId));
          refreshDraftContext();
          if (draft.confirmedId) cancel.textContent = 'Закрыть';
          cancel.disabled = false;
          submit.textContent = draft.confirmedId ? 'Обновить список'
            : draft.retryPayload ? 'Повторить сохранение' : saveLabel;
          error.textContent = draft.retryPayload
            ? problem.message + ' Повторите сохранение с теми же данными.' : problem.message;
          error.hidden = false;
          if ('current' in problem) {
            conflict = showConflict({ collection, id: expected.id, details, error, submit, current: problem.current });
          }
          updateWarning();
          submit.disabled = Boolean(conflict);
          (conflict?.current ? details.querySelector('summary') : conflict ? cancel : submit).focus();
          return;
        }
        finishDraft();
        if (!editing && entry) onSave(collection, entry);
        notify(entry ? caption.saved : 'Сохранённая запись уже удалена.');
      });
      cancel.addEventListener('click', () => leaveDraft());
      return form;
    }

    function showDialog(title, form, focus) {
      activeConflict = undefined;
      heading.textContent = title;
      dialog.querySelector('form')?.remove();
      dialog.append(form);
      dialog.showModal();
      dialog.scrollTop = 0;
      focus.focus({ preventScroll: true });
    }

    function canChangeEntry(collection) {
      if (collection !== 'tasks' || data.ensureTaskVersions()) return true;
      notify('Обновляем список задач. После загрузки повторите действие.');
      return false;
    }

    function openEdit(collection, entry, restoreFocus) {
      if (!canChangeEntry(collection)) {
        restoreFocus?.();
        return;
      }
      leaveDraft(() => {
        const form = makeForm(collection, entry);
        trackDraft(form, () => {
          dialog.close();
          restoreFocus?.(dialog);
        });
        showDialog(captions[collection].edit, form, form.elements.namedItem('title'));
      });
    }

    function openRemoval(collection, entry, onRemoved, onCancel) {
      if (!canChangeEntry(collection)) {
        onCancel?.();
        return;
      }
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
        let conflict;

        function closeRemoval(restoreFocus) {
          dialog.close();
          restoreFocus?.(dialog);
        }
        cancel.addEventListener('click', () => closeRemoval(onCancel));
        form.addEventListener('submit', async event => {
          event.preventDefault();
          const expected = conflict ? conflict.current : entry;
          if (!expected || removing) return;
          removing = submit.disabled = cancel.disabled = true;
          try {
            await window.plannerData.writeRecord(collection, undefined, expected);
            closeRemoval(onRemoved);
            notify(caption.removed);
          } catch (problem) {
            error.textContent = problem.message;
            error.hidden = false;
            if ('current' in problem) {
              conflict ??= { collection, id: entry.id, details, error, submit, current: problem.current };
              showConflict(conflict);
              if (conflict.current) submit.textContent = 'Удалить актуальную версию';
            } else if (conflict?.current === null) {
              refreshConflict(conflict);
            }
          } finally {
            removing = cancel.disabled = false;
            submit.disabled = conflict?.current === null;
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
      dialog.querySelector('form [data-entry-cancel]').click();
    }

    dialog.addEventListener('close', () => {
      if (!dialog.open) activeConflict = undefined;
    });
    dialog.addEventListener('cancel', closeDialog);
    dialog.querySelector('[data-entry-close]').addEventListener('click', closeDialog);
    return { leaveDraft, mountInline, openEdit, openRemoval, notify, isOpen: () => dialog.open || discard.open };
  };
})();
