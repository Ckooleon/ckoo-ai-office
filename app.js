(() => {
  'use strict';

  const C = window.CKOO;
  const V = C && C.v4;
  if (!C || !V) return;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const DEPTH = V.depth || { baseY: -3.96, baseZ: 2420, slope: 64.5, far: 2000, near: 2300, table: 2200, boss: 2200 };
  function depthZ(y) { return DEPTH.baseZ + Math.round((DEPTH.baseY - y) * DEPTH.slope); }

  const MOTION = V.motion || {};
  const BASE_SEP = MOTION.separation || 0.62;
  const MIN_SEP = MOTION.minSeparation || Math.max(0.5, BASE_SEP - 0.08);
  const DYN_CLEAR = MOTION.dynamicClearance || Math.max(0.5, BASE_SEP - 0.02);
  const REPLAN_AFTER = MOTION.dynamicReplanAfter || 0.75;
  const REPLAN_COOLDOWN = MOTION.dynamicReplanCooldown || 1.25;
  const SEATED_SEP = MOTION.seatedPassClearance || 0.45;
  function isSeatedForPass(a) {
    return a && (a.state === 'seated_work' || a.state === 'seated_meeting');
  }

  const body = document.body;
  const loader = $('#loader');
  const scene = $('#scene');
  const viewport = $('#sceneViewport');
  const basePlate = $('#v4Base');
  const actorsLayer = $('#actors');
  const hotspots = $('#hotspots');
  const pinLayer = $('#pins');
  const dock = $('#dock');
  const panel = $('#infoPanel');
  const hint = $('#hint');
  const zoneTip = $('#zoneTip');
  const brand = $('#brandHome');

  let depthRenderer = null;      // v4.4 unified depth compositor
  let depthActivation = null;

  const memberById = new Map(C.members.map((m) => [m.id, m]));
  const zoneById = new Map(C.zones.map((z) => [z.id, z]));
  const defaultHint = hint ? hint.textContent : '';

  // -------- team-wide meeting seats ---------------------------------------
  const CHAIR_LABELS = { chair0: '近左', chair2: '近右', chair3: '远左', chair4: '远中', chair5: '远右' };
  const CHAIR_ORDER = ['chair0', 'chair2', 'chair3', 'chair4', 'chair5'];
  let groupMeetingQueue = null;
  const meetingSeats = [];
  const meetingSeatByUid = new Map();
  const ownMeetingSeatUid = new Map();
  C.members.forEach((m) => {
    const def = V.members[m.id] && V.members[m.id].meeting;
    if (!def || !def.seat) return;
    const uid = `meeting:${def.seat}`;
    let seat = meetingSeatByUid.get(uid);
    if (!seat) {
      seat = {
        kind: 'meeting', uid, id: uid, chair: def.seat,
        label: CHAIR_LABELS[def.seat] || def.seat,
        root: [...def.root], approach: [...def.approach],
        yaw: def.yaw, side: def.side || null, owners: [],
      };
      meetingSeats.push(seat);
      meetingSeatByUid.set(uid, seat);
    }
    seat.owners.push(m.id);
    ownMeetingSeatUid.set(m.id, uid);
  });
  meetingSeats.sort((a, b) => CHAIR_ORDER.indexOf(a.chair) - CHAIR_ORDER.indexOf(b.chair));

  const state = { type: 'overview', id: 'overview', cardOpen: false, selectedId: null, followId: null };
  const audio = { ctx: null, master: null, enabled: false, roomNode: null, footBuffer: null, suspendTimer: 0 };
  let lightingMode = 'day';
  let lightingBusy = false;
  let lightingOverlayOpen = false;
  const modeLoaded = new Set(['day']);
  const modeLoadPromises = new Map();
  let metrics = { W: 0, H: 0, bx: 0, by: 0, contain: false };
  let hintTimer = 0;
  let resizeRaf = 0;
  let currentScale = 1;
  let camTx = 0; let camTy = 0;
  let followState = null;
  let lastTrigger = null;
  let inputMode = 'pointer';
  const isClean = new URLSearchParams(location.search).get('clean') === '1';
  if (isClean) body.classList.add('clean');
  if (V.lighting) body.classList.add('lighting-day');
  window.addEventListener('pointerdown', () => { inputMode = 'pointer'; }, true);
  window.addEventListener('keydown', () => { inputMode = 'keyboard'; }, true);

  const pinEls = new Map();
  const actorEls = new Map();
  const actorHits = new Map();
  const memberChips = new Map();
  let teamChip = null;
  let actorHitLayer = null;

  /* ------------------------------------------------------------ pins */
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
    pinEls.set(m.id, b);
    pinLayer.appendChild(b);
  });

  actorHitLayer = document.createElement('div');
  actorHitLayer.className = 'actor-hits';
  actorHitLayer.setAttribute('aria-hidden', 'true');
  scene.appendChild(actorHitLayer);
  C.members.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'actor-hit';
    b.dataset.member = m.id;
    b.tabIndex = -1;
    b.setAttribute('aria-label', `选择成员 ${m.name}`);
    b.addEventListener('click', (event) => {
      event.stopPropagation();
      selectMember(m.id);
    });
    actorHits.set(m.id, b);
    actorHitLayer.appendChild(b);
  });

  /* ------------------------------------------------------------ hotspots */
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

  /* ------------------------------------------------------------ dock */
  const dockInner = document.createElement('div');
  dockInner.className = 'dock-inner';
  const dockLabel = document.createElement('span');
  dockLabel.className = 'dock-label';
  dockLabel.textContent = '空间';
  dockInner.appendChild(dockLabel);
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
  // People roster in the same dock: one-tap selection without the floating labels.
  const sep = document.createElement('span');
  sep.className = 'dock-sep';
  sep.setAttribute('aria-hidden', 'true');
  dockInner.appendChild(sep);
  const peopleLabel = document.createElement('span');
  peopleLabel.className = 'dock-label';
  peopleLabel.textContent = '人物';
  dockInner.appendChild(peopleLabel);
  C.members.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'member-chip';
    b.dataset.member = m.id;
    b.setAttribute('aria-pressed', 'false');
    b.title = `${m.name} · ${m.role}`;
    b.setAttribute('aria-label', `选择成员 ${m.name}`);
    b.style.setProperty('--member-color', m.color);
    b.innerHTML = `<span class="pin-avatar" aria-hidden="true">${m.initial}</span>`;
    b.addEventListener('click', () => selectMember(m.id));
    memberChips.set(m.id, b);
    dockInner.appendChild(b);
  });
  teamChip = document.createElement('button');
  teamChip.type = 'button';
  teamChip.className = 'member-chip team-chip';
  teamChip.setAttribute('aria-label', '打开全员指挥');
  teamChip.innerHTML = '<span class="team-icon" aria-hidden="true">•••</span><span>全员</span>';
  teamChip.addEventListener('click', () => selectTeam());
  dockInner.appendChild(teamChip);
  dock.appendChild(dockInner);

  /* ------------------------------------------------------------ layers */
  const sceneLayers = [];

  function addSceneLayer(className, src, rect, zIndex) {
    const el = document.createElement('div');
    el.className = `scene-layer ${className}`;
    el.setAttribute('aria-hidden', 'true');
    if (rect) {
      el.style.left = `${rect[0] * 100}%`;
      el.style.top = `${rect[1] * 100}%`;
      el.style.width = `${rect[2] * 100}%`;
      el.style.height = `${rect[3] * 100}%`;
    }
    el.style.backgroundImage = `url("${src}")`;
    el.style.zIndex = String(zIndex);
    scene.insertBefore(el, actorsLayer);
    sceneLayers.push(el);
    return el;
  }

  // Occluders: static Cycles cut-outs that must sit above actors behind them.
  const occluderEls = {
    meeting: addSceneLayer('occ', V.assets.occluders.meeting.src, V.assets.occluders.meeting.rect, DEPTH.table),
    boss: addSceneLayer('occ', V.assets.occluders.boss.src, V.assets.occluders.boss.rect, DEPTH.boss),
  };
  // The lounge is split into depth-sorted foreground cut-outs (sofa, chairs,
  // coffee table, plants).  Outside actors are depth-sorted against these.
  const layerEls = new Map();
  V.assets.foregroundLayers.forEach((layer) => {
    layerEls.set(layer.name, addSceneLayer('occ', layer.src, layer.rect, layer.z));
  });

  const doorEls = new Map();
  Object.keys(V.doors).forEach((id) => {
    const door = V.doors[id];
    const asset = V.assets.doors[id];
    const wall = door.wall || 'y';
    const open = wall === 'y' ? door.open_x : door.open_y;
    const centerY = wall === 'y' ? door.line : (open[0] + open[1]) / 2;
    const z = door.z != null ? door.z : depthZ(wall === 'y' ? door.line : centerY);
    const el = addSceneLayer('door', asset.src, asset.rect, z);
    el.dataset.door = id;
    doorEls.set(id, el);
  });

  /* ------------------------------------------------------------ route overlay */
  const routeSvg = document.createElementNS(NS, 'svg');
  routeSvg.setAttribute('class', 'route-layer');
  routeSvg.setAttribute('viewBox', '0 0 16 9');
  routeSvg.setAttribute('preserveAspectRatio', 'none');
  routeSvg.setAttribute('aria-hidden', 'true');
  const routeLive = document.createElementNS(NS, 'g');
  const routePreview = document.createElementNS(NS, 'g');
  routeSvg.appendChild(routeLive);
  routeSvg.appendChild(routePreview);
  scene.appendChild(routeSvg);
  let targetPreview = null;

  // A quiet bit of tea-area life: warm steam rising from the counter cups.
  // Built after the projection matrix and agents exist (called from boot).
  function buildSteamLayer() {
    const steamLayer = document.createElement('div');
    steamLayer.className = 'steam-layer';
    steamLayer.setAttribute('aria-hidden', 'true');
    [
      { x: 11.65, y: -9.39, z: 1.10, w: 1.6, h: 5.7, dur: 7.4, delay: 0.2, drift: 22 },
      { x: 11.37, y: -9.40, z: 1.07, w: 1.3, h: 4.9, dur: 6.6, delay: 1.7, drift: -18 },
      { x: 11.23, y: -9.40, z: 1.07, w: 1.15, h: 4.6, dur: 7.8, delay: 3.3, drift: 16 },
      { x: 12.33, y: -9.18, z: 1.27, w: 1.0, h: 4.0, dur: 8.4, delay: 2.4, drift: -12 },
    ].forEach((spec) => {
      const pt = project(spec.x, spec.y, spec.z);
      const wisp = document.createElement('span');
      wisp.className = 'steam-wisp';
      wisp.style.left = `${pt.u * 100}%`;
      wisp.style.top = `${pt.v * 100}%`;
      wisp.style.setProperty('--steam-w', `${spec.w}%`);
      wisp.style.setProperty('--steam-h', `${spec.h}%`);
      wisp.style.setProperty('--steam-dur', `${spec.dur}s`);
      wisp.style.setProperty('--steam-delay', `${spec.delay}s`);
      wisp.style.setProperty('--steam-drift', `${spec.drift}%`);
      steamLayer.appendChild(wisp);
    });
    scene.appendChild(steamLayer);
  }

  /* ------------------------------------------------------------ actor nodes */
  function modeDef(key) {
    return V.lighting && V.lighting.modes && V.lighting.modes[key];
  }
  function modeTemplate(modeKey, kind) {
    const def = modeDef(modeKey);
    if (def) {
      if (kind === 'transition') return def.transition || (V.actor.transition && V.actor.transition.path) || '';
      if (def[kind]) return def[kind];
    }
    if (kind === 'transition') return (V.actor.transition && V.actor.transition.path) || '';
    return V.actor[kind] || '';
  }
  function spriteUrl(modeKey, kind, id, yaw) {
    const template = modeTemplate(modeKey, kind);
    if (!template) return '';
    return template.replace('{id}', id).replace('{yaw}', String(yaw).padStart(3, '0'));
  }
  function walkUrl(id, yaw) { return spriteUrl(lightingMode, 'walk', id, yaw); }
  function sitUrl(id, yaw) { return spriteUrl(lightingMode, 'sit', id, yaw); }
  function transUrl(id, yaw) { return spriteUrl(lightingMode, 'transition', id, yaw); }
  function transHeadOffset(id, yaw, frame) {
    const table = V.actor.transition && V.actor.transition.headOffsets;
    if (!table) return null;
    const row = table[id] && table[id][String(yaw)];
    if (!row) return null;
    const v = row[frame];
    return Number.isFinite(v) ? v : null;
  }

  const frameW = V.actor.frameHeight * (384 / 512) * (9 / 16) * 100;
  const frameH = V.actor.frameHeight * 100;

  C.members.forEach((m) => {
    ['stand', 'sit', 'transition'].forEach((kind) => {
      const el = document.createElement('div');
      el.className = `actor ${kind === 'sit' ? 'actor-sit' : 'actor-stand'}`;
      el.dataset.member = m.id;
      el.dataset.kind = kind;
      el.style.width = `${frameW}%`;
      el.style.height = `${frameH}%`;
      el.style.transform = `translate(-${V.actor.anchorU * 100}%, -${V.actor.anchorV * 100}%)`;
      if (kind === 'sit') {
        el.style.backgroundSize = '100% 100%';
        el.style.backgroundPosition = '0% 0%';
      } else if (kind === 'transition') {
        const n = (V.actor.transition && V.actor.transition.frames) || 8;
        el.style.backgroundSize = `${n * 100}% 100%`;
        el.style.backgroundPosition = '0% 0%';
      }
      el.style.opacity = '0';
      el.setAttribute('aria-hidden', 'true');
      actorsLayer.appendChild(el);
      actorEls.set(`${m.id}:${kind}`, el);
    });
  });

  /* ------------------------------------------------------------ navigation */
  const nav = V.nav;
  const navRows = nav.rows_data;
  const navCols = nav.cols;
  const navRowsCount = nav.rows;
  const navCell = nav.cell;
  const navX0 = nav.origin[0];
  const navY0 = nav.origin[1];
  const P = V.projection;

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (v) => { const x = clamp01(v); return x * x * (3 - 2 * x); };
  const dist2 = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

  function floorZ(x) { return x < V.platform.x_max ? V.platform.z : 0; }
  function cellOfWorld(x, y) {
    return {
      i: clamp(Math.floor((x - navX0) / navCell), 0, navCols - 1),
      j: clamp(Math.floor((y - navY0) / navCell), 0, navRowsCount - 1),
    };
  }
  function cellCenter(i, j) {
    return { x: navX0 + (i + 0.5) * navCell, y: navY0 + (j + 0.5) * navCell };
  }
  function freeCell(i, j) {
    return i >= 0 && i < navCols && j >= 0 && j < navRowsCount && navRows[j][i] === '1';
  }
  function freeWorld(x, y) {
    const c = cellOfWorld(x, y);
    return freeCell(c.i, c.j);
  }
  function nearestFreeCell(x, y, maxR = 24) {
    const c = cellOfWorld(x, y);
    if (freeCell(c.i, c.j)) return c;
    let best = null;
    for (let r = 1; r <= maxR; r += 1) {
      let found = false;
      for (let dj = -r; dj <= r; dj += 1) {
        for (let di = -r; di <= r; di += 1) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const ni = c.i + di;
          const nj = c.j + dj;
          if (!freeCell(ni, nj)) continue;
          const p = cellCenter(ni, nj);
          const d = dist2(p.x, p.y, x, y);
          if (!best || d < best.d) best = { i: ni, j: nj, d };
          found = true;
        }
      }
      if (found) break;
    }
    return best ? { i: best.i, j: best.j } : null;
  }

  function project(x, y, z) {
    const X = [x, y, z, 1];
    const r = [0, 0, 0];
    for (let row = 0; row < 3; row += 1) {
      r[row] = P[row][0] * X[0] + P[row][1] * X[1] + P[row][2] * X[2] + P[row][3];
    }
    return { u: r[0] / r[2], v: r[1] / r[2], w: r[2] };
  }

  const platformPoly = [
    project(0, -10.5, V.platform.z),
    project(V.platform.x_max, -10.5, V.platform.z),
    project(V.platform.x_max, 0, V.platform.z),
    project(0, 0, V.platform.z),
  ];
  function pointInPoly(u, v, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const xi = poly[i].u; const yi = poly[i].v;
      const xj = poly[j].u; const yj = poly[j].v;
      const hit = ((yi > v) !== (yj > v)) && (u < (xj - xi) * (v - yi) / (yj - yi) + xi);
      if (hit) inside = !inside;
    }
    return inside;
  }
  function screenToFloor(u, v) {
    const z = pointInPoly(u, v, platformPoly) ? V.platform.z : 0;
    const r0x = P[0][0] - u * P[2][0]; const r0y = P[0][1] - u * P[2][1];
    const r1x = P[1][0] - v * P[2][0]; const r1y = P[1][1] - v * P[2][1];
    const r0b = (u * P[2][2] - P[0][2]) * z + (u * P[2][3] - P[0][3]);
    const r1b = (v * P[2][2] - P[1][2]) * z + (v * P[2][3] - P[1][3]);
    const det = r0x * r1y - r0y * r1x;
    if (Math.abs(det) < 1e-9) return null;
    const x = (r0b * r1y - r0y * r1b) / det;
    const y = (r0x * r1b - r0b * r1x) / det;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, z };
  }

  /* ------------------------------------------------------------ A* */
  function heapPush(h, item) {
    h.push(item); let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p][0] <= item[0]) break;
      h[i] = h[p]; i = p;
    }
    h[i] = item;
  }
  function heapPop(h) {
    const top = h[0]; const last = h.pop();
    if (h.length) {
      let i = 0;
      while (true) {
        let l = i * 2 + 1; let r = l + 1; let c = l;
        if (l >= h.length) break;
        if (r < h.length && h[r][0] < h[l][0]) c = r;
        if (h[c][0] >= last[0]) break;
        h[i] = h[c]; i = c;
      }
      h[i] = last;
    }
    return top;
  }

  function astar(start, goal, extraBlocked) {
    const si = start.i; const sj = start.j; const gi = goal.i; const gj = goal.j;
    if (!freeCell(si, sj) || !freeCell(gi, gj)) return null;
    const total = navCols * navRowsCount;
    const gScore = new Float32Array(total); gScore.fill(Infinity);
    const prev = new Int32Array(total); prev.fill(-1);
    const closed = new Uint8Array(total);
    const startIdx = sj * navCols + si;
    const goalIdx = gj * navCols + gi;
    gScore[startIdx] = 0;
    const open = [];
    heapPush(open, [Math.hypot(gi - si, gj - sj), startIdx]);
    while (open.length) {
      const [f, idx] = heapPop(open);
      if (closed[idx]) continue;
      closed[idx] = 1;
      if (idx === goalIdx) break;
      const ci = idx % navCols; const cj = Math.floor(idx / navCols);
      const cg = gScore[idx];
      for (let dj = -1; dj <= 1; dj += 1) {
        for (let di = -1; di <= 1; di += 1) {
          if (!di && !dj) continue;
          const ni = ci + di; const nj = cj + dj;
          if (!freeCell(ni, nj)) continue;
          if (di && dj && (!freeCell(ci + di, cj) || !freeCell(ci, cj + dj))) continue;
          const nIdx = nj * navCols + ni;
          if (closed[nIdx]) continue;
          if (extraBlocked && nIdx !== startIdx && nIdx !== goalIdx && extraBlocked(ni, nj)) continue;
          const step = (di && dj) ? Math.SQRT2 : 1;
          const ng = cg + step;
          if (ng >= gScore[nIdx]) continue;
          gScore[nIdx] = ng;
          prev[nIdx] = idx;
          heapPush(open, [ng + Math.hypot(gi - ni, gj - nj), nIdx]);
        }
      }
    }
    if (!closed[goalIdx]) return null;
    const cells = [];
    let cur = goalIdx;
    while (cur !== -1) {
      cells.push({ i: cur % navCols, j: Math.floor(cur / navCols) });
      if (cur === startIdx) break;
      cur = prev[cur];
    }
    if (cur === -1) return null;
    cells.reverse();
    return cells;
  }

  function worldFromCells(cells, startPos, target) {
    const pts = [];
    if (startPos) pts.push({ x: startPos.x, y: startPos.y, z: floorZ(startPos.x) });
    cells.forEach(({ i, j }) => {
      const c = cellCenter(i, j);
      const z = floorZ(c.x);
      const p = pts[pts.length - 1];
      if (!p || Math.abs(p.x - c.x) > 1e-4 || Math.abs(p.y - c.y) > 1e-4 || Math.abs(p.z - z) > 1e-4) {
        pts.push({ x: c.x, y: c.y, z });
      }
    });
    if (target) {
      const p = pts[pts.length - 1];
      if (!p || Math.abs(p.x - target.x) > 1e-4 || Math.abs(p.y - target.y) > 1e-4) {
        pts.push({ x: target.x, y: target.y, z: target.z == null ? floorZ(target.x) : target.z });
      }
    }
    return pts;
  }

  function findPath(startPos, target) {
    const s = nearestFreeCell(startPos.x, startPos.y, 20);
    const g = nearestFreeCell(target.x, target.y, 24);
    if (!s || !g) return null;
    const cells = astar(s, g);
    if (!cells) return null;
    return worldFromCells(cells, startPos, target);
  }

  function targetGoal(a) {
    if (!a.target) return null;
    if (a.target.type === 'seat') {
      const ap = a.target.seat.approach;
      return { x: ap[0], y: ap[1], z: ap[2] == null ? floorZ(ap[0]) : ap[2] };
    }
    const pos = a.target.pos;
    return { x: pos[0], y: pos[1], z: pos[2] == null ? floorZ(pos[0]) : pos[2] };
  }

  // Around-the-crowd route used only when normal local steering has made no
  // progress for a while.  Other agents get a slightly larger clearance than
  // the normal personal space, and A* is allowed to start/end on their cells.
  function replanAround(a) {
    if (!a.target || a.state !== 'walking') return false;
    if (sim.time - (a._lastReplan || -100) < REPLAN_COOLDOWN) return false;
    a._lastReplan = sim.time;
    const goal = targetGoal(a);
    if (!goal) return false;
    const s = nearestFreeCell(a.pos.x, a.pos.y, 20);
    const g = nearestFreeCell(goal.x, goal.y, 24);
    if (!s || !g) return false;
    const others = [];
    for (const b of agents.values()) {
      if (b !== a) others.push({ x: b.pos.x, y: b.pos.y, seated: isSeatedForPass(b) });
    }
    const extraBlocked = (i, j) => {
      const cx = navX0 + (i + 0.5) * navCell;
      const cy = navY0 + (j + 0.5) * navCell;
      for (const b of others) {
        const clearance = b.seated ? SEATED_SEP : DYN_CLEAR;
        if (dist2(cx, cy, b.x, b.y) < clearance) return true;
      }
      return false;
    };
    const cells = astar(s, g, extraBlocked);
    if (!cells) return false;
    const path = worldFromCells(cells, { x: a.pos.x, y: a.pos.y, z: a.pos.z }, goal);
    if (!path || path.length < 2) return false;
    a.path = path;
    a.pathIndex = 1;
    a.routeDoors = pathDoors(path);
    a._progressStall = 0;
    a._steerTarget = null;
    a._steerDist = null;
    a._steerBest = null;
    return true;
  }

  /* ------------------------------------------------------------ doors */
  const doors = new Map();
  Object.keys(V.doors).forEach((id) => {
    const d = V.doors[id];
    const wall = d.wall || 'y';
    const open = wall === 'y' ? d.open_x : d.open_y;
    const centerX = wall === 'y' ? (open[0] + open[1]) / 2 : d.line;
    const centerY = wall === 'y' ? d.line : (open[0] + open[1]) / 2;
    doors.set(id, {
      id,
      wall,
      line: d.line,
      openX: d.open_x,
      openY: d.open_y,
      open,
      center: { x: centerX, y: centerY },
      width: open[1] - open[0],
      progress: 0,
      target: 0,
      el: doorEls.get(id),
    });
  });

  function segmentDoorCross(a, b, door) {
    if (door.line == null) return false;
    const byAxis = door.wall === 'y';
    const ay = (byAxis ? a.y : a.x) - door.line;
    const by = (byAxis ? b.y : b.x) - door.line;
    if (!((ay <= 1e-7 && by > 1e-7) || (ay >= -1e-7 && by < -1e-7))) return false;
    const t = (0 - ay) / (by - ay);
    const other = byAxis ? a.x + (b.x - a.x) * t : a.y + (b.y - a.y) * t;
    return other >= door.open[0] - 0.04 && other <= door.open[1] + 0.04;
  }
  function pathDoors(path) {
    const set = new Set();
    for (let i = 0; i < path.length - 1; i += 1) {
      doors.forEach((door, id) => {
        if (segmentDoorCross(path[i], path[i + 1], door)) set.add(id);
      });
    }
    return set;
  }
  function inDoorZone(x, y, door) {
    if (door.wall === 'y') {
      return x >= door.open[0] - 0.02 && x <= door.open[1] + 0.02 && Math.abs(y - door.line) <= 0.27;
    }
    return y >= door.open[0] - 0.02 && y <= door.open[1] + 0.02 && Math.abs(x - door.line) <= 0.27;
  }

  /* ------------------------------------------------------------ actors + sim */
  const sim = {
    ready: false,
    paused: false,
    time: 0,
    last: 0,
    target: null,
    compact: null,
    routesVisible: false,
  };

  const agents = new Map();
  let targeting = null;

  function sitHeadOffset(id, yaw) {
    const row = V.actor.sitHeadOffsets[id] || {};
    return Number(row[String(yaw)] != null ? row[String(yaw)] : 0.09);
  }
  function makeWorkSeat(id, def) {
    return {
      kind: 'work', uid: `work:${id}`, id,
      root: [...def.root],
      approach: [...def.approach],
      yaw: def.yaw,
      side: def.side || null,
      chair: null,
    };
  }
  function meetingSeatTakenByOther(seat, selfId) {
    if (!seat) return true;
    for (const b of agents.values()) {
      if (b.id === selfId) continue;
      if (b.reservedSeatUid === seat.uid) return true;
    }
    return false;
  }
  function freeMeetingSeats(selfId) {
    return meetingSeats.filter((seat) => !meetingSeatTakenByOther(seat, selfId));
  }
  function preferredMeetingSeat(a, excludeUid = null) {
    const own = meetingSeatByUid.get(ownMeetingSeatUid.get(a.id));
    if (own && own.uid !== excludeUid && !meetingSeatTakenByOther(own, a.id)) return own;
    const free = freeMeetingSeats(a.id).filter((seat) => seat.uid !== excludeUid);
    if (!free.length) return null;
    free.sort((u, v) => {
      const du = dist2(u.approach[0], u.approach[1], a.pos.x, a.pos.y);
      const dv = dist2(v.approach[0], v.approach[1], a.pos.x, a.pos.y);
      return du - dv;
    });
    return free[0];
  }
  function standingDef(root, yaw, activity, label) {
    return { type: 'stand', pos: [...root], yaw, activity, label };
  }

  function agentStatus(a) {
    switch (a.state) {
      case 'seated_work': return '在工位';
      case 'seated_meeting': return '在会议室';
      case 'walking':
        if (a.targetAction === 'meeting') return '正在去会议室';
        if (a.targetAction === 'tea') return '正在去茶水区';
        if (a.targetAction === 'work') return '正在回工位';
        return '正在走过去';
      case 'sitting': return '正在坐下';
      case 'standing_up': return '正在起身';
      case 'standing': return a.activity === 'tea' ? '在茶水区' : '站着';
      default: return '在办公室';
    }
  }

  function agentIsSeated(a) {
    return a.state === 'seated_work' || a.state === 'seated_meeting';
  }

  function setStandImage(a, yaw) {
    const el = actorEls.get(`${a.id}:stand`);
    if (!el) return;
    if (a._standYaw !== yaw) {
      el.style.backgroundImage = `url("${walkUrl(a.id, yaw)}")`;
      a._standYaw = yaw;
    }
  }
  function setSitImage(a, yaw) {
    const el = actorEls.get(`${a.id}:sit`);
    if (!el) return;
    if (a._sitYaw !== yaw) {
      el.style.backgroundImage = `url("${sitUrl(a.id, yaw)}")`;
      a._sitYaw = yaw;
    }
  }
  function setTransitionImage(a, yaw) {
    const el = actorEls.get(`${a.id}:transition`);
    if (!el) return;
    if (a._transYaw !== yaw) {
      el.style.backgroundImage = `url("${transUrl(a.id, yaw)}")`;
      a._transYaw = yaw;
    }
  }

  function calculateZ(a) {
    const p = a.pos;
    if (p.x < 3.34 && p.y > -3.66) return DEPTH.far; // inside GPT studio
    if (p.x > 4.20 && p.x < 8.40 && p.y > -3.99 && p.y < -0.44) {
      return p.y > -2.35 ? DEPTH.far : DEPTH.near;
    }
    // Outside the glass rooms: sort continuously against the lounge layers
    // and the door cut-outs.  More negative y = closer to the camera.
    return depthZ(p.y);
  }

  function snapYaw(yaw) {
    let best = V.actor.yaws[0];
    let bestDiff = Infinity;
    for (const candidate of V.actor.yaws) {
      const diff = Math.min((candidate - yaw + 360) % 360, (yaw - candidate + 360) % 360);
      if (diff < bestDiff) { bestDiff = diff; best = candidate; }
    }
    return best;
  }

  function yawForDelta(fromPos, toPos) {
    const a = project(fromPos.x, fromPos.y, fromPos.z);
    const b = project(toPos.x, toPos.y, toPos.z);
    const du = b.u - a.u; const dv = b.v - a.v;
    if (Math.hypot(du, dv) < 1e-6) return null;
    const phi = Math.atan2(dv, du) * 180 / Math.PI;
    const deg = ((-45 - phi) % 360 + 360) % 360;
    return V.actor.yaws[Math.round(deg / 45) % 8];
  }

  function renderAgent(a) {
    const root = project(a.pos.x, a.pos.y, a.pos.z);
    const stand = actorEls.get(`${a.id}:stand`);
    const sit = actorEls.get(`${a.id}:sit`);
    const trans = actorEls.get(`${a.id}:transition`);
    const z = calculateZ(a);
    const blend = clamp01(a.poseBlend);
    const tr = a.transition;
    const p = tr ? clamp01(tr.t / tr.dur) : 0;
    const inFade = ease(clamp01(p / 0.18));
    const outFade = ease(clamp01((p - 0.78) / 0.22));
    const T = V.actor.transition || {};
    const N = T.frames || 8;
    const transFrame = tr ? clamp(Math.floor((tr.type === 'sit' ? p : 1 - p) * N), 0, N - 1) : 0;
    let standOpacity = 1 - blend;
    let sitOpacity = blend;
    let transOpacity = 0;
    if (tr) {
      if (tr.type === 'sit') {
        standOpacity = 1 - inFade;
        sitOpacity = 0;
        transOpacity = inFade;
      } else {
        sitOpacity = 1 - inFade;
        standOpacity = outFade;
        transOpacity = inFade * (1 - outFade);
      }
    }
    const standFrame = a.state === 'walking' && a._moving ? 1 + (Math.floor((sim.time * 8 + a.phase) % 4)) : 0;
    if (depthRenderer) {
      const layers = [
        { kind: 'stand', url: walkUrl(a.id, a.yaw), cell: standFrame, cells: V.actor.frames || 5, opacity: standOpacity },
        { kind: 'sit', url: sitUrl(a.id, a.yaw), cell: 0, cells: 1, opacity: sitOpacity },
      ];
      if (tr) layers.push({ kind: 'transition', url: transUrl(a.id, a.yaw), cell: transFrame, cells: N, opacity: transOpacity });
      a._glFrame = {
        id: a.id,
        pos: [a.pos.x, a.pos.y, a.pos.z],
        root: { u: root.u, v: root.v },
        layers,
      };
    } else {
      a._glFrame = null;
    }
    [stand, sit, trans].forEach((el) => {
      if (!el) return;
      el.style.setProperty('--u', String(root.u));
      el.style.setProperty('--v', String(root.v));
      el.style.zIndex = String(z);
    });
    if (stand) {
      stand.style.opacity = String(standOpacity);
      setStandImage(a, a.yaw);
      if (a._lastFrame !== standFrame) {
        stand.style.backgroundPosition = `${standFrame * 25}% 0%`;
        a._lastFrame = standFrame;
      }
    }
    if (sit) {
      sit.style.opacity = String(sitOpacity);
      setSitImage(a, a.yaw);
    }
    if (trans) {
      trans.style.opacity = String(transOpacity);
      if (tr) setTransitionImage(a, a.yaw);
      if (a._transFrame !== transFrame) {
        trans.style.backgroundPosition = `${N > 1 ? (transFrame * 100) / (N - 1) : 0}% 0%`;
        a._transFrame = transFrame;
      }
    }
    const pin = pinEls.get(a.id);
    if (pin) {
      const standOff = V.actor.standHeadOffset;
      const sitOff = sitHeadOffset(a.id, a.yaw);
      let off;
      if (tr) {
        const row = T.headOffsets && T.headOffsets[a.id] && T.headOffsets[a.id][String(a.yaw)];
        const frameOff = row ? Number(row[transFrame]) : NaN;
        if (Number.isFinite(frameOff)) {
          const standFrame = Number(row[0]); const sitFrame = Number(row[N - 1]);
          const denom = standFrame - sitFrame;
          const standness = Math.abs(denom) > 1e-6 ? clamp01((frameOff - sitFrame) / denom) : 0;
          off = lerp(sitOff, standOff, standness);
        } else {
          off = lerp(standOff, sitOff, blend);
        }
      } else {
        off = lerp(standOff, sitOff, blend);
      }
      pin.style.setProperty('--u', String(root.u));
      pin.style.setProperty('--v', String(root.v - off));
    }
    const hit = actorHits.get(a.id);
    if (hit) {
      hit.style.setProperty('--u', String(root.u));
      hit.style.setProperty('--v', String(root.v - 0.052));
    }
  }

  function routePoint(p) {
    const uv = project(p.x, p.y, p.z);
    return `${(uv.u * 16).toFixed(4)} ${(uv.v * 9).toFixed(4)}`;
  }
  function appendRoute(group, points, color, className) {
    if (!points || points.length < 2) return;
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', `route ${className || ''}`);
    path.style.stroke = color || '#b45f3c';
    path.setAttribute('d', 'M' + points.map(routePoint).join(' L'));
    group.appendChild(path);
  }
  function appendTargetRing(group, p, color) {
    const u = project(p.x, p.y, p.z);
    const cx = (u.u * 16).toFixed(4);
    const cy = (u.v * 9).toFixed(4);
    const ring = document.createElementNS(NS, 'circle');
    ring.setAttribute('class', 'target-ring');
    ring.setAttribute('cx', cx); ring.setAttribute('cy', cy); ring.setAttribute('r', '0.11');
    ring.style.stroke = color || '#b45f3c';
    group.appendChild(ring);
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('class', 'target-dot');
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('r', '0.026');
    dot.style.fill = color || '#b45f3c';
    group.appendChild(dot);
  }
  function renderRoutes() {
    routeLive.replaceChildren();
    routePreview.replaceChildren();
    if (sim.routesVisible) {
      for (const a of agents.values()) {
        if (a.state !== 'walking' || !a.path || a.pathIndex >= a.path.length) continue;
        const m = memberById.get(a.id);
        const pts = [{ x: a.pos.x, y: a.pos.y, z: a.pos.z }, ...a.path.slice(a.pathIndex)];
        appendRoute(routeLive, pts, m && m.color, 'is-live');
      }
    }
    if (targetPreview) {
      appendRoute(routePreview, targetPreview.path, targetPreview.color, 'is-preview');
      appendTargetRing(routePreview, targetPreview.target, targetPreview.color);
    }
    routeSvg.classList.toggle('has-preview', !!targetPreview);
  }

  function setCompact(compact) {
    if (sim.compact === compact) return;
    sim.compact = compact;
    body.classList.toggle('is-compact-pins', compact);
  }

  function renderAll() {
    agents.forEach(renderAgent);
    let compact = false;
    agents.forEach((a) => { if (a.state !== 'seated_work') compact = true; });
    setCompact(compact);
    doors.forEach((d) => {
      const f = Math.round(d.progress * 4);
      if (d._frame !== f && d.el) {
        d.el.style.backgroundPosition = `${f * 25}% 0%`;
        d._frame = f;
      }
    });
    if (depthRenderer && depthRenderer.active) {
      const def = modeDef(lightingMode);
      const glDoors = [];
      doors.forEach((d) => {
        const asset = V.assets.doors[d.id];
        if (!asset) return;
        const src = (def && def.doors && def.doors[d.id]) || asset.src;
        glDoors.push({
          id: d.id,
          src,
          rect: asset.rect,
          cells: asset.cells || 5,
          cell: Math.round(d.progress * 4),
          pos: [d.center.x, d.center.y, 0],
        });
      });
      depthRenderer.render({
        actors: Array.from(agents.values()).map((a) => a._glFrame).filter(Boolean),
        doors: glDoors,
      });
    }
    renderRoutes();
  }

  function initAgents() {
    C.members.forEach((m, index) => {
      const def = V.members[m.id];
      if (!def) return;
      const seat = makeWorkSeat(m.id, def.work);
      const [x, y, z] = def.work.root;
      const a = {
        id: m.id,
        def,
        yaw: def.work.yaw,
        state: 'seated_work',
        activity: 'work',
        poseBlend: 1,
        pos: { x, y, z },
        seat,
        reservedSeatUid: null,
        _progressStall: 0,
        _steerTarget: null,
        _steerDist: null,
        _steerBest: null,
        _lastReplan: -100,
        path: null,
        pathIndex: 0,
        routeDoors: new Set(),
        target: null,
        targetAction: null,
        targetSeat: null,
        pendingCommand: null,
        transition: null,
        phase: (index * 0.37) % 4,
        _moving: false,
        _standYaw: null,
        _sitYaw: null,
        _lastFrame: -1,
        _glYawPrefetch: null,
        sep: BASE_SEP,
        blocked: 0,
      };
      agents.set(m.id, a);
    });
  }

  function processPending(a) {
    if (!a.pendingCommand) return;
    const pending = a.pendingCommand;
    a.pendingCommand = null;
    requestCommand(a.id, pending.action, pending.options || {});
  }

  function startWalking(a, target) {
    let goal = null;
    let targetAction = target.type;
    let targetSeat = null;
    if (target.type === 'seat') {
      targetSeat = target.seat;
      goal = { x: targetSeat.approach[0], y: targetSeat.approach[1], z: floorZ(targetSeat.approach[0]) };
      targetAction = targetSeat.kind;
    } else {
      goal = { x: target.pos[0], y: target.pos[1], z: target.pos[2] == null ? floorZ(target.pos[0]) : target.pos[2] };
    }
    const path = findPath(a.pos, goal);
    if (!path) return false;
    if (targetSeat) glPrefetchSeat(a, targetSeat);
    if (path.length <= 1) {
      a.path = path; a.pathIndex = 1;
      finishWalking(a, target);
      return true;
    }
    a.path = path;
    a.pathIndex = 1;
    a.routeDoors = pathDoors(path);
    a._progressStall = 0;
    a._steerTarget = null;
    a._steerDist = null;
    a._steerBest = null;
    a._lastReplan = -100;
    a.target = target;
    a.targetAction = targetAction;
    a.targetSeat = targetSeat;
    a.state = 'walking';
    a.activity = 'moving';
    a.seat = null;
    a.poseBlend = 0;
    a.transition = null;
    a.pendingCommand = null;
    return true;
  }

  function startSit(a, seat) {
    glPrefetchSeat(a, seat);
    a.transition = {
      type: 'sit',
      t: 0,
      dur: 0.64,
      from: { ...a.pos },
      to: { x: seat.root[0], y: seat.root[1], z: seat.root[2] },
      fromBlend: a.poseBlend,
      yaw: seat.yaw,
    };
    a.state = 'sitting';
    a.seat = seat;
    a.reservedSeatUid = seat.kind === 'meeting' ? seat.uid : null;
    a.activity = seat.kind;
    a.yaw = seat.yaw;
    a.path = null;
    a.pathIndex = 0;
    a.target = null;
    a.targetSeat = null;
    a.targetAction = null;
    a.routeDoors = new Set();
    a._moving = false;
  }

  function startStandUp(a) {
    const seat = a.seat;
    if (!seat) return false;
    glPrefetchSeat(a, seat);
    a.transition = {
      type: 'stand',
      t: 0,
      dur: 0.58,
      from: { ...a.pos },
      to: { x: seat.approach[0], y: seat.approach[1], z: floorZ(seat.approach[0]) },
      fromBlend: a.poseBlend,
      yaw: seat.yaw,
    };
    a.state = 'standing_up';
    a.yaw = seat.yaw;
    a.path = null;
    a.pathIndex = 0;
    a.target = null;
    a.targetSeat = null;
    a.targetAction = null;
    a.routeDoors = new Set();
    a._moving = false;
    return true;
  }

  function requestCommand(id, action, options = {}) {
    const a = agents.get(id);
    if (!a) return false;
    // A direct human command supersedes a staged group-seating queue.  The
    // dispatcher itself marks its calls so they do not cancel the queue.
    if (!options._fromGroup) cancelGroupMeetingQueue();

    if (action === 'stop') {
      if (a.state !== 'walking') return false;
      a.path = null; a.pathIndex = 0; a.target = null; a.targetSeat = null; a.targetAction = null;
      a.routeDoors = new Set(); a.state = 'standing'; a.activity = 'free'; a.seat = null;
      a._progressStall = 0; a._steerTarget = null; a._steerDist = null; a._steerBest = null;
      a.poseBlend = 0; a.transition = null; a.pendingCommand = null;
      a.reservedSeatUid = null;
      return true;
    }

    let normalized = { ...options };
    let meetingSeat = null;

    if (action === 'meeting' || action === 'meetingSeat') {
      if (action === 'meeting' && a.state === 'seated_meeting') return false;
      meetingSeat = action === 'meetingSeat'
        ? (meetingSeatByUid.get(options.seatUid) || null)
        : preferredMeetingSeat(a);
      if (!meetingSeat) return false;
      if (action === 'meetingSeat' && a.seat && a.seat.kind === 'meeting' && a.seat.uid === meetingSeat.uid) return false;
      if (meetingSeatTakenByOther(meetingSeat, a.id)) return false;
    } else if (action === 'work') {
      if (a.state === 'seated_work') return false;
    } else if (action === 'tea') {
      if (a.state === 'standing' && a.activity === 'tea' && !a.path) return false;
    } else if (action === 'stand') {
      if (!agentIsSeated(a) || a.transition) return false;
    } else if (action === 'free') {
      if (!options.position) return false;
    } else {
      return false;
    }

    const previousReservation = a.reservedSeatUid;

    // A command arriving during an existing sit / stand transition is queued.
    if (a.transition) {
      if (meetingSeat) {
        a.reservedSeatUid = meetingSeat.uid;
        a.pendingCommand = { action, options: { ...normalized, seatUid: meetingSeat.uid } };
      } else {
        if (action === 'work' || action === 'tea' || action === 'free' || action === 'stand') a.reservedSeatUid = null;
        a.pendingCommand = { action, options: normalized };
      }
      return true;
    }

    let target = null;
    if (meetingSeat) {
      a.reservedSeatUid = meetingSeat.uid;
      normalized = { ...normalized, seatUid: meetingSeat.uid };
      target = { type: 'seat', seat: meetingSeat };
    } else if (action === 'work') {
      a.reservedSeatUid = null;
      target = { type: 'seat', seat: makeWorkSeat(a.id, a.def.work) };
    } else if (action === 'tea') {
      a.reservedSeatUid = null;
      target = { type: 'stand', pos: a.def.tea.root, yaw: a.def.tea.yaw, activity: 'tea' };
    } else if (action === 'free') {
      a.reservedSeatUid = null;
      target = { type: 'stand', pos: [options.position.x, options.position.y], yaw: null, activity: 'free' };
    } else if (action === 'stand') {
      a.reservedSeatUid = null;
      a.pendingCommand = { action: 'stand' };
      return startStandUp(a);
    }

    if (agentIsSeated(a)) {
      a.pendingCommand = { action, options: normalized };
      return startStandUp(a);
    }

    // Currently standing (or walking) -> start the new route immediately.
    if (a.state === 'walking') {
      a.path = null; a.routeDoors = new Set();
    }
    const ok = startWalking(a, target);
    if (!ok) {
      a.reservedSeatUid = previousReservation;
    }
    return ok;
  }

  function finishWalking(a, target) {
    if (target.type === 'seat') {
      startSit(a, target.seat);
      return;
    }
    a.state = 'standing';
    a.activity = target.activity || 'free';
    a.seat = null;
    a.reservedSeatUid = null;
    a._progressStall = 0;
    a._steerTarget = null;
    a._steerDist = null;
    a._steerBest = null;
    a.poseBlend = 0;
    a.transition = null;
    a.path = null;
    a.pathIndex = 0;
    a.routeDoors = new Set();
    a.target = null;
    a.targetSeat = null;
    a.targetAction = null;
    a.yaw = target.yaw != null ? snapYaw(target.yaw) : a.yaw;
    a._moving = false;
    const z = floorZ(a.pos.x);
    a.pos.z = z;
  }

  function updateTransition(a, dt) {
    const tr = a.transition;
    if (!tr) return;
    tr.t += dt;
    const v = clamp01(tr.t / tr.dur);
    const e = ease(v);
    a.pos.x = lerp(tr.from.x, tr.to.x, e);
    a.pos.y = lerp(tr.from.y, tr.to.y, e);
    a.pos.z = lerp(tr.from.z, tr.to.z, e);
    if (tr.type === 'sit') a.poseBlend = lerp(tr.fromBlend, 1, e);
    else a.poseBlend = lerp(tr.fromBlend, 0, e);
    a.yaw = tr.yaw;
    if (v >= 1) {
      a.pos.x = tr.to.x; a.pos.y = tr.to.y; a.pos.z = tr.to.z;
      a.poseBlend = tr.type === 'sit' ? 1 : 0;
      if (tr.type === 'sit') {
        a.state = a.seat.kind === 'meeting' ? 'seated_meeting' : 'seated_work';
        a.activity = a.seat.kind;
      } else {
        a.state = 'standing';
        a.activity = 'free';
        a.seat = null;
      }
      a.transition = null;
      a._moving = false;
      processPending(a);
    }
  }

  function doorConflict(door, a, x, y) {
    if (a.state !== 'walking') return false;
    for (const b of agents.values()) {
      if (b === a) continue;
      if (inDoorZone(b.pos.x, b.pos.y, door) && !inDoorZone(a.pos.x, a.pos.y, door)) return true;
    }
    return false;
  }

  function tryMove(a, dt) {
    if (!a.path || a.pathIndex >= a.path.length) {
      if (a.target) finishWalking(a, a.target);
      return;
    }
    // Persistent micro-stall: stop trying to squeeze through the same knot and
    // plan around the colleagues instead.  This replaces the old 0.15 m pass.
    if (a._progressStall > REPLAN_AFTER) replanAround(a);
    const target = a.path[a.pathIndex];
    const step = 1.35 * dt;
    // Detect "moving but not progressing" jitter (e.g. a colleague standing
    // exactly on the next A* point).  Full blocking has its own timer below;
    // this catches the case where tiny legal side-steps keep resetting that
    // timer while the agent never gets closer to its waypoint.
    const dToWaypoint = dist2(a.pos.x, a.pos.y, target.x, target.y);
    const sameWaypoint = a._steerTarget && a._steerTarget.x === target.x && a._steerTarget.y === target.y;
    if (!sameWaypoint) {
      a._progressStall = 0;
      a._steerBest = dToWaypoint;
    } else if (dToWaypoint < a._steerBest - 0.015) {
      a._progressStall = 0;
      a._steerBest = dToWaypoint;
    } else {
      if (dToWaypoint < a._steerBest) a._steerBest = dToWaypoint;
      a._progressStall += dt;
    }
    a._steerTarget = { x: target.x, y: target.y };
    a._steerDist = dToWaypoint;
    // Real progress is measured against the best distance seen for this
    // waypoint, not the previous frame; this is used above to trigger a
    // dynamic plan-around route rather than forcing a ghost pass.
    let desired = Math.atan2(target.y - a.pos.y, target.x - a.pos.x);
    const baseX = a.pos.x; const baseY = a.pos.y;
    // Wide side/back steps matter in open tea/desk areas: when someone is
    // standing directly on the static A* line, a 75-degree cone can still be
    // fully blocked by their body even though there is plenty of room around.
    const angles = [0, 0.32, -0.32, 0.64, -0.64, 0.96, -0.96, 1.3, -1.3, 1.65, -1.65, 2.0, -2.0, 2.5, -2.5, Math.PI];
    let chosen = null;
    for (const scale of [1, 0.55, 0.25]) {
      for (const ang of angles) {
        const ang2 = desired + ang;
        let nx = baseX + Math.cos(ang2) * step * scale;
        let ny = baseY + Math.sin(ang2) * step * scale;
        const dToTarget = dist2(nx, ny, target.x, target.y);
        if (dToTarget < step * scale) { nx = target.x; ny = target.y; }
        if (!freeWorld(nx, ny)) continue;
        let blocked = false;
        for (const b of agents.values()) {
          if (b === a) continue;
          let separation = Math.min(a.sep, b.sep || BASE_SEP);
          if (isSeatedForPass(b)) separation = Math.min(separation, SEATED_SEP);
          if (dist2(nx, ny, b.pos.x, b.pos.y) < separation) { blocked = true; break; }
        }
        if (blocked) continue;
        for (const door of doors.values()) {
          if (segmentDoorCross(a.pos, { x: nx, y: ny }, door)) {
            if (door.progress < 0.94) { blocked = true; break; }
          }
          if (inDoorZone(nx, ny, door) && !inDoorZone(a.pos.x, a.pos.y, door) && doorConflict(door, a, nx, ny)) {
            blocked = true; break;
          }
        }
        if (blocked) continue;
        chosen = { x: nx, y: ny };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) {
      a._moving = false;
      a.blocked += dt;
      // Keep the social distance intact; a blocked actor waits for a detour
      // or for the other walker to clear.  Only a small, bounded relaxation is
      // allowed in a true knot, never the old 0.15 m pass-through.
      const relax = Math.max(0, a.blocked - 0.3) * 0.12;
      a.sep = Math.max(MIN_SEP, BASE_SEP - relax);
      return;
    }
    a.blocked = 0;
    if (a.sep < BASE_SEP) a.sep = Math.min(BASE_SEP, a.sep + 0.22 * dt);
    const fromPos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
    const newZ = floorZ(chosen.x);
    const toPos = { x: chosen.x, y: chosen.y, z: newZ };
    const yaw = yawForDelta(fromPos, toPos);
    if (yaw != null) {
      a.yaw = yaw;
      if (depthRenderer && depthRenderer.active && a._glYawPrefetch !== yaw) {
        a._glYawPrefetch = yaw;
        depthRenderer.prefetch([walkUrl(a.id, yaw)]);
      }
    }
    a.pos.x = chosen.x; a.pos.y = chosen.y; a.pos.z = newZ;
    a._moving = true;
    if (dist2(a.pos.x, a.pos.y, target.x, target.y) < 0.055) {
      a.pathIndex += 1;
      if (a.pathIndex >= a.path.length) {
        finishWalking(a, a.target);
      }
    }
  }

  /* ------------------------------------------------------------ update loop */
  function updateDoors(dt) {
    doors.forEach((door) => {
      let need = false;
      for (const a of agents.values()) {
        if (a.state === 'walking' && a.routeDoors.has(door.id)) {
          const d = dist2(a.pos.x, a.pos.y, door.center.x, door.center.y);
          if (d < 2.4) { need = true; break; }
        }
      }
      door.target = need ? 1 : 0;
      const speed = 1 / 0.58;
      door.progress = clamp(door.progress + Math.sign(door.target - door.progress) * speed * dt, 0, 1);
    });
  }

  function updateSim(dt) {
    sim.time += dt;
    updateDoors(dt);
    updateSoundscape();
    for (const a of agents.values()) {
      if (a.transition) {
        updateTransition(a, dt);
        continue;
      }
      if (a.state === 'walking') tryMove(a, dt);
    }
    processGroupMeetingQueue();
    renderAll();
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (!sim.last) sim.last = now;
    const dt = Math.min(0.06, (now - sim.last) / 1000);
    sim.last = now;
    if (!sim.ready || sim.paused) return;
    updateSim(dt);
    if (state.followId) updateFollowCamera(dt);
  }

  /* ------------------------------------------------------------ preload */
  function preloadImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve();
      img.onerror = () => resolve();
      img.src = url;
    });
  }

  /* ------------------------------------------------------------ offline lighting modes */
  function modeLabel(key) {
    const def = modeDef(key);
    return def ? def.label : key;
  }
  function updateLightingLabel() {
    const el = document.getElementById('lightModeLabel');
    if (el) el.textContent = V.lighting ? ` · ${modeLabel(lightingMode)}` : '';
  }
  function modeUrls(key) {
    const def = modeDef(key);
    const urls = new Set();
    if (!def) return urls;
    if (def.base) {
      if (def.base.src) urls.add(def.base.src);
      (def.base.srcset || '').split(',').forEach((part) => {
        const token = part.trim().split(/\s+/)[0];
        if (token) urls.add(token);
      });
    }
    Object.values(def.layers || {}).forEach((src) => urls.add(src));
    Object.values(def.occluders || {}).forEach((src) => urls.add(src));
    Object.values(def.doors || {}).forEach((src) => urls.add(src));
    C.members.forEach((m) => {
      V.actor.yaws.forEach((yaw) => {
        urls.add(spriteUrl(key, 'walk', m.id, yaw));
        urls.add(spriteUrl(key, 'sit', m.id, yaw));
      });
      const transYaws = (V.actor.transition && V.actor.transition.yaws) || [];
      transYaws.forEach((yaw) => urls.add(spriteUrl(key, 'transition', m.id, yaw)));
    });
    return urls;
  }
  function loadLightingImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = url;
    });
  }
  function preloadLightingMode(key) {
    if (modeLoaded.has(key)) return Promise.resolve(true);
    if (modeLoadPromises.has(key)) return modeLoadPromises.get(key);
    const def = modeDef(key);
    if (!def) return Promise.resolve(false);
    const urls = [...modeUrls(key)].filter(Boolean);
    const promise = Promise.all(urls.map(loadLightingImage)).then((results) => {
      const ok = results.every(Boolean);
      if (ok) modeLoaded.add(key);
      else modeLoadPromises.delete(key);
      return ok;
    });
    modeLoadPromises.set(key, promise);
    return promise;
  }
  function showLightingLoader(key) {
    lightingOverlayOpen = true;
    const caption = $('.loader-caption', loader);
    if (caption) {
      caption.textContent = key === 'night' ? '正在点起夜灯' : key === 'dusk' ? '正在布置黄昏的光' : '正在回到日间';
    }
    loader.classList.remove('lighting-day', 'lighting-dusk', 'lighting-night');
    loader.classList.add(`lighting-${key}`);
    loader.classList.add('is-mode');
    loader.classList.remove('is-done');
    loader.setAttribute('aria-hidden', 'false');
  }
  function hideLightingLoader() {
    loader.classList.add('is-done');
    window.setTimeout(() => {
      if (loader.classList.contains('is-done')) {
        loader.classList.remove('is-mode');
        loader.setAttribute('aria-hidden', 'true');
        lightingOverlayOpen = false;
      }
    }, 1000);
  }
  function applyLightingMode(key) {
    const def = modeDef(key);
    if (!def) return false;
    lightingMode = key;
    updateLightingLabel();

    if (def.base) {
      if (def.base.srcset != null) basePlate.srcset = def.base.srcset;
      if (def.base.src) basePlate.src = def.base.src;
    }
    if (def.layers) {
      layerEls.forEach((el, name) => {
        const src = def.layers[name];
        if (src) el.style.backgroundImage = `url("${src}")`;
      });
    }
    if (def.occluders) {
      Object.keys(occluderEls).forEach((name) => {
        const src = def.occluders[name];
        if (src) occluderEls[name].style.backgroundImage = `url("${src}")`;
      });
    }
    if (def.doors) {
      Object.keys(doorEls).forEach((name) => {
        const src = def.doors[name];
        if (src) doorEls[name].style.backgroundImage = `url("${src}")`;
      });
    }

    body.classList.remove('lighting-day', 'lighting-dusk', 'lighting-night');
    body.classList.add(`lighting-${key}`);

    // Force every sprite cache to resolve against the new mode.
    for (const a of agents.values()) {
      a._standYaw = null;
      a._sitYaw = null;
      a._transYaw = null;
      a._glYawPrefetch = null;
    }
    renderAll();
    if (state.cardOpen && state.type === 'team') {
      const st = panel.scrollTop;
      renderTeamCard();
      panel.scrollTop = st;
    }
    return true;
  }
  async function setLightingMode(key) {
    if (lightingBusy || key === lightingMode) return;
    if (!modeDef(key)) return;
    lightingBusy = true;
    const shouldLoad = !modeLoaded.has(key);
    if (shouldLoad) {
      showLightingLoader(key);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ok = await preloadLightingMode(key);
      if (!ok) {
        hideLightingLoader();
        lightingBusy = false;
        showHint('光线资源未能加载，请稍后再试', 3200);
        return;
      }
    }
    if (depthRenderer && depthRenderer.active) {
      const urls = glUrlsForMode(key);
      depthRenderer.setPinned(urls);
      await depthRenderer.prepare(urls);
      depthRenderer.clearFallback();
    }
    applyLightingMode(key);
    if (shouldLoad) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      hideLightingLoader();
    }
    lightingBusy = false;
  }

  /* ------------------------------------------------------------ synthesized soundscape */
  function makeNoiseBuffer(ctx, seconds, kind) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buf.getChannelData(ch);
      let brown = 0;
      for (let i = 0; i < len; i += 1) {
        const white = Math.random() * 2 - 1;
        if (kind === 'brown') {
          brown = (brown + 0.02 * white) / 1.02;
          data[i] = brown * 3.2;
        } else {
          data[i] = white;
        }
      }
    }
    return buf;
  }
  function ensureAudio() {
    if (audio.ctx) return audio.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);

    // Soft room tone: very low filtered brown noise with a slow breathing LFO.
    const room = ctx.createBufferSource();
    room.buffer = makeNoiseBuffer(ctx, 4, 'brown');
    room.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 360; lp.Q.value = 0.4;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 55;
    const roomGain = ctx.createGain(); roomGain.gain.value = 0.34;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.065;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.07;
    lfo.connect(lfoGain); lfoGain.connect(roomGain.gain);
    room.connect(hp); hp.connect(lp); lp.connect(roomGain); roomGain.connect(master);
    room.start(); lfo.start();

    // A very distant air / room sheen, mostly there to keep the room from feeling silent.
    const air = ctx.createBufferSource(); air.buffer = makeNoiseBuffer(ctx, 3, 'white'); air.loop = true;
    const airBand = ctx.createBiquadFilter(); airBand.type = 'bandpass'; airBand.frequency.value = 900; airBand.Q.value = 0.35;
    const airGain = ctx.createGain(); airGain.gain.value = 0.012;
    air.connect(airBand); airBand.connect(airGain); airGain.connect(master); air.start();

    // Short filtered noise burst for footsteps.
    const foot = ctx.createBufferSource();
    const footBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.12), ctx.sampleRate);
    const fd = footBuf.getChannelData(0);
    for (let i = 0; i < fd.length; i += 1) {
      const t = i / fd.length;
      fd[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.5);
    }
    foot.buffer = footBuf;

    audio.ctx = ctx;
    audio.master = master;
    audio.roomNode = room;
    audio.footBuffer = footBuf;
    return ctx;
  }
  function setAmbientSound(on) {
    if (on) {
      const ctx = ensureAudio();
      if (!ctx) return;
      window.clearTimeout(audio.suspendTimer);
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      audio.enabled = true;
      const now = ctx.currentTime;
      audio.master.gain.cancelScheduledValues(now);
      audio.master.gain.setTargetAtTime(0.17, now, 0.8);
    } else {
      audio.enabled = false;
      if (audio.ctx && audio.master) {
        const now = audio.ctx.currentTime;
        audio.master.gain.cancelScheduledValues(now);
        audio.master.gain.setTargetAtTime(0, now, 0.25);
        audio.suspendTimer = window.setTimeout(() => {
          if (!audio.enabled && audio.ctx && audio.ctx.state === 'running') audio.ctx.suspend().catch(() => {});
        }, 1200);
      }
    }
    updateAudioButton();
  }
  function updateAudioButton() {
    const b = panel.querySelector('[data-setting="sound"]');
    if (!b) return;
    b.classList.toggle('is-on', audio.enabled);
    b.setAttribute('aria-pressed', audio.enabled ? 'true' : 'false');
  }
  function footstep(level, pan) {
    if (!audio.enabled || !audio.ctx) return;
    const ctx = audio.ctx;
    const src = ctx.createBufferSource(); src.buffer = audio.footBuffer;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 240 + Math.random() * 120; bp.Q.value = 0.8;
    const g = ctx.createGain();
    const now = ctx.currentTime;
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(level, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = pan;
      src.connect(bp); bp.connect(g); g.connect(p); p.connect(audio.master);
    } else {
      src.connect(bp); bp.connect(g); g.connect(audio.master);
    }
    src.start(now);
  }
  function updateSoundscape() {
    if (!audio.enabled || !audio.ctx) return;
    for (const a of agents.values()) {
      if (a.state !== 'walking' || a._moving === false) continue;
      if (a._nextStepAt == null) a._nextStepAt = sim.time + 0.18 + Math.random() * 0.2;
      if (sim.time >= a._nextStepAt) {
        a._nextStepAt = sim.time + 0.33 + Math.random() * 0.06;
        footstep(0.045, (a.pos.x - 7.0) / 6.0);
      }
    }
  }

  /* ------------------------------------------------------------ v4.4 depth compositor helpers */
  function glUrlsForMode(modeKey) {
    const urls = new Set();
    const def = modeDef(modeKey);
    for (const a of agents.values()) {
      const yaw = a.yaw;
      const w = spriteUrl(modeKey, 'walk', a.id, yaw);
      const s = spriteUrl(modeKey, 'sit', a.id, yaw);
      if (w) urls.add(w);
      if (s) urls.add(s);
      if (a.transition) {
        const t = spriteUrl(modeKey, 'transition', a.id, a.yaw);
        if (t) urls.add(t);
      }
    }
    for (const d of doors.values()) {
      const asset = V.assets.doors[d.id];
      const src = (def && def.doors && def.doors[d.id]) || (asset && asset.src);
      if (src) urls.add(src);
    }
    return Array.from(urls).filter(Boolean);
  }

  function glPrefetchSeat(a, seat) {
    if (!depthRenderer || !depthRenderer.active || !seat) return;
    depthRenderer.prefetch([
      walkUrl(a.id, seat.yaw),
      sitUrl(a.id, seat.yaw),
      transUrl(a.id, seat.yaw),
    ]);
  }

  function preloadAll() {
    const urls = new Set();
    urls.add(V.base.src);
    Object.keys(V.assets.doors).forEach((id) => urls.add(V.assets.doors[id].src));
    urls.add(V.assets.occluders.meeting.src);
    urls.add(V.assets.occluders.boss.src);
    V.assets.foregroundLayers.forEach((layer) => urls.add(layer.src));
    C.members.forEach((m) => {
      V.actor.yaws.forEach((yaw) => {
        urls.add(walkUrl(m.id, yaw));
        urls.add(sitUrl(m.id, yaw));
      });
      if (V.actor.transition) {
        const transYaws = V.actor.transition.yaws || V.actor.yaws;
        transYaws.forEach((yaw) => urls.add(transUrl(m.id, yaw)));
      }
    });
    const jobs = [];
    urls.forEach((url) => jobs.push(preloadImage(url)));
    if (basePlate && basePlate.decode) jobs.push(basePlate.decode().catch(() => {}));
    return Promise.all(jobs);
  }

  /* ------------------------------------------------------------ card rendering */
  const memberPill = (m) => (
    `<button type="button" class="member-pill" data-action="member" data-id="${m.id}" aria-label="查看成员 ${m.name}">
       <span class="pin-avatar" style="--member-color:${m.color};background:${m.color}" aria-hidden="true">${m.initial}</span>
       <span>${m.name}</span>
     </button>`
  );
  const memberPills = (ids) => `<div class="card-members">${ids.map((id) => memberPill(memberById.get(id))).join('')}</div>`;

  function seatPickerMarkup(id) {
    const a = agents.get(id);
    if (!a) return '';
    const currentUid = a.seat && a.seat.kind === 'meeting' ? a.seat.uid : null;
    const reservedUid = a.reservedSeatUid || currentUid;
    const chips = meetingSeats.map((seat) => {
      const other = [...agents.values()].find((b) => b.id !== id && b.reservedSeatUid === seat.uid);
      const mine = reservedUid === seat.uid;
      let label = seat.label;
      let stateText = '空位';
      let disabled = '';
      let cls = 'seat-chip';
      if (other) {
        const om = memberById.get(other.id);
        stateText = om ? `${om.initial} 已占` : '已占';
        cls += ' is-taken';
        disabled = 'disabled';
      } else if (mine) {
        stateText = a.state === 'seated_meeting' && currentUid === seat.uid ? '当前' : '已定';
        cls += ' is-current';
        disabled = 'disabled';
      }
      return `<button type="button" class="${cls}" data-action="seat" data-seat="${seat.uid}" ${disabled}
        title="${seat.label} · ${stateText}">${label}<small>${stateText}</small></button>`;
    }).join('');
    return `<div class="seat-picker">
      <span class="card-section-label">或指定会议座位</span>
      <div class="seat-row">${chips}</div>
    </div>`;
  }

  function memberCommandMarkup(id) {
    const a = agents.get(id);
    if (!a) return '';
    const status = agentStatus(a);
    const workDisabled = a.state === 'seated_work';
    const meetingDisabled = a.state === 'seated_meeting' || !preferredMeetingSeat(a);
    const teaDisabled = a.state === 'standing' && a.activity === 'tea' && !a.path;
    const standDisabled = !(a.state === 'seated_work' || a.state === 'seated_meeting');
    const stopDisabled = a.state !== 'walking';
    const dis = (v) => (v ? 'disabled' : '');
    return `
      <div class="command-block">
        <span class="card-section-label">指挥</span>
        <p class="command-status">现在：${status}</p>
        <div class="command-actions">
          <button type="button" class="command-btn" data-action="command" data-command="meeting" title="快捷键 M" ${dis(meetingDisabled)}>去开会 · 坐下</button>
          <button type="button" class="command-btn" data-action="command" data-command="work" title="快捷键 W" ${dis(workDisabled)}>回工位 · 坐下</button>
          <button type="button" class="command-btn" data-action="command" data-command="tea" title="快捷键 T" ${dis(teaDisabled)}>去茶歇</button>
          <button type="button" class="command-btn" data-action="command" data-command="stand" title="快捷键 S" ${dis(standDisabled)}>起身</button>
          <button type="button" class="command-btn is-wide" data-action="command" data-command="free" title="快捷键 F">自由走位（点地面）</button>
          <button type="button" class="command-btn" data-action="follow" title="快捷键 C">跟随镜头</button>
          <button type="button" class="command-btn is-quiet" data-action="command" data-command="stop" title="快捷键 X" ${dis(stopDisabled)}>停步</button>
        </div>
      </div>`;
  }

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
      ${memberCommandMarkup(m.id)}
      ${seatPickerMarkup(m.id)}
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

  function renderTeamCard() {
    panel.style.setProperty('--accent', '#B45F3C');
    panel.innerHTML = `
      <button type="button" class="card-close" data-action="close" aria-label="关闭全员指挥卡">×</button>
      <span class="card-kicker">TEAM · DIRECTOR</span>
      <h3 class="card-title">全员指挥</h3>
      <p class="card-hint">一次给五个人下同一个指令</p>
      <p class="card-body">全员开会时会自动分配会议室剩余座位；由里向外依次入座，先释放里侧，再安排近侧，避免同事之间互相穿过。已入座的人保持不动。光线为 Blender 离线渲染，可在下方切换时段。打开此卡片时办公室会暂时停留，发出指令后继续。</p>
      <div class="command-block">
        <span class="card-section-label">全员动作</span>
        <div class="command-actions">
          <button type="button" class="command-btn" data-action="team-command" data-command="meeting">全员开会</button>
          <button type="button" class="command-btn" data-action="team-command" data-command="tea">全员茶歇</button>
          <button type="button" class="command-btn" data-action="team-command" data-command="work">全员回工位</button>
          <button type="button" class="command-btn" data-action="team-command" data-command="stop">全员停步</button>
        </div>
      </div>
      <div class="lighting-block">
        <span class="card-section-label">光线 · 离线渲染</span>
        <div class="light-row">
          ${V.lighting ? Object.keys(V.lighting.modes).map((key) => {
            const m = V.lighting.modes[key];
            return `<button type="button" class="light-btn ${key === lightingMode ? 'is-on' : ''}" data-action="lighting" data-mode="${key}" aria-pressed="${key === lightingMode ? 'true' : 'false'}" title="${m.label}光线"><span class="light-swatch light-swatch-${key}" aria-hidden="true"></span><span>${m.label}</span></button>`;
          }).join('') : ''}
        </div>
      </div>
      <div class="settings-block">
        <span class="card-section-label">显示与声音</span>
        <div class="command-actions">
          <button type="button" class="command-btn ${sim.routesVisible ? 'is-on' : ''}" data-action="toggle-setting" data-setting="routes" title="快捷键 R" aria-pressed="${sim.routesVisible ? 'true' : 'false'}">显示行走路线</button>
          <button type="button" class="command-btn ${audio.enabled ? 'is-on' : ''}" data-action="toggle-setting" data-setting="sound" title="合成的房间底噪与脚步，默认关闭" aria-pressed="${audio.enabled ? 'true' : 'false'}">环境声</button>
        </div>
      </div>
      <p class="shortcut-note">数字键 1–5 选人 · M 开会 · T 茶歇 · W 回工位 · S 起身 · F 自由走位 · X 停步 · C 跟随 · R 路线 · L 切换光线</p>
      <div class="card-links">
        <button type="button" class="card-link" data-action="overview">回到全景 <span aria-hidden="true">↖</span></button>
      </div>`;
  }

  /* ------------------------------------------------------------ panel */
  function openPanelCard() {
    const active = document.activeElement;
    if (active && !panel.contains(active) && active !== document.body) lastTrigger = active;
    state.cardOpen = true;
    sim.paused = true;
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
    sim.paused = false;
    panel.classList.remove('is-open');
    body.classList.remove('has-card');
    body.classList.remove('is-zoomed');
    if (inputMode === 'keyboard' && lastTrigger && lastTrigger.isConnected && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus({ preventScroll: true });
    } else if (document.activeElement && panel.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  function updateActiveUI() {
    $$('.pin', pinLayer).forEach((b) => {
      const active = state.selectedId === b.dataset.member;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    $$('.zone-chip', dock).forEach((b) => {
      const active = (state.type === 'zone' && b.dataset.zone === state.id) || (state.type === 'overview' && b.dataset.zone === 'overview');
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    memberChips.forEach((b, id) => {
      const active = state.selectedId === id;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (teamChip) {
      teamChip.classList.toggle('is-active', state.type === 'team');
      teamChip.setAttribute('aria-pressed', state.type === 'team' ? 'true' : 'false');
    }
    $$('.zone-group', hotspots).forEach((g) => {
      g.classList.toggle('is-active', state.type === 'zone' && g.dataset.zone === state.id);
    });
  }

  /* ------------------------------------------------------------ focus */
  function measure() {
    const vw = window.innerWidth; const vh = window.innerHeight;
    // Match v3: cover on landscape, contain on portrait / narrow screens.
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
    camTx = tx; camTy = ty;
    if (!animate) {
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

  function memberFocusTarget(m) {
    const el = pinEls.get(m.id);
    const u = el ? parseFloat(el.style.getPropertyValue('--u')) : NaN;
    const v = el ? parseFloat(el.style.getPropertyValue('--v')) : NaN;
    if (!Number.isFinite(u) || !Number.isFinite(v)) return m.view;
    return { u, v: v + 0.045, z: m.view.z };
  }

  function applyCurrentView(animate = true) {
    if (!state.cardOpen || state.type === 'overview') {
      applyOverview(animate);
      return;
    }
    if (state.type === 'member') {
      applyFocus(memberFocusTarget(memberById.get(state.id)), animate);
    } else if (state.type === 'zone') {
      applyFocus(zoneById.get(state.id).view, animate);
    } else if (state.type === 'team') {
      applyOverview(animate);
    }
  }

  function readSceneTransform() {
    try {
      const m = new DOMMatrixReadOnly(getComputedStyle(scene).transform);
      const s = m.a || 1;
      return { tx: m.e, ty: m.f, scale: s };
    } catch (err) {
      return { tx: camTx, ty: camTy, scale: currentScale };
    }
  }

  function followDesired(id) {
    const m = memberById.get(id);
    const pin = pinEls.get(id);
    if (!m || !pin) return null;
    const u = parseFloat(pin.style.getPropertyValue('--u'));
    const v = parseFloat(pin.style.getPropertyValue('--v'));
    const vw = window.innerWidth; const vh = window.innerHeight;
    const narrow = vw <= 820;
    const cx = vw * 0.5;
    const cy = vh * (narrow ? 0.36 : 0.49);
    const scale = narrow ? 1.7 : 1.9;
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    return {
      tx: cx - scale * u * metrics.W,
      ty: cy - scale * (v + 0.045) * metrics.H,
      scale,
    };
  }

  function updateFollowCamera(dt) {
    if (!state.followId) return;
    const cur = followState || { tx: camTx, ty: camTy, scale: currentScale };
    const target = followDesired(state.followId);
    if (!target) return;
    const k = dt <= 0 ? 1 : 1 - Math.exp(-dt * 4.8);
    followState = {
      tx: lerp(cur.tx, target.tx, k),
      ty: lerp(cur.ty, target.ty, k),
      scale: lerp(cur.scale, target.scale, k),
    };
    scene.style.transition = 'none';
    scene.style.transform = `translate(${followState.tx}px, ${followState.ty}px) scale(${followState.scale})`;
    scene.style.setProperty('--pin-inv', String(1 / followState.scale));
    currentScale = followState.scale;
    camTx = followState.tx; camTy = followState.ty;
  }

  function startFollow(id) {
    const m = memberById.get(id);
    if (!m) return;
    cancelTargeting();
    state.selectedId = id;
    const cardWasOpen = state.cardOpen;
    if (cardWasOpen) {
      state.cardOpen = false;
      closePanelCard();
    }
    state.type = 'overview';
    state.id = 'overview';
    state.followId = id;
    followState = readSceneTransform();
    body.classList.add('is-following');
    updateActiveUI();
    hideHint();
    showHint(`跟随 ${m.name} · Esc 退出 · 点人物可切换`, 0);
    updateFollowCamera(0.016);
  }

  function cancelFollow() {
    if (!state.followId) return false;
    state.followId = null;
    followState = null;
    body.classList.remove('is-following');
    scene.style.transition = '';
    void scene.offsetWidth;
    return true;
  }

  function cancelTargeting() {
    if (!targeting) return false;
    targeting = null;
    targetPreview = null;
    body.classList.remove('is-targeting');
    renderRoutes();
    return true;
  }

  function beginTargeting(id) {
    const m = memberById.get(id);
    if (!m) return;
    targeting = { id };
    targetPreview = null;
    state.selectedId = id;
    updateActiveUI();
    body.classList.add('is-targeting');
    showHint(`点地面，让 ${m.name} 走过去 · Esc 取消`, 0);
    renderRoutes();
  }

  function showHint(text, ttl = 0) {
    if (!hint) return;
    window.clearTimeout(hintTimer);
    hint.textContent = text;
    hint.classList.remove('is-hidden');
    hint.classList.add('is-shown');
    if (ttl > 0) {
      hintTimer = window.setTimeout(() => { hideHint(); }, ttl);
    } else {
      hintTimer = 0;
    }
  }

  /* ------------------------------------------------------------ selection */
  function selectMember(id) {
    const m = memberById.get(id);
    if (!m) return;
    cancelFollow();
    cancelTargeting();
    state.type = 'member';
    state.id = id;
    state.selectedId = id;
    renderMemberCard(m);
    openPanelCard();
    updateActiveUI();
    applyFocus(memberFocusTarget(m), true);
  }

  function selectZone(id) {
    const z = zoneById.get(id);
    if (!z) return;
    if (id === 'overview') { selectOverview(); return; }
    cancelFollow();
    cancelTargeting();
    state.selectedId = null;
    state.type = 'zone';
    state.id = id;
    renderZoneCard(z);
    openPanelCard();
    updateActiveUI();
    applyFocus(z.view, true);
  }

  function cancelGroupMeetingQueue() {
    if (!groupMeetingQueue) return;
    const q = groupMeetingQueue;
    // Agents waiting for a later seating phase have not been dispatched yet.
    // Release their chair reservations so a direct command or a stop cannot
    // leave the meeting half-reserved forever.
    for (const phase of q.waitingPhases) {
      for (const cmd of phase.commands || []) {
        const a = agents.get(cmd.id);
        if (a && a.state !== 'seated_meeting') a.reservedSeatUid = null;
      }
    }
    groupMeetingQueue = null;
  }

  function dispatchGroupSeating(commands) {
    for (const c of commands) {
      requestCommand(c.id, c.action, { ...(c.options || {}), _fromGroup: true });
    }
  }

  // The far-side chairs sit behind the near-side chairs.  A group "go to
  // meeting" therefore sends the far row first and waits until those people are
  // seated before releasing the near row.  Otherwise late arrivals would be
  // blocked by colleagues already sitting at the front.  The queue advances in
  // the running simulation and is cancelled by any direct user command.
  function processGroupMeetingQueue() {
    if (!groupMeetingQueue) return;
    const activeSeated = groupMeetingQueue.activeIds.every((id) => {
      const a = agents.get(id);
      return a && a.state === 'seated_meeting';
    });
    if (!activeSeated) return;
    const q = groupMeetingQueue;
    if (!q.waitingPhases.length) {
      groupMeetingQueue = null;
      return;
    }
    const next = q.waitingPhases.shift();
    q.activeIds = next.ids;
    dispatchGroupSeating(next.commands);
  }

  function runGroupCommand(action) {
    if (action === 'meeting' && groupMeetingQueue) {
      // The inner-row queue is already running; treat a second click as a
      // no-op rather than dropping the waiting outer-row commands.
      resetOverview(false);
      showHint('正在按里侧优先入座，近侧随后 · 稍候', 2200);
      return;
    }
    cancelGroupMeetingQueue();
    if (action === 'meeting') {
      const pending = [];
      for (const a of agents.values()) {
        if (a.reservedSeatUid) continue;
        if (a.seat && a.seat.kind === 'meeting') continue;
        const seat = preferredMeetingSeat(a);
        if (!seat) continue;
        // Reserve immediately so later assignments in this same batch cannot
        // choose the same chair.  requestCommand() accepts self-reserved seats.
        a.reservedSeatUid = seat.uid;
        pending.push([a.id, seat]);
      }
      if (!pending.length) {
        showHint('会议室已经没有空位了', 2600);
      }
      const far = [];
      const near = [];
      for (const [id, seat] of pending) {
        const cmd = { id, action: 'meetingSeat', options: { seatUid: seat.uid } };
        if (seat.side === 'near') near.push(cmd); else far.push(cmd);
      }
      // Inner-to-outer seating order avoids a later arrival having to squeeze
      // past someone already seated at an inner chair.  The central far chair
      // is released first, then the remaining far row, then the near row.
      const phases = [];
      const centralFar = far.filter((c) => {
        const seat = meetingSeatByUid.get(c.options.seatUid);
        return seat && seat.chair === 'chair4';
      });
      const outerFar = far.filter((c) => !centralFar.includes(c));
      if (centralFar.length) phases.push({ commands: centralFar, ids: centralFar.map((c) => c.id) });
      if (outerFar.length) phases.push({ commands: outerFar, ids: outerFar.map((c) => c.id) });
      if (near.length) phases.push({ commands: near, ids: near.map((c) => c.id) });
      if (phases.length) {
        dispatchGroupSeating(phases[0].commands);
        if (phases.length > 1) {
          groupMeetingQueue = {
            activeIds: phases[0].ids,
            waitingPhases: phases.slice(1),
          };
        }
      }
    } else if (action === 'tea' || action === 'work' || action === 'stop' || action === 'stand') {
      for (const a of agents.values()) {
        requestCommand(a.id, action, { _fromGroup: true });
      }
    }
    resetOverview(false);
    if (action === 'meeting' && groupMeetingQueue) {
      showHint('由里向外入座 · 近侧同事稍候起身', 4200);
    }
  }

  function selectTeam() {
    cancelTargeting();
    cancelFollow();
    state.selectedId = null;
    state.type = 'team';
    state.id = 'team';
    renderTeamCard();
    openPanelCard();
    updateActiveUI();
    applyOverview(true);
  }

  function selectOverview() {
    cancelFollow();
    cancelTargeting();
    state.selectedId = null;
    state.type = 'overview';
    state.id = 'overview';
    renderOverviewCard(zoneById.get('overview'));
    openPanelCard();
    updateActiveUI();
    applyOverview(true);
  }

  function resetOverview(keepSelection = false) {
    cancelFollow();
    cancelTargeting();
    if (!keepSelection) state.selectedId = null;
    state.type = 'overview';
    state.id = 'overview';
    state.cardOpen = false;
    closePanelCard();
    updateActiveUI();
    applyOverview(true);
    hideHint();
  }

  /* ------------------------------------------------------------ hints / tooltips */
  function hideHint() {
    if (hintTimer) { window.clearTimeout(hintTimer); hintTimer = 0; }
    if (hint) {
      hint.classList.remove('is-shown');
      hint.classList.add('is-hidden');
    }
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
  function hideZoneTip() { zoneTip.classList.remove('is-show'); }

  hotspots.addEventListener('pointerover', (event) => {
    if (targeting) return;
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

  /* ------------------------------------------------------------ commands / targeting */
  function commandFromCard(action, options = {}) {
    const id = state.id;
    if (!id) return;
    if (action === 'free') {
      resetOverview(true);
      beginTargeting(id);
      return;
    }
    requestCommand(id, action, options);
    resetOverview(true);
  }

  function applyMemberAction(id, action, options = {}) {
    if (!id) return false;
    if (action === 'follow') {
      if (state.followId === id) {
        cancelFollow();
        hideHint();
        applyOverview(true);
        updateActiveUI();
      } else {
        startFollow(id);
      }
      return true;
    }
    if (action === 'free') {
      if (state.cardOpen) resetOverview(true);
      if (state.followId) { cancelFollow(); hideHint(); applyOverview(true); updateActiveUI(); }
      beginTargeting(id);
      return true;
    }
    const ok = requestCommand(id, action, options);
    if (state.cardOpen && state.type === 'member') resetOverview(true);
    return ok;
  }

  function updateTargetPreview(event) {
    if (!targeting) return;
    const rect = scene.getBoundingClientRect();
    const u = (event.clientX - rect.left) / rect.width;
    const v = (event.clientY - rect.top) / rect.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) { targetPreview = null; renderRoutes(); return; }
    const floor = screenToFloor(u, v);
    const cell = floor ? nearestFreeCell(floor.x, floor.y, 30) : null;
    if (!floor || !cell) { targetPreview = null; renderRoutes(); return; }
    const center = cellCenter(cell.i, cell.j);
    const a = agents.get(targeting.id);
    const m = memberById.get(targeting.id);
    const start = a ? { x: a.pos.x, y: a.pos.y, z: a.pos.z } : null;
    const target = { x: center.x, y: center.y, z: floorZ(center.x) };
    const path = start ? findPath(start, target) : null;
    targetPreview = {
      id: targeting.id,
      color: m ? m.color : '#b45f3c',
      target,
      path,
    };
    renderRoutes();
  }

  function handleTargetClick(event) {
    if (!targeting) return;
    const rect = scene.getBoundingClientRect();
    const u = (event.clientX - rect.left) / rect.width;
    const v = (event.clientY - rect.top) / rect.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const floor = screenToFloor(u, v);
    if (!floor) {
      showHint('那里暂时走不过去，换一块空地吧', 0);
      return;
    }
    const cell = nearestFreeCell(floor.x, floor.y, 30);
    if (!cell) {
      showHint('那里暂时走不过去，换一块空地吧', 0);
      return;
    }
    const center = cellCenter(cell.i, cell.j);
    const id = targeting.id;
    const m = memberById.get(id);
    cancelTargeting();
    hideHint();
    const ok = requestCommand(id, 'free', { position: { x: center.x, y: center.y, z: floorZ(center.x) } });
    if (!ok && m) {
      showHint(`${m.name} 现在没法走过去，换一个位置吧`, 2200);
    }
  }

  /* ------------------------------------------------------------ events */
  panel.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'command') {
      commandFromCard(actionEl.dataset.command);
      return;
    }
    if (action === 'seat') {
      commandFromCard('meetingSeat', { seatUid: actionEl.dataset.seat });
      return;
    }
    if (action === 'team-command') {
      runGroupCommand(actionEl.dataset.command);
      return;
    }
    if (action === 'follow') {
      startFollow(state.id);
      return;
    }
    if (action === 'lighting') {
      setLightingMode(actionEl.dataset.mode);
      return;
    }
    if (action === 'toggle-setting') {
      const key = actionEl.dataset.setting;
      if (key === 'routes') sim.routesVisible = !sim.routesVisible;
      if (key === 'sound') setAmbientSound(!audio.enabled);
      renderRoutes();
      if (state.cardOpen && state.type === 'team') renderTeamCard();
      return;
    }
    if (action === 'close') resetOverview();
    else if (action === 'overview') selectOverview();
    else if (action === 'member') selectMember(actionEl.dataset.id);
    else if (action === 'zone') selectZone(actionEl.dataset.id);
  });

  viewport.addEventListener('click', (event) => {
    if (event.target.closest && (event.target.closest('.pin') || event.target.closest('[data-zone]'))) return;
    if (targeting) {
      handleTargetClick(event);
      return;
    }
    if (state.cardOpen) resetOverview();
    else if (state.followId) { cancelFollow(); hideHint(); applyOverview(true); updateActiveUI(); }
  });

  viewport.addEventListener('pointermove', (event) => {
    if (!targeting) return;
    updateTargetPreview(event);
  });
  viewport.addEventListener('pointerleave', () => {
    if (!targeting) return;
    targetPreview = null;
    renderRoutes();
  });

  brand.addEventListener('click', (event) => {
    event.preventDefault();
    resetOverview();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (targeting) { cancelTargeting(); hideHint(); return; }
      if (state.followId) {
        cancelFollow(); hideHint(); applyOverview(true); updateActiveUI(); return;
      }
      if (state.cardOpen) resetOverview();
      else if (state.selectedId) {
        state.selectedId = null;
        updateActiveUI();
        hideHint();
      }
      hideZoneTip();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const who = agents.get(state.cardOpen && state.type === 'member' ? state.id : state.selectedId);
    // numbers select a member and open his card
    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= C.members.length) {
      event.preventDefault();
      selectMember(C.members[digit - 1].id);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'r') {
      event.preventDefault();
      sim.routesVisible = !sim.routesVisible;
      renderRoutes();
      if (state.cardOpen && state.type === 'team') renderTeamCard();
      return;
    }
    if (key === 'l' && V.lighting) {
      event.preventDefault();
      const keys = Object.keys(V.lighting.modes);
      const i = keys.indexOf(lightingMode);
      setLightingMode(keys[(i + 1) % keys.length]);
      return;
    }
    if (!who) return;
    if (targeting) return;
    if (state.cardOpen && state.type !== 'member') return;
    const map = { m: 'meeting', t: 'tea', w: 'work', s: 'stand', x: 'stop', f: 'free', c: 'follow' };
    if (map[key]) {
      event.preventDefault();
      applyMemberAction(who.id, map[key]);
    }
  });

  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      measure();
      if (state.followId) { followState = { tx: camTx, ty: camTy, scale: currentScale }; updateFollowCamera(0.016); }
      else applyCurrentView(false);
    });
  });

  /* ------------------------------------------------------------ v4.4 depth compositor boot */
  function initDepthRenderer() {
    if (!V.depthCompositor || !window.CKOO.createActorDepthRenderer) return null;
    let renderer = null;
    try {
      renderer = window.CKOO.createActorDepthRenderer();
    } catch (err) {
      console.warn('depth compositor unavailable', err);
      return null;
    }
    if (!renderer) return null;
    scene.appendChild(renderer.canvas);
    renderer.setOnTextureReady(() => {
      if (renderer.active) renderAll();
    });
    return renderer;
  }

  async function activateDepthRenderer() {
    if (!depthRenderer) return false;
    let ok = false;
    try { ok = await depthRenderer.ready; } catch (err) { ok = false; }
    if (!ok) return false;
    try {
      const urls = glUrlsForMode(lightingMode);
      // Pin before uploading: the texture budget eviction runs while images
      // arrive, and a half-loaded target set must not lose its own members.
      depthRenderer.setPinned(urls);
      await depthRenderer.prepare(urls);
      depthRenderer.clearFallback();
      depthRenderer.setActive(true);
      body.classList.add('is-depth-active');
      renderAll();
      return true;
    } catch (err) {
      console.warn('depth compositor unavailable', err);
      return false;
    }
  }

  /* ------------------------------------------------------------ boot */
  initAgents();
  buildSteamLayer();
  updateLightingLabel();
  measure();
  applyOverview(false);
  renderAll();
  depthRenderer = initDepthRenderer();
  if (depthRenderer) depthActivation = activateDepthRenderer();
  window.__ckooV4 = {
    agents, doors, requestCommand,
    project, screenToFloor, findPath,
    look: (id) => agents.get(id),
    lighting: { get mode() { return lightingMode; }, set: setLightingMode, preload: preloadLightingMode },
    audio: { get enabled() { return audio.enabled; } },
    redraw: renderAll,
    depth: {
      get active() { return !!(depthRenderer && depthRenderer.active); },
      get debug() { return depthRenderer ? depthRenderer.debug : null; },
    },
  };
  requestAnimationFrame(tick);
  const assetsReady = preloadAll();
  assetsReady.then(() => { sim.ready = true; });
  window.addEventListener('load', () => {
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
    Promise.race([
      Promise.all([assetsReady, fonts, depthActivation || Promise.resolve(false)]),
      new Promise((resolve) => setTimeout(resolve, 9000))
    ]).then(() => {
      sim.ready = true;
      requestAnimationFrame(() => {
        body.classList.add('is-ready');
        loader.classList.add('is-done');
        window.setTimeout(() => { if (!lightingOverlayOpen) loader.setAttribute('aria-hidden', 'true'); }, 1000);
        hintTimer = window.setTimeout(() => hideHint(), 16000);
      });
    });
  });

  if (document.readyState === 'complete') {
    window.dispatchEvent(new Event('load'));
  }
})();
