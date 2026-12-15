/*
 * コメ拾いライブ：操作画面と、OBS に出す画面をつなぐ
 *
 *  ・OBS WebSocket（OBS 28 から最初から入っている。ツール → WebSocket サーバー設定）の
 *    BroadcastCustomEvent で、操作画面（Chrome）→ OBS のブラウザソースへ知らせる。インストール不要。
 *  ・同じブラウザの中（プレビューの窓）には BroadcastChannel でも知らせる。
 *  送る中身には app: 'komehiroi' を付け、ほかの道具の知らせとまざらないようにする。
 */
(function (root) {
  'use strict';
  const APP = 'komehiroi';

  // ---------------------------------------------------------------- SHA-256（crypto.subtle が使えないときの予備）
  function sha256Bytes(bytes) {
    const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
      0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb,
      0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f,
      0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const l = bytes.length, n = ((l + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(n);
    m.set(bytes); m[l] = 0x80;
    const bits = l * 8;
    for (let i = 0; i < 8; i++) m[n - 1 - i] = Math.floor(bits / Math.pow(2, 8 * i)) & 0xff;
    const W = new Uint32Array(64);
    const r = (x, s) => (x >>> s) | (x << (32 - s));
    for (let o = 0; o < n; o += 64) {
      for (let i = 0; i < 16; i++) W[i] = (m[o + 4 * i] << 24) | (m[o + 4 * i + 1] << 16) | (m[o + 4 * i + 2] << 8) | m[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = r(W[i - 15], 7) ^ r(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = r(W[i - 2], 17) ^ r(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
        const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = (H[i] >>> 16) & 0xff; out[4 * i + 2] = (H[i] >>> 8) & 0xff; out[4 * i + 3] = H[i] & 0xff; }
    return out;
  }

  async function sha256b64(text) {
    const data = new TextEncoder().encode(text);
    let bytes;
    try {
      bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    } catch (e) {
      bytes = sha256Bytes(data);
    }
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }

  /** OBS WebSocket（v5）の合言葉の答え */
  async function obsAuth(password, salt, challenge) {
    const secret = await sha256b64(password + salt);
    return sha256b64(secret + challenge);
  }

  // ---------------------------------------------------------------- OBS WebSocket

  class ObsLink {
    constructor(opts) {
      this.host = (opts && opts.host) || '127.0.0.1';
      this.port = (opts && opts.port) || 4455;
      this.password = (opts && opts.password) || '';
      this.onEvent = (opts && opts.onEvent) || (() => {});
      this.onState = (opts && opts.onState) || (() => {});
      this.ws = null;
      this.ready = false;
      this.want = false;
      this.retry = 0;
      this.n = 0;
      this.timer = null;
    }

    connect() {
      this.want = true;
      this._open();
    }

    close() {
      this.want = false;
      clearTimeout(this.timer);
      if (this.ws) try { this.ws.close(); } catch (e) { /* なし */ }
      this.ws = null;
      this.ready = false;
      this.onState('off', '');
    }

    _open() {
      clearTimeout(this.timer);
      let ws;
      try {
        ws = new WebSocket(`ws://${this.host}:${this.port}`, 'obswebsocket.json');
      } catch (e) {
        this.onState('error', 'OBS につなげませんでした');
        return this._later();
      }
      this.ws = ws;
      this.onState('connecting', '');
      ws.onmessage = async (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        const d = msg.d || {};
        if (msg.op === 0) {   // Hello
          const ident = { rpcVersion: 1, eventSubscriptions: 1 };   // 1＝General（CustomEvent を受け取る）
          this.noAuth = !d.authentication;   // OBS 側でパスワード（認証）が切られている
          if (d.authentication) {
            if (!this.password) { this.onState('error', 'OBS の WebSocket のパスワードを入れてください'); this.want = false; ws.close(); return; }
            ident.authentication = await obsAuth(this.password, d.authentication.salt, d.authentication.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d: ident }));
        } else if (msg.op === 2) {   // Identified
          this.ready = true;
          this.retry = 0;
          this.onState('ok', this.noAuth ? 'OBS とつながりました（パスワードがかかっていません）' : 'OBS とつながりました');
        } else if (msg.op === 5) {   // Event
          if (d.eventType === 'CustomEvent' && d.eventData && d.eventData.app === APP) this.onEvent(d.eventData);
        }
      };
      ws.onclose = (ev) => {
        this.ready = false;
        if (ev && ev.code === 4009) {   // 合言葉がちがう
          this.want = false;
          this.onState('error', 'OBS の WebSocket のパスワードがちがいます');
          return;
        }
        if (this.want) { this.onState('connecting', 'OBS を待っています'); this._later(); } else this.onState('off', '');
      };
      ws.onerror = () => { /* onclose で扱う */ };
    }

    _later() {
      if (!this.want) return;
      this.retry = Math.min(this.retry + 1, 6);
      this.timer = setTimeout(() => this._open(), 1000 * Math.min(10, 2 ** (this.retry - 1)));
    }

    send(data) {
      if (!this.ready || !this.ws) return false;
      const payload = Object.assign({ app: APP }, data);
      this.ws.send(JSON.stringify({ op: 6, d: { requestType: 'BroadcastCustomEvent', requestId: 'k' + (++this.n), requestData: { eventData: payload } } }));
      return true;
    }
  }

  // ---------------------------------------------------------------- まとめ：OBS と、同じブラウザの窓の両方へ

  class Link {
    constructor(opts) {
      this.onEvent = (opts && opts.onEvent) || (() => {});
      this.onState = (opts && opts.onState) || (() => {});
      this.obs = null;
      this.bc = null;
      this.wins = [];   // 開いたプレビューの窓（postMessage で知らせる。file:// で開いたときも届く）
      try {
        this.bc = new BroadcastChannel(APP);
        this.bc.onmessage = (ev) => { if (ev.data && ev.data.app === APP) this.onEvent(ev.data); };
      } catch (e) { this.bc = null; }
    }

    useObs(opts) {
      if (this.obs) this.obs.close();
      this.obs = null;
      if (!opts) return;
      this.obs = new ObsLink(Object.assign({}, opts, { onEvent: (d) => this.onEvent(d), onState: (s, m) => this.onState(s, m) }));
      this.obs.connect();
    }

    addWindow(w) {
      if (w && !this.wins.includes(w)) this.wins.push(w);
    }

    send(data) {
      const payload = Object.assign({ app: APP }, data);
      this.wins = this.wins.filter((w) => w && !w.closed);
      let viaWin = false;
      for (const w of this.wins) { try { w.postMessage(payload, '*'); viaWin = true; } catch (e) { /* なし */ } }
      if (this.bc && !viaWin) try { this.bc.postMessage(payload); } catch (e) { /* なし */ }
      return this.obs ? this.obs.send(payload) : false;
    }
  }

  const api = { Link, ObsLink, obsAuth, sha256b64, sha256Bytes, APP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Kome = Object.assign(root.Kome || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);
