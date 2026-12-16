/* Glitch Hunter — an original PewPlay twin-stick arena shooter.
   Patch the repair bot vs geometric glitches and the pylons that summon them.
   Everything (code, shapes, sounds, texts) is drawn/composed from code.
   Zero-bar shell in Patch's colours (cream graph paper, navy, coral, teal,
   gold): the 960x600 arena is letterboxed full-bleed by the canvas, mode
   top-left, big scoreboard top-centre with the warp meter, red fullscreen
   + pause/sound top-right also in the menu, ghost twin sticks and a round
   WARP button on touch only, semitransparent at rest. */
(function () {
  'use strict';

  var W = 960, H = 600;
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  /* full-bleed view: the logical 960x600 arena is scaled to fit and
     centred (a touch high in portrait, leaving thumb room below);
     the grid paper fills the rest of the screen. */
  var view = { k: 1, ox: 0, oy: 0, cw: W, ch: H, dpr: 1 };
  function resize() {
    var r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    view.dpr = Math.min(2, window.devicePixelRatio || 1);
    view.cw = r.width; view.ch = r.height;
    canvas.width = Math.round(r.width * view.dpr);
    canvas.height = Math.round(r.height * view.dpr);
    view.k = Math.min(r.width / W, r.height / H);
    view.ox = (r.width - W * view.k) / 2;
    var portrait = r.height > r.width;
    view.oy = (r.height - H * view.k) * (portrait ? 0.42 : 0.5);
  }
  window.addEventListener('resize', resize);
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('glitch-hunter:' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('glitch-hunter:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  function dark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function dist2(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
  function mulberry(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------- sound (WebAudio, from code) ---------- */
  var AC = null, soundOn = store.get('sound', true);
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slideTo) {
    if (!soundOn) return;
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(dur, vol) {
    if (!soundOn) return;
    var ac = audio(); if (!ac) return;
    var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(), g = ac.createGain(), f = ac.createBiquadFilter();
    src.buffer = buf; f.type = 'lowpass'; f.frequency.value = 900;
    g.gain.value = vol || 0.12;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  var lastShootSnd = 0;
  var sfx = {
    shoot: function () { var n = performance.now(); if (n - lastShootSnd > 90) { lastShootSnd = n; tone(880, 0.06, 'square', 0.018, 520); } },
    pop: function () { tone(420, 0.09, 'triangle', 0.05, 140); },
    boom: function () { noise(0.35, 0.16); tone(120, 0.3, 'sawtooth', 0.07, 40); },
    hurt: function () { tone(220, 0.22, 'sawtooth', 0.09, 90); },
    bit: function () { tone(1320, 0.07, 'sine', 0.04, 1760); },
    heart: function () { tone(660, 0.12, 'sine', 0.06); setTimeout(function () { tone(990, 0.16, 'sine', 0.06); }, 90); },
    warp: function () { tone(300, 0.28, 'sine', 0.08, 1400); },
    clear: function () { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.16, 'triangle', 0.06); }, i * 95); }); }
  };

  /* ---------- game definition ---------- */
  var MODES = {
    gentle:    { hearts: 5, speed: 0.85, spawn: 1.25, points: 1,   label: 'Gentle' },
    classic:   { hearts: 3, speed: 1,    spawn: 1,    points: 1,   label: 'Classic' },
    overclock: { hearts: 3, speed: 1.18, spawn: 0.85, points: 1.5, label: 'Overclock ×1.5' }
  };
  var WAVES = [
    { name: 'Static',        pylons: 1, kinds: ['shard'],                          trickle: 5.0 },
    { name: 'Interference',  pylons: 2, kinds: ['shard', 'cube'],                  trickle: 4.6 },
    { name: 'Cross-talk',    pylons: 2, kinds: ['shard', 'tri', 'cube'],           trickle: 4.6 },
    { name: 'Feedback',      pylons: 3, kinds: ['shard', 'ring', 'tri', 'cube'],   trickle: 4.2 },
    { name: 'Overload',      pylons: 3, kinds: ['shard', 'cube', 'tri', 'ring'],   trickle: 3.7 },
    { name: 'Kernel Panic',  pylons: 1, kinds: ['shard', 'cube', 'tri', 'ring'],   trickle: 3.2, grand: true }
  ];
  var KIND = {
    shard: { r: 14, hp: 1, speed: 114, pts: 10 },
    cube:  { r: 24, hp: 7, speed: 54,  pts: 40 },
    tri:   { r: 17, hp: 2, speed: 96,  pts: 25 },
    ring:  { r: 16, hp: 3, speed: 138, pts: 30 }
  };
  var PYLON_SHAPES = ['tri', 'cube', 'hex'];

  var mode = store.get('mode', 'classic');
  if (!MODES[mode]) mode = 'classic';
  var S = null;            // run state
  var screen = 'start';    // start | play | pause | over
  var keys = {};
  var mouse = { x: W / 2 + 160, y: H / 2, down: false, seen: false };
  var sticks = { move: null, aim: null };   // touch pointers {id, ox, oy, x, y}

  function newRun(startWave, startScore, loop) {
    var m = MODES[mode];
    S = {
      wave: startWave || 1, loop: loop || 0, score: startScore || 0,
      hearts: m.hearts, maxHearts: m.hearts, bits: 0, kills: 0, time: 0,
      player: { x: W / 2, y: H / 2, vx: 0, vy: 0, r: 16, aim: 0, invuln: 0, warpCd: 0, warpT: 0, warpDx: 1, warpDy: 0, fireCd: 0, rapid: 0, slow: false },
      enemies: [], bullets: [], pylons: [], pickups: [], parts: [], texts: [],
      trickleT: 2.5, bannerT: 0, waveState: 'fight', waveT: 0, shake: 0, flash: 0
    };
    setupWave(S.wave, true);
  }

  function setupWave(wave, fresh) {
    var def = WAVES[wave - 1];
    var rng = mulberry(wave * 7919 + S.loop * 104729 + 12345);
    S.enemies = []; S.bullets = []; S.pickups = []; S.pylons = [];
    S.waveState = 'fight'; S.waveT = 0; S.trickleT = 3;
    var p = S.player;
    p.x = W / 2; p.y = H / 2; p.vx = 0; p.vy = 0; p.invuln = Math.max(p.invuln, 1);
    var slots = [[150, 120], [810, 120], [150, 480], [810, 480], [480, 105], [480, 495]];
    // seeded shuffle, keep pylons away from the centre spawn
    for (var i = slots.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = slots[i]; slots[i] = slots[j]; slots[j] = t; }
    for (var k = 0; k < def.pylons; k++) {
      var sx = def.grand ? W / 2 : slots[k][0] + (rng() - 0.5) * 60;
      var sy = def.grand ? 150 : slots[k][1] + (rng() - 0.5) * 50;
      var hp = def.grand ? 72 : 13 + wave * 3;
      S.pylons.push({
        x: sx, y: sy, r: def.grand ? 46 : 30, hp: hp, maxHp: hp,
        shape: def.grand ? 'hex' : PYLON_SHAPES[(wave + k) % 3],
        spawnT: 1.2 + k * 0.7, corrupt: def.grand ? 90 : 62, corruptMax: def.grand ? 165 : 118,
        pulse: rng() * 6.28, flash: 0, grand: !!def.grand
      });
    }
    if (!fresh) saveContinue();
    banner('Wave ' + wave + ' — ' + def.name);
    announce('Wave ' + wave + ', ' + def.name + '. ' + def.pylons + (def.pylons === 1 ? ' pylon' : ' pylons') + ' to smash.');
    updateHud(true);
  }

  function saveContinue() {
    store.set('continue', { mode: mode, wave: S.wave, score: S.score, loop: S.loop });
    var far = store.get('furthest', 0);
    if (S.wave > far) store.set('furthest', S.wave);
  }
  function saveBest() {
    var best = store.get('best', {});
    if (!best[mode] || S.score > best[mode]) { best[mode] = S.score; store.set('best', best); }
  }

  function spawnEnemy(kind, x, y) {
    if (S.enemies.length >= 30) return null;
    var k = KIND[kind];
    var e = {
      kind: kind, x: x, y: y, vx: 0, vy: 0, r: k.r, hp: k.hp, maxHp: k.hp,
      phase: Math.random() * 6.28, state: 'stalk', stateT: 0.9 + Math.random() * 0.5,
      aimX: 0, aimY: 0, flash: 0, spin: Math.random() * 6.28
    };
    S.enemies.push(e);
    burst(x, y, 6, '#ff5d8f', 90);
    return e;
  }
  function spawnFromEdge(kind) {
    var side = Math.floor(Math.random() * 4), x, y;
    if (side === 0) { x = 30 + Math.random() * (W - 60); y = 26; }
    else if (side === 1) { x = 30 + Math.random() * (W - 60); y = H - 26; }
    else if (side === 2) { x = 26; y = 30 + Math.random() * (H - 60); }
    else { x = W - 26; y = 30 + Math.random() * (H - 60); }
    if (dist2(x, y, S.player.x, S.player.y) < 190 * 190) { x = W - x; y = H - y; }
    spawnEnemy(kind, x, y);
  }
  function pickKind(def) {
    // weighted: shards common, heavies rarer
    var pool = [];
    def.kinds.forEach(function (k) { pool.push(k); if (k === 'shard') pool.push(k, k); if (k === 'tri' || k === 'ring') pool.push(k); });
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function burst(x, y, n, color, speed) {
    if (reduced) n = Math.ceil(n / 3);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * 6.283, s = (0.3 + Math.random() * 0.7) * (speed || 160);
      S.parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: 0.35 + Math.random() * 0.4, color: color, r: 2 + Math.random() * 3 });
    }
  }
  function floatText(x, y, text, color) {
    S.texts.push({ x: x, y: y, text: text, color: color || '#ffd166', t: 0 });
  }
  function addScore(pts, x, y) {
    var v = Math.round(pts * MODES[mode].points);
    S.score += v;
    if (x !== undefined) floatText(x, y, '+' + v);
    updateHud();
  }

  /* ---------- update ---------- */
  function moveInput() {
    var dx = 0, dy = 0;
    if (keys.ArrowLeft || keys.KeyA) dx -= 1;
    if (keys.ArrowRight || keys.KeyD) dx += 1;
    if (keys.ArrowUp || keys.KeyW) dy -= 1;
    if (keys.ArrowDown || keys.KeyS) dy += 1;
    if (sticks.move) {
      var sx = sticks.move.x - sticks.move.ox, sy = sticks.move.y - sticks.move.oy;
      var len = Math.hypot(sx, sy);
      if (len > 8) { dx = sx / len; dy = sy / len; }
    }
    var l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    return { x: dx, y: dy };
  }
  function aimInput(p) {
    var dx = 0, dy = 0;
    if (keys.KeyJ) dx -= 1;
    if (keys.KeyL) dx += 1;
    if (keys.KeyI) dy -= 1;
    if (keys.KeyK) dy += 1;
    if (dx || dy) { var l = Math.hypot(dx, dy); return { x: dx / l, y: dy / l, firing: true }; }
    if (sticks.aim) {
      var sx = sticks.aim.x - sticks.aim.ox, sy = sticks.aim.y - sticks.aim.oy;
      var len = Math.hypot(sx, sy);
      if (len > 10) return { x: sx / len, y: sy / len, firing: true };
      return { x: Math.cos(p.aim), y: Math.sin(p.aim), firing: false };
    }
    var mx = mouse.x - p.x, my = mouse.y - p.y, ml = Math.hypot(mx, my) || 1;
    return { x: mx / ml, y: my / ml, firing: mouse.down };
  }

  function tryWarp() {
    if (!S || screen !== 'play') return;
    var p = S.player;
    if (p.warpCd > 0 || p.warpT > 0) return;
    var mv = moveInput();
    if (mv.x || mv.y) { p.warpDx = mv.x; p.warpDy = mv.y; }
    else { p.warpDx = Math.cos(p.aim); p.warpDy = Math.sin(p.aim); }
    p.warpT = 0.22; p.warpCd = 2.2;
    p.invuln = Math.max(p.invuln, 0.45);
    sfx.warp();
    burst(p.x, p.y, 14, '#ffd166', 200);
  }

  function step(dt) {
    var m = MODES[mode], p = S.player, def = WAVES[S.wave - 1];
    S.time += dt;
    var timeScale = p.warpT > 0 ? 0.3 : 1;
    var wdt = dt * timeScale;                       // world time (slows while warping)
    var speedMul = m.speed * Math.pow(1.12, S.loop);

    /* player */
    p.invuln = Math.max(0, p.invuln - dt);
    p.warpCd = Math.max(0, p.warpCd - dt);
    p.rapid = Math.max(0, p.rapid - dt);
    p.slow = S.pylons.some(function (py) { return dist2(p.x, p.y, py.x, py.y) < py.corrupt * py.corrupt; });
    var aim = aimInput(p);
    p.aim = Math.atan2(aim.y, aim.x);
    if (p.warpT > 0) {
      p.warpT -= dt;
      p.x += p.warpDx * 800 * dt; p.y += p.warpDy * 800 * dt;
      if (!reduced) S.parts.push({ x: p.x, y: p.y, vx: 0, vy: 0, t: 0, life: 0.3, color: '#ffd166', r: 9 });
    } else {
      var mv = moveInput(), sp = 272 * (p.slow ? 0.55 : 1);
      p.x += mv.x * sp * dt; p.y += mv.y * sp * dt;
    }
    p.x = clamp(p.x, p.r + 4, W - p.r - 4);
    p.y = clamp(p.y, p.r + 4, H - p.r - 4);

    /* firing */
    p.fireCd -= dt;
    if (aim.firing && p.warpT <= 0 && p.fireCd <= 0) {
      p.fireCd = p.rapid > 0 ? 1 / 12 : 1 / 7;
      var spread = (Math.random() - 0.5) * 0.045;
      var a = p.aim + spread;
      S.bullets.push({ x: p.x + Math.cos(p.aim) * 20, y: p.y + Math.sin(p.aim) * 20, vx: Math.cos(a) * 660, vy: Math.sin(a) * 660, t: 0 });
      sfx.shoot();
    }

    /* pylons summon + corruption grows */
    S.pylons.forEach(function (py) {
      py.flash = Math.max(0, py.flash - wdt * 6);
      py.pulse += wdt * 3;
      py.corrupt = Math.min(py.corruptMax, py.corrupt + wdt * 2.2);
      py.spawnT -= wdt;
      if (py.spawnT <= 0 && S.waveState === 'fight') {
        py.spawnT = (py.grand ? 1.8 : 3.05 - S.wave * 0.15) * m.spawn / Math.pow(1.1, S.loop);
        var a = Math.random() * 6.283;
        spawnEnemy(pickKind(def), clamp(py.x + Math.cos(a) * (py.r + 16), 24, W - 24), clamp(py.y + Math.sin(a) * (py.r + 16), 24, H - 24));
      }
    });
    /* ambient trickle so the arena never feels empty */
    if (S.waveState === 'fight' && S.pylons.length) {
      S.trickleT -= wdt;
      if (S.trickleT <= 0) { S.trickleT = def.trickle * m.spawn; spawnFromEdge(pickKind(def)); }
    }

    /* enemies */
    for (var i = S.enemies.length - 1; i >= 0; i--) {
      var e = S.enemies[i], k = KIND[e.kind];
      e.flash = Math.max(0, e.flash - wdt * 6);
      e.spin += wdt * 2;
      var dx = p.x - e.x, dy = p.y - e.y, dl = Math.hypot(dx, dy) || 1;
      dx /= dl; dy /= dl;
      if (e.kind === 'shard') {
        var wob = Math.sin(S.time * 5 + e.phase) * 0.35;
        e.vx = (dx - dy * wob) * k.speed * speedMul;
        e.vy = (dy + dx * wob) * k.speed * speedMul;
      } else if (e.kind === 'cube') {
        e.vx = dx * k.speed * speedMul; e.vy = dy * k.speed * speedMul;
      } else if (e.kind === 'ring') {
        var want = 148, radial = clamp((dl - want) / 90, -1, 1);
        e.vx = (dx * radial - dy * 0.95) * k.speed * speedMul;
        e.vy = (dy * radial + dx * 0.95) * k.speed * speedMul;
      } else if (e.kind === 'tri') {
        e.stateT -= wdt;
        if (e.state === 'stalk') {
          e.vx = dx * k.speed * speedMul; e.vy = dy * k.speed * speedMul;
          if (dl < 300 && e.stateT <= 0) { e.state = 'aim'; e.stateT = 0.55; e.aimX = dx; e.aimY = dy; }
        } else if (e.state === 'aim') {
          e.vx *= 0.8; e.vy *= 0.8;
          e.aimX = dx; e.aimY = dy;               // tracks until the last moment
          if (e.stateT <= 0.18) { /* lock */ e.aimX = e.lockX !== undefined ? e.lockX : dx; e.aimY = e.lockY !== undefined ? e.lockY : dy; }
          if (e.stateT > 0.18) { e.lockX = dx; e.lockY = dy; }
          if (e.stateT <= 0) { e.state = 'charge'; e.stateT = 0.42; tone(980, 0.1, 'square', 0.03, 1400); }
        } else if (e.state === 'charge') {
          e.vx = e.aimX * 470 * speedMul; e.vy = e.aimY * 470 * speedMul;
          if (e.stateT <= 0) { e.state = 'stalk'; e.stateT = 1.0 + Math.random() * 0.6; e.lockX = undefined; }
        }
      }
      e.x += e.vx * wdt; e.y += e.vy * wdt;
      e.x = clamp(e.x, e.r, W - e.r); e.y = clamp(e.y, e.r, H - e.r);
      /* separation so swarms stay readable */
      for (var j = 0; j < S.enemies.length; j++) {
        if (j === i) continue;
        var o = S.enemies[j], d2 = dist2(e.x, e.y, o.x, o.y), rr = e.r + o.r;
        if (d2 > 0.01 && d2 < rr * rr) {
          var d = Math.sqrt(d2), push = (rr - d) / d * 0.32;
          e.x += (e.x - o.x) * push; e.y += (e.y - o.y) * push;
        }
      }
      /* touch = damage */
      if (p.invuln <= 0 && p.warpT <= 0 && dist2(e.x, e.y, p.x, p.y) < (e.r + p.r - 3) * (e.r + p.r - 3)) {
        hurtPlayer(e.x, e.y);
        killEnemy(i, false);
        if (screen !== 'play') return;
      }
    }

    /* bullets */
    for (var b = S.bullets.length - 1; b >= 0; b--) {
      var bl = S.bullets[b];
      bl.t += dt;
      bl.x += bl.vx * dt; bl.y += bl.vy * dt;
      if (bl.t > 1.1 || bl.x < -10 || bl.x > W + 10 || bl.y < -10 || bl.y > H + 10) { S.bullets.splice(b, 1); continue; }
      var hit = false;
      for (var e2 = S.enemies.length - 1; e2 >= 0; e2--) {
        var en = S.enemies[e2];
        if (dist2(bl.x, bl.y, en.x, en.y) < (en.r + 4) * (en.r + 4)) {
          en.hp -= 1; en.flash = 1; hit = true;
          en.x += bl.vx * 0.012; en.y += bl.vy * 0.012;
          if (en.hp <= 0) killEnemy(e2, true);
          break;
        }
      }
      if (!hit) {
        for (var q = S.pylons.length - 1; q >= 0; q--) {
          var py2 = S.pylons[q];
          if (dist2(bl.x, bl.y, py2.x, py2.y) < (py2.r + 4) * (py2.r + 4)) {
            py2.hp -= 1; py2.flash = 1; hit = true;
            burst(bl.x, bl.y, 3, '#ffd166', 120);
            if (py2.hp <= 0) destroyPylon(q);
            break;
          }
        }
      }
      if (hit) S.bullets.splice(b, 1);
    }

    /* pickups */
    for (var u = S.pickups.length - 1; u >= 0; u--) {
      var pk = S.pickups[u];
      pk.t += wdt;
      var pdx = p.x - pk.x, pdy = p.y - pk.y, pd = Math.hypot(pdx, pdy) || 1;
      if (pd < 96) { pk.x += pdx / pd * 300 * dt; pk.y += pdy / pd * 300 * dt; }
      if (pd < p.r + 12) {
        collectPickup(pk);
        S.pickups.splice(u, 1);
      } else if (pk.t > 14) S.pickups.splice(u, 1);
    }

    /* particles + texts */
    S.parts = S.parts.filter(function (pt) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vx *= 0.92; pt.vy *= 0.92; return pt.t < pt.life; });
    S.texts = S.texts.filter(function (t) { t.t += dt; t.y -= 34 * dt; return t.t < 0.9; });
    S.shake = Math.max(0, S.shake - dt * 26);
    S.flash = Math.max(0, S.flash - dt * 2.4);

    /* wave clear / advance */
    if (S.waveState === 'fight' && S.pylons.length === 0 && S.enemies.length === 0) {
      S.waveState = 'clear'; S.waveT = 1.7;
      var bonus = 150 + S.wave * 50;
      addScore(bonus, p.x, p.y - 34);
      sfx.clear();
      if (S.wave >= 6) { victory(); return; }
      banner('Wave ' + S.wave + ' clear! +' + Math.round(bonus * MODES[mode].points));
      announce('Wave ' + S.wave + ' clear.');
    } else if (S.waveState === 'clear') {
      S.waveT -= dt;
      if (S.waveT <= 0) { S.wave += 1; setupWave(S.wave); }
    }
    updateHud();
  }

  function killEnemy(idx, byPlayer) {
    var e = S.enemies[idx];
    S.enemies.splice(idx, 1);
    burst(e.x, e.y, e.kind === 'cube' ? 22 : 12, e.kind === 'cube' ? '#7fd4e8' : e.kind === 'tri' ? '#ff9f43' : e.kind === 'ring' ? '#ffd166' : '#ff5d8f', 210);
    if (byPlayer) {
      S.kills += 1;
      addScore(KIND[e.kind].pts, e.x, e.y - 14);
      sfx.pop();
      var drop = Math.random();
      if (e.kind === 'cube' && drop < 0.3) S.pickups.push({ kind: 'rapid', x: e.x, y: e.y, t: 0 });
      else if (drop < 0.42) S.pickups.push({ kind: 'bit', x: e.x, y: e.y, t: 0 });
    }
  }
  function destroyPylon(idx) {
    var py = S.pylons[idx];
    S.pylons.splice(idx, 1);
    burst(py.x, py.y, 46, '#ff5d8f', 320);
    burst(py.x, py.y, 26, '#ffd166', 220);
    S.shake = reduced ? 0 : 9; S.flash = 0.5;
    sfx.boom();
    addScore(py.grand ? 600 : 200, py.x, py.y - 40);
    floatText(py.x, py.y - 62, 'PYLON DOWN', '#7fd4e8');
    announce('Pylon destroyed. ' + S.pylons.length + ' left.');
    /* shockwave clears nearby small glitches */
    for (var i = S.enemies.length - 1; i >= 0; i--) {
      var e = S.enemies[i];
      if (dist2(e.x, e.y, py.x, py.y) < 130 * 130 && e.kind !== 'cube') killEnemy(i, true);
    }
    for (var n = 0; n < 4; n++) S.pickups.push({ kind: 'bit', x: py.x + (Math.random() - 0.5) * 70, y: py.y + (Math.random() - 0.5) * 70, t: 0 });
    updateHud(true);
  }
  function collectPickup(pk) {
    if (pk.kind === 'bit') {
      S.bits += 1; addScore(5); sfx.bit();
      if (S.bits >= 12) {
        S.bits = 0;
        if (S.hearts < 6) { S.hearts += 1; floatText(S.player.x, S.player.y - 30, '+1 ♥', '#ff8fab'); sfx.heart(); announce('Heart mended. ' + S.hearts + ' hearts.'); }
        else addScore(100, S.player.x, S.player.y - 30);
      }
    } else if (pk.kind === 'rapid') {
      S.player.rapid = 6; floatText(S.player.x, S.player.y - 30, 'RAPID FIRE', '#ffd166'); sfx.heart();
      announce('Rapid fire for 6 seconds.');
    }
    updateHud(true);
  }
  function hurtPlayer(fromX, fromY) {
    var p = S.player;
    S.hearts -= 1;
    p.invuln = 1.4;
    S.shake = reduced ? 0 : 7; S.flash = 0.65;
    sfx.hurt();
    burst(p.x, p.y, 18, '#ff7a66', 240);
    var dx = p.x - fromX, dy = p.y - fromY, l = Math.hypot(dx, dy) || 1;
    p.x = clamp(p.x + dx / l * 46, p.r + 4, W - p.r - 4);
    p.y = clamp(p.y + dy / l * 46, p.r + 4, H - p.r - 4);
    updateHud(true);
    if (S.hearts <= 0) {
      if (mode === 'gentle') {
        S.hearts = MODES.gentle.hearts; S.bits = 0;
        banner('Patch rebuilt — wave ' + S.wave + ' again');
        announce('You were scrapped. Gentle mode rebuilds you on the same wave.');
        setupWave(S.wave);
      } else {
        gameOver();
      }
    } else {
      announce('Hit! ' + S.hearts + (S.hearts === 1 ? ' heart' : ' hearts') + ' left.');
    }
  }

  /* ---------- drawing ---------- */
  function pal() {
    return dark()
      ? { bg: '#10142e', grid: '#232c5e', edge: '#3b4a9e', ink: '#f2f5ff' }
      : { bg: '#e9eefc', grid: '#c3cdef', edge: '#8fa3e8', ink: '#232a52' };
  }
  function drawShape(kind, x, y, r, rot, fill, flash) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot || 0);
    ctx.fillStyle = flash > 0.4 ? '#ffffff' : fill;
    ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2.4;
    ctx.beginPath();
    if (kind === 'shard') { ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); }
    else if (kind === 'cube') { var s = r * 0.92; ctx.rect(-s, -s, s * 2, s * 2); }
    else if (kind === 'tri') { ctx.moveTo(r, 0); ctx.lineTo(-r * 0.85, r * 0.85); ctx.lineTo(-r * 0.85, -r * 0.85); }
    else if (kind === 'hex') { for (var i = 0; i < 6; i++) { var a = i * Math.PI / 3; i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); } }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    /* patterns so nothing depends on colour alone */
    ctx.strokeStyle = 'rgba(11,14,34,.75)'; ctx.fillStyle = 'rgba(11,14,34,.8)'; ctx.lineWidth = 3;
    if (kind === 'shard') { ctx.beginPath(); ctx.arc(0, 0, r * 0.26, 0, 6.29); ctx.fill(); }
    else if (kind === 'cube') { ctx.beginPath(); ctx.moveTo(-r * 0.92, -r * 0.32); ctx.lineTo(r * 0.92, -r * 0.32); ctx.moveTo(-r * 0.92, r * 0.32); ctx.lineTo(r * 0.92, r * 0.32); ctx.stroke(); }
    else if (kind === 'tri') { ctx.beginPath(); ctx.moveTo(-r * 0.45, -r * 0.42); ctx.lineTo(-r * 0.45, r * 0.42); ctx.stroke(); }
    else if (kind === 'hex') { ctx.beginPath(); ctx.arc(0, 0, r * 0.42, 0, 6.29); ctx.stroke(); }
    ctx.restore();
  }
  function draw() {
    var c = pal(), p = S.player;
    /* graph paper over the whole screen, arena letterboxed on top */
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.fillStyle = c.bg; ctx.fillRect(0, 0, view.cw, view.ch);
    ctx.strokeStyle = c.grid; ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (var px = (view.ox % 60); px < view.cw; px += 60) { ctx.moveTo(px, 0); ctx.lineTo(px, view.ch); }
    for (var py2 = (view.oy % 60); py2 < view.ch; py2 += 60) { ctx.moveTo(0, py2); ctx.lineTo(view.cw, py2); }
    ctx.stroke();
    ctx.save();
    ctx.translate(view.ox, view.oy); ctx.scale(view.k, view.k);
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
    if (S.shake > 0) ctx.translate((Math.random() - 0.5) * S.shake, (Math.random() - 0.5) * S.shake);
    ctx.fillStyle = c.bg; ctx.fillRect(-14, -14, W + 28, H + 28);
    ctx.strokeStyle = c.grid; ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (var gx = 60; gx < W; gx += 60) { ctx.moveTo(gx, 0); ctx.lineTo(gx, H); }
    for (var gy = 60; gy < H; gy += 60) { ctx.moveTo(0, gy); ctx.lineTo(W, gy); }
    ctx.stroke();

    /* corruption zones: hatched disc + ✕ ring, slows Patch */
    S.pylons.forEach(function (py) {
      ctx.save();
      ctx.beginPath(); ctx.arc(py.x, py.y, py.corrupt, 0, 6.29); ctx.clip();
      ctx.fillStyle = dark() ? 'rgba(255,93,143,.13)' : 'rgba(214,40,90,.13)';
      ctx.fillRect(py.x - py.corrupt, py.y - py.corrupt, py.corrupt * 2, py.corrupt * 2);
      ctx.strokeStyle = dark() ? 'rgba(255,93,143,.4)' : 'rgba(190,30,80,.45)'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (var d = -py.corrupt * 2; d < py.corrupt * 2; d += 17) {
        ctx.moveTo(py.x + d, py.y - py.corrupt); ctx.lineTo(py.x + d + py.corrupt, py.y + py.corrupt);
      }
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = '#ff5d8f'; ctx.lineWidth = 2.4; ctx.setLineDash([8, 7]);
      ctx.beginPath(); ctx.arc(py.x, py.y, py.corrupt, 0, 6.29); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ff5d8f'; ctx.font = '900 17px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('✕', py.x, py.y - py.corrupt - 6);
      ctx.restore();
    });

    /* pickups */
    S.pickups.forEach(function (pk) {
      var bob = reduced ? 0 : Math.sin(S.time * 5 + pk.x) * 3;
      if (pk.kind === 'bit') {
        ctx.save(); ctx.translate(pk.x, pk.y + bob); ctx.rotate(Math.PI / 4);
        ctx.fillStyle = '#ffd166'; ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2;
        ctx.fillRect(-6, -6, 12, 12); ctx.strokeRect(-6, -6, 12, 12); ctx.restore();
      } else {
        ctx.save(); ctx.translate(pk.x, pk.y + bob);
        ctx.fillStyle = '#ffd166'; ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2.2;
        ctx.beginPath();
        for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 6 : 13; i ? ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); }
        ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
      }
    });

    /* pylons */
    S.pylons.forEach(function (py) {
      var pulse = reduced ? 1 : 1 + Math.sin(py.pulse) * 0.05;
      drawShape(py.shape, py.x, py.y, py.r * pulse, py.shape === 'hex' ? S.time * 0.25 : 0, '#ff5d8f', py.flash);
      ctx.save();
      ctx.fillStyle = '#ffd166'; ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(py.x, py.y, py.grand ? 13 : 9, 0, 6.29); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3.4; ctx.lineCap = 'round';
      ctx.beginPath();
      for (var s2 = 0; s2 < 3; s2++) {
        var aa = -Math.PI / 2 + s2 * 2.09 + (reduced ? 0 : Math.sin(py.pulse + s2) * 0.2);
        ctx.moveTo(py.x + Math.cos(aa) * (py.r + 4), py.y + Math.sin(aa) * (py.r + 4));
        ctx.lineTo(py.x + Math.cos(aa) * (py.r + 15), py.y + Math.sin(aa) * (py.r + 15));
      }
      ctx.stroke();
      /* hp bar with pips */
      var bw = py.r * 2, frac = Math.max(0, py.hp / py.maxHp);
      ctx.fillStyle = dark() ? 'rgba(255,255,255,.22)' : 'rgba(35,42,82,.22)';
      ctx.fillRect(py.x - bw / 2, py.y + py.r + 10, bw, 7);
      ctx.fillStyle = '#ff5d8f';
      ctx.fillRect(py.x - bw / 2, py.y + py.r + 10, bw * frac, 7);
      ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 1.6;
      ctx.strokeRect(py.x - bw / 2, py.y + py.r + 10, bw, 7);
      ctx.restore();
    });

    /* triangle telegraphs */
    S.enemies.forEach(function (e) {
      if (e.kind === 'tri' && e.state === 'aim') {
        ctx.save();
        ctx.strokeStyle = '#ff9f43'; ctx.lineWidth = 3; ctx.setLineDash([9, 8]);
        ctx.beginPath(); ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x + e.aimX * 240, e.y + e.aimY * 240); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#ff9f43'; ctx.font = '900 24px system-ui, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('!', e.x, e.y - e.r - 10);
        ctx.restore();
      }
    });

    /* enemies */
    S.enemies.forEach(function (e) {
      if (e.kind === 'ring') {
        ctx.save(); ctx.translate(e.x, e.y);
        ctx.strokeStyle = e.flash > 0.4 ? '#ffffff' : '#ffd166'; ctx.lineWidth = 7;
        ctx.beginPath(); ctx.arc(0, 0, e.r - 3, 0, 6.29); ctx.stroke();
        ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, e.r + 1, 0, 6.29); ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, e.r - 7, 0, 6.29); ctx.stroke();
        ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(0, 0, 4, 0, 6.29); ctx.fill();
        ctx.restore();
      } else {
        var rot = e.kind === 'tri' ? Math.atan2(e.vy, e.vx) : (reduced ? 0.4 : e.spin * 0.6);
        drawShape(e.kind, e.x, e.y, e.r, rot,
          e.kind === 'cube' ? '#7fd4e8' : e.kind === 'tri' ? '#ff9f43' : '#ff5d8f', e.flash);
      }
      if (e.maxHp > 2 && e.hp < e.maxHp) {
        ctx.fillStyle = dark() ? 'rgba(255,255,255,.25)' : 'rgba(35,42,82,.25)';
        ctx.fillRect(e.x - e.r, e.y - e.r - 11, e.r * 2, 5);
        ctx.fillStyle = '#2e9f8a';
        ctx.fillRect(e.x - e.r, e.y - e.r - 11, e.r * 2 * (e.hp / e.maxHp), 5);
      }
    });

    /* bullets */
    ctx.save();
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 4.6; ctx.lineCap = 'round';
    ctx.beginPath();
    S.bullets.forEach(function (b) { ctx.moveTo(b.x - b.vx * 0.016, b.y - b.vy * 0.016); ctx.lineTo(b.x, b.y); });
    ctx.stroke();
    ctx.restore();

    /* particles */
    S.parts.forEach(function (pt) {
      ctx.globalAlpha = 1 - pt.t / pt.life;
      ctx.fillStyle = pt.color;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, 6.29); ctx.fill();
    });
    ctx.globalAlpha = 1;

    /* Patch */
    var blink = p.invuln > 0 && p.invuln < 2 && p.warpT <= 0 && Math.floor(S.time * 14) % 2 === 0;
    ctx.save(); ctx.translate(p.x, p.y);
    if (blink) ctx.globalAlpha = 0.35;
    ctx.rotate(p.aim);
    ctx.fillStyle = '#ffd166'; ctx.strokeStyle = dark() ? '#0b0e22' : '#232a52'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.rect(10, -4.5, 17, 9); ctx.fill(); ctx.stroke();   // blaster
    ctx.restore();
    ctx.save(); ctx.translate(p.x, p.y);
    if (blink) ctx.globalAlpha = 0.35;
    ctx.fillStyle = '#ff7a66';                                              // coral scarf
    ctx.beginPath(); ctx.moveTo(-9, 8); ctx.lineTo(-30, 17); ctx.lineTo(-8, 15); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#2e9f8a';
    ctx.beginPath(); ctx.arc(0, 0, p.r, 0, 6.29); ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.arc(0, 0, p.r, 0, 6.29); ctx.stroke();
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, -p.r); ctx.lineTo(0, -p.r - 11); ctx.stroke();
    ctx.fillStyle = '#ffd166';                                              // star antenna
    ctx.beginPath();
    for (var si = 0; si < 10; si++) { var sa = -Math.PI / 2 + si * Math.PI / 5, sr = si % 2 ? 3.4 : 7.6; var sx2 = Math.cos(sa) * sr, sy2 = -p.r - 17 + Math.sin(sa) * sr; si ? ctx.lineTo(sx2, sy2) : ctx.moveTo(sx2, sy2); }
    ctx.closePath(); ctx.fill();
    var ex = Math.cos(p.aim) * 4, ey = Math.sin(p.aim) * 4;
    ctx.fillStyle = '#10142e';
    ctx.beginPath(); ctx.arc(-5.5 + ex, -2 + ey, 2.7, 0, 6.29); ctx.arc(5.5 + ex, -2 + ey, 2.7, 0, 6.29); ctx.fill();
    if (p.rapid > 0) {
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2.6; ctx.setLineDash([6, 6]);
      ctx.beginPath(); ctx.arc(0, 0, p.r + 8, 0, 6.29); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.restore();
    if (p.slow) {
      ctx.save();
      ctx.fillStyle = '#ff5d8f'; ctx.font = '800 14px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('SLOWED ✕', p.x, p.y + p.r + 22);
      ctx.restore();
    }

    /* floating texts */
    ctx.save(); ctx.font = '900 19px system-ui, sans-serif'; ctx.textAlign = 'center';
    S.texts.forEach(function (t) {
      ctx.globalAlpha = 1 - t.t / 0.9;
      ctx.fillStyle = t.color;
      ctx.strokeStyle = dark() ? '#0b0e22' : '#ffffff'; ctx.lineWidth = 3.4;
      ctx.strokeText(t.text, t.x, t.y); ctx.fillText(t.text, t.x, t.y);
    });
    ctx.restore(); ctx.globalAlpha = 1;

    /* touch sticks */
    [sticks.move, sticks.aim].forEach(function (st) {
      if (!st) return;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(st.ox, st.oy, 46, 0, 6.29); ctx.stroke();
      ctx.fillStyle = 'rgba(255,209,102,.85)';
      ctx.beginPath(); ctx.arc(st.x, st.y, 19, 0, 6.29); ctx.fill();
      ctx.restore();
    });

    if (S.flash > 0) {
      ctx.fillStyle = 'rgba(255,93,143,' + (S.flash * 0.28) + ')';
      ctx.fillRect(-14, -14, W + 28, H + 28);
    }
    ctx.restore();
    /* arena edge, drawn unclipped so the border is never cut */
    ctx.save();
    ctx.translate(view.ox, view.oy); ctx.scale(view.k, view.k);
    ctx.strokeStyle = c.edge; ctx.lineWidth = 4 / view.k + 1.5;
    ctx.strokeRect(0, 0, W, H);
    ctx.restore();
  }

  /* ---------- HUD / screens ---------- */
  var el = {};
  ['stat-score', 'stat-hearts', 'stat-wave', 'stat-pylons', 'stat-bits', 'banner', 'live',
   'start', 'play', 'overlay', 'ov-title', 'ov-name', 'ov-text', 'ov-primary', 'ov-secondary',
   'btn-play', 'btn-continue', 'record', 'btn-pause', 'btn-sound', 'btn-warp', 'stage',
   'hud-mode', 'hud-mode-name', 'hud-mode-sub', 'scoreboard', 'btn-fullscreen',
   'warp-fill', 'warp-pct', 'stick-ghosts', 'ghost-move', 'ghost-aim']
    .forEach(function (id) { el[id] = document.getElementById(id); });
  var hudCache = {};
  function setText(id, v) { if (hudCache[id] !== v) { hudCache[id] = v; el[id].textContent = v; } }
  function updateHud(force) {
    if (!S) return;
    setText('stat-score', String(S.score));
    setText('stat-hearts', '♥'.repeat(Math.max(0, S.hearts)) + '♡'.repeat(Math.max(0, Math.min(6, S.maxHearts) - S.hearts)));
    setText('stat-wave', S.wave + '/6' + (S.loop ? ' ·L' + (S.loop + 1) : ''));
    setText('stat-pylons', String(S.pylons.length));
    setText('stat-bits', S.bits + '/12');
    setText('hud-mode-name', MODES[mode].label);
    setText('hud-mode-sub', 'Wave ' + S.wave + '/6 · ' + WAVES[S.wave - 1].name +
      (S.loop ? ' · loop ' + (S.loop + 1) : ''));
    if (force) hudCache = hudCache; // values above already pushed
  }
  var touchMode = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  function syncChrome() {
    var inGame = screen !== 'start';
    el['hud-mode'].classList.toggle('hidden', !inGame);
    el.scoreboard.classList.toggle('hidden', !inGame);
    el['btn-pause'].classList.toggle('hidden', !inGame);
    el.stage.classList.toggle('touch', inGame && touchMode);
    el['stick-ghosts'].classList.toggle('hidden', !(inGame && touchMode));
    el['ghost-move'].style.opacity = sticks.move ? '0' : '';
    el['ghost-aim'].style.opacity = sticks.aim ? '0' : '';
    if (S) {
      var frac = S.player.warpCd <= 0 ? 1 : 1 - S.player.warpCd / 2.2;
      el['warp-fill'].style.width = Math.round(frac * 100) + '%';
      el['warp-fill'].style.background = frac >= 1 ? '#f2b632' : '#8fa3e8';
      setText('warp-pct', Math.round(frac * 100) + '%');
    }
  }
  var bannerTimer = null;
  function banner(text) {
    el.banner.textContent = text;
    el.banner.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { el.banner.classList.remove('show'); }, 1700);
  }
  function announce(text) { el.live.textContent = text; }

  function showStart() {
    screen = 'start';
    el.start.classList.remove('hidden');
    el.play.classList.add('hidden');
    el.overlay.classList.add('hidden');
    document.querySelectorAll('.pp-seg [data-mode]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-mode') === mode);
      b.setAttribute('aria-pressed', b.getAttribute('data-mode') === mode ? 'true' : 'false');
    });
    var cont = store.get('continue', null);
    if (cont && cont.wave > 1) {
      el['btn-continue'].classList.remove('hidden');
      el['btn-continue'].textContent = 'Continue — wave ' + cont.wave + ' (' + MODES[cont.mode].label + ', ' + cont.score + ' pts)';
    } else el['btn-continue'].classList.add('hidden');
    var best = store.get('best', {}), far = store.get('furthest', 0);
    var parts = [];
    if (best[mode]) parts.push('Best (' + MODES[mode].label + '): ' + best[mode]);
    if (far) parts.push('Furthest wave: ' + far + '/6');
    el.record.textContent = parts.join(' · ');
    updateSoundBtn();
    syncChrome();
  }
  function startGame(cont) {
    audio();
    if (cont) { mode = cont.mode; store.set('mode', mode); newRun(cont.wave, cont.score, cont.loop); }
    else newRun(1, 0, 0);
    saveContinue();
    screen = 'play';
    el.start.classList.add('hidden');
    el.overlay.classList.add('hidden');
    el.play.classList.remove('hidden');
    resize();
    updateHud(true);
    syncChrome();
  }
  var overlayAction = null;
  function showOverlay(eyebrow, title, text, primary, action) {
    el['ov-title'].textContent = eyebrow;
    el['ov-name'].textContent = title;
    el['ov-text'].textContent = text;
    el['ov-primary'].textContent = primary;
    overlayAction = action;
    el.overlay.classList.remove('hidden');
    el['ov-primary'].focus();
  }
  function pauseGame() {
    if (screen !== 'play') return;
    screen = 'pause';
    showOverlay('Paused', 'Glitch Hunter',
      'Wave ' + S.wave + ' — ' + WAVES[S.wave - 1].name + ' · Score ' + S.score + ' · ' + S.hearts + ' hearts · ' + S.pylons.length + ' pylons left.',
      'Resume', function () { screen = 'play'; el.overlay.classList.add('hidden'); });
  }
  function gameOver() {
    screen = 'over';
    saveBest();
    store.set('continue', null);
    burst(S.player.x, S.player.y, 40, '#2e9f8a', 300);
    sfx.boom();
    showOverlay('Patch scrapped', 'Game over',
      'You reached wave ' + S.wave + ' (' + WAVES[S.wave - 1].name + ') with ' + S.score + ' points and ' + S.kills + ' glitches blasted in ' + Math.round(S.time) + ' seconds. Best (' + MODES[mode].label + '): ' + (store.get('best', {})[mode] || S.score) + '.',
      'Patch again', function () { startGame(null); });
    announce('Game over. Score ' + S.score + '.');
  }
  function victory() {
    screen = 'over';
    saveBest();
    var far = store.get('furthest', 0); if (far < 6) store.set('furthest', 6);
    store.set('continue', { mode: mode, wave: 1, score: S.score, loop: S.loop + 1 });
    banner('GRID CLEAN!');
    showOverlay('All six waves clear', 'Grid clean!',
      'Patch smashed the Kernel Panic pylon and the grid hums again. Score ' + S.score + ' · ' + S.kills + ' glitches blasted · ' + Math.round(S.time) + ' seconds · ' + S.hearts + ' hearts left. Keep going into loop ' + (S.loop + 2) + ' — glitches run faster, points keep counting.',
      'Loop ' + (S.loop + 2) + ' — faster!', function () {
        S.loop += 1; S.wave = 1; S.hearts = Math.min(6, S.hearts + 1);
        screen = 'play'; el.overlay.classList.add('hidden');
        setupWave(1); saveContinue();
      });
    announce('Victory. The grid is clean. Score ' + S.score + '.');
  }

  /* ---------- input ---------- */
  document.addEventListener('keydown', function (ev) {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].indexOf(ev.code) >= 0 && screen === 'play') ev.preventDefault();
    keys[ev.code] = true;
    if (ev.repeat) return;
    if (ev.code === 'Space' || ev.code === 'ShiftLeft' || ev.code === 'ShiftRight') tryWarp();
    if (ev.code === 'Escape' || ev.code === 'KeyP') {
      if (ev.code === 'Escape' && fsElement()) return; // Esc leaves fullscreen, no pause
      if (screen === 'play') pauseGame();
      else if (screen === 'pause') { screen = 'play'; el.overlay.classList.add('hidden'); }
    }
    if (ev.code === 'KeyM') toggleSound();
    if (ev.code === 'Enter' && screen === 'start') startGame(null);
  });
  document.addEventListener('keyup', function (ev) { keys[ev.code] = false; });
  document.addEventListener('visibilitychange', function () { if (document.hidden) pauseGame(); });

  function toLogical(ev) {
    var r = canvas.getBoundingClientRect();
    return {
      x: clamp((ev.clientX - r.left - view.ox) / view.k, 0, W),
      y: clamp((ev.clientY - r.top - view.oy) / view.k, 0, H)
    };
  }
  canvas.addEventListener('pointermove', function (ev) {
    var pt = toLogical(ev);
    if (ev.pointerType === 'mouse') { mouse.x = pt.x; mouse.y = pt.y; mouse.seen = true; }
    [sticks.move, sticks.aim].forEach(function (st) {
      if (st && st.id === ev.pointerId) { st.x = pt.x; st.y = pt.y; }
    });
  });
  canvas.addEventListener('pointerdown', function (ev) {
    audio();
    var pt = toLogical(ev);
    if (ev.pointerType === 'mouse') {
      mouse.x = pt.x; mouse.y = pt.y; mouse.seen = true;
      if (ev.button === 2) tryWarp(); else mouse.down = true;
    } else {
      touchMode = true; syncChrome();
      var stick = { id: ev.pointerId, ox: pt.x, oy: pt.y, x: pt.x, y: pt.y };
      if (pt.x < W / 2 && !sticks.move) sticks.move = stick;
      else if (!sticks.aim) sticks.aim = stick;
      else if (!sticks.move) sticks.move = stick;
    }
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* synthetic pointer */ }
    ev.preventDefault();
  });
  function pointerEnd(ev) {
    if (ev.pointerType === 'mouse') mouse.down = false;
    if (sticks.move && sticks.move.id === ev.pointerId) sticks.move = null;
    if (sticks.aim && sticks.aim.id === ev.pointerId) sticks.aim = null;
  }
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('pointercancel', pointerEnd);
  canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
  el['btn-warp'].addEventListener('pointerdown', function (ev) { ev.preventDefault(); ev.stopPropagation(); tryWarp(); });

  function updateSoundBtn() {
    el['btn-sound'].setAttribute('aria-pressed', soundOn ? 'true' : 'false');
    el['btn-sound'].setAttribute('aria-label', soundOn ? 'Sound on' : 'Sound off');
  }
  function toggleSound() { soundOn = !soundOn; store.set('sound', soundOn); updateSoundBtn(); if (soundOn) sfx.bit(); }
  el['btn-sound'].addEventListener('click', toggleSound);
  el['btn-pause'].addEventListener('click', function () { if (screen === 'play') pauseGame(); });
  el['btn-play'].addEventListener('click', function () { startGame(null); });
  el['btn-continue'].addEventListener('click', function () { var c = store.get('continue', null); if (c) startGame(c); });
  document.querySelectorAll('.pp-seg [data-mode]').forEach(function (b) {
    b.addEventListener('click', function () { mode = b.getAttribute('data-mode'); store.set('mode', mode); showStart(); });
  });
  el['ov-primary'].addEventListener('click', function () { if (overlayAction) overlayAction(); });
  el['ov-secondary'].addEventListener('click', function () { saveBest(); showStart(); });

  /* ---------- main loop: fixed 120 Hz steps ---------- */
  var last = performance.now(), acc = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (screen === 'play' && S) {
      acc += dt;
      var h = 1 / 120, guard = 0;
      while (acc >= h && guard < 16) { step(h); acc -= h; guard++; if (screen !== 'play') { acc = 0; break; } }
    }
    if (S && screen !== 'start') { draw(); syncChrome(); }
  }
  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: the button stays hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var docEl = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (docEl.requestFullscreen || docEl.webkitRequestFullscreen));
  }
  function syncFs() { el['btn-fullscreen'].setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) el['btn-fullscreen'].classList.add('hidden');
  document.addEventListener('fullscreenchange', function () { syncFs(); resize(); });
  document.addEventListener('webkitfullscreenchange', function () { syncFs(); resize(); });
  el['btn-fullscreen'].addEventListener('click', function (ev) {
    ev.currentTarget.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var docEl = document.documentElement;
        pr = docEl.requestFullscreen ? docEl.requestFullscreen() : docEl.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { el['btn-fullscreen'].classList.add('hidden'); });
    } catch (err) { el['btn-fullscreen'].classList.add('hidden'); }
  });
  resize();
  requestAnimationFrame(frame);
  showStart();

  /* ---------- arrange / test hooks ---------- */
  function arrange(kind) {
    if (screen === 'start' || !S) startGame(null);
    screen = 'play'; el.overlay.classList.add('hidden');
    el.start.classList.add('hidden'); el.play.classList.remove('hidden');
    resize(); syncChrome();
    var p = S.player;
    p.invuln = 30; p.x = 400; p.y = 330; p.aim = -0.4;
    mouse.x = 760; mouse.y = 200; mouse.down = true;
    if (kind === 'final') {
      S.wave = 6; setupWave(6); p.invuln = 30; p.x = 400; p.y = 400;
      spawnEnemy('ring', 620, 300); spawnEnemy('ring', 300, 180);
      var t = spawnEnemy('tri', 700, 430); if (t) { t.state = 'aim'; t.stateT = 0.5; }
      spawnEnemy('shard', 560, 470); spawnEnemy('cube', 210, 300);
    } else if (kind === 'pylons') {
      S.wave = 4; setupWave(4); p.invuln = 30; p.x = 480; p.y = 330;
      S.pylons.forEach(function (py) { py.corrupt = py.corruptMax; });
      spawnEnemy('shard', 380, 220); spawnEnemy('shard', 590, 250);
      spawnEnemy('ring', 640, 420); spawnEnemy('cube', 300, 440);
      var t2 = spawnEnemy('tri', 690, 180); if (t2) { t2.state = 'aim'; t2.stateT = 0.5; }
    } else {
      S.wave = 2; setupWave(2); p.invuln = 30; p.x = 400; p.y = 330;
      spawnEnemy('shard', 560, 240); spawnEnemy('shard', 610, 330);
      spawnEnemy('cube', 660, 430); spawnEnemy('shard', 300, 200);
      spawnEnemy('shard', 520, 430); spawnEnemy('shard', 250, 420);
      spawnEnemy('cube', 720, 220); spawnEnemy('shard', 660, 140);
      S.pickups.push({ kind: 'bit', x: 470, y: 300, t: 0 }, { kind: 'bit', x: 510, y: 350, t: 0 }, { kind: 'rapid', x: 340, y: 430, t: 0 });
    }
    for (var i = 0; i < 5; i++) S.bullets.push({ x: p.x + 40 + i * 46, y: p.y - 18 - i * 17, vx: 620, vy: -230, t: 0 });
    el.banner.classList.remove('show');
    updateHud(true);
  }
  window.GlitchHunter = {
    arrange: arrange,
    start: function (m) { if (m && MODES[m]) { mode = m; store.set('mode', mode); } startGame(null); },
    state: function () {
      if (!S) return { screen: screen };
      return {
        screen: screen, mode: mode, wave: S.wave, loop: S.loop, score: S.score,
        hearts: S.hearts, bits: S.bits, kills: S.kills,
        enemies: S.enemies.length, pylons: S.pylons.length, bullets: S.bullets.length,
        pickups: S.pickups.length, waveState: S.waveState,
        px: Math.round(S.player.x), py: Math.round(S.player.y),
        warpCd: +S.player.warpCd.toFixed(2), invuln: +S.player.invuln.toFixed(2),
        slow: S.player.slow, rapid: +S.player.rapid.toFixed(1)
      };
    },
    debug: {
      spawn: function (kind, x, y) { return !!spawnEnemy(kind, x, y); },
      hurt: function () { S.player.invuln = 0; hurtPlayer(S.player.x + 40, S.player.y); },
      warp: tryWarp,
      setHearts: function (n) { S.hearts = n; updateHud(true); },
      killPylons: function () { while (S.pylons.length) destroyPylon(0); },
      killEnemies: function () { while (S.enemies.length) killEnemy(0, true); },
      setWave: function (w) { S.wave = w; setupWave(w); },
      giveBits: function (n) { for (var i = 0; i < n; i++) collectPickup({ kind: 'bit', x: S.player.x, y: S.player.y, t: 0 }); },
      setPos: function (x, y) { S.player.x = x; S.player.y = y; },
      pylonPos: function () { return S.pylons.map(function (py) { return { x: Math.round(py.x), y: Math.round(py.y), corrupt: Math.round(py.corrupt) }; }); }
    }
  };
})();
