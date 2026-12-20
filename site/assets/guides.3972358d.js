// The guide picker and the "More guides" cards. Every page but the landing page loads this file; the
// landing page lists the guides itself, and tests/site_layout.test.ts keeps that list and this one equal.
// The file name carries its content hash (the test gives the new name after an edit).
// Without JavaScript, the header's Guides tab is a plain link to the landing page's list.
(() => {
  const GUIDES = [
    { "slug": "2-4-ghz-pcb-antenna", "title": "Simulate a 2.4 GHz PCB antenna" },
    { "slug": "log-periodic-antenna", "title": "Simulate a log-periodic antenna" },
    { "slug": "pcb-simulation", "title": "Simulate PCB traces and boards" },
    { "slug": "crop-pcb-section", "title": "Import Gerber files and simulate a PCB section" },
    { "slug": "trace-section", "title": "Cut a PCB section along its traces" },
    { "slug": "pcb-emissions", "title": "Near-field scans and emissions from a PCB" },
    { "slug": "solve-with-fem", "title": "Solve a board with FEM" },
    { "slug": "noburf-vs-openems", "title": "NobuRF and openEMS compared" }
  ];

  const siteRoot = new URL('../', document.currentScript.src);
  const guideUrl = (guide) => new URL(`${guide.slug}/`, siteRoot);
  const pagePath = location.pathname.replace(/index\.html$/, '').replace(/\/?$/, '/');
  const currentGuide = GUIDES.find((guide) => guideUrl(guide).pathname === pagePath);

  function guideCards(guides, loading) {
    const list = document.createElement('ul');
    list.className = 'guide-cards';
    for (const guide of guides) {
      const card = document.createElement('a');
      card.className = 'guide-card';
      card.href = guideUrl(guide).href;
      if (guide === currentGuide) card.setAttribute('aria-current', 'page');
      const thumbnail = new Image(320, 200);
      thumbnail.src = new URL(`assets/guides/thumbs/${guide.slug}.webp`, siteRoot).href;
      thumbnail.alt = '';
      thumbnail.loading = loading;
      const title = document.createElement('span');
      title.className = 'guide-card-title';
      title.textContent = guide.title.replace(/ (?=GHz)/, ' ');
      card.append(thumbnail, title);
      const item = document.createElement('li');
      item.append(card);
      list.append(item);
    }
    return list;
  }

  // A guide page ends with the other guides, so the next one is a click away.
  const main = document.querySelector('main');
  if (currentGuide && main) {
    const section = document.createElement('section');
    section.className = 'more-guides';
    section.setAttribute('aria-labelledby', 'more-guides-heading');
    const heading = document.createElement('h2');
    heading.id = 'more-guides-heading';
    heading.textContent = 'More guides';
    section.append(heading, guideCards(GUIDES.filter((guide) => guide !== currentGuide), 'lazy'));
    main.append(section);
  }

  const guidesTab = document.querySelector('.site-nav a[href$="#guides"]');
  if (!guidesTab) return;

  const picker = document.createElement('dialog');
  picker.className = 'guide-picker';
  picker.id = 'guide-picker';
  picker.setAttribute('aria-labelledby', 'guide-picker-heading');
  const body = document.createElement('div');
  body.className = 'guide-picker-body';
  const head = document.createElement('div');
  head.className = 'guide-picker-head';
  const heading = document.createElement('h2');
  heading.id = 'guide-picker-heading';
  heading.textContent = 'Guides';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'guide-picker-close';
  close.setAttribute('aria-label', 'Close');
  close.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  close.addEventListener('click', () => picker.close());
  head.append(heading, close);
  body.append(head, guideCards(GUIDES, 'lazy'));
  picker.append(body);
  document.body.append(picker);

  // The dialog has no padding, so a press on the dialog element itself landed on its backdrop. Both the press
  // and the release must land there, so a text selection dragged out of the panel doesn't close it.
  let pressedBackdrop = false;
  picker.addEventListener('pointerdown', (event) => { pressedBackdrop = event.target === picker; });
  picker.addEventListener('click', (event) => { if (pressedBackdrop && event.target === picker) picker.close(); });
  // A page restored by Back from the browser's page cache would otherwise come back with the picker open.
  addEventListener('pagehide', () => picker.close());
  picker.addEventListener('close', () => guidesTab.setAttribute('aria-expanded', 'false'));
  // The current guide's card closes the picker rather than reloading the page the reader is on.
  picker.querySelector('[aria-current]')?.addEventListener('click', (event) => { event.preventDefault(); picker.close(); });
  // The thumbnails start loading once the reader heads for the tab, so they are there when the picker opens.
  const loadThumbnails = () => { for (const image of picker.querySelectorAll('img')) image.loading = 'eager'; };
  guidesTab.addEventListener('pointerenter', loadThumbnails, { once: true });
  guidesTab.addEventListener('focus', loadThumbnails, { once: true });

  if (currentGuide) guidesTab.setAttribute('aria-current', 'true');
  guidesTab.setAttribute('aria-haspopup', 'dialog');
  guidesTab.setAttribute('aria-controls', picker.id);
  guidesTab.setAttribute('aria-expanded', 'false');
  guidesTab.addEventListener('click', (event) => {
    // A modified click still opens the landing page's list in a new tab or window.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    picker.showModal();
    guidesTab.setAttribute('aria-expanded', 'true');
    picker.querySelector('[aria-current]')?.focus();
  });
})();
