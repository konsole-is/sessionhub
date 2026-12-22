import { useEffect, useId, useState, type CSSProperties } from 'react';
import logo from '../../assets/logo.svg?raw';
import { alphabet, MatrixCanvas, MatrixRain } from './MatrixRain.tsx';
import mascot from './Octopus.module.css';
import styles from './UsbLaunch.module.css';

const artwork = { __html: logo };
const finaleMs = 2350;
const sequence = [
  { pose: 'aim', ms: 420 },
  { pose: 'flip', ms: 920 },
  { pose: 'stuck', ms: 280 },
  { pose: 'charge', ms: 800 },
  { pose: 'break', ms: finaleMs },
] as const;

const fractures = [
  'M-8 -3 L-26 -21 -34 -19 -53 -42 M-4 -9 L-8 -31 2 -49 0 -62 M5 -4 L20 -20 36 -20 57 -41 M6 1 L24 9 44 3 70 14 M4 7 L17 27 16 41 30 55 M-6 7 L-14 17 -29 23 -43 49 M-8 1 L-32 6 -46 0 -69 8 M-26 -21 L-8 -31 20 -20 24 9 17 27 -14 17 -32 6 Z',
  'M-53 -42 L-72 -50 -86 -73 M0 -62 L-15 -92 -8 -125 M57 -41 L83 -47 90 -62 137 -86 M70 14 L102 3 127 14 164 5 M30 55 L52 70 49 90 83 126 M-43 49 L-45 67 -76 88 M-69 8 L-90 -4 -122 1 M-8 -31 L-31 -62 -57 -74 M36 -20 L55 0 70 14 M16 41 L-9 49 -29 23 -46 0 -34 -19 M-9 49 L-21 73 -16 102 M44 3 L72 34 85 37 112 71',
  'M-86 -73 L-116 -79 -148 -138 -211 -167 M-8 -125 L-15 -149 5 -204 -7 -247 M137 -86 L162 -111 182 -108 231 -149 M164 5 L188 -11 225 -5 280 -27 M83 126 L99 130 153 197 M-76 88 L-97 92 -128 141 -199 172 M-122 1 L-170 24 -209 18 -242 27 M90 -62 L75 -85 107 -144 98 -156 M112 71 L171 88 189 115 214 121 M-16 102 L-29 149 -19 187 -44 237 M-72 -50 L-69 8 -98 44 -128 47 M83 -47 L102 3 85 37 52 70 -21 73 -45 67',
  'M-211 -167 L-238 -206 -387 -280 M-7 -247 L-69 -336 -43 -490 M231 -149 L284 -160 334 -216 516 -282 M280 -27 L314 -15 358 -33 460 -14 603 -73 M153 197 L180 281 292 399 M-199 172 L-213 208 -363 319 M-242 27 L-321 10 -455 82 -594 41 M-116 -79 L-176 -48 -232 -72 -287 -69 M-148 -138 L-115 -144 -72 -128 -8 -125 M137 -86 L184 -41 188 -11 M225 -5 L199 68 171 88 M-97 92 L-72 142 -29 149',
];

const pieces = Array.from({ length: 22 }, (_, index) => {
  const angle = (index * 2 * Math.PI) / 22;
  const reach = 240 + ((index * 107) % 310);
  return {
    x: Math.cos(angle),
    y: Math.sin(angle),
    reach,
    radius: 90 + ((index * 37) % 57),
  };
});

const tile = 40;
let glyphs: HTMLCanvasElement | undefined;

function renderGlyphs() {
  const sheet = document.createElement('canvas');
  const colors = ['#defff1', '#62ffb5', '#12e76b'];
  sheet.width = alphabet.length * tile;
  sheet.height = colors.length * tile;
  const ctx = sheet.getContext('2d')!;
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  colors.forEach((color, row) => {
    ctx.fillStyle = color;
    for (let i = 0; i < alphabet.length; i++) {
      ctx.fillText(alphabet[i]!, (i + 0.5) * tile, (row + 0.5) * tile);
    }
  });
  return sheet;
}

