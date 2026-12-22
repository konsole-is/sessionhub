import { useEffect, useRef } from 'react';
import styles from './Octopus.module.css';

export const alphabet = '0123456789ABCDEFｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜ';

function drawRain(ctx: CanvasRenderingContext2D, width: number, height: number, time: number) {
  ctx.clearRect(0, 0, width, height);
  ctx.textAlign = 'center';
  const cell = Math.max(14, Math.ceil(width / 145));
  ctx.font = `bold ${cell}px monospace`;
  for (let column = 0; column * cell < width; column++) {
    const seed = (column * 137 + column * column * 23) % 101;
    const speed = 5 + (seed % 15);
    const head = Math.floor(time * speed) + seed;
    const period = 16 + (seed % 23);
    const length = Math.floor(period * 0.78);
    const x = (column + 0.5) * cell;
    for (let row = 0; row * cell < height; row++) {
      const behind = (((head - row) % period) + period) % period;
      if (behind >= length) continue;
      const index = seed * 31 + row * 17 + Math.floor(time * (2 + (row % 4)));
      const glyph = alphabet[index % alphabet.length]!;
      ctx.globalAlpha = (1 - behind / length) ** 1.5 * (0.45 + (seed % 12) / 20);
      ctx.fillStyle = behind === 0 ? '#defff1' : behind < 3 ? '#62ffb5' : '#12e76b';
      ctx.fillText(glyph, x, (row + 1) * cell);
    }
  }
}

export function MatrixRain() {
  return <MatrixCanvas className={styles.rain} drawFrame={drawRain} />;
}

export function MatrixCanvas({
  className,
  drawFrame,
  fps = 30,
}: {
  className: string | undefined;
  drawFrame: typeof drawRain;
  fps?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !window.matchMedia) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const start = performance.now();
    let frame = 0;
    let last = -Infinity;
    const draw = (now: number) => {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (width && height && now - last >= 1000 / fps - 0.5) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const scale = Math.min(window.devicePixelRatio, 2);
        const w = Math.round(width * scale);
        const h = Math.round(height * scale);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          ctx.setTransform(scale, 0, 0, scale, 0, 0);
        }
        ctx.save();
        drawFrame(ctx, width, height, Math.max(0, now - start) / 1000);
        ctx.restore();
        last = now;
      }
      frame = requestAnimationFrame(draw);
    };
    const update = () => {
      cancelAnimationFrame(frame);
      if (!motion.matches) frame = requestAnimationFrame(draw);
    };
    update();
    motion.addEventListener('change', update);
    return () => {
      motion.removeEventListener('change', update);
      cancelAnimationFrame(frame);
    };
  }, [drawFrame, fps]);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
