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
        ? 'Задача могла сохраниться. Повторите отправку из этой формы, чтобы узнать результат.'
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

    function fill(select, entries) {
      select.append(...entries.slice().sort((a, b) => names(a.name, b.name))
        .map(entry => new Option(entry.name, entry.id)));
    }

    function valuesFor(form) {
      const values = Object.fromEntries(new FormData(form));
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

    function showCurrent(details, task) {
      const current = details.querySelector('dl');
      current.replaceChildren();
      details.hidden = !task;
      if (!task) return;
      const { projects, people } = window.plannerData.entries();
      const fields = [
        ['Название', task.title],
        ['Описание', task.description],
        ['Дата', task.date],
        ['Время', task.time],
        ['Проект', projects.find(project => project.id === task.projectId)?.name],
        ['Ответственный', people.find(person => person.id === task.ownerId)?.name],
        ['Метки', task.tags.join(', ')],
      ];
      for (const [name, value] of fields) {
        const label = document.createElement('dt');
        const content = document.createElement('dd');
        label.textContent = name;
        content.textContent = value || '—';
        current.append(label, content);
      }
    }

    function makeForm(editing) {
      const form = template.content.firstElementChild.cloneNode(true);
      const { people, projects } = window.plannerData.entries();
      fill(form.elements.namedItem('owner'), people);
      fill(form.elements.namedItem('project'), projects);
      if (editing) {
        const values = {
          title: editing.title, description: editing.description,
          date: editing.date, time: editing.time, project: editing.projectId, owner: editing.ownerId,
          tags: editing.tags.join(', '),
        };
        for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value ?? '';
      }
      const original = valuesFor(form);
      const error = form.querySelector('.entry-error');
      const submit = form.querySelector('[type="submit"]');
      const cancel = form.querySelector('[data-entry-cancel]');
      const fields = [...form.querySelectorAll('input, textarea, select')];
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
          if (field instanceof HTMLSelectElement) field.disabled = locked;
          else field.readOnly = locked;
        }
      }

      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (draft?.form !== form || draft.pending || conflict || unavailable) return;
        let payload = draft.retryPayload;
        if (!payload) {
          const values = valuesFor(form);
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
          entry = await window.plannerData.writeRecord('tasks', payload, expected);
        } catch (problem) {
          if (problem.deletedId) {
            finishDraft();
            notify(problem.message);
            return;
          }
          draft.pending = false;
          draft.retryPayload = problem.rejected ? undefined : payload;
          lockFields(Boolean(draft.retryPayload));
          cancel.disabled = false;
          if ('current' in problem) {
            conflict = problem.current;
            unavailable = !conflict;
            showCurrent(details, conflict);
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
        if (!editing && entry) onSave(entry);
        notify('Задача сохранена');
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

    function openEdit(task) {
      leaveDraft(() => {
        const form = makeForm(task);
        trackDraft(form, () => dialog.close());
        showDialog('Редактировать задачу', form, form.elements.namedItem('title'));
      });
    }

    function openRemoval(task) {
      leaveDraft(() => {
        const form = removalTemplate.content.firstElementChild.cloneNode(true);
        const cancel = form.querySelector('[data-entry-cancel]');
        const submit = form.querySelector('[type="submit"]');
        const error = form.querySelector('.entry-error');
        const details = conflictTemplate.content.firstElementChild.cloneNode(true);
        error.after(details);
        let expected = task;

        cancel.addEventListener('click', () => dialog.close());
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!expected || removing) return;
          removing = submit.disabled = cancel.disabled = true;
          try {
            await window.plannerData.writeRecord('tasks', undefined, expected);
            dialog.close();
            notify('Задача удалена');
          } catch (problem) {
            error.textContent = problem.message;
            error.hidden = false;
            if ('current' in problem) {
              expected = problem.current;
              showCurrent(details, expected);
              if (expected) submit.textContent = 'Удалить актуальную версию';
            }
          } finally {
            removing = cancel.disabled = false;
            submit.disabled = !expected;
          }
        });
        showDialog(`Удалить задачу «${task.title}»?`, form, cancel);
      });
    }

    function mountInline({ panel, editor, trigger, onToggle }) {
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
          const form = makeForm();
          form.setAttribute('aria-label', 'Новая задача');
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