function drawFall(ctx: CanvasRenderingContext2D, width: number, height: number, seconds: number) {
  const t = (seconds * 1000) / finaleMs;
  ctx.clearRect(0, 0, width, height);
  if (t <= 0.1) return;

  const size = Math.min(width / 640, 760 / 640, height / 420);
  const burst = Math.min(1, (t - 0.1) / 0.18);
  const zoom = 1.45 * (1 - (1 - burst) ** 2) + 10 * Math.max(0, (t - 0.37) / 0.4) ** 3;
  const edge = Math.hypot(width, height) / 2;
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-0.45 * t);
  if (90 * size * zoom < edge) {
    ctx.beginPath();
    for (const { x, y, radius } of pieces) {
      ctx.lineTo(x * radius * size * zoom, y * radius * size * zoom);
    }
    ctx.closePath();
    ctx.strokeStyle = '#64ffe0';
    ctx.lineWidth = 6 * size * zoom;
    ctx.stroke();
    ctx.strokeStyle = '#ecffff';
    ctx.lineWidth *= 0.45;
    ctx.stroke();
    ctx.clip();
  }

  const roll = Math.min(1, Math.max(0, (t - 0.13) / 0.54));
  const plunge = (4 * roll * (1 - roll)) ** 2;
  const depth = Math.min(width, height) * 0.14;
  const core = depth * (1 - plunge) + size * 59 * plunge;
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, core * 4);
  glow.addColorStop(0, '#000505');
  glow.addColorStop(0.16, '#000505');
  glow.addColorStop(0.22, `rgb(5, ${34 + 184 * plunge}, ${23 + 135 * plunge})`);
  glow.addColorStop(0.28, `rgb(4, ${48 + 57 * plunge}, ${29 + 44 * plunge})`);
  glow.addColorStop(0.45, '#04452e');
  glow.addColorStop(1, '#000905');
  ctx.fillStyle = glow;
  ctx.fillRect(-edge, -edge, edge * 2, edge * 2);
  glyphs ??= renderGlyphs();
  ctx.fillStyle = '#22e980';
  const travel = 8 * t + 42 * t * t + 440 * Math.max(0, t - 0.8) ** 2;
  ctx.rotate(1.4 * Math.min(1, Math.max(0, (t - 0.18) / 0.4)));
  const columns = 84;
  for (let column = 0; column < columns; column++) {
    ctx.rotate((2 * Math.PI) / columns);
    const seed = (column * 137 + column * column * 23) % 101;
    const offset = travel * (0.75 + (seed % 11) / 20) + seed;
    for (let row = Math.ceil(offset); row < offset + 33; row++) {
      const distance = row - offset;
      const radius = (core * 24) / distance;
      if (radius > edge * 1.2) continue;
      const behind = (row + seed) % 14;
      if (behind > 10) continue;
      const index = seed * 31 + row * 17 + Math.floor(seconds * 6);
      ctx.globalAlpha = (1 - behind / 12) * (1 - distance / 35);
      const shade = behind === 0 ? 0 : behind < 3 ? 1 : 2;
      const cell = radius / (distance + 1);
      const twist = 1.6 * plunge * (distance / 33) ** 2;
      if (twist) ctx.rotate(twist);
      if (cell > 16) ctx.fillRect(-0.6, radius - cell, 1.2, cell);
      const w = radius * 0.096;
      const h = Math.min(radius * 0.11, cell);
      ctx.drawImage(
        glyphs,
        (index % alphabet.length) * tile,
        shade * tile,
        tile,
        tile,
        -w / 2,
        radius - h / 2,
        w,
        h,
      );
      if (twist) ctx.rotate(-twist);
    }
  }
}

function ShatteringGlass() {
  return (
    <g>
      <g className={styles.cracks}>
        {fractures.map((d, index) => (
          <path
            key={index}
            d={d}
            strokeWidth={index < 2 ? 2 : 1}
            pathLength={1}
            style={{ animationDelay: `${index * 22}ms` }}
          />
        ))}
      </g>
      <path fill="#a6e2fc" stroke="#e1fbff" d="M-40 -20 L-12 -36 24 -24 36 12 12 36 -28 24Z" />
      <circle className={styles.shockwave} r="42" fill="none" stroke="#baf7ff" strokeWidth="4" />
      <path
        className={styles.impact}
        fill="#fff"
        d="M0 -63 L5 -8 42 -35 10 0 60 15 7 6 21 51 -2 9 -41 39 -10 1 -47 -10 -6 -5Z"
      />
    </g>
  );
}

