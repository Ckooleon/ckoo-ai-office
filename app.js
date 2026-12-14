(() => {
  'use strict';

  const C = window.CKOO;
  const V = C && C.v4;
  if (!C || !V) return;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const DEPTH = V.depth || { baseY: -3.96, baseZ: 2420, slope: 64.5, far: 2000, near: 2300, table: 2200, boss: 2200 };
  function depthZ(y) { return DEPTH.baseZ + Math.round((DEPTH.baseY - y) * DEPTH.slope); }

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

  const memberById = new Map(C.members.map((m) => [m.id, m]));
  const zoneById = new Map(C.zones.map((z) => [z.id, z]));
  const defaultHint = hint ? hint.textContent : '';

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

  const pinEls = new Map();
  const actorEls = new Map();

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
  addSceneLayer('occ', V.assets.occluders.meeting.src, V.assets.occluders.meeting.rect, DEPTH.table);
  addSceneLayer('occ', V.assets.occluders.boss.src, V.assets.occluders.boss.rect, DEPTH.boss);
  // The lounge is split into depth-sorted foreground cut-outs (sofa, chairs,
  // coffee table, plants).  Outside actors are depth-sorted against these.
  V.assets.foregroundLayers.forEach((layer) => addSceneLayer('occ', layer.src, layer.rect, layer.z));

  const doorEls = new Map();
  Object.keys(V.doors).forEach((id) => {
    const door = V.doors[id];
    const asset = V.assets.doors[id];
    const el = addSceneLayer('door', asset.src, asset.rect, depthZ(door.line));
    el.dataset.door = id;
    doorEls.set(id, el);
  });

  /* ------------------------------------------------------------ actor nodes */
  function walkUrl(id, yaw) {
    return V.actor.walk.replace('{id}', id).replace('{yaw}', String(yaw).padStart(3, '0'));
  }
  function sitUrl(id, yaw) {
    return V.actor.sit.replace('{id}', id).replace('{yaw}', String(yaw).padStart(3, '0'));
  }

  const frameW = V.actor.frameHeight * (384 / 512) * (9 / 16) * 100;
  const frameH = V.actor.frameHeight * 100;

  C.members.forEach((m) => {
    ['stand', 'sit'].forEach((kind) => {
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

  function astar(start, goal) {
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

  /* ------------------------------------------------------------ doors */
  const doors = new Map();
  Object.keys(V.doors).forEach((id) => {
    const d = V.doors[id];
    const centerX = d.open_x ? (d.open_x[0] + d.open_x[1]) / 2 : d.line;
    const centerY = d.line;
    doors.set(id, {
      id,
      line: d.line,
      openX: d.open_x,
      center: { x: centerX, y: centerY },
      width: d.open_x[1] - d.open_x[0],
      progress: 0,
      target: 0,
      el: doorEls.get(id),
    });
  });

  function segmentDoorCross(a, b, door) {
    if (door.line == null) return false;
    const ay = a.y - door.line; const by = b.y - door.line;
    if (!((ay <= 1e-7 && by > 1e-7) || (ay >= -1e-7 && by < -1e-7))) return false;
    const t = (0 - ay) / (by - ay);
    const x = a.x + (b.x - a.x) * t;
    return x >= door.openX[0] - 0.04 && x <= door.openX[1] + 0.04;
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
    return x >= door.openX[0] - 0.02 && x <= door.openX[1] + 0.02 && Math.abs(y - door.line) <= 0.27;
  }

  /* ------------------------------------------------------------ actors + sim */
  const sim = {
    ready: false,
    paused: false,
    time: 0,
    last: 0,
    target: null,
    compact: null,
  };

  const agents = new Map();
  let targeting = null;

  function sitHeadOffset(id, yaw) {
    const row = V.actor.sitHeadOffsets[id] || {};
    return Number(row[String(yaw)] != null ? row[String(yaw)] : 0.09);
  }
  function showSeatFromDef(kind, id, def) {
    return {
      kind, id,
      root: [...def.root],
      approach: [...def.approach],
      yaw: def.yaw,
      side: def.side || null,
      chair: def.seat || null,
    };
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
    const z = calculateZ(a);
    const blend = clamp01(a.poseBlend);
    const standOpacity = 1 - blend;
    [stand, sit].forEach((el) => {
      if (!el) return;
      el.style.setProperty('--u', String(root.u));
      el.style.setProperty('--v', String(root.v));
      el.style.zIndex = String(z);
    });
    if (stand) {
      stand.style.opacity = String(standOpacity);
      setStandImage(a, a.yaw);
      const frame = a.state === 'walking' && a._moving ? 1 + (Math.floor((sim.time * 8 + a.phase) % 4)) : 0;
      if (a._lastFrame !== frame) {
        stand.style.backgroundPosition = `${frame * 25}% 0%`;
        a._lastFrame = frame;
      }
    }
    if (sit) {
      sit.style.opacity = String(blend);
      setSitImage(a, a.yaw);
    }
    const pin = pinEls.get(a.id);
    if (pin) {
      const standOff = V.actor.standHeadOffset;
      const sitOff = sitHeadOffset(a.id, a.yaw);
      const off = lerp(standOff, sitOff, blend);
      pin.style.setProperty('--u', String(root.u));
      pin.style.setProperty('--v', String(root.v - off));
    }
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
  }

  function initAgents() {
    C.members.forEach((m, index) => {
      const def = V.members[m.id];
      if (!def) return;
      const seat = showSeatFromDef('work', m.id, def.work);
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
        sep: 0.31,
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
    if (path.length <= 1) {
      a.path = path; a.pathIndex = 1;
      finishWalking(a, target);
      return true;
    }
    a.path = path;
    a.pathIndex = 1;
    a.routeDoors = pathDoors(path);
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
    a.transition = {
      type: 'sit',
      t: 0,
      dur: 0.48,
      from: { ...a.pos },
      to: { x: seat.root[0], y: seat.root[1], z: seat.root[2] },
      fromBlend: a.poseBlend,
      yaw: seat.yaw,
    };
    a.state = 'sitting';
    a.seat = seat;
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
    a.transition = {
      type: 'stand',
      t: 0,
      dur: 0.44,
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

    if (action === 'stop') {
      if (a.state !== 'walking') return false;
      a.path = null; a.pathIndex = 0; a.target = null; a.targetSeat = null; a.targetAction = null;
      a.routeDoors = new Set(); a.state = 'standing'; a.activity = 'free'; a.seat = null;
      a.poseBlend = 0; a.transition = null; a.pendingCommand = null;
      return true;
    }

    if (a.transition) {
      a.pendingCommand = { action, options };
      return true;
    }

    let target = null;
    let currentSeat = a.seat;
    if (action === 'meeting') {
      if (a.state === 'seated_meeting') return false;
      target = { type: 'seat', seat: showSeatFromDef('meeting', id, a.def.meeting) };
    } else if (action === 'work') {
      if (a.state === 'seated_work') return false;
      target = { type: 'seat', seat: showSeatFromDef('work', id, a.def.work) };
    } else if (action === 'tea') {
      if (a.state === 'standing' && a.activity === 'tea' && !a.path) return false;
      target = { type: 'stand', pos: a.def.tea.root, yaw: a.def.tea.yaw, activity: 'tea' };
    } else if (action === 'stand') {
      if (!agentIsSeated(a)) return false;
      if (a.transition) return false;
      a.pendingCommand = { action: 'stand' };
      return startStandUp(a);
    } else if (action === 'free') {
      if (!options.position) return false;
      target = { type: 'stand', pos: [options.position.x, options.position.y], yaw: null, activity: 'free' };
    } else {
      return false;
    }

    if (agentIsSeated(a)) {
      a.pendingCommand = { action, options };
      return startStandUp(a);
    }

    // Currently standing (or walking) -> start the new route immediately.
    if (a.state === 'walking') {
      a.path = null; a.routeDoors = new Set();
    }
    return startWalking(a, target);
  }

  function finishWalking(a, target) {
    if (target.type === 'seat') {
      startSit(a, target.seat);
      return;
    }
    a.state = 'standing';
    a.activity = target.activity || 'free';
    a.seat = null;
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
    const target = a.path[a.pathIndex];
    const step = 1.35 * dt;
    let desired = Math.atan2(target.y - a.pos.y, target.x - a.pos.x);
    const baseX = a.pos.x; const baseY = a.pos.y;
    const angles = [0, 0.32, -0.32, 0.64, -0.64, 0.96, -0.96, 1.3, -1.3];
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
          const separation = Math.min(a.sep, b.sep || 0.31);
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
      // Crowded destinations can form a temporary knot.  After a short wait,
      // relax the desired personal space (never below 0.19 m) so one of the
      // walkers can step aside / through and the group resolves itself.
      const relax = Math.max(0, a.blocked - 0.3) * 0.16;
      a.sep = Math.max(0.30, 0.31 - relax);
      // A truly persistent knot (e.g. five people converging on a narrow tea
      // service aisle) gets a second, slower relaxation so the group cannot
      // lock up indefinitely.  This is an escape hatch, not the normal spacing.
      if (a.blocked > 3.0) a.sep = Math.max(0.18, a.sep - (a.blocked - 3.0) * 0.12);
      return;
    }
    a.blocked = 0;
    if (a.sep < 0.31) a.sep = Math.min(0.31, a.sep + 0.22 * dt);
    const fromPos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
    const newZ = floorZ(chosen.x);
    const toPos = { x: chosen.x, y: chosen.y, z: newZ };
    const yaw = yawForDelta(fromPos, toPos);
    if (yaw != null) a.yaw = yaw;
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
    for (const a of agents.values()) {
      if (a.transition) {
        updateTransition(a, dt);
        continue;
      }
      if (a.state === 'walking') tryMove(a, dt);
    }
    renderAll();
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (!sim.last) sim.last = now;
    const dt = Math.min(0.06, (now - sim.last) / 1000);
    sim.last = now;
    if (!sim.ready || sim.paused) return;
    updateSim(dt);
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

  function preloadAll() {
    const urls = new Set();
    urls.add(V.base.src);
    urls.add(V.assets.doors.meeting.src);
    urls.add(V.assets.doors.gpt.src);
    urls.add(V.assets.occluders.meeting.src);
    urls.add(V.assets.occluders.boss.src);
    V.assets.foregroundLayers.forEach((layer) => urls.add(layer.src));
    C.members.forEach((m) => {
      V.actor.yaws.forEach((yaw) => {
        urls.add(walkUrl(m.id, yaw));
        urls.add(sitUrl(m.id, yaw));
      });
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

  function memberCommandMarkup(id) {
    const a = agents.get(id);
    if (!a) return '';
    const status = agentStatus(a);
    const workDisabled = a.state === 'seated_work';
    const meetingDisabled = a.state === 'seated_meeting';
    const teaDisabled = a.state === 'standing' && a.activity === 'tea' && !a.path;
    const standDisabled = !(a.state === 'seated_work' || a.state === 'seated_meeting');
    const stopDisabled = a.state !== 'walking';
    const dis = (v) => (v ? 'disabled' : '');
    return `
      <div class="command-block">
        <span class="card-section-label">指挥</span>
        <p class="command-status">现在：${status}</p>
        <div class="command-actions">
          <button type="button" class="command-btn" data-action="command" data-command="meeting" ${dis(meetingDisabled)}>去开会 · 坐下</button>
          <button type="button" class="command-btn" data-action="command" data-command="work" ${dis(workDisabled)}>回工位 · 坐下</button>
          <button type="button" class="command-btn" data-action="command" data-command="tea" ${dis(teaDisabled)}>去茶歇</button>
          <button type="button" class="command-btn" data-action="command" data-command="stand" ${dis(standDisabled)}>起身</button>
          <button type="button" class="command-btn is-wide" data-action="command" data-command="free">自由走位（点地面）</button>
          <button type="button" class="command-btn is-quiet is-wide" data-action="command" data-command="stop" ${dis(stopDisabled)}>停步</button>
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
      const active = state.type === 'member' && b.dataset.member === state.id;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    $$('.zone-chip', dock).forEach((b) => {
      const active = (state.type === 'zone' && b.dataset.zone === state.id) || (state.type === 'overview' && b.dataset.zone === 'overview');
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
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
    }
  }

  function cancelTargeting() {
    if (!targeting) return false;
    targeting = null;
    body.classList.remove('is-targeting');
    return true;
  }

  function beginTargeting(id) {
    const m = memberById.get(id);
    if (!m) return;
    targeting = { id };
    body.classList.add('is-targeting');
    showHint(`点地面，让 ${m.name} 走过去 · Esc 取消`, 0);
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
    cancelTargeting();
    state.type = 'member';
    state.id = id;
    renderMemberCard(m);
    openPanelCard();
    updateActiveUI();
    applyFocus(memberFocusTarget(m), true);
  }

  function selectZone(id) {
    const z = zoneById.get(id);
    if (!z) return;
    if (id === 'overview') { selectOverview(); return; }
    cancelTargeting();
    state.type = 'zone';
    state.id = id;
    renderZoneCard(z);
    openPanelCard();
    updateActiveUI();
    applyFocus(z.view, true);
  }

  function selectOverview() {
    cancelTargeting();
    state.type = 'overview';
    state.id = 'overview';
    renderOverviewCard(zoneById.get('overview'));
    openPanelCard();
    updateActiveUI();
    applyOverview(true);
  }

  function resetOverview() {
    cancelTargeting();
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
  function commandFromCard(action) {
    const id = state.id;
    if (!id) return;
    if (action === 'free') {
      resetOverview();
      beginTargeting(id);
      return;
    }
    requestCommand(id, action);
    resetOverview();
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
  });

  brand.addEventListener('click', (event) => {
    event.preventDefault();
    resetOverview();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (targeting) { cancelTargeting(); hideHint(); return; }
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
  initAgents();
  measure();
  applyOverview(false);
  renderAll();
  window.__ckooV4 = {
    agents, doors, requestCommand,
    project, screenToFloor, findPath,
    look: (id) => agents.get(id),
  };
  requestAnimationFrame(tick);
  const assetsReady = preloadAll();
  assetsReady.then(() => { sim.ready = true; });
  window.addEventListener('load', () => {
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
    Promise.race([
      Promise.all([assetsReady, fonts]),
      new Promise((resolve) => setTimeout(resolve, 9000))
    ]).then(() => {
      sim.ready = true;
      requestAnimationFrame(() => {
        body.classList.add('is-ready');
        loader.classList.add('is-done');
        window.setTimeout(() => loader.setAttribute('aria-hidden', 'true'), 1000);
        hintTimer = window.setTimeout(() => hideHint(), 16000);
      });
    });
  });

  if (document.readyState === 'complete') {
    window.dispatchEvent(new Event('load'));
  }
})();
