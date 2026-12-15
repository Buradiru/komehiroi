/*
 * コメ拾いライブ：配信者が読んだコメントを見つける（ブラウザでも Node でも動く）
 *
 * 配信者の声の文字（話している途中の文字も）と、チャットのコメントを照らし合わせて、
 * 「いま読んだコメント」を見つけます。AIは使いません（費用0円）。
 *
 *   const eng = new KomeEngine({ mode: 'auto' });
 *   eng.addComments([{ id, t, text, author, kind, amount }], now)  → 出来事の配列
 *   eng.speech(text, isFinal, now)                                  → 出来事の配列
 *   出来事：{ type: 'pick'（自動で出す） | 'candidate'（候補：配信者がボタンで出す）, comment, score, by, strength, crowd, echo }
 *
 * 時刻はすべて秒（同じ時計）。t はコメントが打たれた時刻。
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    mode: 'auto',        // 'auto'＝確実な物は自動・迷う物は候補 / 'manual'＝全部候補 / 'all'＝候補も全部自動
    window: 90,          // コメントが打たれてから、この秒のうちに読んだ物を見る
    minLag: 0.8,         // 打たれてからこれより早い読み上げは、読んだのではない
    echoWindow: 45,      // 打たれる前この秒のうちに配信者がもう言っていた言葉は「先に言った言葉」（オウム返しかもしれない）
    minChars: 5,         // ふつうの照らし合わせをするコメントの最小の文字数
    score: 0.7,          // コメントの「2文字ずつの組」が読み上げに入っている割合
    cover: 0.6,          // 言い方が少しちがっても、3文字以上同じ所が合わせてこの割合あれば読んだ
    partialMin: 8,       // この文字数以上の長いコメントは、一部だけ読んだ所も見る
    partialCover: 0.75,
    crowdAt: 3,          // 同じ言葉がこの数以上なら「みんなが打った言葉」
    crowdMin: 4,         // みんなが打った言葉・短いコメントは、この文字数から
    crowdWindow: 30,     // みんなが打った言葉・短いコメントは、打たれてからこの秒のうちに読んだ物だけ
    crowdStrong: 5,      // この数以上がそのまま読まれたら、自動で「×数」のカード
    joinGap: 6,          // 何回かの発話にまたがって読んだ所を見る、発話どうしの間（秒）
    joinMax: 3,
    autoScore: 0.8,      // 自動で出す強さ
    autoMinChars: 7,     // 自動で出すコメントの最小の文字数（短い言葉は、たまたま同じことが多いので候補にする）
    partAuto: 10,        // 長いコメントの一部を、この文字数以上そのまま読んだら自動で出す
    gap: 2.0,            // 自動で出すカードどうしの間（秒）
    sameSec: 8,          // この秒のうちは、同じ言葉のカードを出さない
    keepSpeech: 120,     // 覚えておく発話の秒
    stop: ['かわいい', 'かわいいね', 'ありがとう', 'こんばんは', 'こんにちは', 'おはよう', 'おつかれ', 'おつかれさま', 'おやすみ',
      'たしかに', 'えらい', 'すごい', 'すごいね', 'おいしそう', 'うらやましい', 'なるほど', 'それな', 'はいはい', 'いいね',
      'おめでとう', 'がんばれ', 'かっこいい', 'やったー', 'よかった', 'えぐい', 'やばい', 'ほんとに', 'まじか', 'きたー', 'きた'],
    ng: [],              // 出さない言葉（含まれていたら出さない）
  };

  // ---------------------------------------------------------------- くらべるための文字

  const KATA = /[ァ-ヶ]/g;
  const LAUGH = /(?<![a-z0-9])w+(?![a-z0-9])/g;

  /** くらべる用：全角半角・カタカナひらがな・記号・笑いの w をそろえる */
  function normKey(s) {
    s = String(s || '').normalize('NFKC').toLowerCase();
    s = s.replace(KATA, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
    s = s.replace(/[w草]{2,}/g, 'w').replace(/w+$/, '');
    s = s.replace(/[^\p{L}\p{N}]+/gu, '');
    return s.replace(LAUGH, '');   // 日本語のあいだの笑いの w（「終了ってｗｗｗちょま」）。wktk の w は残す
  }

  function grams(s) {
    const g = new Set();
    if (!s) return g;
    if (s.length < 2) { g.add(s); return g; }
    for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2));
    return g;
  }

  function gscore(g, txtGrams) {
    if (!g.size || !txtGrams.size) return 0;
    let n = 0;
    for (const x of g) if (txtGrams.has(x)) n++;
    return n / g.size;
  }

  /** いちばん長く続けて同じ所の長さ */
  function lcs(a, b) {
    if (!a || !b) return 0;
    let best = 0;
    let prev = new Array(b.length + 1).fill(0);
    for (let i = 0; i < a.length; i++) {
      const cur = new Array(b.length + 1).fill(0);
      for (let j = 1; j <= b.length; j++) {
        if (a[i] === b[j - 1]) {
          cur[j] = prev[j - 1] + 1;
          if (cur[j] > best) best = cur[j];
        }
      }
      prev = cur;
    }
    return best;
  }

  /** 順番どおりに、mn 文字以上続けて同じ所の文字の数（長い所から、左右に分けて探す）。
   *  「めっちゃ再販キボンヌ」と「…チャット欄で再販きぼんぬ…めっちゃ」は順番がちがうので、合わせて6文字だけ */
  function ordCover(a, b, mn) {
    mn = mn || 3;
    let tot = 0;
    const stack = [[0, a.length, 0, b.length]];
    while (stack.length) {
      const [a0, a1, b0, b1] = stack.pop();
      if (a1 - a0 < mn || b1 - b0 < mn) continue;
      let bn = 0, bi = 0, bj = 0;
      let prev = new Array(b1 - b0 + 1).fill(0);
      for (let i = a0; i < a1; i++) {
        const cur = new Array(b1 - b0 + 1).fill(0);
        for (let j = b0; j < b1; j++) {
          if (a[i] === b[j]) {
            const v = prev[j - b0] + 1;
            cur[j - b0 + 1] = v;
            if (v > bn) { bn = v; bi = i - v + 1; bj = j - v + 1; }
          }
        }
        prev = cur;
      }
      if (bn < mn) continue;
      tot += bn;
      stack.push([a0, bi, b0, bj], [bi + bn, a1, bj + bn, b1]);
    }
    return tot;
  }

  /** a の文字のうち、b と mn 文字以上続けて同じ所（長い所から重ならないように）に入る文字の数 */
  function tiles(a, b, mn) {
    mn = mn || 3;
    const ua = new Array(a.length).fill(false), ub = new Array(b.length).fill(false);
    let tot = 0;
    for (let r = 0; r < 16; r++) {
      let bn = 0, bi = 0, bj = 0;
      for (let i = 0; i < a.length; i++) {
        if (ua[i]) continue;
        for (let j = 0; j < b.length; j++) {
          if (ub[j] || a[i] !== b[j]) continue;
          let n = 1;
          while (i + n < a.length && j + n < b.length && !ua[i + n] && !ub[j + n] && a[i + n] === b[j + n]) n++;
          if (n > bn) { bn = n; bi = i; bj = j; }
        }
      }
      if (bn < mn) break;
      for (let q = 0; q < bn; q++) { ua[bi + q] = true; ub[bj + q] = true; }
      tot += bn;
    }
    return tot;
  }

  function sameWords(a, b) {
    if (a.length < 2 || b.length < 2) return false;
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    return s.length >= 4 && l.includes(s);
  }

  // ---------------------------------------------------------------- 本体

  class KomeEngine {
    constructor(opts) {
      this.cfg = Object.assign({}, DEFAULTS, opts || {});
      this.stop = new Set(this.cfg.stop.map(normKey));
      this.ng = (this.cfg.ng || []).map(normKey).filter(Boolean);
      this.comments = [];          // 新しい物が後ろ
      this.byId = new Map();
      this.units = [];             // 言い終わった発話 {id, t0, t1, k, g}
      this.cur = null;             // 話している途中の発話
      this.uid = 0;
      this.fired = new Map();      // コメントの id → 'pick' | 'candidate'
      this.shown = [];             // 出したカード {id, t, k}
      this.lastPick = -1e9;
      this.crowdSeen = new Map();  // みんなが打った言葉 → 最後に出した（候補にした）時刻
    }

    setOptions(opts) {
      Object.assign(this.cfg, opts || {});
      if (opts && opts.stop) this.stop = new Set(this.cfg.stop.map(normKey));
      if (opts && opts.ng) this.ng = (this.cfg.ng || []).map(normKey).filter(Boolean);
    }

    /** コメントを足す。届いたコメントが、もう読まれていた（取りに行くのが遅れた）ときも見つける */
    addComments(list, now) {
      const added = [];
      for (const c0 of list || []) {
        if (!c0 || c0.id == null || this.byId.has(c0.id)) continue;
        const k = normKey(c0.text);
        const c = Object.assign({}, c0, { k, g: grams(k), state: 'new' });
        c.echo = this._echoOf(c);
        c.name = normKey(String(c.author || '').replace(/^@/, ''));
        this.comments.push(c);
        this.byId.set(c.id, c);
        added.push(c);
      }
      this._prune(now);
      if (!added.length) return [];
      const units = this._recentUnits(now, 15);
      const out = [];
      for (const c of added) {
        const m = this._bestFor(c, units, now);
        if (m) out.push(m);
      }
      return this._decide(out, now);
    }

    /** モデレーターが消したコメント */
    deleteComment(id) {
      const c = this.byId.get(id);
      if (c) c.state = 'deleted';
    }

    /** 配信者の声の文字。isFinal＝言い終わった */
    speech(text, isFinal, now) {
      const k = normKey(text);
      if (!this.cur) this.cur = { id: ++this.uid, t0: now, t1: now, k: '', g: new Set() };
      this.cur.k = k;
      this.cur.g = grams(k);
      this.cur.t1 = now;
      const unit = this.cur;
      let out = [];
      if (k.length >= 2) {
        const chain = this._chain(unit);
        const found = [];
        for (const c of this._pool(now)) {
          const m = this._match(c, chain, now, !!isFinal);
          if (m) found.push(m);
        }
        out = this._decide(found, now);
      }
      if (isFinal) {
        if (k) this.units.push(unit);
        this.cur = null;
      }
      return out;
    }

    /** 配信者が候補を出した・消した */
    mark(id, state, now) {
      const c = this.byId.get(id);
      if (!c) return;
      c.state = state;
      if (state === 'shown') {
        this.shown.push({ id, t: now, k: c.k });
        this.lastPick = now;
        this.fired.set(id, 'pick');
      }
    }

    // -------------------------------------------------------------- 中身

    _prune(now) {
      const lim = now - Math.max(this.cfg.window, this.cfg.echoWindow) - 30;
      while (this.comments.length && this.comments[0].t < lim) {
        const c = this.comments.shift();
        this.byId.delete(c.id);
        this.fired.delete(c.id);
      }
      const ul = now - this.cfg.keepSpeech;
      while (this.units.length && this.units[0].t1 < ul) this.units.shift();
      this.shown = this.shown.filter((s) => s.t > now - 60);
    }

    _pool(now) {
      const lo = now - this.cfg.window;
      return this.comments.filter((c) => c.t >= lo && c.state === 'new' && this.fired.get(c.id) !== 'pick');   // 候補のままの物は、自動に上がることもある
    }

    _crowd(k, now) {
      const lo = now - this.cfg.window;
      let n = 0;
      for (const c of this.comments) if (c.t >= lo && c.k === k) n++;
      return n;
    }

    /** 打たれる前に、配信者がもうその言葉を言っていたか */
    _echoOf(c) {
      if (c.k.length < 2) return false;
      const eth = Math.max(0.4, this.cfg.score - 0.15);
      const lo = c.t - this.cfg.echoWindow, hi = c.t + 0.5;
      const all = this.cur ? this.units.concat([this.cur]) : this.units;
      for (const u of all) {
        if (u.t0 > hi || u.t1 < lo) continue;
        if (gscore(c.g, u.g) >= eth) return true;
      }
      return false;
    }

    _recentUnits(now, sec) {
      const lo = now - sec;
      const us = this.units.filter((u) => u.t1 >= lo);
      if (this.cur && this.cur.k) us.push(this.cur);
      return us;
    }

    /** いまの発話と、その前の発話（間が joinGap 秒より短い物）。新しい物が後ろ */
    _chain(unit) {
      const chain = [unit];
      let last = unit;
      for (let i = this.units.length - 1; i >= 0 && chain.length < this.cfg.joinMax; i--) {
        const u = this.units[i];
        if (u === unit) continue;
        if (last.t0 - u.t1 > this.cfg.joinGap) break;
        chain.unshift(u);
        last = u;
      }
      return chain;
    }

    /** 届いたばかりのコメントを、最近の発話の中から照らし合わせる */
    _bestFor(c, units, now) {
      let best = null;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u.t1 < c.t + this.cfg.minLag) continue;
        const chain = [u];
        for (let j = i - 1; j >= 0 && chain.length < this.cfg.joinMax; j--) {
          if (chain[0].t0 - units[j].t1 > this.cfg.joinGap) break;
          chain.unshift(units[j]);
        }
        const m = this._match(c, chain, now, u !== this.cur);
        if (m && (!best || m.score > best.score)) best = m;
      }
      return best;
    }

    /** 1つのコメントと、発話のつながり（最後がいちばん新しい）をくらべる */
    _match(c, chain, now, final) {
      const cfg = this.cfg;
      const k = c.k, L = k.length;
      if (L < 2) return null;
      if (c.state !== 'new') return null;
      if (this.ng.some((w) => w && k.includes(w))) return null;
      const last = chain[chain.length - 1];
      if (last.t1 < c.t + cfg.minLag) return null;   // 打たれる前・打たれた直後に言い終わった発話は、読んだのではない
      if (now - c.t > cfg.window) return null;
      const crowdN = this._crowd(k, now);
      const crowd = crowdN >= cfg.crowdAt;
      const byText = L >= cfg.minChars && !crowd;
      const byCrowd = !byText && L >= cfg.crowdMin && !this.stop.has(k) && !/^([0-9]+|(.)\2*)$/u.test(k);
      let res = null;
      if (byText) {
        res = this._textScore(c, chain);
      } else if (byCrowd && now - c.t <= cfg.crowdWindow) {
        const t1 = last.k;
        if (t1.includes(k)) res = { score: 0.72, by: 'crowd', nj: 1, cover: L / Math.max(L, t1.length), at: last.t0 };
        else if (chain.length > 1 && chain[chain.length - 2].t1 >= c.t) {
          const prev = chain[chain.length - 2];
          const t2 = prev.k + last.k;
          if (t2.includes(k) && !prev.k.includes(k)) res = { score: 0.72, by: 'crowd', nj: 2, cover: L / Math.max(L, t2.length), at: prev.t0 };
        }
      }
      // 名前を呼んだ（スーパーチャットのお礼など）
      if (c.name && c.name.length >= 3 && !/^[a-z0-9]+$/.test(c.name) && last.k.includes(c.name)) {
        if (!res || res.score < 1) res = { score: 1.0, by: 'name', nj: 1, cover: 1, at: last.t0 };
      }
      if (!res || res.score < cfg.score - 1e-9) return null;
      const echo = !!c.echo && res.by !== 'name';
      if (echo && res.by === 'crowd' && !crowd) return null;   // 短いコメントで、配信者が先に言った言葉：たまたま同じ（「めっちゃ！？」）
      let strength = 'mid';
      if (res.by === 'text' && res.score >= cfg.autoScore && res.lcOk && !echo && L >= cfg.autoMinChars) strength = 'high';
      if (res.by === 'part' && res.lcOk && !echo) strength = 'high';
      if (res.by === 'name' && (c.kind === 'superchat' || c.kind === 'supersticker' || c.kind === 'member')) strength = 'high';
      if (res.by === 'crowd' && crowdN >= cfg.crowdStrong && res.cover >= 0.5 && final) strength = 'high';   // 言い終わってから（同じ発話で、もっとはっきり読んだコメントを先に）
      return { comment: c, score: Math.round(res.score * 100) / 100, by: res.by, strength, crowd: crowd ? crowdN : 0,
        echo, nj: res.nj, ago: Math.round((now - c.t) * 10) / 10, utter: last.k, at: res.at != null ? res.at : last.t0 };
    }

    _textScore(c, chain) {
      const cfg = this.cfg, k = c.k, g = c.g;
      let best = null;
      // 読み始めがどの発話か：いちばん新しい発話から、前の発話を足していく
      for (let s = chain.length - 1; s >= 0; s--) {
        const first = chain[s];
        if (first.t0 < c.t + cfg.minLag - 0.3) break;   // コメントが打たれる前から話していた発話から、読み始めたのではない
        const own = gscore(g, first.g);
        if (own <= 0) continue;
        let txt = '';
        let ok = true;
        for (let i = s; i < chain.length; i++) {
          if (i > s && lcs(k, chain[i].k) < 4) { ok = false; break; }   // 足す発話にも、コメントと4文字以上同じ所があること
          txt += chain[i].k;
        }
        if (!ok) continue;
        const nj = chain.length - s;
        if (nj > 1 && own < 0.15 && lcs(k, first.k) < 3) continue;
        const sc = gscore(g, grams(txt));
        if (sc >= cfg.score) {
          const lc = lcs(k, txt);
          const lcOk = lc >= Math.min(k.length, 6) || tiles(k, txt) >= 0.8 * k.length;
          if (lc >= 4 && (lc >= 0.5 * k.length || tiles(k, txt) >= cfg.cover * k.length)) {
            const whole = lc >= 0.8 * k.length || ordCover(k, txt, 3) >= 0.75 * k.length;   // コメントのほとんどを、順番どおりに読んだ
            const strong = whole && (nj === 1 || (nj === 2 && k.length >= 10 && lcs(k, first.k) >= 4) || k.length >= 15);
            const r = { score: sc, by: 'text', nj, lcOk: strong, rank: sc - 0.06 * (nj - 1), at: first.t0 };
            if (!best || r.rank > best.rank + 0.05 || (r.lcOk && !best.lcOk && r.rank >= best.rank - 0.05)) best = r;
            if (strong || nj > 1) continue;   // はっきり読んだ。弱いときは、一部だけ読んだかも見る
          }
        }
        // 長いコメントの一部だけ読んだ
        if (k.length >= cfg.partialMin && nj === 1 && first.k.length >= 6 && first.g.size) {
          let n = 0;
          for (const x of first.g) if (g.has(x)) n++;
          const lcv = n / first.g.size;
          if (lcv >= 0.5) {
            const lc1 = lcs(k, first.k);
            if ((lcv >= cfg.partialCover && lc1 >= 6) || lc1 >= 8) {
              const r = { score: cfg.score + 0.02, by: 'part', nj: 1, lcOk: lc1 >= cfg.partAuto && lcv >= cfg.partialCover,
                rank: cfg.score + 0.02 - 0.1, at: first.t0 };
              if (!best || r.rank > best.rank + 0.05 || (r.lcOk && !best.lcOk)) best = r;
            }
          }
        }
      }
      return best;
    }

    /** 見つけた物を、出す（pick）・候補（candidate）に分ける */
    _decide(found, now) {
      const cfg = this.cfg;
      const order = { high: 0, mid: 1 };
      found.sort((a, b) => (order[a.strength] - order[b.strength]) || (b.score - a.score) || (a.ago - b.ago));
      const out = [];
      for (const m of found) {
        const c = m.comment;
        const prev = this.fired.get(c.id);
        if (prev === 'pick') continue;
        if (m.by === 'crowd') {   // みんなが打った言葉は、言葉ごとに1つ（同じ言葉のコメントは、まとめて「×数」）
          const seen = this.crowdSeen.get(c.k);
          if (seen && seen.t > now - 20 && (seen.type === 'pick' || m.strength !== 'high' || cfg.mode !== 'auto')) continue;
        }
        if (this.shown.some((s) => now - s.t < cfg.sameSec && sameWords(s.k, c.k))) continue;   // さっき出したカードと同じ言葉
        let auto = cfg.mode === 'all' || (cfg.mode === 'auto' && m.strength === 'high');
        if (auto && now - this.lastPick < cfg.gap) auto = false;   // 続けざまのときは候補にまわす
        if (auto) {
          this.fired.set(c.id, 'pick');
          this.shown.push({ id: c.id, t: now, k: c.k });
          this.lastPick = now;
          c.state = 'shown';
          if (m.by === 'crowd') this.crowdSeen.set(c.k, { t: now, type: 'pick' });
          out.push(Object.assign({ type: 'pick', t: now }, m));
        } else if (!prev) {
          this.fired.set(c.id, 'candidate');
          if (m.by === 'crowd') this.crowdSeen.set(c.k, { t: now, type: 'candidate' });
          out.push(Object.assign({ type: 'candidate', t: now }, m));
        }
      }
      return out;
    }
  }

  const api = { KomeEngine, normKey, grams, gscore, lcs, ordCover, tiles, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Kome = Object.assign(root.Kome || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);
