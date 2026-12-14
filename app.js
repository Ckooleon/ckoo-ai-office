(() => {
  'use strict';

  const C = window.CKOO;
  if (!C) return;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const body = document.body;
  const loader = $('#loader');
  const scene = $('#scene');
  const viewport = $('#sceneViewport');
  const hero = $('#heroImage');
  const hotspots = $('#hotspots');
  const pinLayer = $('#pins');
  const dock = $('#dock');
  const panel = $('#infoPanel');
  const hint = $('#hint');
  const zoneTip = $('#zoneTip');
  const brand = $('#brandHome');

  const memberById = new Map(C.members.map((m) => [m.id, m]));
  const zoneById = new Map(C.zones.map((z) => [z.id, z]));

  const state = { type: 'overview', id: 'overview', cardOpen: false };
  let metrics = { W: 0, H: 0, bx: 0, by: 0, contain: false };
  let hintTimer = 0;
  let resizeRaf = 0;
  let currentScale = 1;
  let lastTrigger = null;
  let inputMode = 'pointer';
  const isClean = new URLSearchParams(location.search).get('clean') === '1';
  if (isClean) body.classList.add('clean');
  window.addEventListener('pointerdown', () => { inputMode = 'pointer'; }, true);
  window.addEventListener('keydown', () => { inputMode = 'keyboard'; }, true);

  /* ------------------------------------------------------------ build pins */
  C.members.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pin';
    b.dataset.member = m.id;
    b.title = `${m.name} · ${m.role}`;
    b.setAttribute('aria-label', `查看成员 ${m.name}，${m.role}`);
    b.setAttribute('aria-pressed', 'false');
    b.style.setProperty('--u', m.pin.u);
    b.style.setProperty('--v', m.pin.v);
    b.style.setProperty('--member-color', m.color);
    b.innerHTML = `<span class="pin-avatar" aria-hidden="true">${m.initial}</span><span class="pin-name">${m.name}</span>`;
    b.addEventListener('click', (event) => {
      event.stopPropagation();
      selectMember(m.id);
    });
    pinLayer.appendChild(b);
  });

  /* ------------------------------------------------------------ build hotspots */
  const NS = 'http://www.w3.org/2000/svg';
  C.zones.filter((z) => z.id !== 'overview').forEach((z) => {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'zone-group');
    g.dataset.zone = z.id;
    g.setAttribute('tabindex', '0');
    g.setAttribute('focusable', 'true');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `查看${z.name}`);
    const poly = document.createElementNS(NS, 'polygon');
    poly.setAttribute('class', 'zone-polygon');
    poly.setAttribute('points', z.poly.map(([u, v]) => `${(u * 16).toFixed(3)},${(Math.min(1, v) * 9).toFixed(3)}`).join(' '));
    g.appendChild(poly);
    hotspots.appendChild(g);

    g.addEventListener('click', (event) => {
      event.stopPropagation();
      selectZone(z.id);
    });
    g.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectZone(z.id);
      }
    });
  });

  /* ------------------------------------------------------------ build dock */
  const dockInner = document.createElement('div');
  dockInner.className = 'dock-inner';
  const label = document.createElement('span');
  label.className = 'dock-label';
  label.textContent = '空间';
  dockInner.appendChild(label);
  C.zones.forEach((z) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'zone-chip';
    b.dataset.zone = z.id;
    b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="zone-index" aria-hidden="true">${z.index}</span><span class="zone-name">${z.nav}</span>`;
    b.addEventListener('click', () => {
      if (z.id === 'overview') selectOverview();
      else selectZone(z.id);
    });
    dockInner.appendChild(b);
  });
  dock.appendChild(dockInner);

  /* ------------------------------------------------------------ card rendering */
  const memberPill = (m) => (
    `<button type="button" class="member-pill" data-action="member" data-id="${m.id}" aria-label="查看成员 ${m.name}">
       <span class="pin-avatar" style="--member-color:${m.color};background:${m.color}" aria-hidden="true">${m.initial}</span>
       <span>${m.name}</span>
     </button>`
  );
  const memberPills = (ids) => `<div class="card-members">${ids.map((id) => memberPill(memberById.get(id))).join('')}</div>`;

  function renderMemberCard(m) {
    const index = C.members.findIndex((x) => x.id === m.id) + 1;
    panel.style.setProperty('--accent', m.color);
    panel.innerHTML = `
      <button type="button" class="card-close" data-action="close" aria-label="关闭成员卡片">×</button>
      <div class="member-head">
        <div class="member-avatar" style="--accent:${m.color}" aria-hidden="true">${m.initial}</div>
        <div class="member-head-text">
          <span class="card-kicker">MEMBER · 0${index}</span>
          <h3 class="card-title">${m.name}</h3>
          <p class="card-role">${m.role}</p>
        </div>
      </div>
      <dl class="card-dl">
        <dt>正在做</dt><dd>${m.duty}</dd>
        <dt>工位</dt><dd>${m.area}</dd>
        <dt>状态</dt><dd>${m.state}</dd>
      </dl>
      <p class="card-note">${m.note}。</p>
      <div class="card-links">
        <button type="button" class="card-link" data-action="zone" data-id="${m.zone}">查看所在区域 <span aria-hidden="true">↗</span></button>
      </div>`;
  }

  function renderZoneCard(z) {
    panel.style.setProperty('--accent', z.accent);
    const members = z.members && z.members.length
      ? `<span class="card-section-label">在这里</span>${memberPills(z.members)}`
      : '';
    panel.innerHTML = `
      <button type="button" class="card-close" data-action="close" aria-label="关闭区域卡片">×</button>
      <span class="card-kicker">${z.index} / ${z.kicker}</span>
      <h3 class="card-title">${z.name}</h3>
      <p class="card-hint">${z.hint}</p>
      <p class="card-body">${z.body}</p>
      ${members}
      <div class="card-links">
        <button type="button" class="card-link" data-action="overview">回到全景 <span aria-hidden="true">↖</span></button>
      </div>`;
  }

  function renderOverviewCard(z) {
    panel.style.setProperty('--accent', z.accent);
    panel.innerHTML = `
      <button type="button" class="card-close" data-action="close" aria-label="关闭全景区卡片">×</button>
      <span class="card-kicker">${z.kicker}</span>
      <h3 class="card-title">${z.title}</h3>
      <p class="card-hint">${z.hint}</p>
      <p class="card-body">${z.body}</p>
      <div class="card-facts">
        ${z.facts.map((f) => `<span><span class="card-fact-value">${f.value}</span><span class="card-fact-label">${f.label}</span></span>`).join('')}
      </div>
      <span class="card-section-label">五位成员</span>
      ${memberPills(z.members)}
      <p class="card-note">${z.note}</p>
      <div class="card-links">
        <button type="button" class="card-link" data-action="close">回到画面 <span aria-hidden="true">↘</span></button>
      </div>`;
  }

  function openPanelCard() {
    const active = document.activeElement;
    if (active && !panel.contains(active) && active !== document.body) lastTrigger = active;
    state.cardOpen = true;
    panel.scrollTop = 0;
    panel.classList.add('is-open');
    body.classList.add('has-card');
    body.classList.toggle('is-zoomed', state.type === 'member' || state.type === 'zone');
    hideHint();
    const focusClose = () => {
      const closeButton = $('.card-close', panel);
      if (closeButton) closeButton.focus({ preventScroll: true });
    };
    requestAnimationFrame(focusClose);
    window.setTimeout(focusClose, 120);
  }

  function closePanelCard() {
    state.cardOpen = false;
    panel.classList.remove('is-open');
    body.classList.remove('has-card');
    body.classList.remove('is-zoomed');
    if (inputMode === 'keyboard' && lastTrigger && lastTrigger.isConnected && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus({ preventScroll: true });
    } else if (document.activeElement && panel.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  /* ------------------------------------------------------------ active state */
  function updateActiveUI() {
    $$('.pin', pinLayer).forEach((b) => {
      const active = state.type === 'member' && b.dataset.member === state.id;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    $$('.zone-chip', dockInner).forEach((b) => {
      const active = (state.type === 'zone' && b.dataset.zone === state.id)
        || (state.type === 'overview' && b.dataset.zone === 'overview');
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  /* ------------------------------------------------------------ camera / layout */
  function measure() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const contain = vw < 900 || vh > vw * 1.02;
    const fit = contain ? Math.min(vw / 16, vh / 9) : Math.max(vw / 16, vh / 9);
    const W = 16 * fit;
    const H = 9 * fit;
    const bx = (vw - W) / 2;
    const by = (vh - H) / 2;
    metrics = { W, H, bx, by, contain };
    scene.style.width = `${W}px`;
    scene.style.height = `${H}px`;
    scene.style.left = '0px';
    scene.style.top = '0px';
  }

  function setSceneTransform(tx, ty, scale, animate = true) {
    if (!animate) scene.style.transition = 'none';
    scene.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    scene.style.setProperty('--pin-inv', String(1 / scale));
    currentScale = scale;
    if (!animate) {
      // force style flush, then restore the transition
      void scene.offsetWidth;
      scene.style.transition = '';
    }
  }

  function applyOverview(animate = true) {
    setSceneTransform(metrics.bx, metrics.by, 1, animate);
  }

  function applyFocus(view, animate = true) {
    const narrow = window.innerWidth <= 820;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cx = narrow ? vw * 0.5 : vw * 0.44;
    const cy = narrow ? vh * 0.33 : vh * 0.5;
    const scale = view.z;
    const tx = cx - scale * view.u * metrics.W;
    const ty = cy - scale * view.v * metrics.H;
    setSceneTransform(tx, ty, scale, animate);
  }

  function applyCurrentView(animate = true) {
    if (!state.cardOpen || state.type === 'overview') {
      applyOverview(animate);
      return;
    }
    if (state.type === 'member') {
      applyFocus(memberById.get(state.id).view, animate);
    } else if (state.type === 'zone') {
      applyFocus(zoneById.get(state.id).view, animate);
    }
  }

  /* ------------------------------------------------------------ selection */
  function selectMember(id) {
    const m = memberById.get(id);
    if (!m) return;
    state.type = 'member';
    state.id = id;
    renderMemberCard(m);
    openPanelCard();
    updateActiveUI();
    applyFocus(m.view, true);
  }

  function selectZone(id) {
    const z = zoneById.get(id);
    if (!z) return;
    if (id === 'overview') {
      selectOverview();
      return;
    }
    state.type = 'zone';
    state.id = id;
    renderZoneCard(z);
    openPanelCard();
    updateActiveUI();
    applyFocus(z.view, true);
  }

  function selectOverview() {
    state.type = 'overview';
    state.id = 'overview';
    renderOverviewCard(zoneById.get('overview'));
    openPanelCard();
    updateActiveUI();
    applyOverview(true);
  }

  function resetOverview() {
    state.type = 'overview';
    state.id = 'overview';
    state.cardOpen = false;
    closePanelCard();
    updateActiveUI();
    applyOverview(true);
    hideHint();
  }

  /* ------------------------------------------------------------ hints / tooltip */
  function hideHint() {
    if (hintTimer) {
      window.clearTimeout(hintTimer);
      hintTimer = 0;
    }
    hint.classList.add('is-hidden');
  }

  function showZoneTip(zoneId, event) {
    const z = zoneById.get(zoneId);
    if (!z) return;
    zoneTip.textContent = `${z.name}`;
    zoneTip.classList.add('is-show');
    moveZoneTip(event);
  }

  function moveZoneTip(event) {
    const pad = 14;
    const x = Math.min(event.clientX + pad, window.innerWidth - zoneTip.offsetWidth - 10);
    const y = Math.min(event.clientY + pad, window.innerHeight - zoneTip.offsetHeight - 10);
    zoneTip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }

  function hideZoneTip() {
    zoneTip.classList.remove('is-show');
  }

  hotspots.addEventListener('pointerover', (event) => {
    const g = event.target.closest && event.target.closest('[data-zone]');
    if (!g) return;
    if (zoneTip.textContent !== zoneById.get(g.dataset.zone).name) showZoneTip(g.dataset.zone, event);
    else zoneTip.classList.add('is-show');
  });
  hotspots.addEventListener('pointermove', (event) => {
    if (!zoneTip.classList.contains('is-show')) return;
    moveZoneTip(event);
  });
  hotspots.addEventListener('pointerout', (event) => {
    const to = event.relatedTarget;
    if (to && to.closest && to.closest('[data-zone]')) return;
    hideZoneTip();
  });

  /* ------------------------------------------------------------ events */
  panel.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'close') resetOverview();
    else if (action === 'overview') selectOverview();
    else if (action === 'member') selectMember(actionEl.dataset.id);
    else if (action === 'zone') selectZone(actionEl.dataset.id);
  });

  viewport.addEventListener('click', (event) => {
    if (event.target.closest && (event.target.closest('.pin') || event.target.closest('[data-zone]'))) return;
    if (state.cardOpen) resetOverview();
  });

  brand.addEventListener('click', (event) => {
    event.preventDefault();
    resetOverview();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.cardOpen) resetOverview();
      hideZoneTip();
    }
  });

  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      measure();
      applyCurrentView(false);
    });
  });

  /* ------------------------------------------------------------ boot */
  measure();
  applyOverview(false);
  window.addEventListener('load', () => {
    // The image may already be decoded when this runs; decode() gives a
    // reliable signal in Safari as well as Chrome.
    const decode = hero.decode ? hero.decode().catch(() => {}) : Promise.resolve();
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
    Promise.race([
      Promise.all([decode, fonts]),
      new Promise((resolve) => setTimeout(resolve, 1800))
    ]).then(() => {
      requestAnimationFrame(() => {
        body.classList.add('is-ready');
        loader.classList.add('is-done');
        window.setTimeout(() => loader.setAttribute('aria-hidden', 'true'), 1000);
        hintTimer = window.setTimeout(hideHint, 15000);
      });
    });
  });

  // If the early load event fired before this script, paint the scene anyway.
  if (document.readyState === 'complete') {
    window.dispatchEvent(new Event('load'));
  }
})();
