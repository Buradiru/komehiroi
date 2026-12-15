/*
 * コメ拾いライブ：OBS に出す画面（ブラウザソース）
 *   読んだコメントが右から入ってきて止まり、金色に光って（キラーン）、配信者の頭の横へ飛び（ヒュッ）、カードになる（ポンッ）。
 *   設定はURLの # のうしろ（操作画面が作る）と、操作画面からの知らせで変わる。
 */
(function () {
  'use strict';
  const K = window.Kome;
  const stage = document.getElementById('stage');
  const S = { x: 50, y: 40, side: 'auto', scale: 1, vol: 0.6, names: 0, hold: 3.5, dist: 11, port: 4455, pw: '', obs: 1 };

  // 外から来る値（URLの # のうしろ・OBS からの知らせ）は、決まった名前だけを、決まった範囲の値にして使う
  const RANGE = { x: [0, 100], y: [0, 100], scale: [0.3, 3], vol: [0, 1], names: [0, 1], hold: [1.2, 15], dist: [0, 50], port: [1, 65535], obs: [0, 1] };
  function setOne(k, v) {
    if (!Object.prototype.hasOwnProperty.call(S, k)) return;
    if (RANGE[k]) {
      const n = Number(v);
      if (!isFinite(n)) return;
      S[k] = Math.min(RANGE[k][1], Math.max(RANGE[k][0], n));
    } else if (k === 'side') S.side = ['left', 'right'].includes(v) ? v : 'auto';
    else if (k === 'pw') S.pw = String(v).slice(0, 256);
  }
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    for (const [k, v] of h) setOne(k, v);
  }
  readHash();

  const W = () => stage.clientWidth || window.innerWidth;
  const H = () => stage.clientHeight || window.innerHeight;
  const fontPx = () => Math.round(H() * 0.042 * (S.scale || 1));   // 1080p で約45px

  // ---------------------------------------------------------------- 部品

  function hue(s) {
    let h = 0;
    for (const ch of String(s || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 360;
  }

  function personSvg(color) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4.2" fill="${color}"/><path d="M3.8 21.2c.7-4.5 4.1-7.2 8.2-7.2s7.5 2.7 8.2 7.2z" fill="${color}"/></svg>`;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function badgeOf(p) {
    if (p.crowd && p.crowd >= 3) return `×${p.crowd}`;
    if (p.amount) return String(p.amount);
    if (p.kind === 'member') return 'メンバー';
    return '';
  }

  // ---------------------------------------------------------------- 演出

  const queue = [];
  let busy = false;
  let lastStart = 0;
  const live = new Map();   // id → カードの要素

  function enqueue(p) {
    queue.push(p);
    pump();
  }

  function pump() {
    if (busy || !queue.length) return;
    const wait = Math.max(0, lastStart + 1000 - performance.now());   // 続けて来たときは1秒あけて始める
    busy = true;
    setTimeout(() => {
      const p = queue.shift();
      lastStart = performance.now();
      play(p).finally(() => { busy = false; pump(); });
    }, wait);
  }

  function place(card, w, h) {
    const hx = W() * S.x / 100, hy = H() * S.y / 100;
    let side = S.side;
    if (side !== 'left' && side !== 'right') side = hx > W() / 2 ? 'left' : 'right';
    const d = W() * S.dist / 100;
    const m = W() * 0.02;
    const at = (sd) => (sd === 'right' ? hx + d : hx - d - w);
    const fits = (sd) => at(sd) >= m && at(sd) + w <= W() - m;
    if (!fits(side) && S.side === 'auto') { const other = side === 'right' ? 'left' : 'right'; if (fits(other)) side = other; }   // はみ出すなら反対側へ
    let x = at(side);
    let y = hy - h / 2;
    x = Math.max(m, Math.min(W() - w - m, x));
    y = Math.max(m, Math.min(H() - h - m, y));
    return { x, y, side };
  }

  function play(p) {
    return new Promise((resolve) => {
      const fs = fontPx();
      const text = String(p.text || '').trim();
      if (!text) return resolve();
      // 1. 右から入ってきて止まる
      const pill = document.createElement('div');
      pill.className = 'pill';
      pill.style.fontSize = fs + 'px';
      pill.textContent = text.length > 40 ? text.slice(0, 39) + '…' : text;
      stage.appendChild(pill);
      const pw = pill.offsetWidth, ph = pill.offsetHeight;
      // カードの大きさを先に測る（置き場所を決めるため）
      const card = makeCard(p, fs);
      card.style.visibility = 'hidden';
      stage.appendChild(card);
      const cw = card.offsetWidth, ch = card.offsetHeight;
      const pos = place(card, cw, ch);
      card.classList.add(pos.side);
      const stopX = Math.max(W() * 0.04, Math.min(W() - pw - W() * 0.04, pos.x + cw / 2 - pw / 2));
      const stopY = H() * 0.09;
      const t0 = performance.now();
      pill.animate([{ transform: `translate(${W() + 20}px, ${stopY}px)` }, { transform: `translate(${stopX}px, ${stopY}px)` }],
        { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });
      // 2. 光る
      setTimeout(() => {
        pill.classList.add('lit');
        K.sfx && K.sfx.glow(S.vol);
        pill.animate([{ transform: `translate(${stopX}px, ${stopY}px) scale(1)` }, { transform: `translate(${stopX}px, ${stopY}px) scale(1.12)` },
          { transform: `translate(${stopX}px, ${stopY}px) scale(1)` }], { duration: 480, easing: 'ease-in-out', fill: 'forwards' });
      }, 380);
      // 3. 頭の横へ飛ぶ（光の尾）
      setTimeout(() => {
        K.sfx && K.sfx.fly(S.vol);
        const ex = pos.x + cw / 2 - pw / 2, ey = pos.y + ch / 2 - ph / 2;
        const mx = (stopX + ex) / 2 + (pos.side === 'right' ? -1 : 1) * W() * 0.04, my = Math.min(stopY, ey) - H() * 0.03;
        const path = [{ transform: `translate(${stopX}px, ${stopY}px) scale(1)` }, { transform: `translate(${mx}px, ${my}px) scale(.96)`, offset: 0.35 },
          { transform: `translate(${ex}px, ${ey}px) scale(.9)` }];
        pill.animate(path, { duration: 420, easing: 'ease-in-out', fill: 'forwards' });
        for (let i = 1; i <= 3; i++) {
          const g = document.createElement('div');
          g.className = 'ghost';
          g.style.fontSize = fs + 'px';
          g.textContent = pill.textContent;
          stage.appendChild(g);
          const a = g.animate(path, { duration: 420, delay: 55 * i, easing: 'ease-in-out', fill: 'forwards' });
          g.animate([{ opacity: 0.45 / i }, { opacity: 0 }], { duration: 420 + 55 * i, fill: 'forwards' });
          a.onfinish = () => g.remove();
        }
      }, 880);
      // 4. カードになる
      setTimeout(() => {
        pill.remove();
        for (const [id, el] of live) fadeOut(el, 200, id);   // 前のカードは消す
        card.style.visibility = '';
        card.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
        card.animate([{ transform: `translate(${pos.x}px, ${pos.y}px) scale(.7)`, opacity: 0.2 },
          { transform: `translate(${pos.x}px, ${pos.y}px) scale(1.08)`, opacity: 1, offset: 0.45 },
          { transform: `translate(${pos.x}px, ${pos.y}px) scale(1)`, opacity: 1 }], { duration: 260, easing: 'ease-out', fill: 'forwards' });
        K.sfx && K.sfx.land(S.vol);
        const key = String(p.id || t0);
        live.set(key, card);
        setTimeout(() => fadeOut(card, 320, key), Math.max(1.2, Number(p.hold || S.hold)) * 1000);
        resolve();
      }, 1300);
    });
  }

  function makeCard(p, fs) {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.fontSize = fs + 'px';
    const col = `hsl(${hue(p.author || p.text)}, 55%, 52%)`;
    const badge = badgeOf(p);
    const name = Number(S.names) && p.author ? `<span class="name">${esc(String(p.author).replace(/^@/, ''))}</span>` : '';
    card.innerHTML = `<div class="icon">${personSvg(col)}</div><div class="bubble">${name}<span class="tx">${esc(p.text)}</span>${badge ? `<span class="badge">${esc(badge)}</span>` : ''}</div>`;
    return card;
  }

  function fadeOut(el, ms, key) {
    if (!el.isConnected) return;
    const a = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, fill: 'forwards' });
    a.onfinish = () => el.remove();
    if (key != null) live.delete(key);
  }

  // 頭の位置の印：1つだけ置いて、動かしている間は出したまま（止めて2.5秒で消える）
  let markEl = null, markT = null;
  function showMark() {
    if (!markEl || !markEl.isConnected) {
      markEl = document.createElement('div');
      markEl.className = 'mark';
      markEl.innerHTML = '<span>頭の位置</span>';
      stage.appendChild(markEl);
    }
    markEl.getAnimations().forEach((a) => a.cancel());
    markEl.style.left = `${S.x}%`;
    markEl.style.top = `${S.y}%`;
    markEl.style.fontSize = fontPx() + 'px';
    clearTimeout(markT);
    markT = setTimeout(() => fadeOut(markEl, 300), 2500);
  }

  // ---------------------------------------------------------------- 知らせを受け取る

  function onEvent(d) {
    if (!d || d.app !== 'komehiroi') return;
    if (d.type === 'pick') enqueue(d);
    else if (d.type === 'cancel') {
      const el = live.get(String(d.id));
      if (el) fadeOut(el, 200, String(d.id));
      const qi = queue.findIndex((q) => String(q.id) === String(d.id));
      if (qi >= 0) queue.splice(qi, 1);
    } else if (d.type === 'config') {
      for (const k of Object.keys(S)) if (k !== 'pw' && k !== 'port' && k !== 'obs' && Object.prototype.hasOwnProperty.call(d, k)) setOne(k, d[k]);
      if (d.mark) showMark();
    } else if (d.type === 'test') {
      enqueue({ id: 'test' + Date.now(), text: d.text || 'テストのコメントです', author: 'テスト', crowd: d.crowd || 0, amount: d.amount || '' });
    }
  }

  // OBS につながったら「いるよ」と知らせる → 操作画面が今の設定を送ってくる（OBS を開き直しても設定がもどる）
  const link = new K.Link({ onEvent, onState: (s) => { if (s === 'ok') link.send({ type: 'hello' }); } });
  window.addEventListener('message', (e) => { if (e.source === window.opener && e.data && e.data.app === 'komehiroi') onEvent(e.data); });
  if (Number(S.obs) && (S.port || S.pw)) link.useObs({ port: Number(S.port) || 4455, password: S.pw || '' });
  window.addEventListener('hashchange', readHash);
  window.KomeOverlay = { play: (p) => enqueue(p), S };
})();
