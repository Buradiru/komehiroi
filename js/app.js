/*
 * コメ拾いライブ：操作画面
 *   配信：URLを入れて「はじめる」→ 声とチャットを照らし合わせ、読んだコメントをカードにして OBS へ送る。
 *   準備：APIキー・OBS・カードの場所・試し（上から順に）。
 */
(function () {
  'use strict';
  const K = window.Kome;
  const $ = (id) => document.getElementById(id);
  if (window.top !== window.self) {   // ほかのサイトの中に埋め込まれたときは動かない
    document.body.textContent = 'コメ拾いライブは、ほかのページの中では使えません。直接開いてください。';
    return;
  }
  const VERSION = '0.3.0';

  // ---------------------------------------------------------------- 設定（このPCのブラウザの中にだけ保存）
  const SKEY = 'komehiroi.settings.v1';
  const S = { url: '', key: '', pw: '', port: 4455, mode: 'auto', src: 'mic', hx: 50, hy: 40, dist: 11, scale: 100, vol: 60, hold: 3.5,
    names: false, ng: '', local: false, poll: 5, obsOn: false, copied: false, posSet: false, tried: false };
  try { Object.assign(S, JSON.parse(localStorage.getItem(SKEY) || '{}')); } catch (e) { /* なし */ }
  const save = () => { try { localStorage.setItem(SKEY, JSON.stringify(S)); } catch (e) { /* なし */ } };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => Date.now() / 1000;
  const clock = (t) => new Date(t * 1000).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // ---------------------------------------------------------------- 上の帯のランプ
  const OFF_TEXT = { asr: '止まっています', yt: '止まっています', obs: 'つないでいません' };
  function state(which, kind, text) {
    $('d-' + which).className = 'lamp ' + ({ ok: 'ok', listening: 'ok', connecting: 'wait', wait: 'wait', error: 'err' }[kind] || '');
    $('s-' + which).textContent = text || (kind === 'off' ? OFF_TEXT[which] : $('s-' + which).textContent);
  }
  function say(t, info) { const el = $('msgbar'); el.textContent = t || ''; el.classList.toggle('info', !!info); }

  // ---------------------------------------------------------------- 本体
  const eng = new K.KomeEngine({ mode: S.mode, ng: ngList() });
  let obsOk = false;
  const link = new K.Link({
    onEvent: (d) => { if (d && d.type === 'hello') sendConfig(false); },   // OBS の画面が開き直したら、今の設定を送る
    onState: (s, m) => {
      obsOk = s === 'ok';
      state('obs', s, s === 'error' ? 'エラー' : ({ ok: 'つながっています', connecting: m === 'OBS を待っています' ? 'OBSを待っています' : 'つないでいます' }[s]));
      if (s === 'error') say(m);
      if (s === 'ok' && /パスワードがかかっていません/.test(m || '')) say('OBS の WebSocket にパスワードがかかっていません。OBS の「ツール」→「WebSocket サーバー設定」で「認証を有効にする」をオンにしてください。');
      if (s === 'ok') sendConfig(false);
      steps();
    } });
  let asr = null, yt = null, fileSrc = null, running = false;
  const logRows = [];

  function ngList() { return String(S.ng || '').split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean); }

  function overlayParams(extra) {
    const p = new URLSearchParams();
    p.set('x', S.hx); p.set('y', S.hy); p.set('dist', S.dist); p.set('scale', (S.scale / 100).toFixed(2)); p.set('vol', (S.vol / 100).toFixed(2));
    p.set('hold', S.hold); p.set('names', S.names ? 1 : 0); p.set('port', S.port || 4455);
    if (S.pw) p.set('pw', S.pw);
    for (const [k, v] of Object.entries(extra || {})) p.set(k, v);
    if (p.get('obs') === '0') { p.delete('pw'); p.delete('port'); }   // OBS につながない見え方の確認用には、パスワードを入れない（閲覧履歴に残さない）
    return p.toString();
  }
  const overlayUrl = () => new URL('overlay.html', location.href).href.split('#')[0] + '#' + overlayParams();
  // 画面に出すURLは、パスワードを伏せる（配信に映ってもパスワードが見えないように）。コピーするときだけ本物を使う
  const overlayUrlShown = () => overlayUrl().replace(/([#&]pw=)[^&]*/, '$1●●●●●●');
  function showOverlayUrl() { $('ovurl').value = overlayUrlShown(); }

  function sendConfig(mark) {
    link.send({ type: 'config', x: S.hx, y: S.hy, dist: S.dist, scale: S.scale / 100, vol: S.vol / 100, hold: S.hold, names: S.names ? 1 : 0, mark: !!mark });
  }

  // ---------------------------------------------------------------- 拾ったコメント（配信に出るカードと同じ形）
  const picks = new Map();   // id → { m, el, st: 'on' | 'wait' | 'off', t }
  const EMPTY_PICK = '<li class="empty">コメントを声に出して読むと、ここに出ます。</li>';

  function badgeOf(c, m) {
    if (m && m.crowd >= 3) return `×${m.crowd}`;
    return c.amount || '';
  }

  function hasNg(text) {
    const k = K.normKey(text);
    return ngList().some((w) => { const n = K.normKey(w); return n && k.includes(n); });
  }

  function sendCard(m, how) {
    const c = m.comment;
    if (hasNg(c.text)) { say('「出さない言葉」が入っているので、カードにしませんでした。'); return false; }
    link.send({ type: 'pick', id: c.id, text: c.text, author: S.names ? (c.author || '') : '', kind: c.kind || 'chat', amount: c.amount || '', crowd: m.crowd || 0, hold: S.hold });
    logRows.push({ t: now(), id: c.id, text: c.text, how, cancel: false });
    const r = feedRows.get(c.id);
    if (r) r.classList.add('on');
  }

  function putPick(m, st, how) {
    const c = m.comment;
    const list = $('cands');
    if (list.querySelector('.empty')) list.innerHTML = '';
    let p = picks.get(c.id);
    if (!p) {
      const el = document.createElement('li');
      el.innerHTML = '<span class="card"><span class="tx"></span></span><span class="acts"></span><span class="when"></span>';
      el.querySelector('.tx').textContent = c.text;
      const b = badgeOf(c, m);
      if (b) { const s = document.createElement('span'); s.className = 'badge'; s.textContent = b; el.querySelector('.card').appendChild(s); }
      p = { m, el, st, t: now() };
      picks.set(c.id, p);
      list.prepend(el);
    }
    p.st = st;
    p.el.className = 'pick ' + st;
    const acts = p.el.querySelector('.acts');
    acts.innerHTML = '';
    const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn small' + (cls ? ' ' + cls : ''); b.textContent = label; b.onclick = fn; acts.appendChild(b); };
    const when = p.el.querySelector('.when');
    if (st === 'on') {
      when.textContent = `${clock(now())}　${how === 'auto' ? '自動で出しました' : '出しました'}`;
      btn('取り消す', '', () => cancelPick(c.id));
    } else if (st === 'wait') {
      when.textContent = `${clock(now())}　読んだかもしれないコメント`;
      btn('出す', 'primary', () => { if (sendCard(m, 'button') === false) return; eng.mark(c.id, 'shown', now()); putPick(m, 'on', 'button'); });
      btn('消す', '', () => { eng.mark(c.id, 'rejected', now()); dropPick(c.id); });
    } else {
      when.textContent = `${clock(now())}　取り消しました`;
    }
    trimPicks();
  }

  function cancelPick(id) {
    const p = picks.get(id);
    if (!p) return;
    link.send({ type: 'cancel', id });
    for (let i = logRows.length - 1; i >= 0; i--) if (logRows[i].id === id) { logRows[i].cancel = true; break; }
    putPick(p.m, 'off');
  }

  function dropPick(id) {
    const p = picks.get(id);
    if (p) { p.el.remove(); picks.delete(id); }
    if (!picks.size) $('cands').innerHTML = EMPTY_PICK;
  }

  function trimPicks() {
    const ids = [...picks.keys()];
    while (ids.length > 30) dropPick(ids.shift());
  }

  setInterval(() => {   // 45秒たっても出さなかった候補は片づける
    const t = now();
    for (const [id, p] of picks) if (p.st === 'wait' && t - p.t > 45) dropPick(id);
  }, 5000);

  function handle(events) {
    for (const m of events || []) {
      if (m.type === 'pick') { sendCard(m, 'auto'); putPick(m, 'on', 'auto'); }
      else if (m.type === 'candidate' && !(picks.get(m.comment.id) || {}).st) putPick(m, 'wait');
    }
  }

  // ---------------------------------------------------------------- チャット
  const feedRows = new Map();
  function addFeed(list) {
    const feed = $('feed');
    const stick = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;   // いちばん下を見ているときだけ、下へついていく
    if (feed.querySelector('.empty')) feed.innerHTML = '';
    for (const c of list) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'row';
      b.innerHTML = '<span class="tm"></span><span class="body"><span class="tx"></span></span>';
      b.querySelector('.tm').textContent = clock(c.t || now()).slice(0, 5);
      b.querySelector('.tx').textContent = c.text;
      if (c.amount) { const a = document.createElement('span'); a.className = 'amt'; a.textContent = c.amount; b.querySelector('.body').prepend(a); }
      b.title = 'このコメントをカードで出す';
      b.onclick = () => { const m = { comment: c, crowd: 0 }; if (sendCard(m, 'chat') === false) return; eng.mark(c.id, 'shown', now()); putPick(m, 'on', 'chat'); };
      li.appendChild(b);
      feed.appendChild(li);
      feedRows.set(c.id, b);
    }
    while (feed.children.length > 120) { feed.firstElementChild.remove(); }
    if (stick) feed.scrollTop = feed.scrollHeight;
  }

  const byAuthor = new Map();   // チャンネル → その人のコメントの id
  function onBanned(cid) {
    for (const id of byAuthor.get(cid) || []) onDeleted(id);
    byAuthor.delete(cid);
  }

  // YouTube で消されたコメント：チャット・拾ったコメント・配信のカードから消す
  function onDeleted(id) {
    eng.deleteComment(id);
    const b = feedRows.get(id); if (b) { b.parentElement.remove(); feedRows.delete(id); }
    dropPick(id);
    link.send({ type: 'cancel', id });
  }

  // ---------------------------------------------------------------- 声
  let lastFinal = '', clearT = null;
  function onSpeech(text, fin) {
    clearTimeout(clearT);
    if (fin) lastFinal = text;
    const cap = $('now');
    cap.innerHTML = fin ? esc(text) : (lastFinal ? esc(lastFinal) + ' ' : '') + `<span class="interim">${esc(text)}</span>`;
    clearT = setTimeout(() => { lastFinal = ''; cap.textContent = '—'; }, 8000);
    handle(eng.speech(text, fin, now()));
  }

  async function startAsr() {
    if (!K.asrSupported()) { state('asr', 'error', '使えません'); say('このブラウザは音声認識に対応していません。Chrome か Edge で開いてください。'); return false; }
    asr = new K.Asr({ lang: 'ja-JP', local: !!S.local, onText: onSpeech,
      onState: (s, m) => { state('asr', s === 'listening' ? 'ok' : s, s === 'listening' ? '聞いています' : (s === 'error' ? 'エラー' : undefined)); if (s === 'error') say(m); } });
    let track = null;
    if (S.src && S.src !== 'mic') {
      try { track = await K.micTrack(S.src); } catch (e) { say('選んだマイクを使えませんでした。いつものマイクで聞きます。'); }
    }
    return asr.start(track);
  }

  // ---------------------------------------------------------------- はじめる・止める
  async function start() {
    if (running) return stop();
    say('');
    K.sfx && K.sfx.unlock && K.sfx.unlock();
    const url = $('url').value.trim();
    S.url = url; save();
    running = true;
    $('btn-start').textContent = '止める';
    $('btn-start').className = 'btn stop';
    await startAsr();
    if (url) {
      quotaBase = quotaLoad().units;
      yt = new K.YtChat({ apiKey: S.key, minPoll: (Number(S.poll) || 5) * 1000, onMessages: onChat, onDeleted, onBanned,
        onState: (s, m) => { state('yt', s, { ok: '受け取っています', connecting: '探しています', error: 'エラー', off: '止まっています' }[s]); if (s === 'error' || (s === 'off' && m)) say(m); showQuota(); } });
      const ok = await yt.start(url);
      if (!ok) yt = null;
    } else {
      state('yt', 'wait', 'URLなし');
      say('ライブのURLを貼ると、チャットも受け取ります。いまは声だけ聞いています。', true);
    }
  }

  function stop() {
    running = false;
    $('btn-start').textContent = 'はじめる';
    $('btn-start').className = 'btn primary';
    if (asr) asr.stop();
    if (yt) yt.stop();
    if (fileSrc) fileSrc.stop();
    asr = null; yt = null; fileSrc = null;
    state('asr', 'off'); state('yt', 'off');
  }

  function onChat(list, t, first) {
    for (const m of list) if (m.cid) { if (!byAuthor.has(m.cid)) byAuthor.set(m.cid, new Set()); byAuthor.get(m.cid).add(m.id); }
    addFeed(list);
    // 配信者本人のコメントは拾わない（チャットには出す）
    const ev = eng.addComments(list.filter((m) => !m.owner).map((m) => ({ id: m.id, t: m.t, text: m.text, author: m.author, kind: m.kind, amount: m.amount })), t);
    if (!first) handle(ev);
    showQuota();
  }

  // YouTube API の1日の上限は、アメリカ西海岸の0時（日本時間の夕方4〜5時）に戻る
  let quotaBase = 0;
  const quotaDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  function quotaLoad() {
    let q = {};
    try { q = JSON.parse(localStorage.getItem('komehiroi.quota') || '{}'); } catch (e) { /* なし */ }
    return q.day === quotaDay() ? q : { day: quotaDay(), units: 0 };
  }
  function showQuota() {
    if (!yt) return;
    if (quotaLoad().day !== quotaDay() || (quotaBase && quotaLoad().units < quotaBase)) quotaBase = 0;
    const q = { day: quotaDay(), units: quotaBase + yt.units };
    try { localStorage.setItem('komehiroi.quota', JSON.stringify(q)); } catch (e) { /* なし */ }
    const perHour = 3600 / (Number(S.poll) || 5) * 5;
    const left = Math.max(0, (10000 - q.units) / perHour);
    $('quota').textContent = `YouTube API は今日あと約 ${left.toFixed(1)} 時間ぶん使えます（${q.units.toLocaleString()} / 10,000）`;
  }

  // ---------------------------------------------------------------- 画面の切りかえ・準備の手順
  function tab(name) {
    for (const n of ['live', 'setup']) {
      $(n).hidden = n !== name;
      $('tab-' + n).setAttribute('aria-selected', String(n === name));
    }
  }

  function steps() {
    const set = (id, done, text) => { $(id).classList.toggle('done', !!done); $(id + '-s').textContent = done ? text : ''; };
    set('st-key', !!S.key, '入っています');
    set('st-obs', obsOk, 'つながっています');
    set('st-src', S.copied, 'コピーしました');
    set('st-pos', S.posSet, '決めました');
    set('st-try', S.tried, '試しました');
  }

  function bindRange(id, key, fmt, pos) {
    const el = $(id), v = $(id + '-v');
    el.value = S[key];
    v.textContent = fmt(S[key]);
    el.oninput = () => {
      S[key] = Number(el.value); v.textContent = fmt(S[key]);
      if (pos) S.posSet = true;
      save(); showOverlayUrl(); sendConfig(!!pos); steps();
    };
  }

  function setMode(m) {
    S.mode = m; save();
    eng.setOptions({ mode: m });
    $('m-auto').setAttribute('aria-pressed', String(m === 'auto'));
    $('m-manual').setAttribute('aria-pressed', String(m === 'manual'));
  }

  async function fillMics() {
    const list = await K.micList();
    const sel = $('src');
    sel.innerHTML = '<option value="mic">いつものマイク</option>' + list.filter((d) => d.id && d.id !== 'default').map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    sel.value = list.some((d) => d.id === S.src) ? S.src : 'mic';
  }

  function init() {
    $('url').value = S.url || '';
    $('key').value = S.key || '';
    $('pw').value = S.pw || '';
    $('port').value = S.port || 4455;
    $('names').checked = !!S.names;
    $('ng').value = S.ng || '';
    $('local').checked = !!S.local;
    $('poll').value = String(S.poll || 5);
    $('tab-live').onclick = () => tab('live');
    $('tab-setup').onclick = () => tab('setup');
    $('poll').onchange = () => { S.poll = Number($('poll').value) || 5; save(); if (yt) yt.minPoll = S.poll * 1000; showQuota(); };
    $('key').onchange = () => { S.key = $('key').value.trim(); save(); steps(); };
    $('pw').onchange = () => { S.pw = $('pw').value; save(); showOverlayUrl(); };
    $('port').onchange = () => { S.port = Number($('port').value) || 4455; save(); showOverlayUrl(); };
    $('names').onchange = () => { S.names = $('names').checked; save(); showOverlayUrl(); sendConfig(false); };
    $('ng').onchange = () => { S.ng = $('ng').value; save(); eng.setOptions({ ng: ngList() }); };
    $('local').onchange = async () => {
      S.local = $('local').checked; save();
      if (!S.local) return;
      const a = await K.asrLocal('ja-JP');
      if (a === 'downloadable') {
        say('日本語のデータを入れています…', true);
        const ok = await K.asrInstallLocal('ja-JP');
        say(ok ? '日本語のデータを入れました。次に「はじめる」を押したときから使います。' : '日本語のデータを入れられませんでした。ふつうの音声認識を使います。', ok);
      } else if (a !== 'available') say('このブラウザでは、PCの中だけで日本語を文字にすることはできません。ふつうの音声認識を使います。', true);
    };
    bindRange('hx', 'hx', (v) => v + '%', true);
    bindRange('hy', 'hy', (v) => v + '%', true);
    bindRange('dist', 'dist', (v) => v + '%', true);
    bindRange('scale', 'scale', (v) => v + '%');
    bindRange('vol', 'vol', (v) => v + '%');
    bindRange('hold', 'hold', (v) => v + '秒');
    showOverlayUrl();
    $('btn-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(overlayUrl()); $('btn-copy').textContent = 'コピーしました'; } catch (e) { say('コピーできませんでした。ブラウザでクリップボードの使用を許可してください。'); }
      S.copied = true; save(); steps();
    };
    $('btn-obs').onclick = () => { S.pw = $('pw').value; S.port = Number($('port').value) || 4455; S.obsOn = true; save(); say(''); showOverlayUrl(); link.useObs({ port: S.port, password: S.pw }); };
    $('btn-mark').onclick = () => { S.posSet = true; save(); steps(); sendConfig(true); };
    $('btn-start').onclick = start;
    $('m-auto').onclick = () => setMode('auto');
    $('m-manual').onclick = () => setMode('manual');
    $('src').onchange = () => { S.src = $('src').value; save(); };
    $('btn-save').onclick = saveCsv;
    $('btn-preview').onclick = () => {
      K.sfx && K.sfx.unlock && K.sfx.unlock();
      const w = window.open('overlay.html#' + overlayParams({ obs: 0 }), 'komehiroi-preview', 'width=960,height=540');
      if (w) link.addWindow(w); else say('別の窓を開けませんでした。ブラウザでポップアップを許可してください。');
    };
    $('btn-demo').onclick = demo;
    $('btn-tc').onclick = () => { const v = $('tc').value.trim(); if (!v) return; testComment(v); $('tc').value = ''; };
    $('tc').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) $('btn-tc').click(); };
    $('btn-ts').onclick = () => { const v = $('ts').value.trim(); if (!v) return; onSpeech(v, true); $('ts').value = ''; };
    $('ts').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) $('btn-ts').click(); };
    $('af').onchange = testFile;
    setMode(S.mode || 'auto');
    fillMics();
    if (S.obsOn) link.useObs({ port: S.port || 4455, password: S.pw || '' });   // 一度「OBS につなぐ」を押した人だけ、次から自動でつなぐ
    steps();
    tab(S.key ? 'live' : 'setup');   // はじめての人は「準備」から
  }

  // ---------------------------------------------------------------- 試す
  let tcN = 0;
  function testComment(text, extra) {
    const c = Object.assign({ id: 'test-' + (++tcN) + '-' + Date.now(), t: now() - 2, text, author: 'テスト', kind: 'chat' }, extra || {});
    addFeed([c]);
    handle(eng.addComments([c], now()));
  }

  async function testFile() {
    const f = $('af').files && $('af').files[0];
    if (!f) return;
    $('af-name').textContent = f.name;
    if (!K.asrTrackSupported()) { $('af-note').textContent = 'ファイルでの試しは、Chrome か Edge の新しい版（135以降）で使えます。'; return; }
    if (asr) asr.stop();
    if (fileSrc) fileSrc.stop();
    $('af-note').textContent = '文字にしています。「配信」の画面の「いま話していること」に出ます。';
    try {
      fileSrc = await K.fileTrack(f, () => { $('af-note').textContent = 'ファイルの終わりまで文字にしました。'; setTimeout(() => { if (asr && !running) asr.stop(); }, 3000); });
      asr = new K.Asr({ lang: 'ja-JP', local: !!S.local, onText: onSpeech,
        onState: (s, m) => { state('asr', s === 'listening' ? 'ok' : s, s === 'listening' ? 'ファイルを聞いています' : undefined); if (s === 'error') $('af-note').textContent = m; } });
      await asr.start(fileSrc.track);
      S.tried = true; save(); steps();
    } catch (e) {
      $('af-note').textContent = 'このファイルは読めませんでした（' + (e && e.message || e) + '）';
    }
  }

  function demo() {
    K.sfx && K.sfx.unlock && K.sfx.unlock();
    tab('live');
    const steps_ = [
      [0.2, () => testComment('こんばんは！')],
      [0.8, () => testComment('初見です！よろしくお願いします')],
      [1.4, () => testComment('今日のたこ焼きパーティー楽しみ')],
      [2.0, () => testComment('ナイスー！')], [2.3, () => testComment('ナイスー')], [2.6, () => testComment('ナイスー！！')], [2.9, () => testComment('ナイスーｗ')], [3.1, () => testComment('ナイスー！')],
      [4.5, () => onSpeech('あ、初見さんいらっしゃい', false)], [5.2, () => onSpeech('あ、初見さんいらっしゃい、初見です、よろしくお願いします', false)],
      [6.0, () => onSpeech('あ、初見さんいらっしゃい、初見です、よろしくお願いしますって、よろしくね', true)],
      [9.0, () => onSpeech('ナイスー！', true)], [10.0, () => onSpeech('みんなありがとう', true)],
      [10.5, () => testComment('いつも元気もらってます！', { kind: 'superchat', amount: '¥500', author: 'もちもち' })],
      [14.0, () => onSpeech('もちもちさん、スーパーチャットありがとう', false)],
      [15.0, () => onSpeech('もちもちさん、スーパーチャットありがとう、いつも元気もらってますって、うれしい', true)],
      [18.5, () => onSpeech('今日のたこ焼きパーティー楽しみって？', false)],
      [19.2, () => onSpeech('今日のたこ焼きパーティー楽しみって？うん、楽しみ！', true)],
      [23.0, () => testComment('チーズ入れてほしい')],
      [26.0, () => onSpeech('チーズ入れてほしい、いいね入れよう', true)],
      [27.0, () => testComment('声かわいい')],
      [30.0, () => onSpeech('え、声かわいい？ありがとう', true)],
      [33.5, () => { say('デモはここまでです。「声かわいい」のような短いコメントは、まちがいを防ぐため自動では出さず、点線で待たせます。「出す」で出せます。', true); S.tried = true; save(); steps(); }],
    ];
    say('デモを流しています。コメントと話し声は作り物です。', true);
    for (const [t, f] of steps_) setTimeout(f, t * 1000);
  }

  function saveCsv() {
    const HOW = { auto: '自動', button: '候補から', chat: 'チャットから' };
    const head = '時刻,コメント,出し方,取り消し\n';
    // コメントは誰でも書けるので、= + - @ などで始まる物は、表計算ソフトで式として動かないよう先頭に ' を付ける
    const cell = (x) => { let s = String(x); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const body = logRows.map((r) => [clock(r.t), r.text, HOW[r.how] || r.how, r.cancel ? '取り消した' : ''].map(cell).join(',')).join('\n');
    const blob = new Blob(['﻿' + head + body], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `コメ拾いライブの記録_${new Date().toLocaleDateString('sv-SE')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  init();
  window.KomeApp = { eng, link, version: VERSION, testComment, onSpeech, tab };
})();
