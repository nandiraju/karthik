(() => {
  'use strict';

  /* ============================================================
     DOM REFERENCES
     ============================================================ */
  const chassis = document.getElementById('chassis');
  const skyScreen = document.getElementById('skyScreen');
  const cloudsLayer = document.getElementById('cloudsLayer');
  const gameLayer = document.getElementById('gameLayer');
  const fxLayer = document.getElementById('fxLayer');
  const playerJetEl = document.getElementById('playerJet');
  const tankTurretGroupEl = document.getElementById('tankTurretGroup');
  const tankBarrelEl = document.getElementById('tankBarrel');
  const damageFlashEl = document.getElementById('damageFlash');
  const waveBannerEl = document.getElementById('waveBanner');
  const powerupBadgeEl = document.getElementById('powerupBadge');

  const scoreValueEl = document.getElementById('scoreValue');
  const bestValueEl = document.getElementById('bestValue');
  const waveValueEl = document.getElementById('waveValue');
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

  /* ============================================================
     TACTILE WEB AUDIO SYNTHESIZER (NO EXTERNAL ASSETS NEEDED)
     ============================================================ */
  const SoundFX = (() => {
    let ctx = null;
    let muted = false;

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
      const bufferSize = Math.floor(c.sampleRate * duration);
      const buffer = c.createBuffer(1, bufferSize, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 1.5);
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


  const aimReticleEl = document.getElementById('aimReticle');
  const tankWheelEls = Array.from(document.querySelectorAll('#tankWheels .tank-wheel'));
  const tankTrackLinksEl = document.getElementById('tankTrackLinks');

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
  const MAX_PARTICLES = 240;

  // Tank geometry in SVG units (viewBox 0 0 120 70)
  const TANK = { w: 120, h: 70, pivotX: 60, pivotY: 24, baseY: 66, muzzle: 50, halfLen: 56 };

  /* ============================================================
     AIRCRAFT CATALOGUE
     Every type has its own silhouette, size, cruise speed, altitude
     band, agility and attack pattern. Ranges are [min, max].
     ============================================================ */
  const PLANE_TYPES = {
    // Slow propeller scout: low, wobbly in turbulence, occasional single bomb
    prop: {
      w: 70, h: 30, hp: 1, pts: 75,
      cruise: [118, 148], alt: [0.16, 0.5],
      weaveAmp: [8, 20], weaveFreq: [0.18, 0.32],
      agility: 2.2, maxAccel: 150, maxPitch: 0.35, turbulence: 170,
      bombs: 1, armedChance: 0.6, bombInterval: 0, tumble: 260
    },
    // Fast jet fighter: high speed, aggressive weaving, rarely bombs
    fighter: {
      w: 78, h: 28, hp: 1, pts: 125,
      cruise: [250, 300], alt: [0.1, 0.42],
      weaveAmp: [22, 46], weaveFreq: [0.3, 0.55],
      agility: 3.6, maxAccel: 430, maxPitch: 0.6, turbulence: 60,
      bombs: 1, armedChance: 0.35, bombInterval: 0, tumble: 440
    },
    // Attack jet: cruises high, dives at the tank, releases a pair, pulls up
    striker: {
      w: 86, h: 32, hp: 2, pts: 175,
      cruise: [175, 200], alt: [0.1, 0.26],
      weaveAmp: [6, 12], weaveFreq: [0.15, 0.25],
      agility: 2.6, maxAccel: 320, maxPitch: 0.62, turbulence: 80,
      bombs: 2, armedChance: 1, bombInterval: 0.12, dive: true, tumble: 300
    },
    // Heavy bomber: slow, high, steady; lays a carpet of bombs over the tank
    bomber: {
      w: 150, h: 52, hp: 5, pts: 400,
      cruise: [70, 88], alt: [0.06, 0.2],
      weaveAmp: [3, 6], weaveFreq: [0.08, 0.12],
      agility: 1.2, maxAccel: 45, maxPitch: 0.15, turbulence: 30,
      bombs: 4, armedChance: 1, bombInterval: 0.28, carpet: true, tumble: 40
    }
  };

  /* Side-profile silhouettes, nose pointing RIGHT. Flipped with scaleX(-1). */
  function createEnemySVG(type) {
    if (type === 'prop') {
      return `
        <svg viewBox="0 0 70 30" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="gProp" x1="0" y1="8" x2="0" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#b8ad84"/><stop offset="55%" stop-color="#857b57"/><stop offset="100%" stop-color="#4e4732"/>
            </linearGradient>
          </defs>
          <path d="M5 14 L3 3 Q4.5 1.8 7 2.6 L17 13 Z" fill="#7a7050" stroke="#2a2618" stroke-width="1" stroke-linejoin="round"/>
          <ellipse cx="11" cy="15.5" rx="8" ry="1.8" fill="#6b6246" stroke="#2a2618" stroke-width="0.8"/>
          <path d="M3 13.5 L22 11 L50 9 C57 9 61 11.5 61 15 C61 18.5 57 21 50 21 L22 18.5 L3 16 Z" fill="url(#gProp)" stroke="#2a2618" stroke-width="1.1"/>
          <rect x="8" y="12.4" width="4" height="4.2" fill="#b3261e" opacity="0.9"/>
          <path d="M28 18.6 Q36 16.4 46 18 L44.5 21.6 Q36 22.6 28 20.8 Z" fill="#6b6246" stroke="#2a2618" stroke-width="0.9"/>
          <path d="M34 9.8 Q40.5 4.2 47 9.2 Z" fill="#a9d6ef" stroke="#2a2618" stroke-width="0.9"/>
          <line x1="40.5" y1="5.6" x2="40.5" y2="9.5" stroke="#2a2618" stroke-width="0.6"/>
          <path d="M54 9.3 C59 9 63 11 63.5 15 C63 19 59 21 54 20.7 Z" fill="#a8322a" stroke="#2a2618" stroke-width="0.9"/>
          <path d="M63.5 12.5 Q67.6 15 63.5 17.5 Z" fill="#d9d3bf" stroke="#2a2618" stroke-width="0.7"/>
          <ellipse class="prop-disc" cx="66" cy="15" rx="1.2" ry="12.5" fill="rgba(225,225,215,0.5)"/>
        </svg>`;
    }
    if (type === 'fighter') {
      return `
        <svg viewBox="0 0 80 28" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="gFighter" x1="0" y1="8" x2="0" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#b9c3cc"/><stop offset="55%" stop-color="#7c8792"/><stop offset="100%" stop-color="#454d56"/>
            </linearGradient>
          </defs>
          <path class="jet-flame" d="M0 15 L8 12.6 L8 17.4 Z" fill="#ffb347"/>
          <path d="M10 12 L5.5 1 L12 1 L27 12 Z" fill="#8f2a24" stroke="#1d2126" stroke-width="1" stroke-linejoin="round"/>
          <path d="M8 12 L30 10 L52 9 C62 9 70 11.5 78 14.5 C70 16.6 62 18.6 52 19 L30 19 L8 18 Z" fill="url(#gFighter)" stroke="#1d2126" stroke-width="1.1"/>
          <rect x="6" y="11.8" width="3.5" height="6.4" rx="1" fill="#2c3137"/>
          <path d="M39 15.2 L50 15.2 L50 19 L42 19 Z" fill="#23282e"/>
          <path d="M24 16 L47 16 L36 21.5 L21 19.5 Z" fill="#69737e" stroke="#1d2126" stroke-width="0.9" stroke-linejoin="round"/>
          <path d="M8 16 L20 16 L14 19.5 L6 18.4 Z" fill="#69737e" stroke="#1d2126" stroke-width="0.8"/>
          <path d="M50 9.2 C55 4.4 63 5.4 67 10.6 Z" fill="#ffd36b" stroke="#1d2126" stroke-width="0.9"/>
          <line x1="78" y1="14.5" x2="80" y2="14.5" stroke="#1d2126" stroke-width="0.9"/>
        </svg>`;
    }
    if (type === 'striker') {
      return `
        <svg viewBox="0 0 86 32" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="gStriker" x1="0" y1="10" x2="0" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#8c977f"/><stop offset="55%" stop-color="#5b6551"/><stop offset="100%" stop-color="#343b2f"/>
            </linearGradient>
          </defs>
          <path d="M6 16 L2 3.5 L9.5 3.5 L17 15 Z" fill="#4c5543" stroke="#1b1f18" stroke-width="1" stroke-linejoin="round"/>
          <path d="M4 16 L24 14 L58 12 C70 12 78 14 84 17 C78 19.6 70 21.6 58 22 L24 21 L4 19 Z" fill="url(#gStriker)" stroke="#1b1f18" stroke-width="1.1"/>
          <path class="jet-flame" d="M10 10.5 L17 9 L17 12 Z" fill="#ffa040"/>
          <path d="M18 8 L40 8 C44 8 44.5 13 40 13 L18 13 C16.4 13 16.4 8 18 8 Z" fill="#6a7560" stroke="#1b1f18" stroke-width="1"/>
          <ellipse cx="41.6" cy="10.5" rx="1.3" ry="2.1" fill="#1f241c"/>
          <path d="M33 18 L56 18 L54 21.4 L33 21.4 Z" fill="#4f5946" stroke="#1b1f18" stroke-width="0.9"/>
          <g class="payload">
            <ellipse cx="42" cy="24.6" rx="6.5" ry="2" fill="#2b2f34" stroke="#111" stroke-width="0.7"/>
            <path d="M35 23 L36.5 24.6 L35 26.2 Z" fill="#2b2f34"/>
            <line x1="42" y1="21.4" x2="42" y2="22.6" stroke="#111" stroke-width="0.8"/>
          </g>
          <path d="M62 12.2 C66 7.5 72 8 75 13 Z" fill="#9fd5ec" stroke="#1b1f18" stroke-width="0.9"/>
          <rect x="22" y="15.5" width="7" height="2" fill="#a12a22"/>
        </svg>`;
    }
    // bomber
    return `
      <svg viewBox="0 0 150 52" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="gBomber" x1="0" y1="16" x2="0" y2="35" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#7d838b"/><stop offset="55%" stop-color="#4d535b"/><stop offset="100%" stop-color="#2a2e33"/>
          </linearGradient>
        </defs>
        <path d="M8 23 L4 2 L15 2 L35 20 Z" fill="#454b52" stroke="#16191c" stroke-width="1.1" stroke-linejoin="round"/>
        <rect x="6.5" y="6" width="7" height="3" fill="#a12a22"/>
        <path d="M6 26 L27 26 L18 30.5 L4 29.5 Z" fill="#3d4349" stroke="#16191c" stroke-width="0.9"/>
        <path d="M80 27 L96 27 C99 27 100.5 29 100.5 30.5 C100.5 32 99 33 96 33 L80 33 Z" fill="#33383e" stroke="#16191c" stroke-width="0.9"/>
        <ellipse class="prop-disc" cx="101.5" cy="30" rx="1" ry="8" fill="rgba(220,220,220,0.4)"/>
        <path d="M6 24 L20 20 L120 17 C134 17 144 21 148 26 C144 31 134 34 120 34 L20 31 L6 28 Z" fill="url(#gBomber)" stroke="#16191c" stroke-width="1.2"/>
        <path d="M134 18.6 C142 20 147 23 148 26 C147 28.2 144 29.4 140 29.4 L134 29.4 Z" fill="#a7d4ea" opacity="0.85" stroke="#16191c" stroke-width="0.9"/>
        <path d="M138 19.5 L138 29.4 M143 21.5 L143 29" stroke="#16191c" stroke-width="0.6"/>
        <path d="M112 17.3 C116 13 124 13 128 17.5 Z" fill="#a7d4ea" stroke="#16191c" stroke-width="0.9"/>
        <path d="M60 17.8 Q66 12.8 72 17.6 Z" fill="#a7d4ea" stroke="#16191c" stroke-width="0.8"/>
        <path d="M56 26.5 L98 26.5 L93 31 L56 31 Z" fill="#3d4349" stroke="#16191c" stroke-width="1"/>
        <path d="M64 31 L90 32.6 C94 32.6 96 34 96 36 C96 38 94 39 90 39 L68 39 C66 39 64 36 64 31 Z" fill="#40464d" stroke="#16191c" stroke-width="1"/>
        <ellipse class="prop-disc" cx="97" cy="36" rx="1.2" ry="9.5" fill="rgba(225,225,225,0.5)"/>
        <line x1="72" y1="33" x2="108" y2="33.2" stroke="#16191c" stroke-width="0.8" stroke-dasharray="3 2"/>
        <g fill="#16191c" opacity="0.7">
          <circle cx="36" cy="23" r="1"/><circle cx="44" cy="22.6" r="1"/><circle cx="52" cy="22.2" r="1"/><circle cx="100" cy="21" r="1"/>
        </g>
      </svg>`;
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
    // Tank pose and suspension springs
    tankX: 180,
    tankHomeX: 180,
    rolling: false,
    rollDist: 0,
    rock: 0, // hull pitch in degrees (recoil / blast)
    rockVel: 0,
    bounce: 0, // suspension compression in px
    bounceVel: 0,
    exhaustTimer: 0,
    damageSmokeTimer: 0,
    time: 0,
    aimAngle: 0, // barrel angle relative to the hull: -78 (left) .. +78 (right), 0 = straight up
    aimVel: 0,
    bullets: [],
    enemyBullets: [],
    enemies: [],
    powerups: [],
    particles: [],
    clouds: [],
    keys: { left: false, right: false, fire: false },
    touch: { left: false, right: false, fire: false, skyFire: false, aimActive: false, aimTargetAngle: null, pointerId: null }
  };

  const setTankX = gsap.quickSetter(playerJetEl, 'x', 'px');
  const setTankY = gsap.quickSetter(playerJetEl, 'y', 'px');
  const setTankRot = gsap.quickSetter(playerJetEl, 'rotation', 'deg');
  // SVG parts are transformed with explicit attributes: rotate(deg cx cy) pivots
  // exactly on the trunnion / axle, independent of GSAP's SVG origin handling.
  const barrelKick = { y: 0 };
  function setTurretRot(deg) {
    tankTurretGroupEl.setAttribute('transform', `rotate(${deg.toFixed(2)} ${TANK.pivotX} ${TANK.pivotY})`);
  }
  function setBarrelKick() {
    if (tankBarrelEl) tankBarrelEl.setAttribute('transform', `translate(0 ${barrelKick.y.toFixed(2)})`);
  }

  const rand = (a, b) => a + Math.random() * (b - a);
  const randRange = (r) => rand(r[0], r[1]);
  const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
  const DEG = 180 / Math.PI;

  /* Converts a point in tank SVG units to sky-screen pixels, honouring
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
     LAYOUT & RESPONSIVE SCALING
     ============================================================ */
  function measureScreen() {
    const rect = skyScreen.getBoundingClientRect();
    state.width = Math.max(240, rect.width);
    state.height = Math.max(260, rect.height);
    // Ground ridge is 54px tall; tracks sit 16px into it for depth
    state.groundLine = state.height - 38;
    state.tankScale = clamp(0.72, 1, state.width / 520);
    state.planeScale = clamp(0.68, 1, state.width / 640);
    // Narrow screens are crossed in less time, so slow everything down proportionally
    state.speedScale = clamp(0.55, 1, state.width / 900);
    state.tankHomeX = state.width * 0.5;
    if (!state.rolling) state.tankX = state.tankHomeX;
    renderPlayer();
  }

  function initClouds() {
    cloudsLayer.innerHTML = '';
    state.clouds = [];
    const cloudCount = Math.max(7, Math.round(state.width / 110));
    for (let i = 0; i < cloudCount; i++) {
      const el = document.createElement('div');
      el.className = 'cloud';
      const depth = Math.random(); // far clouds are smaller, fainter and slower (parallax)
      const w = 70 + depth * 160;
      const h = 20 + depth * 38;
      const x = Math.random() * state.width;
      const y = 20 + Math.random() * Math.max(100, state.height * 0.62);
      const speed = (8 + depth * 26) * (WIND > 0 ? 1 : -1);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.opacity = String(0.55 + depth * 0.45);
      cloudsLayer.appendChild(el);
      gsap.set(el, { x, y });
      state.clouds.push({ el, x, y, w, h, speed });
    }
  }

  /* ============================================================
     HUD & VISUAL FEEDBACK
     ============================================================ */
  function pad(num, digits = 4) {
    return String(Math.floor(num)).padStart(digits, '0');
  }

  function updateHUD() {
    scoreValueEl.textContent = pad(state.score, 4);
    bestValueEl.textContent = pad(state.best, 4);
    waveValueEl.textContent = pad(state.wave, 2);
    hullPips.forEach((pip, idx) => {
      pip.classList.toggle('off', idx >= state.hull);
    });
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
    if (active) {
      gsap.to(powerupBadgeEl, { opacity: 1, scale: 1, duration: 0.25, ease: 'back.out(2)' });
    } else {
      gsap.to(powerupBadgeEl, { opacity: 0, scale: 0.85, duration: 0.2 });
    }
  }

  function haptic(ms) {
    if (navigator.vibrate) {
      try { navigator.vibrate(ms); } catch (_) {}
    }
  }

  /* ============================================================
     PARTICLE SYSTEM (smoke, debris, dirt) - simulated in the tick
     so it obeys gravity, wind and drag and freezes on pause.
     ============================================================ */
  function spawnParticle(opts) {
    if (state.particles.length >= MAX_PARTICLES) return;
    const el = document.createElement('div');
    el.className = opts.cls;
    fxLayer.appendChild(el);
    const p = {
      el,
      x: opts.x,
      y: opts.y,
      vx: opts.vx || 0,
      vy: opts.vy || 0,
      g: opts.g || 0, // positive falls, negative rises (hot smoke is buoyant)
      drag: opts.drag ?? 1.2,
      wind: opts.wind ?? 0,
      life: 0,
      maxLife: opts.life || 1,
      s0: opts.s0 ?? 0.5,
      s1: opts.s1 ?? 1.6,
      a0: opts.a0 ?? 0.9,
      rot: opts.rot || 0,
      vr: opts.vr || 0,
      groundBounce: Boolean(opts.groundBounce)
    };
    state.particles.push(p);
    renderParticle(p);
  }

  function renderParticle(p) {
    const t = p.life / p.maxLife;
    gsap.set(p.el, {
      x: p.x,
      y: p.y,
      scale: p.s0 + (p.s1 - p.s0) * t,
      rotation: p.rot,
      opacity: p.a0 * (1 - t)
    });
  }

  function updateParticles(dt) {
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.el.remove();
        state.particles.splice(i, 1);
        continue;
      }
      const dragF = Math.max(0, 1 - p.drag * dt);
      p.vx = (p.vx - p.wind) * dragF + p.wind;
      p.vy = p.vy * dragF + p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.groundBounce && p.y > state.groundLine + 6) {
        p.y = state.groundLine + 6;
        p.vy *= -0.3;
        p.vx *= 0.5;
        p.vr *= 0.5;
      }
      renderParticle(p);
    }
  }

  function puffSmoke(x, y, kind = '', size = 1, life = 1.1) {
    spawnParticle({
      cls: kind ? `smoke ${kind}` : 'smoke',
      x: x + rand(-2, 2),
      y: y + rand(-2, 2),
      vx: rand(-10, 10),
      vy: rand(-18, -6),
      g: kind === 'dust' ? -4 : -22,
      wind: WIND,
      drag: 1.4,
      life: life * rand(0.8, 1.2),
      s0: 0.4 * size,
      s1: 2.2 * size,
      a0: kind === 'fire' ? 1 : 0.8,
      rot: rand(0, 360),
      vr: rand(-40, 40)
    });
  }

  function burstDebris(x, y, count, cls, speed, upBias = 0) {
    for (let i = 0; i < count; i++) {
      const a = rand(0, Math.PI * 2);
      const v = speed * rand(0.4, 1);
      spawnParticle({
        cls,
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - upBias,
        g: GRAVITY,
        drag: 0.4,
        life: rand(0.7, 1.3),
        s0: rand(0.8, 1.6),
        s1: rand(0.6, 1.2),
        a0: 1,
        rot: rand(0, 360),
        vr: rand(-720, 720),
        groundBounce: true
      });
    }
  }

  /* ============================================================
     GSAP FLASH FX (short-lived, purely visual)
     ============================================================ */
  function spawnMuzzleFlash(x, y, angleDeg) {
    const flash = document.createElement('div');
    flash.className = 'muzzle-flash';
    fxLayer.appendChild(flash);
    gsap.set(flash, { x, y, scaleX: 0.6, scaleY: 1.1, rotation: angleDeg, opacity: 1 });
    gsap.to(flash, {
      scaleX: 1.6,
      scaleY: 2.4,
      opacity: 0,
      duration: 0.1,
      ease: 'power2.out',
      onComplete: () => flash.remove()
    });
  }

  function spawnExplosion(x, y, heavy = false) {
    const ring = document.createElement('div');
    ring.className = 'explosion-ring';
    fxLayer.appendChild(ring);
    gsap.set(ring, { x, y, scale: 0.4, opacity: 1 });
    gsap.to(ring, {
      scale: heavy ? 3.6 : 2.5,
      opacity: 0,
      duration: heavy ? 0.45 : 0.34,
      ease: 'power2.out',
      onComplete: () => ring.remove()
    });

    const core = document.createElement('div');
    core.className = 'explosion-core';
    fxLayer.appendChild(core);
    gsap.set(core, { x, y, scale: 0.5, opacity: 1 });
    gsap.to(core, {
      scale: heavy ? 2.8 : 1.9,
      opacity: 0,
      duration: heavy ? 0.38 : 0.26,
      ease: 'expo.out',
      onComplete: () => core.remove()
    });

    const sparkCount = heavy ? 12 : 7;
    for (let i = 0; i < sparkCount; i++) {
      const spark = document.createElement('div');
      spark.className = 'spark';
      fxLayer.appendChild(spark);
      const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.4;
      const dist = (heavy ? 38 : 26) + Math.random() * 28;
      gsap.set(spark, { x, y, scale: 0.8 + Math.random() * 0.6, opacity: 1 });
      gsap.to(spark, {
        x: x + Math.cos(angle) * dist,
        y: y + Math.sin(angle) * dist + 14, // sparks sag under gravity
        scale: 0.1,
        opacity: 0,
        duration: 0.3 + Math.random() * 0.2,
        ease: 'power3.out',
        onComplete: () => spark.remove()
      });
    }
    // Lingering smoke cloud after the fireball
    const puffs = heavy ? 6 : 3;
    for (let i = 0; i < puffs; i++) puffSmoke(x + rand(-10, 10), y + rand(-6, 6), 'dark', heavy ? 1.6 : 1.1, 1.4);
  }

  /* Bomb or wreck hitting the dirt: fireball, flying soil, dust, scorch,
     and a shockwave that rocks the tank depending on distance. */
  function spawnGroundExplosion(x, heavy) {
    const y = state.groundLine;
    spawnExplosion(x, y - 6, heavy);
    burstDebris(x, y - 4, heavy ? 16 : 9, 'debris dirt', heavy ? 240 : 170, heavy ? 160 : 120);
    for (let i = 0; i < (heavy ? 5 : 3); i++) puffSmoke(x + rand(-16, 16), y - 4, 'dust', heavy ? 1.8 : 1.2, 1.6);

    const scorch = document.createElement('div');
    scorch.className = 'scorch';
    fxLayer.appendChild(scorch);
    gsap.set(scorch, { x, y: y + 4, scaleX: heavy ? 1.5 : 1, opacity: 0.9 });
    gsap.to(scorch, { opacity: 0, duration: 5, delay: 1.5, ease: 'power1.in', onComplete: () => scorch.remove() });

    SoundFX.explode(heavy);
    const dx = state.tankX - x;
    const dist = Math.abs(dx);
    const falloff = clamp(0, 1, 1 - dist / 320);
    triggerScreenShake((heavy ? 9 : 5) * (0.35 + falloff));
    // Shockwave pushes the hull away from the blast
    state.rockVel += Math.sign(dx || 1) * (heavy ? 90 : 55) * falloff;
    state.bounceVel += (heavy ? 60 : 35) * falloff;
  }

  function spawnScorePop(x, y, text) {
    const pop = document.createElement('div');
    pop.className = 'score-pop';
    pop.textContent = text;
    fxLayer.appendChild(pop);
    gsap.set(pop, { x, y, scale: 0.6, opacity: 1 });
    gsap.to(pop, {
      y: y - 34,
      scale: 1.05,
      opacity: 0,
      duration: 0.65,
      ease: 'power2.out',
      onComplete: () => pop.remove()
    });
  }

  function spawnTapRing(x, y) {
    const ring = document.createElement('div');
    ring.className = 'tap-ring';
    fxLayer.appendChild(ring);
    gsap.set(ring, { x, y, scale: 0.3, opacity: 1 });
    gsap.to(ring, { scale: 1.4, opacity: 0, duration: 0.35, ease: 'power2.out', onComplete: () => ring.remove() });
  }

  function triggerScreenShake(intensity = 6) {
    gsap.killTweensOf(skyScreen, 'x,y');
    const tl = gsap.timeline();
    tl.to(skyScreen, { x: -intensity, y: intensity * 0.5, duration: 0.04 })
      .to(skyScreen, { x: intensity, y: -intensity * 0.4, duration: 0.04 })
      .to(skyScreen, { x: -intensity * 0.5, y: intensity * 0.25, duration: 0.04 })
      .to(skyScreen, { x: 0, y: 0, duration: 0.06, ease: 'power2.out' });
  }

  function triggerDamageFlash() {
    gsap.killTweensOf(damageFlashEl);
    gsap.fromTo(damageFlashEl, { opacity: 0.95 }, { opacity: 0, duration: 0.42, ease: 'power2.out' });
    triggerScreenShake(8);
  }

  /* ============================================================
     PLAYER FIRE
     ============================================================ */
  function fireCannon() {
    const isTwin = state.twinTimer > 0;
    state.fireCooldown = isTwin ? 0.15 : 0.22;
    SoundFX.shoot(isTwin);
    if (state.touch.skyFire || state.touch.fire) haptic(8);

    // Barrel recoils along its own axis, hull rocks away from the shot,
    // suspension compresses.
    gsap.killTweensOf(barrelKick);
    gsap.fromTo(barrelKick, { y: 7 }, { y: 0, duration: 0.24, ease: 'power3.out', onUpdate: setBarrelKick });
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

    const offsets = isTwin ? [-5, 5] : [0];
    const speed = SHELL_SPEED * (0.75 + 0.25 * state.speedScale);

    offsets.forEach((off) => {
      const el = document.createElement('div');
      el.className = isTwin ? 'bullet twin' : 'bullet';
      gameLayer.appendChild(el);
      const bx = tipX + perpX * off;
      const by = tipY + perpY * off;
      const b = { el, x: bx, y: by, px: bx, py: by, vx: dirX * speed, vy: dirY * speed };
      state.bullets.push(b);
      renderBullet(b);
    });

    spawnMuzzleFlash(tipX, tipY, worldDeg);
    // Muzzle blast smoke thrown forward, then drifting
    for (let i = 0; i < 2; i++) {
      spawnParticle({
        cls: 'smoke',
        x: tipX,
        y: tipY,
        vx: dirX * rand(60, 110),
        vy: dirY * rand(60, 110),
        g: -15,
        wind: WIND,
        drag: 3,
        life: rand(0.5, 0.8),
        s0: 0.4,
        s1: 1.6,
        a0: 0.6
      });
    }
    // Blast kicks up dust under the hull
    puffSmoke(state.tankX + rand(-30, 30), state.groundLine - 2, 'dust', 0.8, 0.7);
  }

  function renderBullet(b) {
    // .bullet is a vertical streak; 0deg = pointing up
    const deg = Math.atan2(b.vx, -b.vy) * DEG;
    gsap.set(b.el, { x: b.x - 2.5, y: b.y - 9, rotation: deg });
  }

  /* ============================================================
     ENEMY SPAWNING
     ============================================================ */
  function countAlive(type) {
    let n = 0;
    for (const e of state.enemies) if (!e.dead && e.type === type) n++;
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
    const total = table.reduce((sum, [, wt]) => sum + wt, 0);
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

    const el = document.createElement('div');
    el.className = `enemy-jet plane-${type}`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.innerHTML = createEnemySVG(type);
    gameLayer.appendChild(el);

    const dir = Math.random() < 0.5 ? 1 : -1;
    const x = dir === 1 ? -w * 0.6 : state.width + w * 0.6;
    const ceiling = 34 + h * 0.5;
    const floor = Math.max(ceiling + 30, state.groundLine - 170);
    const minY = clamp(ceiling, floor, state.height * cfg.alt[0] + 30);
    const maxY = clamp(minY + 20, floor, state.height * cfg.alt[1] + 30);
    const baseY = rand(minY, maxY);

    const waveBoost = 1 + Math.min(0.45, (state.wave - 1) * 0.06);
    const cruise = randRange(cfg.cruise) * waveBoost * state.speedScale;

    // Bomb aim error shrinks as waves progress
    const spread = Math.max(8, 60 - state.wave * 7);

    const e = {
      el,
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
      phase: rand(0, Math.PI * 2),
      hp: cfg.hp,
      maxHp: cfg.hp,
      w,
      h,
      rotDeg: 0,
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
      payloadEl: el.querySelector('.payload')
    };
    state.enemies.push(e);
    renderEnemy(e);
  }

  function renderEnemy(e) {
    // Nose follows the velocity vector. With scaleX(-1) the nose points left,
    // so the angle is measured in the mirrored frame.
    e.rotDeg = Math.atan2(e.vy * e.dir, e.vx * e.dir) * DEG + e.extraRot;
    gsap.set(e.el, { x: e.x - e.w * 0.5, y: e.y - e.h * 0.5, scaleX: e.dir, rotation: e.rotDeg });
  }

  /* Point-in-rotated-ellipse test against the plane's silhouette. */
  function hitsPlane(e, px, py) {
    const a = -e.rotDeg / DEG; // ellipse is symmetric, so the mirror flip does not matter
    const dx = px - e.x;
    const dy = py - e.y;
    const lx = dx * Math.cos(a) - dy * Math.sin(a);
    const ly = dx * Math.sin(a) + dy * Math.cos(a);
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
    const el = document.createElement('div');
    el.className = 'enemy-bullet';
    gameLayer.appendChild(el);
    // Bomb leaves the belly carrying the aircraft's velocity
    const bx = e.x;
    const by = e.y + e.h * 0.3;
    const b = { el, x: bx, y: by, vx: e.vx * 0.98, vy: e.vy + 12 };
    state.enemyBullets.push(b);
    renderBomb(b);
  }

  function renderBomb(b) {
    // Element's long axis points down; align it with the velocity
    const deg = Math.atan2(b.vy, b.vx) * DEG - 90;
    gsap.set(b.el, { x: b.x - 3.5, y: b.y - 7.5, rotation: deg });
  }

  function spawnPowerup(x, y, vx) {
    const el = document.createElement('div');
    el.className = 'powerup-pod';
    el.textContent = '2X';
    gameLayer.appendChild(el);
    gsap.set(el, { x: x - 14, y: y - 14, scale: 0.6 });
    gsap.to(el, { scale: 1.12, repeat: -1, yoyo: true, duration: 0.45, ease: 'sine.inOut' });
    state.powerups.push({ el, x, y, vx: vx * 0.3, vy: -40, phase: rand(0, 6) });
  }

  /* ============================================================
     PLAYER RENDER & DAMAGE
     ============================================================ */
  function renderPlayer() {
    const s = state.tankScale;
    // Engine idle vibration on top of the suspension spring
    const idle = state.mode === 'playing' ? Math.sin(state.time * 52) * 0.35 : 0;
    gsap.set(playerJetEl, { scale: s });
    setTankX(state.tankX - TANK.pivotX);
    setTankY(state.groundLine - TANK.baseY + state.bounce + idle);
    setTankRot(state.rock);
    setTurretRot(state.aimAngle);
  }

  function spinWheels(distance) {
    state.rollDist += distance;
    const deg = (state.rollDist / (7 * state.tankScale)) * DEG;
    tankWheelEls.forEach((w) => w.setAttribute('transform', `rotate(${deg.toFixed(1)} ${w.dataset.cx} ${w.dataset.cy})`));
    if (tankTrackLinksEl) tankTrackLinksEl.style.strokeDashoffset = String(-state.rollDist / state.tankScale);
  }

  function damagePlayer() {
    if (state.invulnTimer > 0 || state.mode !== 'playing') return;
    state.hull = Math.max(0, state.hull - 1);
    state.invulnTimer = 1.25;
    SoundFX.damage();
    haptic([40, 30, 60]);
    triggerDamageFlash();
    updateHUD();

    gsap.killTweensOf(playerJetEl, 'opacity');
    gsap.fromTo(playerJetEl, { opacity: 0.35 }, { opacity: 1, duration: 0.14, repeat: 8, yoyo: true, ease: 'none' });

    if (state.hull <= 0) {
      const c = tankLocalToWorld(60, 40);
      spawnExplosion(c.x, c.y, true);
      burstDebris(c.x, c.y, 14, 'debris', 260, 180);
      SoundFX.explode(true);
      endGame();
    }
  }

  /* ============================================================
     GAME LIFECYCLE
     ============================================================ */
  function clearEntities() {
    state.bullets.forEach((b) => b.el.remove());
    state.enemyBullets.forEach((b) => b.el.remove());
    state.enemies.forEach((e) => e.el.remove());
    state.powerups.forEach((p) => p.el.remove());
    state.particles.forEach((p) => p.el.remove());
    state.bullets = [];
    state.enemyBullets = [];
    state.enemies = [];
    state.powerups = [];
    state.particles = [];
  }

  function startGame() {
    SoundFX.click();
    enterFullscreen();
    clearEntities();
    measureScreen();

    state.mode = 'playing';
    state.score = 0;
    state.wave = 1;
    state.kills = 0;
    state.hull = 3;
    state.invulnTimer = 0;
    state.twinTimer = 0;
    state.fireCooldown = 0.05;
    state.spawnTimer = 1.1;
    state.aimAngle = 0;
    state.aimVel = 0;
    state.rock = 0;
    state.rockVel = 0;
    state.bounce = 0;
    state.bounceVel = 0;

    gsap.set(playerJetEl, { opacity: 1 });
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
    const startX = -TANK.w * state.tankScale;
    state.rolling = true;
    state.tankX = startX;
    gsap.to(roll, {
      p: 1,
      duration: 1.1,
      ease: 'power2.out',
      onUpdate: () => {
        const nx = startX + (state.tankHomeX - startX) * roll.p;
        spinWheels(nx - state.tankX);
        state.tankX = nx;
      },
      onComplete: () => {
        state.rolling = false;
        state.tankX = state.tankHomeX;
        state.rockVel += 40; // braking pitch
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
     PER-FRAME UPDATES
     ============================================================ */
  function updateTank(dt) {
    // Turret traverse: touch/mouse target angle or keyboard rate control,
    // both limited to a realistic slew rate.
    if (state.touch.aimActive && state.touch.aimTargetAngle !== null) {
      const diff = state.touch.aimTargetAngle - state.aimAngle;
      const step = clamp(-TURRET_TRAVERSE * dt, TURRET_TRAVERSE * dt, diff * Math.min(1, dt * 18));
      state.aimAngle += step;
      state.aimVel = step / Math.max(dt, 1e-4);
    } else {
      let dir = 0;
      if (state.keys.left || state.touch.left) dir -= 1;
      if (state.keys.right || state.touch.right) dir += 1;
      const targetVel = dir * 140;
      state.aimVel += (targetVel - state.aimVel) * Math.min(1, dt * 14);
      state.aimAngle += state.aimVel * dt;
    }
    state.aimAngle = clamp(-MAX_AIM_DEG, MAX_AIM_DEG, state.aimAngle);

    // Hull pitch and suspension: damped springs
    const rockAcc = -260 * state.rock - 15 * state.rockVel;
    state.rockVel += rockAcc * dt;
    state.rock += state.rockVel * dt;
    const bounceAcc = -320 * state.bounce - 20 * state.bounceVel;
    state.bounceVel += bounceAcc * dt;
    state.bounce += state.bounceVel * dt;

    // Diesel exhaust: idle puffs, thicker when badly damaged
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
    renderPlayer();
  }

  function updateAliveEnemy(e, dt) {
    const cfg = e.cfg;
    e.phase += Math.PI * 2 * e.weaveFreq * dt;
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

    // Energy exchange: diving trades altitude for speed, climbing bleeds it;
    // the engine pulls airspeed back toward cruise.
    const sinPitch = e.vy / e.speed;
    const cruiseTarget = e.cruise * (damaged ? 0.85 : 1);
    e.speed += (GRAVITY * 0.5 * sinPitch + (cruiseTarget - e.speed) * 0.9) * dt;
    e.speed = Math.max(e.cruise * 0.5, e.speed);
    e.vx = e.dir * Math.sqrt(Math.max(1, e.speed * e.speed - e.vy * e.vy));

    e.x += e.vx * dt;
    e.y += e.vy * dt;
    renderEnemy(e);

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
      if (e.bombsLeft === 0) {
        if (e.payloadEl) e.payloadEl.style.display = 'none';
        if (cfg.dive) e.mode = 'climb';
      }
    }
  }

  function killEnemy(e, hitX, hitY) {
    e.dead = true;
    e.el.classList.add('dead');
    const cfg = e.cfg;
    addScore(cfg.pts);
    state.kills += 1;

    SoundFX.explode(e.type === 'bomber');
    spawnExplosion(hitX, hitY, e.type === 'bomber' || e.type === 'striker');
    burstDebris(hitX, hitY, e.type === 'bomber' ? 12 : 7, 'debris', 200);
    spawnScorePop(e.x, e.y - 12, `+${cfg.pts}`);
    if (e.type === 'bomber') triggerScreenShake(4);

    // Wreck keeps its momentum and starts to tumble
    e.vy -= 25;
    e.spinAcc = rand(0.5, 1) * cfg.tumble * (Math.random() < 0.5 ? -1 : 1);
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
    renderEnemy(e);

    e.smokeTimer -= dt;
    if (e.smokeTimer <= 0) {
      e.smokeTimer = 0.035;
      puffSmoke(e.x, e.y, Math.random() < 0.4 ? 'fire' : 'dark', (e.type === 'bomber' ? 1.3 : 0.9) * state.planeScale, 1.3);
    }

    if (e.y >= state.groundLine - 4) {
      spawnGroundExplosion(e.x, true);
      // Wreck crashing onto the tank damages it
      if (Math.abs(e.x - state.tankX) < (TANK.halfLen * state.tankScale + e.w * 0.3)) damagePlayer();
      return true;
    }
    return e.x < -e.w * 1.5 || e.x > state.width + e.w * 1.5;
  }

  function tick(_time, deltaMs) {
    const dt = Math.min(0.05, deltaMs / 1000);
    if (state.mode === 'paused') return;

    state.time += dt;

    for (const c of state.clouds) {
      c.x += c.speed * dt;
      if (c.speed > 0 && c.x > state.width + 40) c.x = -c.w - 30;
      else if (c.speed < 0 && c.x < -c.w - 40) c.x = state.width + 30;
      gsap.set(c.el, { x: c.x, y: c.y });
    }
    updateParticles(dt);

    if (state.mode !== 'playing') return;

    // 1. Tank: aim, springs, exhaust
    updateTank(dt);

    // 2. Timers & firing
    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    if (state.twinTimer > 0) {
      state.twinTimer = Math.max(0, state.twinTimer - dt);
      if (state.twinTimer === 0) setTwinBadge(false);
    }
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if ((state.keys.fire || state.touch.fire || state.touch.skyFire) && state.fireCooldown <= 0) {
      fireCannon();
    }

    // 3. Spawning
    state.spawnTimer -= dt;
    const alive = state.enemies.filter((e) => !e.dead).length;
    if (state.spawnTimer <= 0 && alive < 3 + state.wave) {
      spawnEnemy();
      const baseInterval = Math.max(0.55, 1.5 - (state.wave - 1) * 0.1);
      state.spawnTimer = (baseInterval * rand(0.78, 1.22)) / Math.max(0.7, state.speedScale);
    }

    // 4. Shells: ballistic arc
    for (let i = state.bullets.length - 1; i >= 0; i--) {
      const b = state.bullets[i];
      b.px = b.x;
      b.py = b.y;
      b.vy += SHELL_GRAVITY * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y > state.groundLine) {
        puffSmoke(b.x, state.groundLine - 2, 'dust', 0.6, 0.6);
        b.el.remove();
        state.bullets.splice(i, 1);
      } else if (b.y < -40 || b.x < -40 || b.x > state.width + 40) {
        b.el.remove();
        state.bullets.splice(i, 1);
      } else {
        renderBullet(b);
      }
    }

    // 5. Bombs: free fall with drag; shootable mid-air
    for (let i = state.enemyBullets.length - 1; i >= 0; i--) {
      const eb = state.enemyBullets[i];
      eb.vy += GRAVITY * dt;
      eb.vx *= Math.max(0, 1 - BOMB_DRAG * dt);
      eb.x += eb.vx * dt;
      eb.y += eb.vy * dt;
      renderBomb(eb);

      let intercepted = false;
      for (let j = state.bullets.length - 1; j >= 0; j--) {
        const b = state.bullets[j];
        const mx = (b.x + b.px) * 0.5;
        const my = (b.y + b.py) * 0.5;
        if (Math.hypot(b.x - eb.x, b.y - eb.y) < 15 || Math.hypot(mx - eb.x, my - eb.y) < 15) {
          b.el.remove();
          state.bullets.splice(j, 1);
          eb.el.remove();
          state.enemyBullets.splice(i, 1);
          SoundFX.hit();
          spawnExplosion(eb.x, eb.y, false);
          spawnScorePop(eb.x, eb.y - 8, '+50');
          addScore(50);
          intercepted = true;
          break;
        }
      }
      if (intercepted) continue;

      // Direct hit on the hull
      const halfLen = TANK.halfLen * state.tankScale;
      const hullTop = state.groundLine - 52 * state.tankScale;
      const directHit = Math.abs(eb.x - state.tankX) < halfLen && eb.y > hullTop;
      if (directHit || eb.y >= state.groundLine - 4) {
        eb.el.remove();
        state.enemyBullets.splice(i, 1);
        spawnGroundExplosion(eb.x, false);
        // Blast radius: near misses still hurt
        if (directHit || Math.abs(eb.x - state.tankX) < halfLen + 14) damagePlayer();
        continue;
      }
      if (eb.x < -40 || eb.x > state.width + 40) {
        eb.el.remove();
        state.enemyBullets.splice(i, 1);
      }
    }

    // 6. Aircraft
    for (let i = state.enemies.length - 1; i >= 0; i--) {
      const e = state.enemies[i];

      if (e.dead) {
        if (updateFallingEnemy(e, dt)) {
          e.el.remove();
          state.enemies.splice(i, 1);
        }
        continue;
      }

      updateAliveEnemy(e, dt);

      for (let j = state.bullets.length - 1; j >= 0; j--) {
        const b = state.bullets[j];
        const mx = (b.x + b.px) * 0.5;
        const my = (b.y + b.py) * 0.5;
        if (!hitsPlane(e, b.x, b.y) && !hitsPlane(e, mx, my)) continue;

        b.el.remove();
        state.bullets.splice(j, 1);
        e.hp -= 1;

        if (e.hp <= 0) {
          killEnemy(e, b.x, b.y);
          break;
        }
        // Non-lethal hit: impact knocks the plane, sparks fly
        SoundFX.hit();
        e.vy += b.vy * 0.08 + 40;
        e.vx += b.vx * 0.04;
        e.speed *= 0.95;
        burstDebris(b.x, b.y, 4, 'debris', 140);
        e.el.classList.add('hit-flash');
        setTimeout(() => e.el.classList.remove('hit-flash'), 80);
      }
      if (e.dead) continue;

      if ((e.dir === 1 && e.x > state.width + e.w) || (e.dir === -1 && e.x < -e.w)) {
        e.el.remove();
        state.enemies.splice(i, 1);
      }
    }

    // 7. 2X pods: pop up, then drift down at a slow terminal speed with sway
    for (let i = state.powerups.length - 1; i >= 0; i--) {
      const p = state.powerups[i];
      p.phase += dt * 2.4;
      p.vy = Math.min(42, p.vy + 90 * dt);
      p.vx *= Math.max(0, 1 - 0.8 * dt);
      p.x += (p.vx + Math.sin(p.phase) * 22) * dt;
      p.y += p.vy * dt;
      gsap.set(p.el, { x: p.x - 14, y: p.y - 14 });

      let collected = false;
      for (let j = state.bullets.length - 1; j >= 0; j--) {
        const b = state.bullets[j];
        if (Math.hypot(b.x - p.x, b.y - p.y) < 22) {
          b.el.remove();
          state.bullets.splice(j, 1);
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
        p.el.remove();
        state.powerups.splice(i, 1);
        continue;
      }

      if (p.y > state.groundLine - 10 || p.x < -30 || p.x > state.width + 30) {
        p.el.remove();
        state.powerups.splice(i, 1);
      }
    }
  }

  /* ============================================================
     KEYBOARD, TOUCH PAD & SKY AIMING CONTROLS
     ============================================================ */
  function syncDeckVisuals() {
    btnLeft.classList.toggle('pressed', state.keys.left || state.touch.left);
    btnRight.classList.toggle('pressed', state.keys.right || state.touch.right);
    btnFire.classList.toggle('pressed', state.keys.fire || state.touch.fire || state.touch.skyFire);
  }

  window.addEventListener('keydown', (e) => {
    const code = e.code;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code)) {
      e.preventDefault();
    }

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
     cannon fires for as long as the finger stays down. Drag to track. */
  function aimTowardPointer(e) {
    const rect = skyScreen.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const pivot = getTurretPivot();
    const dx = px - pivot.x;
    const dy = Math.min(-12, py - pivot.y);
    // Barrel angle is relative to the hull, so remove the current rock
    const deg = Math.atan2(dx, -dy) * DEG - state.rock;
    state.touch.aimTargetAngle = clamp(-MAX_AIM_DEG, MAX_AIM_DEG, deg);
    gsap.set(aimReticleEl, { x: px, y: py });
  }

  skyScreen.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'playing') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try { skyScreen.setPointerCapture(e.pointerId); } catch (_) {}
    state.touch.pointerId = e.pointerId;
    state.touch.aimActive = true;
    state.touch.skyFire = true;
    aimTowardPointer(e);
    const rect = skyScreen.getBoundingClientRect();
    spawnTapRing(e.clientX - rect.left, e.clientY - rect.top);
    gsap.to(aimReticleEl, { opacity: 1, duration: 0.12 });
    syncDeckVisuals();
  });

  skyScreen.addEventListener('pointermove', (e) => {
    if (!state.touch.aimActive || e.pointerId !== state.touch.pointerId || state.mode !== 'playing') return;
    aimTowardPointer(e);
  });

  function stopAim(e) {
    if (e && state.touch.pointerId !== null && e.pointerId !== state.touch.pointerId) return;
    state.touch.aimActive = false;
    state.touch.aimTargetAngle = null;
    state.touch.skyFire = false;
    state.touch.pointerId = null;
    state.aimVel = 0;
    gsap.to(aimReticleEl, { opacity: 0, duration: 0.2 });
    syncDeckVisuals();
  }
  skyScreen.addEventListener('pointerup', stopAim);
  skyScreen.addEventListener('pointercancel', stopAim);
  skyScreen.addEventListener('lostpointercapture', stopAim);
  skyScreen.addEventListener('contextmenu', (e) => e.preventDefault());

  /* iOS Safari ignores user-scalable=no, so block pinch and double-tap zoom. */
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false }
  );
  let lastTouchEnd = 0;
  document.addEventListener(
    'touchend',
    (e) => {
      const now = Date.now();
      const interactive = e.target.closest && e.target.closest('button, a, input, textarea, select, label, [role=button]');
      if (!interactive && now - lastTouchEnd < 300) e.preventDefault();
      lastTouchEnd = now;
    },
    { passive: false }
  );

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

  window.addEventListener('resize', measureScreen);
  window.addEventListener('orientationchange', () => setTimeout(measureScreen, 250));
  // Auto-pause when the tab is hidden (phone lock, app switch)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.mode === 'playing') togglePause();
  });

  /* ============================================================
     BOOT SEQUENCE (GSAP POWER-ON ANIMATION)
     ============================================================ */
  function boot() {
    // Pivot points for SVG transforms (in viewBox units)
    gsap.set(playerJetEl, { transformOrigin: `${TANK.pivotX}px ${TANK.baseY}px` });

    measureScreen();
    initClouds();
    updateHUD();

    const tl = gsap.timeline();
    tl.from(chassis, { y: 16, opacity: 0, duration: 0.42, ease: 'power3.out' })
      .from(hullPips, { scale: 0, opacity: 0, stagger: 0.08, duration: 0.24, ease: 'back.out(2)' }, '-=0.2')
      .from(overlayCard, { scale: 0.85, opacity: 0, y: 12, duration: 0.34, ease: 'back.out(1.6)' }, '-=0.16');

    gsap.ticker.add(tick);
  }

  boot();
})();
