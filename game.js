(() => {
  'use strict';

  /* ============================================================
     DOM REFERENCES
     Only HUD and overlays live in the DOM. Everything that moves is drawn
     into one canvas, so a frame costs a handful of GPU blits instead of
     hundreds of style recalculations.
     ============================================================ */
  const chassis = document.getElementById('chassis');
  const skyScreen = document.getElementById('skyScreen');
  const canvas = document.getElementById('gameCanvas');
  const damageFlashEl = document.getElementById('damageFlash');
  const waveBannerEl = document.getElementById('waveBanner');
  const powerupBadgeEl = document.getElementById('powerupBadge');

  const scoreValueEl = document.getElementById('scoreValue');
  const bestValueEl = document.getElementById('bestValue');
  const waveValueEl = document.getElementById('waveValue');
  const fpsValueEl = document.getElementById('fpsValue');
  const hullPips = Array.from(document.querySelectorAll('#hullBank .led-pip'));

  const screenOverlay = document.getElementById('screenOverlay');
  const overlayCard = document.getElementById('overlayCard');
  const overlayKicker = document.getElementById('overlayKicker');
  const overlayTitle = document.getElementById('overlayTitle');
  const overlayDesc = document.getElementById('overlayDesc');
  const statsSummary = document.getElementById('statsSummary');
  const finalScoreEl = document.getElementById('finalScore');
  const finalBestEl = document.getElementById('finalBest');
  const startBtn = document.getElementById('startBtn');

  const btnLeft = document.getElementById('btnLeft');
  const btnRight = document.getElementById('btnRight');
  const btnFire = document.getElementById('btnFire');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const pauseBtn = document.getElementById('pauseBtn');
  const muteBtn = document.getElementById('muteBtn');

  // Opaque, low-latency 2D context: alpha:false lets the compositor skip
  // blending the canvas with the page; desynchronized uses the low-latency
  // presentation path where the browser supports it.
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  /* ============================================================
     TACTILE WEB AUDIO SYNTHESIZER (NO EXTERNAL ASSETS NEEDED)
     ============================================================ */
  const SoundFX = (() => {
    let ctx = null;
    let muted = false;
    const noiseCache = new Map();

    function ensureCtx() {
      if (muted) return null;
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) ctx = new AudioCtx();
      }
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function playTone({ freqStart, freqEnd, duration, type = 'sawtooth', gain = 0.08 }) {
      const c = ensureCtx();
      if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
      g.gain.setValueAtTime(gain, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + duration);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(now);
      osc.stop(now + duration);
    }

    function playNoise({ duration = 0.22, gain = 0.14, lowpass = 900 }) {
      const c = ensureCtx();
      if (!c) return;
      const now = c.currentTime;
      // Noise buffers are generated once per duration and reused: allocating
      // and filling a fresh buffer on every shot was a main-thread hitch.
      const key = Math.round(duration * 1000);
      let buffer = noiseCache.get(key);
      if (!buffer) {
        const bufferSize = Math.floor(c.sampleRate * duration);
        buffer = c.createBuffer(1, bufferSize, c.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
          data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 1.5);
        }
        noiseCache.set(key, buffer);
      }
      const noise = c.createBufferSource();
      noise.buffer = buffer;

      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(lowpass, now);
      filter.frequency.exponentialRampToValueAtTime(120, now + duration);

      const g = c.createGain();
      g.gain.setValueAtTime(gain, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + duration);

      noise.connect(filter);
      filter.connect(g);
      g.connect(c.destination);
      noise.start(now);
    }

    return {
      isMuted: () => muted,
      toggleMute() {
        muted = !muted;
        return muted;
      },
      shoot(isTwin) {
        playTone({
          freqStart: isTwin ? 560 : 380,
          freqEnd: 95,
          duration: 0.11,
          type: isTwin ? 'triangle' : 'sawtooth',
          gain: 0.08
        });
        playNoise({ duration: 0.06, gain: 0.07, lowpass: 1400 });
      },
      hit() {
        playTone({ freqStart: 320, freqEnd: 110, duration: 0.07, type: 'square', gain: 0.06 });
      },
      explode(heavy = false) {
        playNoise({ duration: heavy ? 0.36 : 0.24, gain: heavy ? 0.18 : 0.13, lowpass: heavy ? 750 : 1050 });
        playTone({ freqStart: heavy ? 140 : 180, freqEnd: 38, duration: heavy ? 0.28 : 0.18, type: 'triangle', gain: 0.1 });
      },
      damage() {
        playNoise({ duration: 0.28, gain: 0.18, lowpass: 620 });
        playTone({ freqStart: 160, freqEnd: 55, duration: 0.25, type: 'sawtooth', gain: 0.11 });
      },
      powerup() {
        playTone({ freqStart: 440, freqEnd: 880, duration: 0.16, type: 'sine', gain: 0.09 });
        setTimeout(() => playTone({ freqStart: 660, freqEnd: 1320, duration: 0.18, type: 'sine', gain: 0.08 }), 70);
      },
      click() {
        playTone({ freqStart: 520, freqEnd: 240, duration: 0.04, type: 'square', gain: 0.04 });
      },
      wave() {
        playTone({ freqStart: 330, freqEnd: 660, duration: 0.2, type: 'triangle', gain: 0.07 });
      }
    };
  })();

  /* ============================================================
     PHYSICS CONSTANTS (pixels and seconds)
     ============================================================ */
  const GRAVITY = 380; // free fall for bombs, wreckage and debris
  const SHELL_GRAVITY = 150; // high-velocity shells drop less over their short flight
  const SHELL_SPEED = 800;
  const BOMB_DRAG = 0.12; // horizontal air drag on falling bombs (per second)
  const WIND = 14; // light breeze pushes smoke to the right
  const MAX_AIM_DEG = 78;
  const TURRET_TRAVERSE = 240; // max barrel slew rate in deg/s, also for touch aiming
  const MAX_PARTICLES = 400;
  const DEG = 180 / Math.PI;
  const TAU = Math.PI * 2;

  // Tank geometry in tank-local units (1 unit = 1 CSS px at scale 1)
  const TANK = { pivotX: 60, pivotY: 24, baseY: 66, muzzle: 50, halfLen: 56 };
  const TANK_WHEELS = [
    [12, 56, 'small'], [27, 58, 'big'], [43, 58, 'big'], [60, 58, 'big'],
    [77, 58, 'big'], [93, 58, 'big'], [108, 56, 'small']
  ];
  const TRACK_LINKS = new Path2D(
    'M14 46.8 L106 46.8 C111.6 46.8 115.2 50.6 115.2 56 C115.2 61.4 111.6 65.2 106 65.2 L14 65.2 C8.4 65.2 4.8 61.4 4.8 56 C4.8 50.6 8.4 46.8 14 46.8 Z'
  );

  let DPR = Math.min(window.devicePixelRatio || 1, 2);

  const rand = (a, b) => a + Math.random() * (b - a);
  const randRange = (r) => rand(r[0], r[1]);
  const clamp = (lo, hi, v) => (v < lo ? lo : v > hi ? hi : v);

  /* Swap-remove: O(1), no array shifting. Safe while iterating backwards. */
  function removeAt(arr, i) {
    const last = arr.length - 1;
    if (i !== last) arr[i] = arr[last];
    arr.pop();
  }

  /* ============================================================
     AIRCRAFT CATALOGUE
     ============================================================ */
  const PLANE_TYPES = {
    prop: {
      w: 70, h: 30, hp: 1, pts: 75,
      cruise: [118, 148], alt: [0.16, 0.5],
      weaveAmp: [8, 20], weaveFreq: [0.18, 0.32],
      agility: 2.2, maxAccel: 150, maxPitch: 0.35, turbulence: 170,
      bombs: 1, armedChance: 0.6, bombInterval: 0, tumble: 260,
      props: [{ cx: 66, cy: 15, rx: 1.2, ry: 12.5 }], flames: []
    },
    fighter: {
      w: 80, h: 28, hp: 1, pts: 125,
      cruise: [250, 300], alt: [0.1, 0.42],
      weaveAmp: [22, 46], weaveFreq: [0.3, 0.55],
      agility: 3.6, maxAccel: 430, maxPitch: 0.6, turbulence: 60,
      bombs: 1, armedChance: 0.35, bombInterval: 0, tumble: 440,
      props: [], flames: [{ x: 8, y: 15, len: 8, half: 2.4 }]
    },
    striker: {
      w: 86, h: 32, hp: 2, pts: 175,
      cruise: [175, 200], alt: [0.1, 0.26],
      weaveAmp: [6, 12], weaveFreq: [0.15, 0.25],
      agility: 2.6, maxAccel: 320, maxPitch: 0.62, turbulence: 80,
      bombs: 2, armedChance: 1, bombInterval: 0.12, dive: true, tumble: 300,
      props: [], flames: [{ x: 17, y: 10.5, len: 7, half: 1.5 }]
    },
    bomber: {
      w: 150, h: 52, hp: 5, pts: 400,
      cruise: [70, 88], alt: [0.06, 0.2],
      weaveAmp: [3, 6], weaveFreq: [0.08, 0.12],
      agility: 1.2, maxAccel: 45, maxPitch: 0.15, turbulence: 30,
      bombs: 4, armedChance: 1, bombInterval: 0.28, carpet: true, tumble: 40,
      props: [{ cx: 101.5, cy: 30, rx: 1, ry: 8 }, { cx: 97, cy: 36, rx: 1.2, ry: 9.5 }], flames: []
    }
  };

  /* Side-profile silhouettes, nose pointing RIGHT (mirrored for left-flying planes). */
  function planeSVGBody(type, withPayload) {
    if (type === 'prop') {
      return `
        <defs><linearGradient id="g" x1="0" y1="8" x2="0" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#b8ad84"/><stop offset="55%" stop-color="#857b57"/><stop offset="100%" stop-color="#4e4732"/>
        </linearGradient></defs>
        <path d="M5 14 L3 3 Q4.5 1.8 7 2.6 L17 13 Z" fill="#7a7050" stroke="#2a2618" stroke-width="1" stroke-linejoin="round"/>
        <ellipse cx="11" cy="15.5" rx="8" ry="1.8" fill="#6b6246" stroke="#2a2618" stroke-width="0.8"/>
        <path d="M3 13.5 L22 11 L50 9 C57 9 61 11.5 61 15 C61 18.5 57 21 50 21 L22 18.5 L3 16 Z" fill="url(#g)" stroke="#2a2618" stroke-width="1.1"/>
        <rect x="8" y="12.4" width="4" height="4.2" fill="#b3261e" opacity="0.9"/>
        <path d="M28 18.6 Q36 16.4 46 18 L44.5 21.6 Q36 22.6 28 20.8 Z" fill="#6b6246" stroke="#2a2618" stroke-width="0.9"/>
        <path d="M34 9.8 Q40.5 4.2 47 9.2 Z" fill="#a9d6ef" stroke="#2a2618" stroke-width="0.9"/>
        <line x1="40.5" y1="5.6" x2="40.5" y2="9.5" stroke="#2a2618" stroke-width="0.6"/>
        <path d="M54 9.3 C59 9 63 11 63.5 15 C63 19 59 21 54 20.7 Z" fill="#a8322a" stroke="#2a2618" stroke-width="0.9"/>
        <path d="M63.5 12.5 Q67.6 15 63.5 17.5 Z" fill="#d9d3bf" stroke="#2a2618" stroke-width="0.7"/>`;
    }
    if (type === 'fighter') {
      return `
        <defs><linearGradient id="g" x1="0" y1="8" x2="0" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#b9c3cc"/><stop offset="55%" stop-color="#7c8792"/><stop offset="100%" stop-color="#454d56"/>
        </linearGradient></defs>
        <path d="M10 12 L5.5 1 L12 1 L27 12 Z" fill="#8f2a24" stroke="#1d2126" stroke-width="1" stroke-linejoin="round"/>
        <path d="M8 12 L30 10 L52 9 C62 9 70 11.5 78 14.5 C70 16.6 62 18.6 52 19 L30 19 L8 18 Z" fill="url(#g)" stroke="#1d2126" stroke-width="1.1"/>
        <rect x="6" y="11.8" width="3.5" height="6.4" rx="1" fill="#2c3137"/>
        <path d="M39 15.2 L50 15.2 L50 19 L42 19 Z" fill="#23282e"/>
        <path d="M24 16 L47 16 L36 21.5 L21 19.5 Z" fill="#69737e" stroke="#1d2126" stroke-width="0.9" stroke-linejoin="round"/>
        <path d="M8 16 L20 16 L14 19.5 L6 18.4 Z" fill="#69737e" stroke="#1d2126" stroke-width="0.8"/>
        <path d="M50 9.2 C55 4.4 63 5.4 67 10.6 Z" fill="#ffd36b" stroke="#1d2126" stroke-width="0.9"/>
        <line x1="78" y1="14.5" x2="80" y2="14.5" stroke="#1d2126" stroke-width="0.9"/>`;
    }
    if (type === 'striker') {
      return `
        <defs><linearGradient id="g" x1="0" y1="10" x2="0" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#8c977f"/><stop offset="55%" stop-color="#5b6551"/><stop offset="100%" stop-color="#343b2f"/>
        </linearGradient></defs>
        <path d="M6 16 L2 3.5 L9.5 3.5 L17 15 Z" fill="#4c5543" stroke="#1b1f18" stroke-width="1" stroke-linejoin="round"/>
        <path d="M4 16 L24 14 L58 12 C70 12 78 14 84 17 C78 19.6 70 21.6 58 22 L24 21 L4 19 Z" fill="url(#g)" stroke="#1b1f18" stroke-width="1.1"/>
        <path d="M18 8 L40 8 C44 8 44.5 13 40 13 L18 13 C16.4 13 16.4 8 18 8 Z" fill="#6a7560" stroke="#1b1f18" stroke-width="1"/>
        <ellipse cx="41.6" cy="10.5" rx="1.3" ry="2.1" fill="#1f241c"/>
        <path d="M33 18 L56 18 L54 21.4 L33 21.4 Z" fill="#4f5946" stroke="#1b1f18" stroke-width="0.9"/>
        ${withPayload ? `<ellipse cx="42" cy="24.6" rx="6.5" ry="2" fill="#2b2f34" stroke="#111" stroke-width="0.7"/>
        <path d="M35 23 L36.5 24.6 L35 26.2 Z" fill="#2b2f34"/>
        <line x1="42" y1="21.4" x2="42" y2="22.6" stroke="#111" stroke-width="0.8"/>` : ''}
        <path d="M62 12.2 C66 7.5 72 8 75 13 Z" fill="#9fd5ec" stroke="#1b1f18" stroke-width="0.9"/>
        <rect x="22" y="15.5" width="7" height="2" fill="#a12a22"/>`;
    }
    return `
      <defs><linearGradient id="g" x1="0" y1="16" x2="0" y2="35" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#7d838b"/><stop offset="55%" stop-color="#4d535b"/><stop offset="100%" stop-color="#2a2e33"/>
      </linearGradient></defs>
      <path d="M8 23 L4 2 L15 2 L35 20 Z" fill="#454b52" stroke="#16191c" stroke-width="1.1" stroke-linejoin="round"/>
      <rect x="6.5" y="6" width="7" height="3" fill="#a12a22"/>
      <path d="M6 26 L27 26 L18 30.5 L4 29.5 Z" fill="#3d4349" stroke="#16191c" stroke-width="0.9"/>
      <path d="M80 27 L96 27 C99 27 100.5 29 100.5 30.5 C100.5 32 99 33 96 33 L80 33 Z" fill="#33383e" stroke="#16191c" stroke-width="0.9"/>
      <path d="M6 24 L20 20 L120 17 C134 17 144 21 148 26 C144 31 134 34 120 34 L20 31 L6 28 Z" fill="url(#g)" stroke="#16191c" stroke-width="1.2"/>
      <path d="M134 18.6 C142 20 147 23 148 26 C147 28.2 144 29.4 140 29.4 L134 29.4 Z" fill="#a7d4ea" opacity="0.85" stroke="#16191c" stroke-width="0.9"/>
      <path d="M138 19.5 L138 29.4 M143 21.5 L143 29" stroke="#16191c" stroke-width="0.6"/>
      <path d="M112 17.3 C116 13 124 13 128 17.5 Z" fill="#a7d4ea" stroke="#16191c" stroke-width="0.9"/>
      <path d="M60 17.8 Q66 12.8 72 17.6 Z" fill="#a7d4ea" stroke="#16191c" stroke-width="0.8"/>
      <path d="M56 26.5 L98 26.5 L93 31 L56 31 Z" fill="#3d4349" stroke="#16191c" stroke-width="1"/>
      <path d="M64 31 L90 32.6 C94 32.6 96 34 96 36 C96 38 94 39 90 39 L68 39 C66 39 64 36 64 31 Z" fill="#40464d" stroke="#16191c" stroke-width="1"/>
      <line x1="72" y1="33" x2="108" y2="33.2" stroke="#16191c" stroke-width="0.8" stroke-dasharray="3 2"/>
      <g fill="#16191c" opacity="0.7">
        <circle cx="36" cy="23" r="1"/><circle cx="44" cy="22.6" r="1"/><circle cx="52" cy="22.2" r="1"/><circle cx="100" cy="21" r="1"/>
      </g>`;
  }

  /* Tank parts, each in tank-local coordinates. Drawn back to front:
     barrel, body, track links (animated), wheels (rotating), side skirt. */
  const TANK_DEFS = `
    <defs>
      <linearGradient id="hull" x1="0" y1="30" x2="0" y2="52" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#8c9a70"/><stop offset="45%" stop-color="#5f6d48"/><stop offset="100%" stop-color="#36402a"/>
      </linearGradient>
      <linearGradient id="turret" x1="0" y1="12" x2="0" y2="35" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#a3b183"/><stop offset="50%" stop-color="#6d7b52"/><stop offset="100%" stop-color="#3e4830"/>
      </linearGradient>
      <linearGradient id="barrel" x1="56" y1="0" x2="64" y2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#3b4334"/><stop offset="45%" stop-color="#a9b79a"/><stop offset="100%" stop-color="#2b3226"/>
      </linearGradient>
      <radialGradient id="hub" cx="0.4" cy="0.35" r="0.7">
        <stop offset="0%" stop-color="#7d8775"/><stop offset="60%" stop-color="#454d3f"/><stop offset="100%" stop-color="#22271f"/>
      </radialGradient>
    </defs>`;

  const TANK_PARTS = {
    barrel: {
      box: [54, -26, 12, 52],
      body: `
        <rect x="57.4" y="-20" width="5.2" height="44" rx="1.2" fill="url(#barrel)" stroke="#1b2016" stroke-width="1.1"/>
        <rect x="56.2" y="-2" width="7.6" height="8" rx="2.4" fill="#525d45" stroke="#1b2016" stroke-width="1"/>
        <rect x="55.6" y="-26" width="8.8" height="7" rx="1.2" fill="#3f4936" stroke="#161a12" stroke-width="1"/>
        <line x1="55.6" y1="-22.5" x2="64.4" y2="-22.5" stroke="#161a12" stroke-width="1"/>`
    },
    body: {
      box: [0, -8, 120, 76],
      body: `
        <path d="M36 35 L40 22 C44 15 52 12.5 60 12.5 C68 12.5 76 15 80 22 L84 35 Z" fill="url(#turret)" stroke="#1d2417" stroke-width="1.4" stroke-linejoin="round"/>
        <path d="M42 22 C47 16.5 53 15 60 15 C67 15 73 16.5 78 22" stroke="rgba(255,255,255,0.18)" stroke-width="1.4" fill="none"/>
        <rect x="66" y="9.5" width="9" height="4" rx="1.6" fill="#4d583d" stroke="#1d2417" stroke-width="1"/>
        <line x1="44" y1="15" x2="38" y2="-6" stroke="#1d2417" stroke-width="0.9"/>
        <circle cx="38" cy="-6" r="0.9" fill="#1d2417"/>
        <circle cx="60" cy="24" r="6.4" fill="#56623f" stroke="#1d2417" stroke-width="1.3"/>
        <circle cx="58.6" cy="22.6" r="2" fill="rgba(255,255,255,0.2)"/>
        <path d="M8 46 L18 34 L102 34 L112 46 Z" fill="url(#hull)" stroke="#1d2417" stroke-width="1.4" stroke-linejoin="round"/>
        <path d="M19 36 L101 36" stroke="rgba(255,255,255,0.16)" stroke-width="1.2"/>
        <rect x="14" y="29" width="5" height="7" rx="1" fill="#2b2f28" stroke="#151813" stroke-width="0.9"/>
        <circle cx="106" cy="41" r="1.6" fill="#ffe89c" stroke="#222a1b" stroke-width="0.7"/>
        <circle cx="14" cy="41" r="1.6" fill="#d9472f" stroke="#222a1b" stroke-width="0.7"/>
        <path d="M14 46 L106 46 C112 46 116 50 116 56 C116 62 112 66 106 66 L14 66 C8 66 4 62 4 56 C4 50 8 46 14 46 Z" fill="#1a1d1a" stroke="#0d0f0d" stroke-width="1.2"/>`
    },
    wheelBig: {
      box: [-8, -8, 16, 16],
      body: `
        <circle cx="0" cy="0" r="7" fill="url(#hub)" stroke="#0f120e" stroke-width="1"/>
        <path d="M0 -6 L0 6 M-6 0 L6 0" stroke="#20261c" stroke-width="1.1"/>
        <circle cx="0" cy="0" r="1.8" fill="#8e9882"/>`
    },
    wheelSmall: {
      box: [-8, -8, 16, 16],
      body: `
        <circle cx="0" cy="0" r="6.2" fill="url(#hub)" stroke="#0f120e" stroke-width="1"/>
        <path d="M0 -5.5 L0 5.5 M-5.5 0 L5.5 0 M-3.9 -3.9 L3.9 3.9 M3.9 -3.9 L-3.9 3.9" stroke="#20261c" stroke-width="1"/>
        <circle cx="0" cy="0" r="1.6" fill="#8e9882"/>`
    },
    skirt: {
      box: [8, 42, 104, 11],
      body: `
        <path d="M10 44 L110 44 L108 51 L12 51 Z" fill="#4c5838" stroke="#1d2417" stroke-width="1.2" stroke-linejoin="round"/>
        <g fill="#b9c4a2" opacity="0.55">
          <circle cx="20" cy="47.5" r="0.9"/><circle cx="40" cy="47.5" r="0.9"/><circle cx="60" cy="47.5" r="0.9"/>
          <circle cx="80" cy="47.5" r="0.9"/><circle cx="100" cy="47.5" r="0.9"/>
        </g>
        <path d="M54 49 L60 46 L66 49" stroke="#e6392e" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
    }
  };

  /* ============================================================
     SPRITE ATLAS
     Every shape is rasterised ONCE at device resolution into an offscreen
     canvas. Per frame the GPU only blits these bitmaps with a transform:
     no SVG layout, no CSS filters, no gradient construction.
     ============================================================ */
  const SPR = {};

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  /* Sprite = bitmap + the box it covers in local units ([x, y, w, h]) + padding. */
  function spriteFromDraw(box, pad, draw) {
    const res = DPR;
    const c = makeCanvas((box[2] + pad * 2) * res, (box[3] + pad * 2) * res);
    const g = c.getContext('2d');
    g.scale(res, res);
    g.translate(pad - box[0], pad - box[1]);
    draw(g);
    return { canvas: c, x: box[0] - pad, y: box[1] - pad, w: box[2] + pad * 2, h: box[3] + pad * 2 };
  }

  function loadSVG(markup, box) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box[2]}" height="${box[3]}" viewBox="${box.join(' ')}">${markup}</svg>`;
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    return (img.decode ? img.decode() : new Promise((r) => (img.onload = r))).then(() => img);
  }

  async function spriteFromSVG(markup, box, shadow) {
    const img = await loadSVG(markup, box);
    const pad = shadow ? 14 : 1;
    return spriteFromDraw(box, pad, (g) => {
      if (shadow) {
        g.shadowColor = 'rgba(0, 0, 0, 0.45)';
        g.shadowBlur = 8 * DPR;
        g.shadowOffsetY = 7 * DPR;
      }
      g.drawImage(img, box[0], box[1], box[2], box[3]);
    });
  }

  /* White-hot copy of a sprite for the hit flash (replaces CSS brightness filter). */
  function flashVariant(spr) {
    const c = makeCanvas(spr.canvas.width, spr.canvas.height);
    const g = c.getContext('2d');
    g.drawImage(spr.canvas, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(255, 238, 190, 0.78)';
    g.fillRect(0, 0, c.width, c.height);
    return { ...spr, canvas: c };
  }

  function radialSprite(size, stops, cx = 0.5, cy = 0.5) {
    const h = size / 2;
    return spriteFromDraw([-h, -h, size, size], 0, (g) => {
      const grad = g.createRadialGradient(-h + size * cx, -h + size * cy, 0, 0, 0, h);
      stops.forEach(([o, col]) => grad.addColorStop(o, col));
      g.fillStyle = grad;
      g.fillRect(-h, -h, size, size);
    });
  }

  async function buildSprites() {
    const jobs = [];
    for (const type of Object.keys(PLANE_TYPES)) {
      const cfg = PLANE_TYPES[type];
      const box = [0, 0, cfg.w, cfg.h];
      jobs.push(
        spriteFromSVG(planeSVGBody(type, true), box, true).then((s) => {
          SPR[`plane_${type}`] = s;
          SPR[`plane_${type}_flash`] = flashVariant(s);
        })
      );
      if (type === 'striker') {
        jobs.push(spriteFromSVG(planeSVGBody(type, false), box, true).then((s) => {
          SPR.plane_striker_empty = s;
        }));
      }
    }
    for (const [name, part] of Object.entries(TANK_PARTS)) {
      jobs.push(spriteFromSVG(TANK_DEFS + part.body, part.box, false).then((s) => (SPR[`tank_${name}`] = s)));
    }
    await Promise.all(jobs);

    // Procedural sprites (canvas-drawn)
    SPR.smoke = radialSprite(32, [[0, 'rgba(150,156,164,0.85)'], [0.55, 'rgba(90,96,104,0.55)'], [0.72, 'rgba(90,96,104,0)']], 0.4, 0.38);
    SPR.smoke_dark = radialSprite(32, [[0, 'rgba(60,60,62,0.95)'], [0.55, 'rgba(30,30,32,0.65)'], [0.72, 'rgba(30,30,32,0)']], 0.4, 0.38);
    SPR.smoke_fire = radialSprite(32, [[0, 'rgba(255,236,160,0.95)'], [0.45, 'rgba(255,128,40,0.8)'], [0.72, 'rgba(255,128,40,0)']]);
    SPR.smoke_dust = radialSprite(32, [[0, 'rgba(150,132,98,0.8)'], [0.55, 'rgba(98,84,60,0.5)'], [0.72, 'rgba(98,84,60,0)']], 0.4, 0.38);
    SPR.core = radialSprite(52, [[0, '#ffffff'], [0.42, '#ffcf56'], [0.78, '#ff5126'], [1, 'rgba(255,81,38,0)']]);
    SPR.muzzle = radialSprite(36, [[0, '#ffffff'], [0.55, '#ffd56b'], [1, 'rgba(255,213,107,0)']]);
    SPR.spark = radialSprite(12, [[0, '#fff3c4'], [0.4, '#ffd36e'], [1, 'rgba(255,123,41,0)']]);
    SPR.cloud = radialSprite(128, [[0, 'rgba(210,236,255,0.17)'], [0.6, 'rgba(160,205,240,0.05)'], [0.75, 'rgba(160,205,240,0)']], 0.5, 0.45);
    SPR.scorch = radialSprite(64, [[0, 'rgba(10,8,6,0.85)'], [0.55, 'rgba(20,16,10,0.5)'], [0.75, 'rgba(20,16,10,0)']]);
    SPR.debris = spriteFromDraw([-2, -1.5, 4, 3], 0, (g) => {
      g.fillStyle = '#4b4f45';
      g.fillRect(-2, -1.5, 4, 3);
    });
    SPR.dirt = spriteFromDraw([-2, -2, 4, 4], 0, (g) => {
      g.fillStyle = '#5a4a33';
      g.beginPath();
      g.arc(0, 0, 2, 0, TAU);
      g.fill();
    });

    const bullet = (core, glow) =>
      spriteFromDraw([-2.5, -9, 5, 18], 8, (g) => {
        g.shadowColor = glow;
        g.shadowBlur = 10 * DPR;
        const grad = g.createLinearGradient(0, -9, 0, 9);
        grad.addColorStop(0, core[0]);
        grad.addColorStop(0.45, core[1]);
        grad.addColorStop(1, core[2]);
        g.fillStyle = grad;
        g.beginPath();
        g.roundRect ? g.roundRect(-2.5, -9, 5, 18, 2.5) : g.rect(-2.5, -9, 5, 18);
        g.fill();
      });
    SPR.bullet = bullet(['#fffbe0', '#ffbe3b', '#ff5a1f'], 'rgba(255,180,50,0.95)');
    SPR.bullet_twin = bullet(['#eaffff', '#4df3ff', '#0095ff'], 'rgba(77,243,255,0.95)');

    // Bomb: long axis vertical, nose at +y
    SPR.bomb = spriteFromDraw([-5.5, -10.5, 11, 18], 4, (g) => {
      g.shadowColor = 'rgba(255,69,58,0.55)';
      g.shadowBlur = 6 * DPR;
      g.fillStyle = '#3a4048';
      g.beginPath();
      g.moveTo(-5.5, -10.5);
      g.lineTo(5.5, -10.5);
      g.lineTo(2, -5.5);
      g.lineTo(-2, -5.5);
      g.closePath();
      g.fill();
      const grad = g.createLinearGradient(-3.5, 0, 3.5, 0);
      grad.addColorStop(0, '#2a2f35');
      grad.addColorStop(0.45, '#6b747e');
      grad.addColorStop(1, '#23272c');
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(0, 0, 3.5, 7.5, 0, 0, TAU);
      g.fill();
      g.fillStyle = '#ff453a';
      g.fillRect(-2.5, 2.5, 5, 1.5);
    });

    SPR.pod = spriteFromDraw([-14, -14, 28, 28], 10, (g) => {
      g.shadowColor = 'rgba(77,243,255,0.9)';
      g.shadowBlur = 14 * DPR;
      const grad = g.createRadialGradient(-5, -5, 0, 0, 0, 14);
      grad.addColorStop(0, '#eaffff');
      grad.addColorStop(0.55, '#4df3ff');
      grad.addColorStop(1, '#0082c9');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(0, 0, 13, 0, TAU);
      g.fill();
      g.shadowBlur = 0;
      g.lineWidth = 1.5;
      g.strokeStyle = '#ffffff';
      g.stroke();
      g.fillStyle = '#062129';
      g.font = '700 11px "Share Tech Mono", monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('2X', 0, 0.5);
    });
  }

  /* ============================================================
     GAME STATE
     ============================================================ */
  const STORAGE_KEY = 'sky_striker_best_v1';

  const state = {
    mode: 'title', // 'title' | 'playing' | 'paused' | 'gameover'
    width: 360,
    height: 480,
    groundLine: 440,
    skyRect: { left: 0, top: 0 },
    tankScale: 1,
    planeScale: 1,
    speedScale: 1,
    score: 0,
    best: Number(localStorage.getItem(STORAGE_KEY) || 0),
    wave: 1,
    kills: 0,
    hull: 3,
    invulnTimer: 0,
    twinTimer: 0,
    fireCooldown: 0,
    spawnTimer: 0.65,
    tankX: 180,
    tankHomeX: 180,
    tankVisible: true,
    tankAlpha: 1,
    rolling: false,
    rollDist: 0,
    rock: 0, // hull pitch in degrees (recoil / blast)
    rockVel: 0,
    bounce: 0, // suspension compression in px
    bounceVel: 0,
    barrelKick: 0,
    exhaustTimer: 0,
    damageSmokeTimer: 0,
    time: 0,
    shake: 0,
    shakeX: 0,
    shakeY: 0,
    aimAngle: 0,
    aimVel: 0,
    reticle: { x: 0, y: 0, alpha: 0 },
    bullets: [],
    enemyBullets: [],
    enemies: [],
    powerups: [],
    particles: [],
    effects: [],
    scorches: [],
    clouds: [],
    keys: { left: false, right: false, fire: false },
    touch: { left: false, right: false, fire: false, skyFire: false, aimActive: false, aimTargetAngle: null, pointerId: null }
  };

  /* Converts a point in tank-local units to screen pixels, honouring
     scale, hull rock (about the track contact point) and suspension. */
  function tankLocalToWorld(lx, ly) {
    const s = state.tankScale;
    const r = state.rock / DEG;
    const ox = (lx - TANK.pivotX) * s;
    const oy = (ly - TANK.baseY) * s;
    return {
      x: state.tankX + ox * Math.cos(r) - oy * Math.sin(r),
      y: state.groundLine + state.bounce + ox * Math.sin(r) + oy * Math.cos(r)
    };
  }

  function getTurretPivot() {
    return tankLocalToWorld(TANK.pivotX, TANK.pivotY);
  }

  /* ============================================================
     LAYOUT, BACKGROUND PRE-RENDER & RESPONSIVE SCALING
     ============================================================ */
  let bgCanvas = null;

  function buildBackground() {
    const w = state.width;
    const h = state.height;
    bgCanvas = makeCanvas(w * DPR, h * DPR);
    const g = bgCanvas.getContext('2d');
    g.scale(DPR, DPR);

    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#07192d');
    sky.addColorStop(0.56, '#10375c');
    sky.addColorStop(1, '#1e5b88');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);

    g.fillStyle = 'rgba(116, 208, 255, 0.055)';
    for (let x = 0; x < w; x += 36) g.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += 36) g.fillRect(0, y, w, 1);

    const gt = h - 54;
    const ground = g.createLinearGradient(0, gt, 0, h);
    ground.addColorStop(0, 'rgba(44, 58, 42, 0.92)');
    ground.addColorStop(0.55, 'rgba(24, 33, 24, 0.98)');
    ground.addColorStop(1, '#121812');
    g.fillStyle = ground;
    g.fillRect(0, gt, w, 54);
    const inset = g.createLinearGradient(0, gt, 0, gt + 14);
    inset.addColorStop(0, 'rgba(0,0,0,0.45)');
    inset.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = inset;
    g.fillRect(0, gt, w, 14);
    g.fillStyle = 'rgba(130, 158, 114, 0.35)';
    g.fillRect(0, gt, w, 2);
  }

  function measureScreen() {
    const rect = skyScreen.getBoundingClientRect();
    state.skyRect = { left: rect.left, top: rect.top };
    const w = Math.max(240, rect.width);
    const h = Math.max(260, rect.height);
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    const sizeChanged = w !== state.width || h !== state.height || canvas.width !== Math.round(w * DPR);
    state.width = w;
    state.height = h;
    // Ground ridge is 54px tall; tracks sit 16px into it for depth
    state.groundLine = h - 38;
    state.tankScale = clamp(0.72, 1, w / 520);
    state.planeScale = clamp(0.68, 1, w / 640);
    // Narrow screens are crossed in less time, so slow everything down proportionally
    state.speedScale = clamp(0.55, 1, w / 900);
    state.tankHomeX = w * 0.5;
    if (!state.rolling) state.tankX = state.tankHomeX;
    if (sizeChanged) {
      canvas.width = Math.round(w * DPR);
      canvas.height = Math.round(h * DPR);
      buildBackground();
    }
  }

  function initClouds() {
    state.clouds = [];
    const cloudCount = Math.max(7, Math.round(state.width / 110));
    for (let i = 0; i < cloudCount; i++) {
      const depth = Math.random(); // far clouds are smaller, fainter and slower (parallax)
      state.clouds.push({
        x: Math.random() * state.width,
        y: 20 + Math.random() * Math.max(100, state.height * 0.62),
        w: 70 + depth * 160,
        h: 20 + depth * 38,
        speed: 8 + depth * 26,
        alpha: 0.55 + depth * 0.45
      });
    }
  }

  /* ============================================================
     HUD & DOM FEEDBACK (low frequency only)
     ============================================================ */
  function pad(num, digits = 4) {
    return String(Math.floor(num)).padStart(digits, '0');
  }

  function updateHUD() {
    scoreValueEl.textContent = pad(state.score, 4);
    bestValueEl.textContent = pad(state.best, 4);
    waveValueEl.textContent = pad(state.wave, 2);
    hullPips.forEach((pip, idx) => pip.classList.toggle('off', idx >= state.hull));
  }

  function addScore(pts) {
    state.score += pts;
    if (state.score > state.best) {
      state.best = state.score;
      localStorage.setItem(STORAGE_KEY, String(state.best));
    }
    updateHUD();
  }

  function showWaveBanner(waveNum) {
    waveBannerEl.textContent = `WAVE ${pad(waveNum, 2)}`;
    SoundFX.wave();
    gsap.killTweensOf(waveBannerEl);
    gsap.fromTo(
      waveBannerEl,
      { opacity: 0, scale: 0.72, y: -14 },
      {
        opacity: 1,
        scale: 1,
        y: 0,
        duration: 0.32,
        ease: 'back.out(1.8)',
        onComplete: () => {
          gsap.to(waveBannerEl, { opacity: 0, y: -12, duration: 0.35, delay: 0.9, ease: 'power2.in' });
        }
      }
    );
  }

  function setTwinBadge(active) {
    gsap.killTweensOf(powerupBadgeEl);
    gsap.to(powerupBadgeEl, active
      ? { opacity: 1, scale: 1, duration: 0.25, ease: 'back.out(2)' }
      : { opacity: 0, scale: 0.85, duration: 0.2 });
  }

  function haptic(ms) {
    if (navigator.vibrate) {
      try { navigator.vibrate(ms); } catch (_) {}
    }
  }

  function triggerScreenShake(intensity = 6) {
    state.shake = Math.max(state.shake, intensity);
  }

  function triggerDamageFlash() {
    gsap.killTweensOf(damageFlashEl);
    gsap.fromTo(damageFlashEl, { opacity: 0.95 }, { opacity: 0, duration: 0.42, ease: 'power2.out' });
    triggerScreenShake(8);
  }

  /* ============================================================
     PARTICLES (object pool, no per-particle allocation after warm-up)
     ============================================================ */
  const particlePool = [];

  function spawnParticle(o) {
    if (state.particles.length >= MAX_PARTICLES) return;
    const p = particlePool.pop() || {};
    p.spr = o.spr;
    p.x = o.x;
    p.y = o.y;
    p.vx = o.vx || 0;
    p.vy = o.vy || 0;
    p.g = o.g || 0; // positive falls, negative rises (hot smoke is buoyant)
    p.drag = o.drag ?? 1.2;
    p.wind = o.wind ?? 0;
    p.life = 0;
    p.maxLife = o.life || 1;
    p.size = o.size || 14; // drawn size in px at scale 1
    p.s0 = o.s0 ?? 0.5;
    p.s1 = o.s1 ?? 1.6;
    p.a0 = o.a0 ?? 0.9;
    p.rot = o.rot || 0;
    p.vr = o.vr || 0;
    p.bounce = Boolean(o.bounce);
    p.additive = Boolean(o.additive);
    state.particles.push(p);
  }

  function updateParticles(dt) {
    const arr = state.particles;
    const ground = state.groundLine + 6;
    for (let i = arr.length - 1; i >= 0; i--) {
      const p = arr[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particlePool.push(p);
        removeAt(arr, i);
        continue;
      }
      const dragF = Math.max(0, 1 - p.drag * dt);
      p.vx = (p.vx - p.wind) * dragF + p.wind;
      p.vy = p.vy * dragF + p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.bounce && p.y > ground) {
        p.y = ground;
        p.vy *= -0.3;
        p.vx *= 0.5;
        p.vr *= 0.5;
      }
    }
  }

  function puffSmoke(x, y, kind = '', size = 1, life = 1.1) {
    spawnParticle({
      spr: kind ? SPR[`smoke_${kind}`] : SPR.smoke,
      x: x + rand(-2, 2),
      y: y + rand(-2, 2),
      vx: rand(-10, 10),
      vy: rand(-18, -6),
      g: kind === 'dust' ? -4 : -22,
      wind: WIND,
      drag: 1.4,
      life: life * rand(0.8, 1.2),
      size: 14,
      s0: 0.4 * size,
      s1: 2.2 * size,
      a0: kind === 'fire' ? 1 : 0.8,
      additive: kind === 'fire'
    });
  }

  function burstDebris(x, y, count, spr, speed, upBias = 0) {
    for (let i = 0; i < count; i++) {
      const a = rand(0, TAU);
      const v = speed * rand(0.4, 1);
      spawnParticle({
        spr,
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - upBias,
        g: GRAVITY,
        drag: 0.4,
        life: rand(0.7, 1.3),
        size: 4,
        s0: rand(0.8, 1.6),
        s1: rand(0.6, 1.2),
        a0: 1,
        rot: rand(0, TAU),
        vr: rand(-12, 12),
        bounce: true
      });
    }
  }

  /* ============================================================
     TIMED EFFECTS (rings, fireballs, muzzle flashes, text, tap rings)
     ============================================================ */
  function addEffect(kind, x, y, dur, extra) {
    const fx = { kind, x, y, t: 0, dur, ...extra };
    state.effects.push(fx);
    return fx;
  }

  function spawnExplosion(x, y, heavy = false) {
    addEffect('ring', x, y, heavy ? 0.45 : 0.34, { r0: 4, r1: heavy ? 40 : 28 });
    addEffect('core', x, y, heavy ? 0.38 : 0.26, { s0: 0.25, s1: heavy ? 1.4 : 1 });
    const sparkCount = heavy ? 14 : 8;
    for (let i = 0; i < sparkCount; i++) {
      const a = (TAU * i) / sparkCount + rand(-0.2, 0.2);
      const v = rand(110, heavy ? 260 : 190);
      spawnParticle({
        spr: SPR.spark,
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        g: 220,
        drag: 3,
        life: rand(0.3, 0.5),
        size: 7,
        s0: rand(0.9, 1.4),
        s1: 0.2,
        a0: 1,
        additive: true
      });
    }
    const puffs = heavy ? 6 : 3;
    for (let i = 0; i < puffs; i++) puffSmoke(x + rand(-10, 10), y + rand(-6, 6), 'dark', heavy ? 1.6 : 1.1, 1.4);
  }

  /* Bomb or wreck hitting the dirt: fireball, flying soil, dust, scorch,
     and a shockwave that rocks the tank depending on distance. */
  function spawnGroundExplosion(x, heavy) {
    const y = state.groundLine;
    spawnExplosion(x, y - 6, heavy);
    burstDebris(x, y - 4, heavy ? 16 : 9, SPR.dirt, heavy ? 240 : 170, heavy ? 160 : 120);
    for (let i = 0; i < (heavy ? 5 : 3); i++) puffSmoke(x + rand(-16, 16), y - 4, 'dust', heavy ? 1.8 : 1.2, 1.6);
    if (state.scorches.length > 24) state.scorches.shift();
    state.scorches.push({ x, y: y + 4, t: 0, sx: heavy ? 1.5 : 1 });

    SoundFX.explode(heavy);
    const dx = state.tankX - x;
    const falloff = clamp(0, 1, 1 - Math.abs(dx) / 320);
    triggerScreenShake((heavy ? 9 : 5) * (0.35 + falloff));
    state.rockVel += Math.sign(dx || 1) * (heavy ? 90 : 55) * falloff;
    state.bounceVel += (heavy ? 60 : 35) * falloff;
  }

  function spawnScorePop(x, y, text) {
    addEffect('text', x, y, 0.65, { text });
  }

  /* ============================================================
     PLAYER FIRE
     ============================================================ */
  function fireCannon() {
    const isTwin = state.twinTimer > 0;
    state.fireCooldown = isTwin ? 0.15 : 0.22;
    SoundFX.shoot(isTwin);
    if (state.touch.skyFire || state.touch.fire) haptic(8);

    // Barrel recoils along its axis, hull rocks away, suspension compresses
    state.barrelKick = 7;
    const worldDeg = state.aimAngle + state.rock;
    const rad = worldDeg / DEG;
    state.rockVel -= Math.sin(rad) * (isTwin ? 55 : 75);
    state.bounceVel += Math.cos(rad) * 30;

    const dirX = Math.sin(rad);
    const dirY = -Math.cos(rad);
    const perpX = Math.cos(rad);
    const perpY = Math.sin(rad);

    const pivot = getTurretPivot();
    const len = TANK.muzzle * state.tankScale;
    const tipX = pivot.x + dirX * len;
    const tipY = pivot.y + dirY * len;
    const speed = SHELL_SPEED * (0.75 + 0.25 * state.speedScale);
    const offsets = isTwin ? [-5, 5] : [0];

    for (const off of offsets) {
      const bx = tipX + perpX * off;
      const by = tipY + perpY * off;
      state.bullets.push({ x: bx, y: by, px: bx, py: by, vx: dirX * speed, vy: dirY * speed, twin: isTwin });
    }

    addEffect('muzzle', tipX, tipY, 0.1, { angle: rad });
    for (let i = 0; i < 2; i++) {
      spawnParticle({
        spr: SPR.smoke,
        x: tipX,
        y: tipY,
        vx: dirX * rand(60, 110),
        vy: dirY * rand(60, 110),
        g: -15,
        wind: WIND,
        drag: 3,
        life: rand(0.5, 0.8),
        size: 14,
        s0: 0.4,
        s1: 1.6,
        a0: 0.6
      });
    }
    puffSmoke(state.tankX + rand(-30, 30), state.groundLine - 2, 'dust', 0.8, 0.7);
  }

  /* ============================================================
     ENEMY SPAWNING
     ============================================================ */
  function countAlive(type) {
    let n = 0;
    for (const e of state.enemies) if (!e.dead && (!type || e.type === type)) n++;
    return n;
  }

  function pickType() {
    const w = state.wave;
    const bomberCap = w >= 5 ? 2 : 1;
    const table = [
      ['prop', w >= 4 ? 0.2 : 0.55],
      ['fighter', w >= 2 ? 0.35 : 0.45],
      ['striker', w >= 2 ? 0.27 : 0],
      ['bomber', countAlive('bomber') >= bomberCap ? 0 : w >= 3 ? 0.18 : w >= 2 ? 0.08 : 0]
    ];
    let total = 0;
    for (const [, wt] of table) total += wt;
    let r = Math.random() * total;
    for (const [type, wt] of table) {
      r -= wt;
      if (r <= 0) return type;
    }
    return 'prop';
  }

  function spawnEnemy() {
    const type = pickType();
    const cfg = PLANE_TYPES[type];
    const s = state.planeScale;
    const w = cfg.w * s;
    const h = cfg.h * s;

    const dir = Math.random() < 0.5 ? 1 : -1;
    const x = dir === 1 ? -w * 0.6 : state.width + w * 0.6;
    const ceiling = 34 + h * 0.5;
    const floor = Math.max(ceiling + 30, state.groundLine - 170);
    const minY = clamp(ceiling, floor, state.height * cfg.alt[0] + 30);
    const maxY = clamp(minY + 20, floor, state.height * cfg.alt[1] + 30);
    const baseY = rand(minY, maxY);

    const waveBoost = 1 + Math.min(0.45, (state.wave - 1) * 0.06);
    const cruise = randRange(cfg.cruise) * waveBoost * state.speedScale;
    const spread = Math.max(8, 60 - state.wave * 7); // bomb aim error shrinks with waves

    state.enemies.push({
      type,
      cfg,
      dir,
      x,
      y: baseY,
      vx: dir * cruise,
      vy: 0,
      speed: cruise,
      cruise,
      baseY,
      weaveAmp: randRange(cfg.weaveAmp) * s,
      weaveFreq: randRange(cfg.weaveFreq),
      phase: rand(0, TAU),
      hp: cfg.hp,
      maxHp: cfg.hp,
      w,
      h,
      rot: 0,
      armed: Math.random() < cfg.armedChance,
      bombsLeft: cfg.bombs,
      releasing: false,
      bombTimer: 0,
      aimX: state.tankX + rand(-spread, spread),
      mode: 'cruise',
      diveDist: 360 * state.speedScale + 60,
      diveY: Math.min(state.groundLine - 150, Math.max(baseY + 60, state.height * 0.58)),
      dead: false,
      spinVel: 0,
      spinAcc: 0,
      extraRot: 0,
      smokeTimer: 0,
      flash: 0
    });
  }

  /* Nose follows the velocity vector (measured in the mirrored frame for left-flyers). */
  function updateEnemyRotation(e) {
    e.rot = Math.atan2(e.vy * e.dir, e.vx * e.dir) + e.extraRot;
  }

  /* Point-in-rotated-ellipse test against the plane's silhouette. */
  function hitsPlane(e, px, py) {
    const c = Math.cos(-e.rot);
    const s = Math.sin(-e.rot);
    const dx = px - e.x;
    const dy = py - e.y;
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    const rx = e.w * 0.5;
    const ry = e.h * 0.42;
    return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
  }

  /* Ballistic prediction: where would a bomb released now hit the ground? */
  function predictImpactX(x, y, vx, vy) {
    const dy = state.groundLine - 20 - y;
    if (dy <= 0) return x;
    const t = (-vy + Math.sqrt(vy * vy + 2 * GRAVITY * dy)) / GRAVITY;
    return x + vx * t * (1 - BOMB_DRAG * t * 0.5);
  }

  function spawnEnemyBomb(e) {
    state.enemyBullets.push({ x: e.x, y: e.y + e.h * 0.3, vx: e.vx * 0.98, vy: e.vy + 12 });
  }

  function spawnPowerup(x, y, vx) {
    state.powerups.push({ x, y, vx: vx * 0.3, vy: -40, phase: rand(0, 6) });
  }

  /* ============================================================
     PLAYER DAMAGE
     ============================================================ */
  function damagePlayer() {
    if (state.invulnTimer > 0 || state.mode !== 'playing') return;
    state.hull = Math.max(0, state.hull - 1);
    state.invulnTimer = 1.25;
    SoundFX.damage();
    haptic([40, 30, 60]);
    triggerDamageFlash();
    updateHUD();

    if (state.hull <= 0) {
      const c = tankLocalToWorld(60, 40);
      spawnExplosion(c.x, c.y, true);
      burstDebris(c.x, c.y, 14, SPR.debris, 260, 180);
      SoundFX.explode(true);
      endGame();
    }
  }

  /* ============================================================
     GAME LIFECYCLE
     ============================================================ */
  function clearEntities() {
    state.bullets.length = 0;
    state.enemyBullets.length = 0;
    state.enemies.length = 0;
    state.powerups.length = 0;
    for (const p of state.particles) particlePool.push(p);
    state.particles.length = 0;
    state.effects.length = 0;
    state.scorches.length = 0;
  }

  function startGame() {
    SoundFX.click();
    enterFullscreen();
    clearEntities();
    measureScreen();

    Object.assign(state, {
      mode: 'playing',
      score: 0,
      wave: 1,
      kills: 0,
      hull: 3,
      invulnTimer: 0,
      twinTimer: 0,
      fireCooldown: 0.05,
      spawnTimer: 1.1,
      aimAngle: 0,
      aimVel: 0,
      rock: 0,
      rockVel: 0,
      bounce: 0,
      bounceVel: 0,
      barrelKick: 0,
      tankVisible: true
    });

    setTwinBadge(false);
    updateHUD();
    pauseBtn.textContent = 'PAUSE [P]';
    pauseBtn.classList.remove('active');

    gsap.to(screenOverlay, {
      opacity: 0,
      duration: 0.22,
      onComplete: () => {
        screenOverlay.classList.add('hidden');
        screenOverlay.style.opacity = '';
      }
    });

    // Tank drives in from the left on its tracks, then brakes (nose dips)
    const roll = { p: 0 };
    const startX = -120 * state.tankScale;
    state.rolling = true;
    state.tankX = startX;
    gsap.to(roll, {
      p: 1,
      duration: 1.1,
      ease: 'power2.out',
      onUpdate: () => {
        const nx = startX + (state.tankHomeX - startX) * roll.p;
        state.rollDist += nx - state.tankX;
        state.tankX = nx;
      },
      onComplete: () => {
        state.rolling = false;
        state.tankX = state.tankHomeX;
        state.rockVel += 40;
      }
    });
    showWaveBanner(1);
  }

  function togglePause() {
    if (state.mode !== 'playing' && state.mode !== 'paused') return;
    SoundFX.click();
    if (state.mode === 'playing') {
      state.mode = 'paused';
      stopAim();
      pauseBtn.textContent = 'RESUME [P]';
      pauseBtn.classList.add('active');
      overlayKicker.textContent = 'HOLDING POSITION';
      overlayTitle.textContent = 'PAUSED';
      overlayDesc.textContent = 'Press P or tap Resume to return to combat.';
      statsSummary.style.display = 'none';
      startBtn.textContent = 'RESUME DEFENSE';
      screenOverlay.classList.remove('hidden');
      gsap.fromTo(overlayCard, { scale: 0.88, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.22, ease: 'back.out(1.6)' });
    } else {
      state.mode = 'playing';
      pauseBtn.textContent = 'PAUSE [P]';
      pauseBtn.classList.remove('active');
      screenOverlay.classList.add('hidden');
    }
  }

  function endGame() {
    state.mode = 'gameover';
    state.tankVisible = false;
    stopAim();
    if (state.score > state.best) {
      state.best = state.score;
      localStorage.setItem(STORAGE_KEY, String(state.best));
    }
    updateHUD();
    setTwinBadge(false);

    overlayKicker.textContent = 'ARMOR BREACHED';
    overlayTitle.textContent = 'MISSION OVER';
    overlayDesc.textContent = `You shot down ${state.kills} plane${state.kills === 1 ? '' : 's'} across Wave ${state.wave}.`;
    finalScoreEl.textContent = pad(state.score, 4);
    finalBestEl.textContent = pad(state.best, 4);
    statsSummary.style.display = 'grid';
    startBtn.textContent = 'REDEPLOY TANK';

    screenOverlay.classList.remove('hidden');
    gsap.fromTo(overlayCard, { y: 24, scale: 0.86, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.35, ease: 'back.out(1.6)', delay: 0.6 });
  }

  /* ============================================================
     SIMULATION
     ============================================================ */
  function updateTank(dt) {
    if (state.touch.aimActive && state.touch.aimTargetAngle !== null) {
      const diff = state.touch.aimTargetAngle - state.aimAngle;
      const step = clamp(-TURRET_TRAVERSE * dt, TURRET_TRAVERSE * dt, diff * Math.min(1, dt * 18));
      state.aimAngle += step;
      state.aimVel = step / Math.max(dt, 1e-4);
    } else {
      let dir = 0;
      if (state.keys.left || state.touch.left) dir -= 1;
      if (state.keys.right || state.touch.right) dir += 1;
      state.aimVel += (dir * 140 - state.aimVel) * Math.min(1, dt * 14);
      state.aimAngle += state.aimVel * dt;
    }
    state.aimAngle = clamp(-MAX_AIM_DEG, MAX_AIM_DEG, state.aimAngle);

    // Hull pitch, suspension and barrel recoil: damped springs
    state.rockVel += (-260 * state.rock - 15 * state.rockVel) * dt;
    state.rock += state.rockVel * dt;
    state.bounceVel += (-320 * state.bounce - 20 * state.bounceVel) * dt;
    state.bounce += state.bounceVel * dt;
    state.barrelKick = Math.max(0, state.barrelKick - state.barrelKick * 14 * dt - 4 * dt);

    state.exhaustTimer -= dt;
    if (state.exhaustTimer <= 0) {
      state.exhaustTimer = state.rolling ? 0.08 : 0.32;
      const ex = tankLocalToWorld(16.5, 28);
      puffSmoke(ex.x, ex.y, state.hull <= 1 ? 'dark' : '', 0.6 * state.tankScale, 0.9);
    }
    if (state.hull <= 1) {
      state.damageSmokeTimer -= dt;
      if (state.damageSmokeTimer <= 0) {
        state.damageSmokeTimer = 0.09;
        const sm = tankLocalToWorld(rand(40, 80), 32);
        puffSmoke(sm.x, sm.y, Math.random() < 0.25 ? 'fire' : 'dark', 0.9, 1.4);
      }
    }
  }

  function updateAliveEnemy(e, dt) {
    const cfg = e.cfg;
    e.phase += TAU * e.weaveFreq * dt;
    let targetY = e.baseY + Math.sin(e.phase) * e.weaveAmp;

    if (cfg.dive) {
      const ahead = (state.tankX - e.x) * e.dir;
      if (e.mode === 'cruise' && e.armed && ahead > 0 && ahead < e.diveDist) e.mode = 'dive';
      if (e.mode === 'dive' && ahead < -30) e.mode = 'climb';
      if (e.mode === 'dive') targetY = e.diveY;
      if (e.mode === 'climb') targetY = e.baseY - 30;
    }

    // Altitude hold as a critically damped spring, limited by airframe g-load
    const k = cfg.agility;
    let ay = k * k * (targetY - e.y) - 2 * k * e.vy + (Math.random() - 0.5) * cfg.turbulence;
    ay = clamp(-cfg.maxAccel, cfg.maxAccel, ay);
    const damaged = e.hp < e.maxHp;
    if (damaged) ay += 30; // losing lift
    e.vy += ay * dt;
    const maxVy = e.speed * Math.sin(cfg.maxPitch);
    e.vy = clamp(-maxVy, maxVy, e.vy);

    // Energy exchange: diving trades altitude for speed, climbing bleeds it
    const sinPitch = e.vy / e.speed;
    e.speed += (GRAVITY * 0.5 * sinPitch + (e.cruise * (damaged ? 0.85 : 1) - e.speed) * 0.9) * dt;
    e.speed = Math.max(e.cruise * 0.5, e.speed);
    e.vx = e.dir * Math.sqrt(Math.max(1, e.speed * e.speed - e.vy * e.vy));

    e.x += e.vx * dt;
    e.y += e.vy * dt;
    updateEnemyRotation(e);

    if (damaged) {
      e.smokeTimer -= dt;
      if (e.smokeTimer <= 0) {
        e.smokeTimer = 0.06;
        puffSmoke(e.x - e.dir * e.w * 0.3, e.y, 'dark', 0.7 * state.planeScale, 1);
      }
    }

    // Bombing run: release when the ballistic impact point reaches the target
    const onScreen = e.x > 10 && e.x < state.width - 10;
    if (e.armed && e.bombsLeft > 0 && onScreen) {
      if (e.releasing) {
        e.bombTimer -= dt;
        if (e.bombTimer <= 0) {
          spawnEnemyBomb(e);
          e.bombsLeft -= 1;
          e.bombTimer = cfg.bombInterval;
        }
      } else {
        const impactX = predictImpactX(e.x, e.y + e.h * 0.3, e.vx, e.vy);
        const lead = cfg.carpet ? Math.abs(e.vx) * cfg.bombInterval * (cfg.bombs - 1) * 0.5 : 0;
        if ((impactX - (e.aimX - e.dir * lead)) * e.dir >= 0) {
          e.releasing = true;
          spawnEnemyBomb(e);
          e.bombsLeft -= 1;
          e.bombTimer = cfg.bombInterval;
        }
      }
      if (e.bombsLeft === 0 && cfg.dive) e.mode = 'climb';
    }
  }

  function killEnemy(e, hitX, hitY) {
    e.dead = true;
    const cfg = e.cfg;
    addScore(cfg.pts);
    state.kills += 1;

    SoundFX.explode(e.type === 'bomber');
    spawnExplosion(hitX, hitY, e.type === 'bomber' || e.type === 'striker');
    burstDebris(hitX, hitY, e.type === 'bomber' ? 12 : 7, SPR.debris, 200);
    spawnScorePop(e.x, e.y - 12, `+${cfg.pts}`);
    if (e.type === 'bomber') triggerScreenShake(4);

    // Wreck keeps its momentum and starts to tumble
    e.vy -= 25;
    e.spinAcc = (rand(0.5, 1) * cfg.tumble * (Math.random() < 0.5 ? -1 : 1)) / DEG;
    e.spinVel = e.spinAcc * 0.2;

    const dropChance = { prop: 0.08, fighter: 0.1, striker: 0.22, bomber: 0.6 }[e.type];
    if (Math.random() < dropChance && state.powerups.length < 2) spawnPowerup(e.x, e.y, e.vx);

    const nextWave = Math.floor(state.kills / 10) + 1;
    if (nextWave > state.wave) {
      state.wave = nextWave;
      showWaveBanner(state.wave);
      updateHUD();
    }
  }

  function updateFallingEnemy(e, dt) {
    e.vy += GRAVITY * dt;
    e.vx *= Math.max(0, 1 - 0.3 * dt);
    e.spinVel += e.spinAcc * dt;
    e.extraRot += e.spinVel * dt;
    e.x += e.vx * dt;
    e.y += e.vy * dt;
    updateEnemyRotation(e);

    e.smokeTimer -= dt;
    if (e.smokeTimer <= 0) {
      e.smokeTimer = 0.035;
      puffSmoke(e.x, e.y, Math.random() < 0.4 ? 'fire' : 'dark', (e.type === 'bomber' ? 1.3 : 0.9) * state.planeScale, 1.3);
    }

    if (e.y >= state.groundLine - 4) {
      spawnGroundExplosion(e.x, true);
      if (Math.abs(e.x - state.tankX) < TANK.halfLen * state.tankScale + e.w * 0.3) damagePlayer();
      return true;
    }
    return e.x < -e.w * 1.5 || e.x > state.width + e.w * 1.5;
  }

  function updateEffects(dt) {
    const fx = state.effects;
    for (let i = fx.length - 1; i >= 0; i--) {
      fx[i].t += dt;
      if (fx[i].t >= fx[i].dur) removeAt(fx, i);
    }
    const sc = state.scorches;
    for (let i = sc.length - 1; i >= 0; i--) {
      sc[i].t += dt;
      if (sc[i].t > 6.5) sc.splice(i, 1);
    }
    // Screen shake decays exponentially
    state.shake *= Math.max(0, 1 - 14 * dt);
    if (state.shake < 0.2) state.shake = 0;
    state.shakeX = state.shake ? rand(-1, 1) * state.shake : 0;
    state.shakeY = state.shake ? rand(-1, 1) * state.shake * 0.6 : 0;

    const r = state.reticle;
    const target = state.touch.aimActive ? 1 : 0;
    r.alpha += (target - r.alpha) * Math.min(1, dt * 12);
  }

  function update(dt) {
    state.time += dt;

    for (const c of state.clouds) {
      c.x += c.speed * dt;
      if (c.x > state.width + c.w * 0.5 + 40) c.x = -c.w * 0.5 - 30;
    }
    updateParticles(dt);
    updateEffects(dt);

    if (state.mode !== 'playing') return;

    updateTank(dt);

    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    if (state.twinTimer > 0) {
      state.twinTimer = Math.max(0, state.twinTimer - dt);
      if (state.twinTimer === 0) setTwinBadge(false);
    }
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if ((state.keys.fire || state.touch.fire || state.touch.skyFire) && state.fireCooldown <= 0) fireCannon();

    state.spawnTimer -= dt;
    if (state.spawnTimer <= 0 && countAlive() < 3 + state.wave) {
      spawnEnemy();
      const baseInterval = Math.max(0.55, 1.5 - (state.wave - 1) * 0.1);
      state.spawnTimer = (baseInterval * rand(0.78, 1.22)) / Math.max(0.7, state.speedScale);
    }

    // Shells: ballistic arc
    const bullets = state.bullets;
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.px = b.x;
      b.py = b.y;
      b.vy += SHELL_GRAVITY * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y > state.groundLine) {
        puffSmoke(b.x, state.groundLine - 2, 'dust', 0.6, 0.6);
        removeAt(bullets, i);
      } else if (b.y < -40 || b.x < -40 || b.x > state.width + 40) {
        removeAt(bullets, i);
      }
    }

    // Bombs: free fall with drag; shootable mid-air
    const bombs = state.enemyBullets;
    const halfLen = TANK.halfLen * state.tankScale;
    const hullTop = state.groundLine - 52 * state.tankScale;
    for (let i = bombs.length - 1; i >= 0; i--) {
      const eb = bombs[i];
      eb.vy += GRAVITY * dt;
      eb.vx *= Math.max(0, 1 - BOMB_DRAG * dt);
      eb.x += eb.vx * dt;
      eb.y += eb.vy * dt;

      let intercepted = false;
      for (let j = bullets.length - 1; j >= 0; j--) {
        const b = bullets[j];
        const mx = (b.x + b.px) * 0.5 - eb.x;
        const my = (b.y + b.py) * 0.5 - eb.y;
        const dx = b.x - eb.x;
        const dy = b.y - eb.y;
        if (dx * dx + dy * dy < 225 || mx * mx + my * my < 225) {
          removeAt(bullets, j);
          SoundFX.hit();
          spawnExplosion(eb.x, eb.y, false);
          spawnScorePop(eb.x, eb.y - 8, '+50');
          addScore(50);
          intercepted = true;
          break;
        }
      }
      if (intercepted) {
        removeAt(bombs, i);
        continue;
      }

      const directHit = Math.abs(eb.x - state.tankX) < halfLen && eb.y > hullTop;
      if (directHit || eb.y >= state.groundLine - 4) {
        spawnGroundExplosion(eb.x, false);
        if (directHit || Math.abs(eb.x - state.tankX) < halfLen + 14) damagePlayer();
        removeAt(bombs, i);
        continue;
      }
      if (eb.x < -40 || eb.x > state.width + 40) removeAt(bombs, i);
    }
    if (state.mode !== 'playing') return;

    // Aircraft
    const enemies = state.enemies;
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      if (e.flash > 0) e.flash -= dt;

      if (e.dead) {
        if (updateFallingEnemy(e, dt)) removeAt(enemies, i);
        continue;
      }

      updateAliveEnemy(e, dt);

      // Broad phase: skip the ellipse test unless the shell is near
      const reach = e.w * 0.6 + 20;
      for (let j = bullets.length - 1; j >= 0; j--) {
        const b = bullets[j];
        if (Math.abs(b.x - e.x) > reach || Math.abs(b.y - e.y) > reach) continue;
        const mx = (b.x + b.px) * 0.5;
        const my = (b.y + b.py) * 0.5;
        if (!hitsPlane(e, b.x, b.y) && !hitsPlane(e, mx, my)) continue;

        removeAt(bullets, j);
        e.hp -= 1;
        if (e.hp <= 0) {
          killEnemy(e, b.x, b.y);
          break;
        }
        SoundFX.hit();
        e.vy += b.vy * 0.08 + 40;
        e.vx += b.vx * 0.04;
        e.speed *= 0.95;
        e.flash = 0.08;
        burstDebris(b.x, b.y, 4, SPR.debris, 140);
      }
      if (e.dead) continue;

      if ((e.dir === 1 && e.x > state.width + e.w) || (e.dir === -1 && e.x < -e.w)) removeAt(enemies, i);
    }

    // 2X pods drift down at a slow terminal speed with sway
    const pods = state.powerups;
    for (let i = pods.length - 1; i >= 0; i--) {
      const p = pods[i];
      p.phase += dt * 2.4;
      p.vy = Math.min(42, p.vy + 90 * dt);
      p.vx *= Math.max(0, 1 - 0.8 * dt);
      p.x += (p.vx + Math.sin(p.phase) * 22) * dt;
      p.y += p.vy * dt;

      let collected = false;
      for (let j = bullets.length - 1; j >= 0; j--) {
        const b = bullets[j];
        const dx = b.x - p.x;
        const dy = b.y - p.y;
        if (dx * dx + dy * dy < 484) {
          removeAt(bullets, j);
          collected = true;
          break;
        }
      }
      if (collected) {
        SoundFX.powerup();
        haptic(20);
        state.twinTimer = 9;
        setTwinBadge(true);
        spawnScorePop(p.x, p.y - 10, 'TWIN CANNON!');
        removeAt(pods, i);
        continue;
      }
      if (p.y > state.groundLine - 10 || p.x < -30 || p.x > state.width + 30) removeAt(pods, i);
    }
  }

  /* ============================================================
     RENDERER
     One setTransform + drawImage per sprite. No save/restore churn,
     no gradients or shadows built at draw time.
     ============================================================ */
  function setXform(x, y, rot, sx, sy) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    ctx.setTransform(
      DPR * c * sx, DPR * s * sx,
      -DPR * s * sy, DPR * c * sy,
      DPR * (x + state.shakeX), DPR * (y + state.shakeY)
    );
  }

  function blit(spr) {
    ctx.drawImage(spr.canvas, spr.x, spr.y, spr.w, spr.h);
  }

  function drawTank() {
    const s = state.tankScale;
    const idle = state.mode === 'playing' ? Math.sin(state.time * 52) * 0.35 : 0;
    const blink = state.invulnTimer > 0 ? 0.55 + 0.45 * Math.abs(Math.cos(state.invulnTimer * 22)) : 1;

    // Contact shadow on the ground
    ctx.globalAlpha = 0.55;
    setXform(state.tankX, state.groundLine + 3, 0, s * 2.2, s * 0.22);
    ctx.drawImage(SPR.scorch.canvas, -32, -32, 64, 64);

    ctx.globalAlpha = blink;
    const baseX = state.tankX;
    const baseY = state.groundLine + state.bounce + idle;
    const rock = state.rock / DEG;

    // Barrel + sight line, rotating about the trunnion
    setXform(baseX, baseY, rock, s, s);
    ctx.translate(TANK.pivotX - TANK.pivotX, TANK.pivotY - TANK.baseY);
    ctx.rotate(state.aimAngle / DEG);
    ctx.strokeStyle = 'rgba(57, 229, 140, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(0, -28);
    ctx.lineTo(0, -194);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.translate(-TANK.pivotX, -TANK.pivotY + state.barrelKick);
    blit(SPR.tank_barrel);

    // Body in tank-local units
    setXform(baseX, baseY, rock, s, s);
    ctx.translate(-TANK.pivotX, -TANK.baseY);
    blit(SPR.tank_body);

    ctx.strokeStyle = '#4a5148';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([2, 2.6]);
    ctx.lineDashOffset = -state.rollDist / s;
    ctx.stroke(TRACK_LINKS);
    ctx.setLineDash([]);

    const wheelRot = state.rollDist / (7 * s);
    for (const [cx, cy, kind] of TANK_WHEELS) {
      ctx.translate(cx, cy);
      ctx.rotate(wheelRot);
      blit(kind === 'big' ? SPR.tank_wheelBig : SPR.tank_wheelSmall);
      ctx.rotate(-wheelRot);
      ctx.translate(-cx, -cy);
    }
    blit(SPR.tank_skirt);
    ctx.globalAlpha = 1;
  }

  function drawPlane(e) {
    const k = state.planeScale;
    const cfg = e.cfg;
    setXform(e.x, e.y, e.rot, e.dir * k, k);
    ctx.translate(-cfg.w * 0.5, -cfg.h * 0.5);

    if (!e.dead) {
      // Engine effects drawn behind the airframe
      for (const f of cfg.flames) {
        const len = f.len * rand(0.75, 1.15);
        ctx.globalAlpha = rand(0.7, 1);
        ctx.fillStyle = '#ffb347';
        ctx.beginPath();
        ctx.moveTo(f.x - len, f.y);
        ctx.lineTo(f.x, f.y - f.half);
        ctx.lineTo(f.x, f.y + f.half);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    let spr = SPR[`plane_${e.type}`];
    if (e.type === 'striker' && e.bombsLeft === 0) spr = SPR.plane_striker_empty;
    if (e.flash > 0) spr = SPR[`plane_${e.type}_flash`];
    blit(spr);

    if (!e.dead) {
      // Spinning propeller blur
      for (let i = 0; i < cfg.props.length; i++) {
        const p = cfg.props[i];
        const sy = 0.35 + 0.65 * Math.abs(Math.sin(state.time * 70 + i));
        ctx.globalAlpha = 0.25 + 0.3 * sy;
        ctx.fillStyle = 'rgb(225,225,215)';
        ctx.beginPath();
        ctx.ellipse(p.cx, p.cy, p.rx, p.ry * sy, 0, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  function render() {
    const w = state.width;
    const h = state.height;

    // Static sky, grid and ground: one blit
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(bgCanvas, Math.round(state.shakeX * DPR), Math.round(state.shakeY * DPR));

    // Clouds (parallax)
    for (const c of state.clouds) {
      ctx.globalAlpha = c.alpha;
      setXform(c.x, c.y, 0, c.w / 128, c.h / 128);
      blit(SPR.cloud);
    }

    // Scorch marks
    for (const sc of state.scorches) {
      ctx.globalAlpha = 0.9 * (sc.t < 1.5 ? 1 : Math.max(0, 1 - (sc.t - 1.5) / 5));
      setXform(sc.x, sc.y, 0, (46 / 64) * sc.sx * 1.2, (9 / 64) * 1.2);
      blit(SPR.scorch);
    }
    ctx.globalAlpha = 1;

    for (const e of state.enemies) drawPlane(e);

    for (const b of state.enemyBullets) {
      setXform(b.x, b.y, Math.atan2(b.vy, b.vx) - Math.PI / 2, 1, 1);
      blit(SPR.bomb);
    }

    for (const p of state.powerups) {
      const sc = 0.85 + 0.15 * Math.sin(state.time * 7);
      setXform(p.x, p.y, 0, sc, sc);
      blit(SPR.pod);
    }

    if (state.tankVisible) drawTank();

    for (const b of state.bullets) {
      setXform(b.x, b.y, Math.atan2(b.vx, -b.vy), 1, 1);
      blit(b.twin ? SPR.bullet_twin : SPR.bullet);
    }

    // Particles: smoke and debris
    for (const p of state.particles) {
      const t = p.life / p.maxLife;
      const sc = (p.s0 + (p.s1 - p.s0) * t) * (p.size / p.spr.w);
      ctx.globalAlpha = p.a0 * (1 - t);
      if (p.additive) ctx.globalCompositeOperation = 'lighter';
      setXform(p.x, p.y, p.rot, sc, sc);
      blit(p.spr);
      if (p.additive) ctx.globalCompositeOperation = 'source-over';
    }

    // Timed effects
    for (const fx of state.effects) {
      const t = fx.t / fx.dur;
      if (fx.kind === 'ring') {
        const r = fx.r0 + (fx.r1 - fx.r0) * (1 - (1 - t) * (1 - t));
        ctx.globalAlpha = 1 - t;
        setXform(fx.x, fx.y, 0, 1, 1);
        ctx.strokeStyle = '#ffd56b';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.stroke();
      } else if (fx.kind === 'core') {
        const e = 1 - Math.pow(2, -10 * t);
        const sc = fx.s0 + (fx.s1 - fx.s0) * e;
        ctx.globalAlpha = 1 - t;
        ctx.globalCompositeOperation = 'lighter';
        setXform(fx.x, fx.y, 0, sc, sc);
        blit(SPR.core);
        ctx.globalCompositeOperation = 'source-over';
      } else if (fx.kind === 'muzzle') {
        ctx.globalAlpha = 1 - t;
        ctx.globalCompositeOperation = 'lighter';
        setXform(fx.x, fx.y, fx.angle, 0.35 + 0.6 * t, 0.6 + 0.9 * t);
        blit(SPR.muzzle);
        ctx.globalCompositeOperation = 'source-over';
      } else if (fx.kind === 'text') {
        const y = fx.y - 34 * (1 - (1 - t) * (1 - t));
        ctx.globalAlpha = 1 - t;
        setXform(fx.x, y, 0, 0.6 + 0.45 * Math.min(1, t * 3), 0.6 + 0.45 * Math.min(1, t * 3));
        ctx.font = '700 13px "Share Tech Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(0,0,0,0.85)';
        ctx.fillText(fx.text, 0, 2);
        ctx.fillStyle = '#ffe27a';
        ctx.fillText(fx.text, 0, 0);
      } else if (fx.kind === 'tap') {
        ctx.globalAlpha = 1 - t;
        setXform(fx.x, fx.y, 0, 1, 1);
        ctx.strokeStyle = 'rgba(57, 229, 140, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 5 + 19 * t, 0, TAU);
        ctx.stroke();
      }
    }

    // Aim reticle
    const r = state.reticle;
    if (r.alpha > 0.02) {
      ctx.globalAlpha = r.alpha;
      setXform(r.x, r.y, state.time * 1.5, 1, 1);
      ctx.strokeStyle = 'rgba(57, 229, 140, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }

  /* ============================================================
     MAIN LOOP
     Driven by requestAnimationFrame, which runs at the display's native
     refresh rate (60/90/120/144/240 Hz). Simulation uses the real frame
     delta, so motion is identical at any rate.
     ============================================================ */
  let lastTime = 0;
  let fpsFrames = 0;
  let fpsAccum = 0;

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
    lastTime = now;

    if (state.mode !== 'paused') update(dt);
    render();

    fpsFrames++;
    fpsAccum += dt;
    if (fpsAccum >= 0.5) {
      fpsValueEl.textContent = pad(Math.round(fpsFrames / fpsAccum), 3);
      fpsFrames = 0;
      fpsAccum = 0;
    }
  }

  /* ============================================================
     INPUT: KEYBOARD, DECK BUTTONS, SKY TOUCH
     ============================================================ */
  function syncDeckVisuals() {
    btnLeft.classList.toggle('pressed', state.keys.left || state.touch.left);
    btnRight.classList.toggle('pressed', state.keys.right || state.touch.right);
    btnFire.classList.toggle('pressed', state.keys.fire || state.touch.fire || state.touch.skyFire);
  }

  window.addEventListener('keydown', (e) => {
    const code = e.code;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code)) e.preventDefault();
    if (e.repeat && !['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD'].includes(code)) return;

    if (code === 'ArrowLeft' || code === 'KeyA') state.keys.left = true;
    if (code === 'ArrowRight' || code === 'KeyD') state.keys.right = true;
    if (code === 'Space' || code === 'KeyZ' || code === 'ArrowUp' || code === 'KeyW') {
      if (state.mode === 'title' || state.mode === 'gameover') {
        startGame();
        return;
      }
      state.keys.fire = true;
    }
    if (code === 'Enter' && (state.mode === 'title' || state.mode === 'gameover')) {
      startGame();
      return;
    }
    if (code === 'KeyP' || code === 'Escape') togglePause();
    if (code === 'KeyM') toggleMuteUI();
    if (code === 'KeyF') toggleFullscreen();
    syncDeckVisuals();
  });

  window.addEventListener('keyup', (e) => {
    const code = e.code;
    if (code === 'ArrowLeft' || code === 'KeyA') state.keys.left = false;
    if (code === 'ArrowRight' || code === 'KeyD') state.keys.right = false;
    if (code === 'Space' || code === 'KeyZ' || code === 'ArrowUp' || code === 'KeyW') state.keys.fire = false;
    syncDeckVisuals();
  });

  function bindDeckButton(el, prop) {
    const press = (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      state.touch[prop] = true;
      syncDeckVisuals();
      haptic(6);
      if (prop === 'fire' && (state.mode === 'title' || state.mode === 'gameover')) startGame();
    };
    const release = (e) => {
      e.preventDefault();
      state.touch[prop] = false;
      syncDeckVisuals();
    };
    el.addEventListener('pointerdown', press);
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  bindDeckButton(btnLeft, 'left');
  bindDeckButton(btnRight, 'right');
  bindDeckButton(btnFire, 'fire');

  /* Touch / mouse on the sky: the barrel swings toward the finger and the
     cannon fires while the finger stays down. Uses the cached sky rect,
     so pointer moves never force a layout read. */
  function aimTowardPointer(clientX, clientY) {
    const px = clientX - state.skyRect.left;
    const py = clientY - state.skyRect.top;
    const pivot = getTurretPivot();
    const dx = px - pivot.x;
    const dy = Math.min(-12, py - pivot.y);
    const deg = Math.atan2(dx, -dy) * DEG - state.rock;
    state.touch.aimTargetAngle = clamp(-MAX_AIM_DEG, MAX_AIM_DEG, deg);
    state.reticle.x = px;
    state.reticle.y = py;
  }

  skyScreen.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'playing') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try { skyScreen.setPointerCapture(e.pointerId); } catch (_) {}
    state.touch.pointerId = e.pointerId;
    state.touch.aimActive = true;
    state.touch.skyFire = true;
    aimTowardPointer(e.clientX, e.clientY);
    addEffect('tap', state.reticle.x, state.reticle.y, 0.35);
    syncDeckVisuals();
  });

  // pointerrawupdate (Chromium) delivers moves at the device's native
  // sampling rate without waiting for the next frame: lowest-latency aiming.
  const moveEvent = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';
  skyScreen.addEventListener(moveEvent, (e) => {
    if (!state.touch.aimActive || e.pointerId !== state.touch.pointerId || state.mode !== 'playing') return;
    aimTowardPointer(e.clientX, e.clientY);
  });

  function stopAim(e) {
    if (e && state.touch.pointerId !== null && e.pointerId !== state.touch.pointerId) return;
    state.touch.aimActive = false;
    state.touch.aimTargetAngle = null;
    state.touch.skyFire = false;
    state.touch.pointerId = null;
    state.aimVel = 0;
    syncDeckVisuals();
  }
  skyScreen.addEventListener('pointerup', stopAim);
  skyScreen.addEventListener('pointercancel', stopAim);
  skyScreen.addEventListener('lostpointercapture', stopAim);
  skyScreen.addEventListener('contextmenu', (e) => e.preventDefault());

  /* iOS Safari ignores user-scalable=no, so block pinch and double-tap zoom. */
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length > 1) e.preventDefault();
  }, { passive: false });
  let lastTouchEnd = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    const interactive = e.target.closest && e.target.closest('button, a, input, textarea, select, label, [role=button]');
    if (!interactive && now - lastTouchEnd < 300) e.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });

  function toggleMuteUI() {
    const muted = SoundFX.toggleMute();
    muteBtn.textContent = muted ? 'SFX OFF' : 'SFX ON';
    muteBtn.classList.toggle('active', muted);
    if (!muted) SoundFX.click();
  }

  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function enterFullscreen() {
    if (isFullscreen()) return;
    const el = document.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
    if (req) {
      try {
        const result = req.call(el);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (_) {}
    }
  }

  function exitFullscreen() {
    if (!isFullscreen()) return;
    const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
    if (exit) {
      try {
        const result = exit.call(document);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (_) {}
    }
  }

  function syncFullscreenUI() {
    const isFull = isFullscreen();
    fullscreenBtn.textContent = isFull ? 'EXIT [F]' : 'FULL [F]';
    fullscreenBtn.classList.toggle('active', isFull);
    measureScreen();
  }

  function toggleFullscreen() {
    SoundFX.click();
    if (!isFullscreen()) enterFullscreen();
    else exitFullscreen();
  }

  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);

  fullscreenBtn.addEventListener('click', toggleFullscreen);
  pauseBtn.addEventListener('click', togglePause);
  muteBtn.addEventListener('click', toggleMuteUI);
  startBtn.addEventListener('click', () => {
    if (state.mode === 'paused') togglePause();
    else startGame();
  });

  // ResizeObserver catches every layout change of the sky (rotation, URL bar,
  // fullscreen) without polling.
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => measureScreen()).observe(skyScreen);
  }
  window.addEventListener('resize', measureScreen);
  window.addEventListener('scroll', measureScreen, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.mode === 'playing') togglePause();
    lastTime = 0; // avoid a giant dt after returning
  });

  /* ============================================================
     BOOT
     ============================================================ */
  async function boot() {
    measureScreen();
    initClouds();
    updateHUD();

    const tl = gsap.timeline();
    tl.from(chassis, { y: 16, opacity: 0, duration: 0.42, ease: 'power3.out' })
      .from(hullPips, { scale: 0, opacity: 0, stagger: 0.08, duration: 0.24, ease: 'back.out(2)' }, '-=0.2')
      .from(overlayCard, { scale: 0.85, opacity: 0, y: 12, duration: 0.34, ease: 'back.out(1.6)' }, '-=0.16');

    startBtn.disabled = true;
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    } catch (_) {}
    await buildSprites();
    startBtn.disabled = false;
    requestAnimationFrame(frame);
  }

  boot();
})();
