(() => {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const wrap = (value, range) => ((value % range) + range) % range;
  const arcDelta = (from, to) => wrap(to - from + 180, 360) - 180;
  function angleForSection(angle, index, slots) {
    const slot = slots[index];
    return 360 * Math.round((angle + slot) / 360) - slot + 0;
  }

  function sectionForAngle(angle, slots) {
    let nearest = 0;
    let shortest = Infinity;
    for (const [index, slot] of slots.entries()) {
      const distance = Math.abs(arcDelta(angle, -slot));
      if (distance < shortest) {
        nearest = index;
        shortest = distance;
      }
    }
    return nearest;
  }

  function snapAngle(angle, slots, velocity = 0) {
    const projected = angle + clamp(velocity * 145, -63, 63);
    return angleForSection(projected, sectionForAngle(projected, slots), slots);
  }
  const containsWheelPoint = ({ left, top, width, height }, x, y) =>
    Math.hypot(x - left - width / 2, y - top - height / 2) <= Math.min(width, height) / 2;

  if (typeof module === 'object') {
    module.exports = { arcDelta, snapAngle, sectionForAngle, angleForSection, containsWheelPoint };
    return;
  }

  const planner = document.querySelector('.planner');
  const stage = document.querySelector('#stage');
  const mandala = document.querySelector('#mandala');
  const ganesha = document.querySelector('#ganesha');
  const content = document.querySelector('.spread');
  const experience = document.querySelector('.experience');
  const announcement = document.querySelector('#current-section');
  const section = document.querySelector('#section');
  const sectionTitle = document.querySelector('#section-title');
  const sectionTitleLabel = sectionTitle.querySelector('#section-title-label');
  const sectionBody = document.querySelector('#section-body');
  const data = window.plannerData;
  const card = window.createPlannerTaskCard(planner, ganesha,
    (tag, task) => navigateSection('tasks', { tag, task: task.id }),
    (task, restoreFocus) => creation.openEdit('tasks', task, restoreFocus),
    (task, restoreFocus) => creation.openRemoval('tasks', task, restoreFocus, restoreFocus), navigateSection);
  const calendar = window.createPlannerCalendar(sectionTitle, card.open, data.entries);
  const entryKinds = { task: 'tasks', project: 'projects', person: 'people' };
  const selectionProperties = { tasks: 'task', projects: 'project', people: 'person' };
  const creation = window.createPlannerEntryCard(planner,
    (kind, entry) => navigateSection(kind, { [selectionProperties[kind]]: entry.id }));
  const load = planner.querySelector('#planner-load');
  const loadMessage = load.querySelector('#planner-load-message');
  const retry = load.querySelector('#planner-retry');
  const flash = document.querySelector('.mandala-flash');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const buttons = [...mandala.querySelectorAll('.mandala-section')];
  const groups = [...mandala.querySelectorAll('.mandala-slot')];
  const slots = groups.map(group => Number(group.dataset.angle));
  const newEntries = mandala.querySelectorAll('[data-create]');
  let currentSection;
  let displayedEntries;

  let angle = 0;
  let frame = 0;
  let spinTarget = null;
  let gesture = null;
  let viewBeforeMenu = planner.dataset.view;
  let suppressClick = false;
  let selected = buttons[0];
  const controlOrnaments = new WeakMap();

  groups.forEach((group, index) => group.style.setProperty('--slot', slots[index] + 'deg'));

  function changeControlOrnament(button) {
    if (!getComputedStyle(button).getPropertyValue('--control-ornament')) return;
    const previous = controlOrnaments.get(button) ?? Math.floor(Math.random() * 5);
    const next = (previous + 1 + Math.floor(Math.random() * 4)) % 5;
    controlOrnaments.set(button, next);
    const ornament = new URL('assets/control-rosette.svg?v=dots#ornament-' + (next + 1), document.baseURI);
    button.style.setProperty('--control-ornament', 'url("' + ornament.href + '")');
  }

  planner.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch' && event.target.matches('button:enabled')) {
      changeControlOrnament(event.target);
    }
  }, true);
  planner.addEventListener('focusin', event => {
    if (event.target.matches('button:enabled:focus-visible')) changeControlOrnament(event.target);
  });

  const slotFor = button => groups.indexOf(button.parentElement);
  const listAt = value => groups[sectionForAngle(value, slots)].firstElementChild;

  function showAngle(value) {
    angle = value;
    mandala.style.setProperty('--spin', angle + 'deg');
    mandala.style.setProperty('--inlay-spin', -angle * .6 + 'deg');
    mandala.style.setProperty('--heart-spin', angle * .28 + 'deg');
  }

  function updateSelection(buttonToSelect) {
    selected = buttonToSelect;
    for (const button of buttons) {
      if (button === selected) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    const context = selected.getAttribute('aria-description');
    announcement.textContent = 'Выбрано «' + selected.ariaLabel + '»' + (context ? '. ' + context : '');
  }

  function stopSpin() {
    cancelAnimationFrame(frame);
    frame = 0;
    spinTarget = null;
  }

  function spinTo(target, buttonToSelect = listAt(target)) {
    stopSpin();
    updateSelection(buttonToSelect);
    const from = angle;
    const distance = target - from;
    if (reducedMotion.matches || Math.abs(distance) < .1) {
      showAngle(target);
      return;
    }

    spinTarget = target;
    const start = performance.now();
    const duration = clamp(300 + Math.abs(distance) * 2.05, 340, 720);
    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      showAngle(from + distance * (1 - Math.pow(1 - t, 3.6)));
      if (t < 1) frame = requestAnimationFrame(step);
      else {
        stopSpin();
      }
    }
    frame = requestAnimationFrame(step);
  }

  function turn(direction) {
    if (planner.dataset.view !== 'menu' || gesture) return;
    const base = spinTarget ?? angle;
    const adjacent = wrap(buttons.indexOf(selected) + (direction === 'previous' ? -1 : 1), buttons.length);
    const button = buttons[adjacent];
    spinTo(angleForSection(base, slotFor(button), slots), button);
  }

  function setView(view, returnFocus = false) {
    const previous = planner.dataset.view;
    const menu = view === 'menu';
    if (menu && previous !== 'menu') viewBeforeMenu = previous;
    planner.dataset.view = view;
    section.hidden = (menu ? viewBeforeMenu : view) !== 'section';
    experience.inert = !menu;
    content.inert = menu;
    calendar.setInert(menu);
    ganesha.inert = menu;
    stage.classList.toggle('is-revealing', menu && previous !== 'menu');
    if (menu) {
      updateSelection(listAt(angle));
      stage.focus({ preventScroll: true });
    } else {
      if (previous === 'menu') {
        const interrupted = gesture;
        gesture = null;
        if (interrupted && mandala.hasPointerCapture(interrupted.id)) {
          mandala.releasePointerCapture(interrupted.id);
        }
        stage.classList.remove('is-dragging');
        stopSpin();
        showAngle(snapAngle(angle, slots));
      }
      announcement.textContent = '';
      const focusTarget = view === 'section' && !returnFocus ? sectionTitle : ganesha;
      focusTarget.focus({ preventScroll: true });
    }
  }

  function selectionAfterRemoval(list, entries) {
    const removedRow = list.querySelector('[aria-pressed="true"]')?.parentElement;
    if (removedRow) {
      const remaining = new Map(entries.map(entry => [entry.id, entry]));
      for (const side of ['nextElementSibling', 'previousElementSibling']) {
        for (let row = removedRow[side]; row; row = row[side]) {
          const entry = remaining.get(row.querySelector('[' + list.dataset.refreshFocus + ']')?.getAttribute(list.dataset.refreshFocus));
          if (entry) return entry;
        }
      }
    }
    return entries[0];
  }

  function sectionEntryFocus(entry, trigger) {
    const panel = trigger.closest('.planner-records');
    return dialog => {
      const active = document.activeElement;
      if (active !== trigger && active !== document.body && !dialog?.contains(active)) return;
      const list = panel.querySelector('.records-index .records-scroll');
      const target = panel.dataset.selectedRecord === entry.id
        ? trigger : list.querySelector('[aria-pressed="true"]') ?? list;
      target.focus();
    };
  }

  function editSectionEntry(collection, entry, trigger) {
    creation.openEdit(collection, entry, sectionEntryFocus(entry, trigger));
  }

  function removeSectionEntry(collection, entry, trigger) {
    const restoreFocus = sectionEntryFocus(entry, trigger);
    creation.openRemoval(collection, entry, restoreFocus, restoreFocus);
  }

  function renderSection(button, selection = {}) {
    const name = button.dataset.section;
    section.dataset.section = name;
    sectionTitleLabel.textContent = button.ariaLabel;
    const mountSection = window.plannerSections?.[name];
    const template = document.getElementById(name);
    sectionBody.replaceChildren();
    if (!mountSection && template) sectionBody.append(template.content.cloneNode(true));
    calendar.mount(sectionBody.querySelector('.calendar-grid'), selection.date);
    currentSection = mountSection?.(sectionBody, {
      ...data.entries(), selection, navigate: navigateSection,
      mountInlineEntry: creation.mountInline, leaveDraft: creation.leaveDraft,
      editEntry: editSectionEntry, removeEntry: removeSectionEntry, selectionAfterRemoval,
    });
    content.scrollTop = 0;
  }

  function navigateSection(name, selection, afterNavigate) {
    const button = buttons.find(candidate => candidate.dataset.section === name);
    if (!button) return;
    creation.leaveDraft(() => {
      stopSpin();
      showAngle(angleForSection(angle, slotFor(button), slots));
      renderSection(button, selection);
      setView('section');
      afterNavigate?.();
    });
  }

  function activateButton(button) {
    if (!button || button.disabled || planner.dataset.view !== 'menu') return;
    const target = entryKinds[button.dataset.create];
    if (!target) {
      navigateSection(button.dataset.section);
      return;
    }
    if (section.dataset.section === target) {
      setView('section');
      currentSection.openNewEntry();
    } else navigateSection(target, {}, () => currentSection.openNewEntry());
  }

  function closeMenu() {
    setView(viewBeforeMenu, true);
  }

  const requestedSection = new URLSearchParams(location.search).get('section');
  const firstSection = buttons.find(button => button.dataset.section === requestedSection) ?? buttons[0];
  renderSection(firstSection);
  section.hidden = false;
  showAngle(angleForSection(angle, slotFor(firstSection), slots));

  function isSectionControlVisible(control) {
    const bounds = control.getBoundingClientRect();
    let left = Math.max(0, bounds.left);
    let right = Math.min(innerWidth, bounds.right);
    let top = Math.max(0, bounds.top);
    let bottom = Math.min(innerHeight, bounds.bottom);

    for (let parent = control.parentElement; parent && left < right && top < bottom; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (overflowX === 'visible' && overflowY === 'visible') continue;
      const clip = parent.getBoundingClientRect();
      if (overflowX !== 'visible') {
        const start = clip.left + parent.clientLeft;
        left = Math.max(left, start);
        right = Math.min(right, start + parent.clientWidth);
      }
      if (overflowY !== 'visible') {
        const start = clip.top + parent.clientTop;
        top = Math.max(top, start);
        bottom = Math.min(bottom, start + parent.clientHeight);
      }
    }
    return left < right && top < bottom;
  }

  function captureSectionFocus() {
    const active = document.activeElement;
    if (!sectionBody.contains(active)) return;
    const list = active.closest('[data-refresh-focus]');
    const attribute = list && (active.dataset.completionId ? 'data-completion-id' : list.dataset.refreshFocus);
    const key = attribute && active.getAttribute(attribute);
    if (!key) return;

    // Scrolling can move a keyboard-focused control out of view without changing :focus-visible.
    const keyboardFocus = active.matches(':focus-visible');
    const wasVisible = keyboardFocus && isSectionControlVisible(active);
    const panel = list.closest('.planner-records');
    const indexPanel = panel.querySelector('.records-index');
    const isMainList = indexPanel.contains(list);
    const record = panel.dataset.selectedRecord;
    const buttonSelector = `button[${attribute}]`;
    const matchSelector = `button[${attribute}="${CSS.escape(key)}"]`;
    const occurrence = [...list.querySelectorAll(matchSelector)].indexOf(active);
    const position = isMainList ? [...list.querySelectorAll(buttonSelector)].indexOf(active) : -1;
    return () => {
      const focused = document.activeElement;
      if (focused !== document.body && focused !== active) return;
      const sameContext = isMainList || panel.dataset.selectedRecord === record;
      const matches = sameContext ? list.querySelectorAll(matchSelector) : [];
      let target = matches[occurrence] ?? matches[0];
      if (target?.closest('[hidden], [inert]')) target = undefined;
      if (target === focused) return;
      const revealFocus = wasVisible || (keyboardFocus && !target);
      if (!target && isMainList) {
        const rows = list.querySelectorAll(buttonSelector);
        target = rows[Math.min(position, rows.length - 1)];
      }
      target ??= indexPanel.querySelector('[aria-pressed="true"]') ?? indexPanel.querySelector('.records-scroll');
      target.focus({ preventScroll: true });
      if (revealFocus && document.activeElement === target) {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
  }

  function syncData() {
    const { snapshot, entries, loading, error } = data.state();
    load.hidden = !loading && !error;
    loadMessage.textContent = error || (loading ? 'Загружаем ежедневник…' : '');
    retry.hidden = !error;
    sectionBody.hidden = !snapshot;
    for (const button of newEntries) button.disabled = !snapshot;

    if (entries === displayedEntries) return;
    displayedEntries = entries;
    calendar.refresh();
    const restoreSectionFocus = captureSectionFocus();
    currentSection?.refresh(entries);
    restoreSectionFocus?.();
    card.refresh(entries.tasks);
  }

  data.subscribe(syncData);
  const pendingCompletions = new Set();
  planner.addEventListener('click', async event => {
    const button = event.target.closest('.task-check');
    if (!button) return;
    const id = button.dataset.completionId;
    const task = data.entries().tasks.find(entry => entry.id === id);
    if (!task || pendingCompletions.has(id)) return;
    const errorBox = button.closest('#task-card')?.querySelector('.completion-error');
    const report = message => {
      if (errorBox?.closest('dialog[open]')) errorBox.textContent = message;
      else creation.notify(message);
    };
    if (!data.ensureTaskVersions()) {
      report('Обновляем список задач. После загрузки повторите действие.');
      return;
    }
    if (errorBox) errorBox.textContent = '';
    const completed = !task.completed;
    pendingCompletions.add(id);
    button.setAttribute('aria-busy', 'true');
    try {
      await data.writeRecord('tasks', { completed }, task);
    } catch (problem) {
      if (problem.current?.completed !== completed) report(problem.message);
      if (!problem.rejected) void data.refresh();
    } finally {
      pendingCompletions.delete(id);
      button.removeAttribute('aria-busy');
    }
  });
  retry.addEventListener('click', async () => {
    await data.refresh();
    if (load.hidden && document.activeElement === document.body) sectionTitle.focus();
  });
  window.addEventListener('focus', () => {
    if (!document.hidden) data.refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) data.refresh();
  });
  data.refresh();

  sectionBody.addEventListener('click', event => {
    const trigger = event.target.closest('[data-task]');
    if (trigger) calendar.openSectionTask(trigger, event);
  });

  ganesha.addEventListener('click', event => {
    if (event.button === 0 && planner.dataset.view !== 'menu') setView('menu');
  });
  flash.addEventListener('animationend', () => stage.classList.remove('is-revealing'));

  mandala.addEventListener('click', event => {
    if (suppressClick) return;
    if (event.target.closest('.mandala-center')) closeMenu();
    else activateButton(event.target.closest('.mandala-section'));
  });

  experience.addEventListener('click', event => {
    if (planner.dataset.view !== 'menu' || suppressClick || event.target.closest('.mandala-section')) return;
    if (!containsWheelPoint(mandala.getBoundingClientRect(), event.clientX, event.clientY)) closeMenu();
  });

  function polar(x, y, drag) {
    return Math.atan2(y - drag.cy, x - drag.cx) * 180 / Math.PI;
  }

  mandala.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const rect = mandala.getBoundingClientRect();
    if (!containsWheelPoint(rect, event.clientX, event.clientY)) return;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    gesture = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      cx: centerX, cy: centerY, size: rect.width,
      radial: Math.hypot(event.clientX - centerX, event.clientY - centerY) > rect.width * .22,
      distance: 0, speed: 0, time: event.timeStamp, moved: false,
    };
  });

  mandala.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) < 7) return;
      gesture.moved = true;
      gesture.start = angle;
      stopSpin();
      stage.classList.add('is-dragging');
      mandala.setPointerCapture(event.pointerId);
    }

    const nearCenter = Math.hypot(event.clientX - gesture.cx, event.clientY - gesture.cy) < gesture.size * .13;
    const previousAtCenter = Math.hypot(gesture.x - gesture.cx, gesture.y - gesture.cy) < gesture.size * .13;
    const delta = gesture.radial
      ? (nearCenter || previousAtCenter ? 0 : arcDelta(
        polar(gesture.x, gesture.y, gesture), polar(event.clientX, event.clientY, gesture)))
      : (dx - dy * .6) * 210 / gesture.size;
    gesture.distance += delta;
    const speed = delta / Math.max(8, event.timeStamp - gesture.time);
    gesture.speed = gesture.speed * .44 + speed * .56;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    gesture.time = event.timeStamp;
    showAngle(gesture.start + gesture.distance);
  });

  function endGesture(event, cancelled = false) {
    if (gesture?.id !== event.pointerId) return;
    const finished = gesture;
    gesture = null;
    if (!finished.moved) return;
    stage.classList.remove('is-dragging');
    if (mandala.hasPointerCapture(event.pointerId)) mandala.releasePointerCapture(event.pointerId);
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const velocity = event.timeStamp - finished.time < 90 ? finished.speed : 0;
    spinTo(cancelled ? snapAngle(finished.start, slots) : snapAngle(angle, slots, velocity));
  }

  mandala.addEventListener('pointerup', event => endGesture(event));
  mandala.addEventListener('pointercancel', event => endGesture(event, true));
  mandala.addEventListener('lostpointercapture', event => endGesture(event, true));
  mandala.addEventListener('pointerleave', event => {
    if (gesture?.id === event.pointerId && !gesture.moved) gesture = null;
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches && spinTarget !== null) spinTo(spinTarget, selected);
  });

  planner.addEventListener('keydown', event => {
    if (event.target.closest('dialog[open]') || card.isOpen() || creation.isOpen() || calendar.isOpen()) return;
    const view = planner.dataset.view;
    if (event.key === 'Escape' && view !== 'home') {
      event.preventDefault();
      if (view === 'menu') closeMenu();
      else setView('menu');
    } else if (view === 'menu') {
      const keyTurns = { ArrowLeft: 'previous', ArrowUp: 'previous', ArrowRight: 'next', ArrowDown: 'next' };
      const direction = keyTurns[event.key];
      if (direction) {
        event.preventDefault();
        turn(direction);
      } else if (event.key === 'Enter' && event.target === stage) {
        event.preventDefault();
        activateButton(selected);
      }
    }
  });
})();
