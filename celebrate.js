/* 完了演出。
   ADHDの報酬系に即時フィードバックを返すのが目的。
   ただし感覚過敏に配慮し、音はトグル可・モーション低減設定を尊重する。 */

window.IK = window.IK || {};

(function (IK) {
  "use strict";

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  IK.soundEnabled = function () {
    return localStorage.getItem("ik-sound") !== "off";
  };
  IK.toggleSound = function () {
    const next = IK.soundEnabled() ? "off" : "on";
    localStorage.setItem("ik-sound", next);
    return next === "on";
  };

  let ctx = null;
  function audio() {
    if (ctx === null) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = AC ? new AC() : false;
    }
    if (ctx && ctx.state === "suspended") ctx.resume();
    return ctx || null;
  }

  /* 音声ファイルを同梱せず、その場で合成する。 */
  function tone(freq, startOffset, duration, peak) {
    const ac = audio();
    if (!ac) return;
    const t0 = ac.currentTime + startOffset;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  /* 完了音: C5 → E5 → G5 の上昇。短く、耳に痛くない音量で。 */
  IK.playDone = function () {
    if (!IK.soundEnabled()) return;
    tone(523.25, 0.0, 0.18, 0.16);
    tone(659.25, 0.06, 0.18, 0.15);
    tone(783.99, 0.12, 0.34, 0.14);
  };

  /* 目標時間に達したときの合図。完了音より柔らかく、下降させない。 */
  IK.playChime = function () {
    if (!IK.soundEnabled()) return;
    tone(587.33, 0.0, 0.5, 0.09);
    tone(880.0, 0.08, 0.5, 0.06);
  };

  IK.particles = function (originEl) {
    if (reduced) return;
    const rect = originEl
      ? originEl.getBoundingClientRect()
      : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    /* 色は CSS 変数から取る。パレットを差し替えても演出だけ取り残されない。
       ライト/ダークの切り替えにもそのまま追従する。 */
    const css = getComputedStyle(document.documentElement);
    const colors = ["--accent", "--done", "--text"].map((v) =>
      css.getPropertyValue(v).trim()
    );

    for (let i = 0; i < 22; i++) {
      const p = document.createElement("div");
      p.className = "particle";
      p.style.left = cx + "px";
      p.style.top = cy + "px";
      p.style.background = colors[i % colors.length];
      document.body.appendChild(p);

      const angle = (Math.PI * 2 * i) / 22 + Math.random() * 0.4;
      const dist = 70 + Math.random() * 110;
      p.animate(
        [
          { transform: "translate(-50%,-50%) scale(1)", opacity: 1 },
          {
            transform:
              "translate(" +
              (Math.cos(angle) * dist - 50) +
              "%," +
              (Math.sin(angle) * dist + 40 - 50) +
              "%) scale(0.2)",
            opacity: 0,
          },
        ],
        { duration: 620 + Math.random() * 220, easing: "cubic-bezier(.2,.7,.3,1)" }
      ).onfinish = function () {
        p.remove();
      };
    }
  };

  IK.celebrate = function (originEl) {
    IK.playDone();
    IK.particles(originEl);
  };
})(window.IK);
