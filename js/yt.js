/*
 * コメ拾いライブ：YouTube のライブのチャットを受け取る（YouTube Data API・無料の範囲）
 *   APIキーだけで、公開のライブのチャットを読む（ログインは要らない）。
 *   1回取りに行くと5ユニット。1日の上限（ふつう1万ユニット）を見ながら、間をあけて取りに行く。
 */
(function (root) {
  'use strict';
  const BASE = 'https://www.googleapis.com/youtube/v3';
  // 裏のタブでも遅れにくいタイマー（js/timer.js）。なければふつうのタイマー
  const later = (fn, ms) => (root.Kome && root.Kome.later ? root.Kome.later(fn, ms) : ((h) => () => clearTimeout(h))(setTimeout(fn, ms)));

  /** ライブのURL・動画のID → 動画のID */
  function videoId(s) {
    s = String(s || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    try {
      const u = new URL(s);
      if (u.hostname === 'youtu.be') return u.pathname.slice(1, 12);
      const v = u.searchParams.get('v');
      if (v) return v.slice(0, 11);
      const m = u.pathname.match(/\/(?:live|shorts|embed|video)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    } catch (e) { /* URLではない */ }
    const m2 = s.match(/([A-Za-z0-9_-]{11})/);
    return m2 ? m2[1] : '';
  }

  const KINDS = new Set(['textMessageEvent', 'superChatEvent', 'superStickerEvent', 'newSponsorEvent', 'memberMilestoneChatEvent',
    'membershipGiftingEvent', 'giftMembershipReceivedEvent']);

  function kindOf(t) {
    if (t === 'superChatEvent') return 'superchat';
    if (t === 'superStickerEvent') return 'supersticker';
    if (t === 'newSponsorEvent' || t === 'memberMilestoneChatEvent' || t === 'membershipGiftingEvent' || t === 'giftMembershipReceivedEvent') return 'member';
    return 'chat';
  }

  class YtChat {
    constructor(opts) {
      this.key = (opts && opts.apiKey) || '';
      this.minPoll = (opts && opts.minPoll) || 3000;
      this.onMessages = (opts && opts.onMessages) || (() => {});
      this.onDeleted = (opts && opts.onDeleted) || (() => {});
      this.onBanned = (opts && opts.onBanned) || (() => {});
      this.onState = (opts && opts.onState) || (() => {});
      this.units = 0;
      this.running = false;
      this.timer = null;
      this.skew = null;     // 届いた時刻 − 打たれた時刻 のいちばん小さい物（PCの時計とのずれ）
      this.first = true;
      this.title = '';
    }

    async _get(path, params) {
      const q = new URLSearchParams(Object.assign({}, params, { key: this.key }));
      const r = await fetch(`${BASE}/${path}?${q}`);
      let j = null;
      try { j = await r.json(); } catch (e) { /* なし */ }
      if (!r.ok) {
        const reason = j && j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason || '';
        const msg = j && j.error && j.error.message || ('HTTP ' + r.status);
        const err = new Error(msg);
        err.reason = reason;
        err.status = r.status;
        throw err;
      }
      return j;
    }

    async start(urlOrId) {
      const id = videoId(urlOrId);
      if (!id) { this.onState('error', 'ライブのURLから動画のIDを読み取れませんでした'); return false; }
      if (!this.key) { this.onState('error', 'YouTube のAPIキーを入れてください（はじめての設定）'); return false; }
      this.onState('connecting', 'ライブを探しています');
      let v;
      try {
        v = await this._get('videos', { part: 'snippet,liveStreamingDetails', id });
        this.units += 1;
      } catch (e) {
        this.onState('error', this._why(e));
        return false;
      }
      const it = v.items && v.items[0];
      const chatId = it && it.liveStreamingDetails && it.liveStreamingDetails.activeLiveChatId;
      this.title = it && it.snippet && it.snippet.title || '';
      if (!it) { this.onState('error', '動画が見つかりませんでした（URLを確かめてください）'); return false; }
      if (!chatId) { this.onState('error', 'このライブのチャットが見つかりません（配信中で、チャットがオンのライブか確かめてください）'); return false; }
      this.chatId = chatId;
      this.page = '';
      this.running = true;
      this.first = true;
      this.onState('ok', 'チャットを受け取っています');
      this._poll();
      return true;
    }

    stop() {
      this.running = false;
      if (this.cancel) this.cancel();
      this.onState('off', '');
    }

    async _poll() {
      if (!this.running) return;
      let wait = this.minPoll;
      try {
        const p = { liveChatId: this.chatId, part: 'snippet,authorDetails', maxResults: 200, profileImageSize: 16 };
        if (this.page) p.pageToken = this.page;
        const j = await this._get('liveChat/messages', p);
        this.units += 5;
        if (this.bad) { this.bad = false; this.onState('ok', 'チャットを受け取っています'); }   // 一時的なエラーから戻った
        this.page = j.nextPageToken || this.page;
        wait = Math.max(this.minPoll, Number(j.pollingIntervalMillis) || 0);
        const now = Date.now() / 1000;
        const out = [];
        for (const it of j.items || []) {
          const sn = it.snippet || {}, au = it.authorDetails || {};
          if (sn.type === 'messageDeletedEvent') { const d = sn.messageDeletedDetails; if (d) this.onDeleted(d.deletedMessageId); continue; }
          if (sn.type === 'userBannedEvent') {   // ブロック（タイムアウト・追放）された人のコメントは消す
            const b = sn.userBannedDetails && sn.userBannedDetails.bannedUserDetails;
            if (b && b.channelId) this.onBanned(b.channelId);
            continue;
          }
          if (!KINDS.has(sn.type)) continue;   // コメント以外の知らせ（チャット終了・アンケート・消えたコメントの跡など）は使わない
          const text = sn.displayMessage || (sn.textMessageDetails && sn.textMessageDetails.messageText) ||
            (sn.superChatDetails && sn.superChatDetails.userComment) || '';
          const pub = Date.parse(sn.publishedAt) / 1000;
          if (!isFinite(pub)) continue;
          const lag = now - pub;
          if (!this.first && (this.skew === null || lag < this.skew)) this.skew = lag;
          const amount = sn.superChatDetails && sn.superChatDetails.amountDisplayString ||
            sn.superStickerDetails && sn.superStickerDetails.amountDisplayString || '';
          out.push({ id: it.id, pub, text, author: au.displayName || '', cid: au.channelId || sn.authorChannelId || '', kind: kindOf(sn.type), amount, old: this.first,
            owner: !!au.isChatOwner, mod: !!au.isChatModerator });
        }
        const sk = this.skew === null ? 1.0 : Math.max(0, this.skew - 0.3);
        for (const m of out) m.t = Math.min(now, m.pub + sk);   // PCの時計での、打たれた時刻
        if (out.length) this.onMessages(out, now, this.first);
        this.first = false;
        if (j.offlineAt) { this.running = false; this.onState('off', 'ライブが終わりました'); return; }
      } catch (e) {
        const why = this._why(e);
        if (e.reason === 'liveChatEnded' || e.reason === 'liveChatNotFound' || e.reason === 'quotaExceeded' || e.reason === 'keyInvalid' ||
            e.reason === 'liveChatDisabled' || e.status === 403 && e.reason === 'forbidden') {
          this.running = false;
          this.onState('error', why);
          return;
        }
        this.bad = true;
        this.onState('error', why);
        wait = Math.max(wait, 8000);
      }
      if (this.running) this.cancel = later(() => this._poll(), wait);
    }

    _why(e) {
      const r = e && e.reason || '';
      if (r === 'quotaExceeded' || r === 'dailyLimitExceeded') return 'YouTube APIの今日の上限に達しました（日本時間の夕方4〜5時に戻ります）';
      if (r === 'keyInvalid' || r === 'badRequest' && /key/i.test(e.message)) return 'YouTube のAPIキーがちがいます';
      if (r === 'accessNotConfigured' || /has not been used|is disabled/i.test(e.message || '')) return 'APIキーのプロジェクトで「YouTube Data API v3」を有効にしてください';
      if (r === 'liveChatEnded') return 'ライブのチャットが終わりました';
      if (r === 'liveChatDisabled') return 'このライブはチャットがオフです';
      if (r === 'liveChatNotFound') return 'ライブのチャットが見つかりません';
      if (r === 'rateLimitExceeded') return '取りに行くのが早すぎました（少し待ちます）';
      if (e && e.name === 'TypeError') return 'YouTube につながりません（インターネットを確かめてください）';
      return 'チャットを受け取れませんでした：' + (e && e.message || e);
    }
  }

  root.Kome = Object.assign(root.Kome || {}, { YtChat, videoId });
})(typeof window !== 'undefined' ? window : globalThis);
