(() => {
  window.createPlannerEntryCard = (planner, onSave) => {
    const discard = planner.querySelector('#draft-discard');
    const status = planner.querySelector('#planner-status');
    const template = document.querySelector('#entry-form-template');
    const names = new Intl.Collator('ru').compare;
    let draft;
    let continueAfterDiscard;
    let statusTimer;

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

    function fill(select, entries) {
      select.append(...entries.slice().sort((a, b) => names(a.name, b.name))
        .map(entry => new Option(entry.name, entry.id)));
    }

    function makeForm() {
      const form = template.content.firstElementChild.cloneNode(true);
      const { people, projects } = window.plannerData.entries();
      fill(form.elements.namedItem('owner'), people);
      fill(form.elements.namedItem('project'), projects);
      const error = form.querySelector('.entry-error');
      const submit = form.querySelector('[type="submit"]');
      const cancel = form.querySelector('[data-entry-cancel]');
      const fields = [...form.querySelectorAll('input, textarea, select')];
      let requestId;

      function lockFields(locked) {
        for (const field of fields) {
          if (field instanceof HTMLSelectElement) field.disabled = locked;
          else field.readOnly = locked;
        }
      }

      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (draft?.form !== form || draft.pending) return;
        let payload = draft.retryPayload;
        if (!payload) {
          const values = Object.fromEntries(new FormData(form));
          payload = {
            requestId: requestId ??= crypto.randomUUID(),
            title: values.title,
            description: values.description,
            date: values.date || null,
            time: values.time || null,
            projectId: values.project || null,
            ownerId: values.owner || null,
            tags: [...new Set(values.tags.split(',').map(tag => tag.trim()).filter(Boolean))],
          };
        }
        draft.pending = true;
        lockFields(true);
        submit.disabled = cancel.disabled = true;
        error.hidden = true;
        submit.textContent = 'Сохраняем…';
        let entry;
        try {
          entry = await window.plannerData.createTask(payload);
        } catch (problem) {
          draft.retryPayload = problem.rejected ? undefined : payload;
          error.textContent = draft.retryPayload
            ? problem.message + ' Повторите сохранение с теми же данными.'
            : problem.message;
          error.hidden = false;
        } finally {
          draft.pending = false;
          lockFields(Boolean(draft.retryPayload));
          submit.disabled = cancel.disabled = false;
          submit.textContent = draft.retryPayload ? 'Повторить сохранение' : 'Создать';
        }
        if (entry) {
          finishDraft();
          onSave(entry);
          clearTimeout(statusTimer);
          status.textContent = 'Задача сохранена';
          statusTimer = setTimeout(() => { status.textContent = ''; }, 3500);
        } else {
          submit.focus({ preventScroll: true });
        }
      });
      cancel.addEventListener('click', () => leaveDraft());
      return form;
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

    return { leaveDraft, mountInline, isOpen: () => discard.open };
  };
})();
