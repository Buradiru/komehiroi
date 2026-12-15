/*
 * コメ拾いライブ：裏にあるタブでも遅れにくいタイマー
 *   ブラウザは、見えていないタブのタイマーを「1分に1回」まで遅らせることがある（配信中は OBS が前にあるので、操作画面は裏になりがち）。
 *   Worker の中のタイマーはこの遅らせを受けにくいので、チャットを読みに行く・音声認識を始め直すタイマーはこちらを使う。
 */
(function (root) {
  'use strict';
  let w = null, n = 0;
  const fns = new Map();   // id → { fn, ms }
  function fallback(fn, ms) { const h = setTimeout(fn, ms); return () => clearTimeout(h); }
  try {
    const src = 'const t=new Map();onmessage=(e)=>{const d=e.data;if(d.c){clearTimeout(t.get(d.id));t.delete(d.id);return}' +
      't.set(d.id,setTimeout(()=>{t.delete(d.id);postMessage(d.id)},d.ms))}';
    w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = (e) => { const x = fns.get(e.data); fns.delete(e.data); if (x) x.fn(); };
    w.onerror = () => {   // Worker が使えないときは、ふつうのタイマーにもどす
      w = null;
      for (const x of fns.values()) setTimeout(x.fn, x.ms);
      fns.clear();
    };
  } catch (e) { w = null; }

  function later(fn, ms) {
    if (!w) return fallback(fn, ms);
    const id = ++n;
    fns.set(id, { fn, ms });
    try { w.postMessage({ id, ms }); } catch (e) { fns.delete(id); return fallback(fn, ms); }
    return () => { fns.delete(id); try { if (w) w.postMessage({ id, c: 1 }); } catch (e) { /* なし */ } };
  }

  root.Kome = Object.assign(root.Kome || {}, { later });
})(typeof window !== 'undefined' ? window : globalThis);
