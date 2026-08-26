/* 演出。
 *
 * ADHDの報酬系に即時フィードバックを返すのが目的。ただし2つ守る。
 *
 *   1. 段階を分ける。全部を派手にすると何も特別でなくなる。
 *        小 = 書き捨てた        … 頭から出せた。最も強化したい行動
 *        中 = 1つ片付けた
 *        大 = 今日の3つが空になった … このアプリの勝ち条件。1日1回だけ
 *   2. 感覚過敏に配慮する。音はトグル可、モーション低減設定は尊重。
 *      ただし低減時も「無反応」にはしない（一瞬の発色で返す）。
 *
 * 音源ファイルは持たない。全部その場で合成する。
 */

window.IK = window.IK || {};

(function (IK) {
  "use strict";

  const reduced = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  IK.soundEnabled = function () {
    return localStorage.getItem("ik-sound") !== "off";
  };
  IK.toggleSound = function () {
    const next = IK.soundEnabled() ? "off" : "on";
    localStorage.setItem("ik-sound", next);
    return next === "on";
  };

  // ------------------------------------------------------------------ 音

  let ctx = null;
  function audio() {
    if (ctx === null) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = AC ? new AC() : false;
    }
    if (ctx && ctx.state === "suspended") ctx.resume();
    return ctx || null;
  }

  /**
   * @param {number} freq  周波数
   * @param {number} at    何秒後に鳴らすか
   * @param {number} dur   長さ
   * @param {number} peak  音量
   * @param {string} [type] 波形
   */
  function tone(freq, at, dur, peak, type) {
    const ac = audio();
    if (!ac) return;
    const t0 = ac.currentTime + at;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type || "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  const N = { C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5,
              E6: 1318.5, G6: 1568, C4: 261.63, G4: 392, A4: 440 };

  /* 書き捨てた。短く小さく、「しまった」感じ。
     ここは1日に何十回も鳴るので、主張させない。 */
  IK.playCapture = function () {
    if (!IK.soundEnabled()) return;
    tone(N.A5, 0, 0.09, 0.05);
    tone(N.E6, 0.045, 0.12, 0.04);
  };

  /* 1つ片付けた。
   *
   * 毎回同じ音にしない。ADHD脳は報酬への順応が速く、
   * 固定の演出は20日目には壁紙になって効かなくなる。
   * 行動科学的にも、固定報酬より変動報酬のほうが行動が持続する。
   *
   * どれも上昇形の協和音にしてあるので、どれが鳴っても
   * 「良いことが起きた」と分かる。当たり外れは作らない。 */
  const DONE_CHORDS = [
    [N.C5, N.E5, N.G5, N.C4], // 明るい長三和音
    [N.D5, N.G5, N.A5, N.G4], // 開いた響き
    [N.E5, N.A5, N.C6, N.C4], // 少し高い
    [N.C5, N.G5, N.E6, N.C4], // 跳ねる
  ];

  let lastChord = -1;
  function pick(list, avoid) {
    // 直前と同じものは避ける。2回続くと「毎回同じ」に戻ってしまう。
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === avoid) i = (i + 1) % list.length;
    return i;
  }

  IK.playDone = function () {
    if (!IK.soundEnabled()) return;
    lastChord = pick(DONE_CHORDS, lastChord);
    const c = DONE_CHORDS[lastChord];
    tone(c[0], 0, 0.18, 0.16);
    tone(c[1], 0.06, 0.18, 0.15);
    tone(c[2], 0.12, 0.34, 0.14);
    tone(c[3], 0.12, 0.5, 0.06, "triangle"); // 下に厚みを足す
  };

  /* 今日の3つが空になった。ここだけ長く、和音を重ねる。 */
  IK.playFanfare = function () {
    if (!IK.soundEnabled()) return;
    [N.C5, N.E5, N.G5, N.C6, N.E6].forEach(function (f, i) {
      tone(f, i * 0.075, 0.4, 0.13);
    });
    tone(N.G6, 0.42, 0.7, 0.09);
    // 下で支える持続音
    tone(N.C4, 0.0, 1.3, 0.07, "triangle");
    tone(N.G4, 0.08, 1.2, 0.05, "triangle");
  };

  /* 目標時間に達した合図。急かさないよう、下降させず柔らかく。 */
  IK.playChime = function () {
    if (!IK.soundEnabled()) return;
    tone(N.D5, 0, 0.5, 0.09);
    tone(N.A5, 0.08, 0.5, 0.06);
  };

  /* 「続ける」を選んだとき。短く肯定するだけに留める。 */
  IK.playExtend = function () {
    if (!IK.soundEnabled()) return;
    tone(N.G5, 0, 0.12, 0.07);
    tone(N.C6, 0.05, 0.2, 0.06);
  };

  /* 今日の枠に入れた（引き受けた）。 */
  IK.playCommit = function () {
    if (!IK.soundEnabled()) return;
    tone(N.E5, 0, 0.1, 0.07);
    tone(N.A5, 0.05, 0.16, 0.06);
  };

  // ---------------------------------------------------------------- 粒子

  const TIERS = {
    small: { n: 8, dist: 46, size: 5, spin: 380 },
    task: { n: 24, dist: 105, size: 8, spin: 640 },
    day: { n: 64, dist: 230, size: 11, spin: 1150 },
  };

  function palette() {
    /* 色は CSS 変数から取る。パレットを差し替えても演出だけ取り残されない。
       ライト/ダークの切り替えにもそのまま追従する。 */
    const css = getComputedStyle(document.documentElement);
    return ["--accent", "--done", "--text"].map(function (v) {
      return css.getPropertyValue(v).trim();
    });
  }

  /* 粒子の飛び方も毎回変える。音と同じ理由。 */
  const SHAPES = [
    { spread: 1.0, gravity: 0.42, ease: "cubic-bezier(.15,.7,.35,1)" }, // 放射
    { spread: 0.55, gravity: 0.9, ease: "cubic-bezier(.1,.85,.3,1)" }, // 噴き上げ
    { spread: 1.35, gravity: 0.15, ease: "cubic-bezier(.2,.6,.2,1)" }, // 横に散る
  ];
  let lastShape = -1;

  IK.particles = function (originEl, tierName) {
    if (reduced()) return;
    const tier = TIERS[tierName] || TIERS.task;
    lastShape = pick(SHAPES, lastShape);
    const shape = SHAPES[lastShape];
    const rect = originEl
      ? originEl.getBoundingClientRect()
      : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const colors = palette();

    for (let i = 0; i < tier.n; i++) {
      const p = document.createElement("div");
      p.className = "particle";
      const size = tier.size * (0.5 + Math.random() * 0.9);
      p.style.cssText =
        "left:" + cx + "px;top:" + cy + "px;width:" + size +
        "px;height:" + size + "px;background:" + colors[i % colors.length];
      document.body.appendChild(p);

      const angle = (Math.PI * 2 * i) / tier.n + Math.random() * 0.5;
      const dist = tier.dist * shape.spread * (0.55 + Math.random() * 0.75);
      const dx = Math.cos(angle) * dist;
      const dy = Math.sin(angle) * dist;
      p.animate(
        [
          { transform: "translate(-50%,-50%) scale(1)", opacity: 1, offset: 0 },
          {
            transform:
              "translate(" + (dx - size / 2) + "px," + (dy * 0.75 - size / 2) +
              "px) scale(0.85)",
            opacity: 1,
            offset: 0.45,
          },
          {
            /* 最後は少し落ちる。まっすぐ消えるより、物として見える。 */
            transform:
              "translate(" + (dx * 1.12 - size / 2) + "px," +
              (dy * 0.75 + dist * shape.gravity - size / 2) + "px) scale(0.2)",
            opacity: 0,
            offset: 1,
          },
        ],
        {
          duration: tier.spin * (0.75 + Math.random() * 0.5),
          easing: shape.ease,
        }
      ).onfinish = function () {
        p.remove();
      };
    }
  };

  // ------------------------------------------------------------ 発色

  /* モーション低減時でも無反応にしないための一瞬の発色。
     CSS transition ではなく JS のタイマーで消すので、
     transition を殺す低減設定下でも効く。 */
  IK.flash = function (el, kind) {
    if (!el) return;
    const cls = "flash-" + (kind || "accent");
    el.classList.remove(cls);
    void el.offsetWidth; // 連続発火でも必ず再生させる
    el.classList.add(cls);
    setTimeout(function () {
      el.classList.remove(cls);
    }, 520);
  };

  // ------------------------------------------------------------ まとめ

  /**
   * @param {Element|null} originEl 起点の要素
   * @param {'small'|'task'|'day'} [tier]
   */
  IK.celebrate = function (originEl, tier) {
    tier = tier || "task";
    if (tier === "day") IK.playFanfare();
    else if (tier === "small") IK.playCapture();
    else IK.playDone();
    IK.particles(originEl, tier);
    if (reduced()) IK.flash(originEl, tier === "day" ? "accent" : "done");
  };
})(window.IK);
