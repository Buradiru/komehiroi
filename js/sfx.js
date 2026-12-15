/*
 * コメ拾いライブ：効果音（音の素材は使わず、ブラウザの中で作る。だれでも自由に使える）
 *   glow：キラーン（コメントが光る）／ fly：ヒュッ（頭の横へ飛ぶ）／ land：ポンッ（カードになる）
 */
(function (root) {
  'use strict';
  let ctx = null;
  let noise = null;

  function ac() {
    if (!ctx) {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function noiseBuf(c) {
    if (noise) return noise;
    const len = Math.floor(c.sampleRate * 0.6);
    noise = c.createBuffer(1, len, c.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return noise;
  }

  function env(c, g, t0, peak, attack, decay) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  }

  /** キラーン：高い2つの音と、きらめき */
  function glow(vol) {
    const c = ac();
    if (!c) return;
    const t = c.currentTime + 0.01;
    const out = c.createGain();
    out.gain.value = vol;
    out.connect(c.destination);
    [[1568, 0.0], [2349, 0.05], [3136, 0.11]].forEach(([f, d]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f, t + d);
      o.frequency.exponentialRampToValueAtTime(f * 1.015, t + d + 0.5);
      env(c, g, t + d, 0.32, 0.008, 0.55);
      o.connect(g).connect(out);
      o.start(t + d);
      o.stop(t + d + 0.7);
    });
    const s = c.createBufferSource(), hp = c.createBiquadFilter(), g = c.createGain();
    s.buffer = noiseBuf(c);
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    env(c, g, t, 0.08, 0.01, 0.35);
    s.connect(hp).connect(g).connect(out);
    s.start(t);
    s.stop(t + 0.45);
  }

  /** ヒュッ：すばやく上がる風の音 */
  function fly(vol) {
    const c = ac();
    if (!c) return;
    const t = c.currentTime + 0.01;
    const s = c.createBufferSource(), bp = c.createBiquadFilter(), g = c.createGain();
    s.buffer = noiseBuf(c);
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(700, t);
    bp.frequency.exponentialRampToValueAtTime(4200, t + 0.32);
    env(c, g, t, 0.55 * vol, 0.06, 0.3);
    s.connect(bp).connect(g).connect(c.destination);
    s.start(t);
    s.stop(t + 0.45);
  }

  /** ポンッ：短く下がる丸い音 */
  function land(vol) {
    const c = ac();
    if (!c) return;
    const t = c.currentTime + 0.01;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, t);
    o.frequency.exponentialRampToValueAtTime(330, t + 0.12);
    env(c, g, t, 0.6 * vol, 0.004, 0.2);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.3);
    const o2 = c.createOscillator(), g2 = c.createGain();
    o2.type = 'triangle';
    o2.frequency.setValueAtTime(1320, t);
    env(c, g2, t, 0.18 * vol, 0.002, 0.08);
    o2.connect(g2).connect(c.destination);
    o2.start(t);
    o2.stop(t + 0.15);
  }

  const api = { glow, fly, land, unlock: ac };
  root.Kome = Object.assign(root.Kome || {}, { sfx: api });
})(typeof window !== 'undefined' ? window : globalThis);
