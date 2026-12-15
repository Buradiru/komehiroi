/*
 * コメ拾いライブ：配信者の声を文字にする（ブラウザの音声認識 Web Speech API・無料）
 *   Chrome・Edge で動く。止まったら自動で始め直す。
 *   入り口：マイク（ふつう）／音声トラック（音声ファイルでの試し・別のマイク・タブの音）
 */
(function (root) {
  'use strict';
  const R = root.SpeechRecognition || root.webkitSpeechRecognition;
  // 裏のタブでも遅れにくいタイマー（js/timer.js）。なければふつうのタイマー
  const later = (fn, ms) => (root.Kome && root.Kome.later ? root.Kome.later(fn, ms) : ((h) => () => clearTimeout(h))(setTimeout(fn, ms)));

  function supported() {
    return !!R;
  }

  /** 音声トラックを渡せるか（Chrome・Edge 135 から） */
  function trackSupported() {
    if (!R) return false;
    try { return R.prototype.start.length >= 1 || /Chrome\/(\d+)/.test(navigator.userAgent) && Number(RegExp.$1) >= 135; } catch (e) { return false; }
  }

  /** PCの中だけで文字にする（音を外に送らない）モードが日本語で使えるか */
  async function localAvailability(lang) {
    if (!R || typeof R.available !== 'function') return 'unsupported';
    try { return await R.available({ langs: [lang || 'ja-JP'], processLocally: true }); } catch (e) { return 'unsupported'; }
  }

  async function installLocal(lang) {
    if (!R || typeof R.install !== 'function') return false;
    try { return await R.install({ langs: [lang || 'ja-JP'], processLocally: true }); } catch (e) { return false; }
  }

  class Asr {
    constructor(opts) {
      this.lang = (opts && opts.lang) || 'ja-JP';
      this.local = !!(opts && opts.local);
      this.onText = (opts && opts.onText) || (() => {});
      this.onState = (opts && opts.onState) || (() => {});
      this.rec = null;
      this.running = false;
      this.track = null;
      this.fails = 0;
      this.timer = null;
    }

    async start(track) {
      if (!R) { this.onState('error', 'このブラウザは音声認識に対応していません（Chrome か Edge で開いてください）'); return false; }
      this.track = track || null;
      this.running = true;
      this.fails = 0;
      this._make();
      return true;
    }

    stop() {
      this.running = false;
      if (this.cancel) this.cancel();
      if (this.rec) try { this.rec.abort(); } catch (e) { /* なし */ }
      this.rec = null;
      this.onState('off', '');
    }

    _make() {
      const rec = new R();
      rec.lang = this.lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      if (this.local && 'processLocally' in rec) rec.processLocally = true;
      rec.onstart = () => { this.onState('listening', '聞いています'); };
      rec.onresult = (ev) => {
        this.fails = 0;
        let interim = '';   // 決まっていない部分は、いくつかに分かれて来ることがあるので、つなげて1つにして渡す
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          const text = r[0] && r[0].transcript || '';
          if (!text) continue;
          if (r.isFinal) this.onText(text, true);
          else interim += text;
        }
        if (interim) this.onText(interim, false);
      };
      rec.onerror = (ev) => {
        const e = ev.error;
        if (e === 'no-speech' || e === 'aborted') return;
        if (e === 'not-allowed' || e === 'service-not-allowed') { this.running = false; this.onState('error', 'マイクを使う許可がありません（アドレスバーの左のアイコンから許可してください）'); return; }
        if (e === 'audio-capture') { this.fails++; this.onState('error', 'マイクが見つかりません'); return; }
        if (e === 'language-not-supported') { this.running = false; this.onState('error', 'この言語の音声認識が使えません'); return; }
        if (e === 'network') { this.fails++; this.onState('error', '音声認識のサーバーにつながりません（インターネットを確かめてください）'); return; }
        this.fails++;
        this.onState('error', '音声認識が止まりました：' + e);
      };
      rec.onend = () => {
        if (!this.running) return;
        if (!this.fails) { this._make(); return; }   // ふつうに止まったときは、すぐ始め直す（タイマーを待たない）
        const wait = Math.min(5000, 150 * Math.pow(2, Math.min(this.fails, 5)));   // 失敗が続くときは少し待つ
        this.cancel = later(() => { if (this.running) this._make(); }, wait);
      };
      this.rec = rec;
      try {
        if (this.track && this.track.readyState === 'live') rec.start(this.track);
        else rec.start();
      } catch (e) {
        this.fails++;
        this.onState('error', '音声認識を始められませんでした：' + (e && e.message || e));
        if (this.running) this.cancel = later(() => this._make(), 1000);
      }
    }
  }

  /** 音声ファイルを再生せずに（スピーカーから音を出さずに）音声トラックにする。試し用 */
  async function fileTrack(file, onEnd) {
    const AC = root.AudioContext || root.webkitAudioContext;
    const ctx = new AC();
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest);
    src.onended = () => { if (onEnd) onEnd(); setTimeout(() => ctx.close(), 500); };
    await ctx.resume();
    src.start();
    return { track: dest.stream.getAudioTracks()[0], duration: buf.duration, stop: () => { try { src.stop(); } catch (e) { /* なし */ } } };
  }

  /** マイクの一覧（名前は許可のあとに出る） */
  async function micList() {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices();
      return ds.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || 'マイク' }));
    } catch (e) { return []; }
  }

  async function micTrack(deviceId) {
    const st = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
    return st.getAudioTracks()[0];
  }

  root.Kome = Object.assign(root.Kome || {}, { Asr, asrSupported: supported, asrTrackSupported: trackSupported, asrLocal: localAvailability,
    asrInstallLocal: installLocal, fileTrack, micList, micTrack });
})(typeof window !== 'undefined' ? window : globalThis);
