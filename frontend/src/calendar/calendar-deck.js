(() => {
  const deck = document.querySelector('.calendar-deck');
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

  let cards;
  let deckRequest;
  let loading = false;

  const artworkUrl = card => new URL(card.artwork, artworkRoot).href;

  function loadDeck() {
    return deckRequest ??= fetch(new URL('cards.json?v=story-review', artworkRoot))
      .then(response => {
        if (!response.ok) throw new Error('Deck is unavailable');
        return response.json();
      })
      .then(data => { cards = data; })
      .finally(() => { deckRequest = undefined; });
  }

  function showLoadError() {
    status.textContent = 'Колода не загрузилась. Обновите страницу.';
    status.hidden = false;
  }

  function paintDay() {
    const id = window.plannerData.state().snapshot?.dailyCardId;
    const current = cards?.find(card => card.id === id);
    deck.hidden = Boolean(current);
    daily.hidden = !current;
    if (current && daily.dataset.card !== current.id) {
      thumbnail.src = artworkUrl(current);
      daily.dataset.card = current.id;
      daily.setAttribute('aria-label', `Открыть карту дня «${current.title}»`);
    }
    return current;
  }

  async function refreshDay() {
    try {
      if (!cards && window.plannerData.state().snapshot?.dailyCardId) await loadDeck();
      const card = paintDay();
      status.textContent = card ? '' : 'Выбор карты дня пока недоступен.';
      status.hidden = Boolean(card);
    } catch {
      showLoadError();
    }
  }

  function setDescription(open) {
    description.hidden = !open;
    viewer.setAttribute('aria-expanded', String(open));
    viewer.setAttribute('aria-label', (open ? 'Вернуться к иллюстрации «' : 'Показать описание карты «') + title.textContent + '»');
    if (open) viewer.setAttribute('aria-describedby', story.id);
    else viewer.removeAttribute('aria-describedby');
  }

  async function showCard(card) {
    const image = new Image();
    image.alt = '';
    image.src = artworkUrl(card);
    picture.replaceChildren(image);
    title.textContent = card.title;
    story.textContent = card.myth;
    setDescription(false);
    viewer.dataset.revealed = 'false';
    viewer.dataset.flip = 'false';
    viewStatus.textContent = 'Открываю карту…';
    // Keep focus restoration consistent on touch devices and in browsers that do not focus clicked buttons.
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

  daily.addEventListener('click', async () => {
    if (loading || dialog.open) return;
    loading = true;
    try {
      if (!cards) await loadDeck();
      const card = paintDay();
      if (card) await showCard(card);
    } catch {
      showLoadError();
    } finally {
      loading = false;
    }
  });

  viewer.addEventListener('click', () => {
    setDescription(description.hidden);
  });

  window.plannerData.subscribe(refreshDay);
})();