function Shards() {
  return pieces.map(({ x, y, reach, radius }, index) => (
    <g key={index} transform={`translate(${x * radius * 0.65} ${y * radius * 0.65})`}>
      <path
        className={styles.shard}
        d={index % 2 ? 'M-12 -20 L21 -9 -6 28Z' : 'M-9 12 L14 5 7 -33 -8 -8Z'}
        style={
          {
            '--x': `${x * reach}px`,
            '--y': `${y * reach}px`,
            '--turn': `${index * 113}deg`,
          } as CSSProperties
        }
      />
    </g>
  ));
}

function Mainframe({ pose }: { pose: (typeof sequence)[number]['pose'] }) {
  const traces =
    'M455 -130 H382 L294 -42 H266 M512 -94 H391 L315 -18 H266 M417 -38 H362 L329 -5 H266 M174 -42 H128 L106 -21 H25 M174 -29 H132 L115 -12 H25';
  return (
    <div className={styles.mainframe} aria-hidden="true">
      <MatrixRain />
      <svg className={styles.scene} viewBox="-320 -210 640 420">
        <g key={pose} className={styles.circuit}>
          {[1, -1].map((side) => (
            <g key={side} transform={`scale(1 ${side})`} fill="none" strokeLinejoin="round">
              <path d={traces} stroke="#06261f" strokeWidth="7" />
              <path d={traces} stroke="#1b9f70" strokeWidth="2" />
              <path className={styles.pulses} d={traces} stroke="#8affc7" strokeWidth="3" />
              <g stroke="#48dc9b" fill="#08231a" strokeWidth="2">
                <circle cx="455" cy="-130" r="5" />
                <circle cx="512" cy="-94" r="5" />
                <circle cx="417" cy="-38" r="5" />
              </g>
            </g>
          ))}
          <path d="M25 -10 H170 V10 H25Z" fill="#021612" />
          <path
            d="M42 -6 L36 0 42 6 M52 -6 L46 0 52 6 M62 -6 L56 0 62 6"
            fill="none"
            stroke="#a5ffd1"
            strokeWidth="2.5"
          />
          <svg x="68" y="-10" width="100" height="20" overflow="hidden">
            <text className={styles.bits} y="14" textLength="200" lengthAdjust="spacingAndGlyphs">
              01101011001101100110101100110110
            </text>
          </svg>
        </g>
        <g transform="translate(166 -77)">
          <rect width="108" height="146" rx="8" fill="#071919" stroke="#42bf8d" strokeWidth="2" />
          <text x="54" y="21" textAnchor="middle" className={styles.plate}>
            MAINFRAME
          </text>
          {[0, 1, 2, 3].map((row) => (
            <g key={row} transform={`translate(7 ${30 + 28 * row})`}>
              <rect width="94" height="23" rx="3" fill="#123d34" stroke="#256b54" />
              <path d="M9 8 H55 M9 15 H55" stroke="#041614" strokeWidth="4" strokeDasharray="3 2" />
              <circle cx="71" cy="12" r="3" fill="#28e395" />
              <circle
                className={styles.light}
                cx="83"
                cy="12"
                r="3"
                fill="#c0ff99"
                style={{ animationDelay: `${-row * 135}ms` }}
              />
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}

function Socket({ rejected }: { rejected: boolean }) {
  return (
    <g className={styles.socket}>
      <rect
        x="-5"
        y="-35"
        width="31"
        height="70"
        rx="8"
        fill="#204036"
        stroke="#84ffbc"
        strokeWidth="2"
      />
      <rect
        x="-2"
        y="-27"
        width="21"
        height="54"
        rx="3"
        fill="#020914"
        stroke="#7798aa"
        strokeWidth="2"
      />
      <path d="M10 -23 H16 V23 H10Z" fill="#4395fa" />
      <path d="M11 -16 H16 M11 -6 H16 M11 6 H16 M11 16 H16" stroke="#ffe293" strokeWidth="4" />
      {rejected && (
        <g className={styles.reject} stroke="#ff5369" strokeWidth="5" strokeLinecap="round">
          <rect x="-5" y="-35" width="31" height="70" rx="8" fill="#fe233530" strokeWidth="3" />
          <path d="M2 -51 L19 -68 M19 -51 L2 -68" />
        </g>
      )}
    </g>
  );
}

function Grip({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <path
        d="M-5 -26 C-22 -8 -9 36 7 28"
        stroke="#8f246e"
        strokeWidth="19"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M-5 -28 C-18 -9 -6 33 8 26"
        stroke="#ff4fc8"
        strokeWidth="18"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M-9 -24 Q-15 -13 -10 3"
        stroke="#ffa4e4"
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="7" cy="27" r="4" fill="#ffbae9" />
      <circle cx="0" cy="20" r="3" fill="#ffbae9" />
      <circle cx="-4" cy="12" r="2" fill="#ffbae9" />
    </g>
  );
}

function UsbStick() {
  return (
    <g className={styles.drive}>
      <rect x="-192" y="-8" width="140" height="16" rx="7" fill="#2875bd" />
      <path d="M-56 -6 H0 V6 H-56Z" fill="#87acbf" />
      <g className={styles.casing}>
        <path d="M-63 -21 H-4 L0 -17 V17 L-4 21 H-63Z" fill="#d4e4f0" />
        <path d="M-56 -21 H-4 L0 -17 H-56Z" fill="#fff" />
        <path d="M-60 12 H0 V17 L-4 21 H-60Z" fill="#889cb6" />
        <path d="M-54 -17 H-48 V12 H-54Z" fill="#657f9c" />
        <path d="M-30 -14 H-17 V-5 H-30Z M-30 3 H-17 V12 H-30Z" fill="#172337" />
        <path d="M-30 -6 H-17 M-30 11 H-17" stroke="#3689ff" strokeWidth="3" />
        <rect
          x="-192"
          y="-27"
          width="138"
          height="54"
          rx="12"
          fill="#0c3370"
          stroke="#3b9eff"
          strokeWidth="2"
        />
        <rect x="-192" y="-26" width="138" height="45" rx="11" fill="#1957a6" />
        <path
          d="M-188 -19 H-59 M-60 -18 V13"
          stroke="#64d8ff"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <circle cx="-181" cy="0" r="6" fill="#091e3c" stroke="#80cfff" strokeWidth="2" />
        <g className={styles.front} fill="#e1faff" transform="translate(-18 -1) scale(0.86)">
          <path
            d="M-139 0 H-98 M-134 0 L-123 -12 H-113 M-124 0 L-112 12 H-105"
            stroke="#e1faff"
            fill="none"
            strokeWidth="3.5"
            strokeLinejoin="round"
          />
          <circle cx="-139" r="5" />
          <circle cx="-113" cy="-12" r="4" />
          <path d="M-100 -6 L-90 0 L-100 6Z M-109 8 H-101 V16 H-109Z" />
        </g>
        <g className={styles.back}>
          <rect x="-146" y="-15" width="54" height="26" rx="3" fill="#d5e6f4" />
          <path
            d="M-141 -11 V7 M-136 -11 V7 M-124 -11 V7 M-115 -11 V7 M-102 -11 V7 M-97 -11 V7"
            stroke="#10253e"
            strokeWidth="2"
          />
          <path d="M-130 -11 V7 M-119 -11 V7 M-108 -11 V7" stroke="#10253e" strokeWidth="4" />
        </g>
      </g>
      <g className={styles.grip}>
        <Grip x={-154} />
        <Grip x={-72} />
      </g>
    </g>
  );
}

function CoatBack() {
  return (
    <g className={styles.jacket}>
      {[1, -1].map((side) => (
        <g key={side} transform={`scale(${side} 1)`}>
          <path
            d="M22 18 L46 -3 L69 -14 L59 28 L37 40Z"
            fill="#060911"
            stroke="#698a92"
            strokeWidth="1.5"
          />
          <path d="M41 8 L66 -10 L55 28Z" fill="#243540" />
          <g className={styles.tail}>
            <path
              d="M4 35 Q13 79 38 110 L43 96 Q66 106 94 82 C65 73 70 28 44 20Z"
              fill="var(--leather)"
              stroke="#071018"
              strokeWidth="3"
            />
            <path d="M39 54 Q54 86 91 82 Q68 97 43 94Z" fill="#0c382f" />
            <path
              d="M41 51 Q55 88 93 82 M16 57 Q24 90 38 107"
              fill="none"
              stroke="#5dd9b1"
              strokeWidth="1.6"
            />
          </g>
        </g>
      ))}
    </g>
  );
}

function Jacket() {
  return (
    <g className={styles.jacket} strokeLinejoin="round">
      <path
        d="M-48 4 Q-66 10 -61 32 L-49 38 L-46 54 Q-25 62 -5 55 L0 50 L6 56 Q24 61 46 54 L49 38 L61 32 Q66 10 48 4 Q28 26 0 29 Q-28 26 -48 4Z"
        fill="var(--leather)"
        stroke="#05080c"
        strokeWidth="2"
      />
      <path d="M-26 23 Q0 32 26 23 L0 46Z" fill="#06090d" />
      {[1, -1].map((side) => (
        <g key={side} transform={`scale(${side} 1)`}>
          <path
            d="M58 -6 Q36 20 0 40 L3 46 L46 24 L37 20 L51 17Z"
            fill="#293642"
            stroke="#05090e"
            strokeWidth="2"
          />
          <path d="M55 0 L49 15 L34 19 L43 24 L5 43 L40 24 L30 19 L46 13Z" fill="#7ca0a6" />
          <path
            d="M52 11 Q63 18 58 30 M47 38 L44 52 L29 56"
            fill="none"
            stroke="#65f5c2"
            strokeWidth="1.6"
          />
          <path d="M20 39 L37 33 L39 39 L22 45Z" fill="#05090d" />
          <path d="M22 40 L36 35" stroke="#91a2ae" strokeWidth="1.5" />
          <circle cx="32" cy="25" r="2" fill="#e1fff6" />
        </g>
      ))}
      <path
        d="M28 21 L-7 44 V56"
        fill="none"
        stroke="#b1c2cc"
        strokeWidth="2"
        strokeDasharray="2 1"
      />
      <rect x="-10" y="41" width="6" height="9" rx="1.5" fill="#d2e3ea" />
    </g>
  );
}

function Hand() {
  return (
    <g
      className={styles.hand}
      stroke="#8f266e"
      strokeWidth="2"
      strokeLinejoin="round"
      fill="#ff4fc8"
    >
      <g stroke="#05090e">
        <path d="M17 7 C25 57 99 80 110 17 L79 10 Q68 36 42 -5Z" fill="var(--leather)" />
        <path d="M48 40 Q69 55 89 43 L78 48 Q97 44 104 27" fill="none" stroke="#70cbba" />
        <path d="M58 25 L78 37 L64 35 M73 30 L88 35 L81 28" fill="#506474" stroke="none" />
        <path d="M73 25 L108 33 L112 16 L77 10Z" fill="#222c36" />
        <circle cx="99" cy="27" r="2" fill="#dbfffa" stroke="none" />
      </g>
      <path d="M111 -5 Q131 -13 128 3 Q125 17 109 19Z" fill="#d634a2" />
      <path d="M66 3 V-7 A6 6 0 0 1 78 -7 V-13 A7 7 0 0 1 92 -13 V-51 A8 8 0 0 1 108 -51 V-13 A7 7 0 0 1 122 -13 V2 Q121 27 96 27 Q70 27 66 3Z" />
      <path d="M78 -8 V-3 M92 -14 V-6 M108 -14 V-6 M97 -31 H103" strokeLinecap="round" />
      <rect x="95" y="-55" width="10" height="12" rx="4" fill="#ffb5e9" stroke="none" />
      <path
        d="M77 10 Q84 21 99 20"
        fill="none"
        stroke="#ff98e0"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </g>
  );
}

export function UsbLaunch({
  readyId,
  onOpen,
}: {
  readyId: string | null;
  onOpen: (id: string) => void;
}) {
  const faceClip = useId();
  const leather = useId();
  const [step, setStep] = useState(0);
  const beat = sequence[step]!;
  const { pose, ms } = beat;
  const broken = pose === 'break';
  const waiting = pose === 'stuck' && !readyId;
  useEffect(() => {
    if (waiting || broken) return;
    const timer = window.setTimeout(() => setStep((s) => s + 1), beat.ms);
    return () => window.clearTimeout(timer);
  }, [waiting, broken, beat]);
  useEffect(() => {
    if (!broken || !readyId) return;
    const timer = window.setTimeout(() => onOpen(readyId), finaleMs);
    return () => window.clearTimeout(timer);
  }, [broken, readyId, onOpen]);

  return (
    <div
      role="status"
      className={styles.stage}
      data-pose={pose}
      style={
        {
          '--beat': `${ms}ms`,
          '--finale': `${finaleMs}ms`,
          '--face-clip': `url(#${faceClip})`,
          '--leather': `url(#${leather})`,
        } as CSSProperties
      }
    >
      <Mainframe pose={pose} />
      <svg className={styles.scene} viewBox="-320 -210 640 420" aria-hidden="true">
        {broken ? (
          <ShatteringGlass />
        ) : (
          <Socket key={pose} rejected={pose === 'flip' || pose === 'stuck'} />
        )}
      </svg>
      {broken && <MatrixCanvas className={styles.tunnel} drawFrame={drawFall} fps={60} />}
      <svg
        className={styles.scene}
        viewBox="-320 -210 640 420"
        role="img"
        aria-label="Sessionhub octopus trying to download the mainframe with a giant USB stick"
      >
        <defs>
          <linearGradient id={leather} x1="0%" y1="0%" x2="95%" y2="30%">
            <stop stopColor="#060b10" />
            <stop offset="0.22" stopColor="#293744" />
            <stop offset="0.36" stopColor="#111720" />
            <stop offset="0.64" stopColor="#05090d" />
            <stop offset="0.91" stopColor="#273741" />
            <stop offset="1" stopColor="#0d131b" />
          </linearGradient>
          <clipPath id={faceClip}>
            <circle cx="100" cy="90" r="57" />
          </clipPath>
        </defs>
        {broken && (
          <>
            <Shards />
            <g className={styles.wake} fill="none" strokeLinecap="round">
              <path
                pathLength="1"
                stroke="#ff4fc8"
                strokeWidth="5"
                d="M-193 14 C-196 -143 -48 -180 10 -77 Q58 10 2 17"
              />
              <path
                pathLength="1"
                stroke="#ffb5ea"
                strokeWidth="2"
                d="M-207 3 C-207 -155 -35 -188 19 -79 Q62 4 5 17"
              />
              <path
                pathLength="1"
                stroke="#63ffda"
                strokeWidth="3"
                d="M-171 8 C-161 -116 -44 -142 3 -61 Q43 8 0 12"
              />
            </g>
          </>
        )}
        <g className={styles.ram}>
          {pose === 'charge' && (
            <g className={styles.streaks}>
              <path
                fill="#ff8cd8"
                d="M-175 -101 l-166 -3 166 -1 Z M-183 -69 l-202 -5 202 -1 Z M-176 -48 l-108 -1 108 -3 Z"
              />
              <path
                fill="#70deff"
                d="M-179 -19 l-187 -3 187 -4 Z M-172 6 l-138 -3 138 -2 Z M-163 23 l-199 -1 199 -4 Z"
              />
            </g>
          )}
          <path
            className={styles.grip}
            d="M-139 -50 Q-161 -48 -160 -12 M-131 -54 Q-73 -61 -77 -14"
            fill="none"
            stroke="#ff4fc8"
            strokeWidth="21"
            strokeLinecap="round"
          />
          <g className={styles.actor}>
            {broken && (
              <>
                <CoatBack />
                <Hand />
                <g transform="scale(-1 1)">
                  <Hand />
                </g>
              </>
            )}
            <svg x="-92" y="-88" width="184" height="176" overflow="visible" data-ready={broken}>
              <g className={mascot.octopus} dangerouslySetInnerHTML={artwork} />
            </svg>
            {broken && <Jacket />}
            <path
              className={styles.brows}
              d="M-34 -40 L-6 -28 M34 -40 L6 -28"
              fill="none"
              stroke="#351837"
              strokeLinecap="round"
              strokeWidth="6"
            />
          </g>
          <UsbStick />
        </g>
      </svg>
      <span className={styles.caption}>{readyId ? 'Session ready' : 'Preparing the session'}</span>
    </div>
  );
}
