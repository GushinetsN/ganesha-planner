(() => {
  const labels = {
    durga: 'Дурга', ganesha: 'Ганеша', hanuman: 'Хануман', kali: 'Кали',
    krishna: 'Кришна', lakshmi: 'Лакшми', parvati: 'Парвати',
    saraswati: 'Сарасвати', shiva: 'Шива', vishnu: 'Вишну',
  };

  const source = avatar => 'assets/people-avatar-' + avatar + '-soft.png';

  function badge(name, avatar) {
    const node = document.createElement('span');
    node.className = 'people-avatar';
    node.setAttribute('aria-hidden', 'true');
    if (avatar) {
      const image = new Image();
      image.src = source(avatar);
      image.alt = '';
      node.append(image);
    } else {
      node.textContent = name.trim().split(/\s+/).slice(0, 2)
        .map(part => [...part][0]).join('').toLocaleUpperCase('ru');
    }
    return node;
  }

  window.plannerAvatars = { labels, source, badge };
})();
