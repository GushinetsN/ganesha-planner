(() => {
  const deck = document.querySelector('.calendar-deck');
  const slots = [...deck.querySelectorAll('button')];
  const note = deck.closest('.calendar-message');
  const daily = note.querySelector('.deck-daily-card');
  const thumbnail = daily.querySelector('img');
  const status = document.querySelector('#deck-status');
  const dialog = document.querySelector('#deck-dialog');
  const viewer = document.querySelector('#deck-viewer');
  const picture = viewer.querySelector('.deck-picture');
  const viewStatus = document.querySelector('#deck-view-status');
  const description = document.querySelector('#deck-description');
  const title = document.querySelector('#deck-card-title');
  const story = document.querySelector('#deck-card-story');
  const artworkRoot = new URL('assets/metaphor-cards/', document.baseURI);
  const data = window.plannerData;

  let cards;
  let deckRequest;
  let choosing;
  let openedDate;
  let failure;

  const artworkUrl = card => new URL(card.artwork, artworkRoot).href;

  function loadDeck() {
    return deckRequest ??= fetch(new URL('cards.json', artworkRoot))
      .then(response => {
        if (!response.ok) throw new Error('Не удалось загрузить колоду. Обновите страницу.');
        return response.json();
      })
      .then(catalog => { cards = new Map(catalog.map(card => [card.id, card])); })
      .finally(() => { deckRequest = undefined; });
  }

  function paintDay() {
    const snapshot = data.state().snapshot;
    if (!snapshot) return;
    const { today, dailyCardId } = snapshot;
    if (dialog.open && today !== openedDate) dialog.close();
    const card = cards?.get(dailyCardId);
    deck.hidden = Boolean(dailyCardId);
    daily.hidden = !card;
    if (card) {
      if (daily.dataset.card !== card.id) thumbnail.src = artworkUrl(card);
      daily.dataset.card = card.id;
      daily.setAttribute('aria-label', `Открыть карту дня «${card.title}»`);
    }
    const busy = choosing === today;
    for (const slot of slots) slot.disabled = busy;
    status.textContent = failure?.date === today ? failure.message : busy ? 'Открываем карту…' : '';
    status.hidden = !status.textContent;
  }

  async function refreshDay() {
    paintDay();
    const snapshot = data.state().snapshot;
    if (!snapshot?.dailyCardId || cards) return;
    try {
      await loadDeck();
      if (failure?.date === snapshot.today) failure = undefined;
    } catch {
      failure = { date: snapshot.today, message: 'Не удалось загрузить колоду. Обновите страницу.' };
    }
    paintDay();
  }

  function setDescription(open) {
    description.hidden = !open;
    viewer.setAttribute('aria-expanded', String(open));
    viewer.setAttribute('aria-label', (open ? 'Вернуться к иллюстрации «' : 'Показать описание карты «') + title.textContent + '»');
    if (open) viewer.setAttribute('aria-describedby', story.id);
    else viewer.removeAttribute('aria-describedby');
  }

  async function showCard(selection, draw) {
    if (!cards) await loadDeck();
    const snapshot = data.state().snapshot;
    if (draw?.aborted || !data.isCurrentDate(selection.date) || selection.cardId !== snapshot.dailyCardId ||
        note.closest('[hidden], [inert]') || document.querySelector('dialog[open]')) return;

    const card = cards.get(selection.cardId);
    if (!card) throw new Error('Карты нет в каталоге.');
    paintDay();
    const image = new Image();
    image.alt = '';
    image.src = artworkUrl(card);
    picture.replaceChildren(image);
    title.textContent = card.title;
    story.textContent = card.myth;
    setDescription(false);
    viewer.dataset.revealed = 'false';
    viewer.dataset.flip = String(Boolean(draw));
    viewStatus.textContent = 'Открываю карту…';
    openedDate = selection.date;
    daily.focus({ preventScroll: true });
    dialog.showModal();

    try {
      await image.decode();
    } catch {
      if (dialog.open && picture.firstChild === image) {
        viewStatus.textContent = 'Рисунок не загрузился. Нажмите на карту, чтобы прочитать историю.';
      }
      return;
    }
    if (!dialog.open || picture.firstChild !== image) return;
    viewStatus.textContent = '';
    viewer.dataset.revealed = 'true';
  }

  for (const [position, slot] of slots.entries()) {
    slot.addEventListener('click', async () => {
      const snapshot = data.state().snapshot;
      if (!snapshot || snapshot.dailyCardId || choosing === snapshot.today) return;
      const date = snapshot.today;
      choosing = date;
      failure = undefined;
      paintDay();
      const draw = new AbortController();
      const cancelReveal = () => draw.abort();
      const interaction = { capture: true, signal: draw.signal };
      document.addEventListener('focusin', cancelReveal, interaction);
      document.addEventListener('pointerdown', cancelReveal, interaction);
      try {
        const selection = await data.chooseDailyCard(position);
        if (selection) await showCard(selection, draw.signal);
      } catch (problem) {
        if (date === data.state().snapshot?.today) failure = { date, message: problem.message };
      } finally {
        draw.abort();
        if (choosing === date) choosing = undefined;
        paintDay();
      }
    });
  }

  daily.addEventListener('click', async () => {
    const { today, dailyCardId } = data.state().snapshot;
    try {
      await showCard({ date: today, cardId: dailyCardId });
    } catch (problem) {
      failure = { date: today, message: problem.message };
      paintDay();
    }
  });

  viewer.addEventListener('click', () => { setDescription(description.hidden); });
  data.subscribe(refreshDay);
})();
