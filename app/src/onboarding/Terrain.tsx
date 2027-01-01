import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export interface TerrainHandle {
  startExit: (onCrest: () => void, onDone: () => void) => void;
}

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const DARK_PALETTE = {
  skyStops: [
    { at: 0.0, rgb: [25, 22, 28] as const },
    { at: 0.34, rgb: [25, 22, 28] as const },
    { at: 0.55, rgb: [35, 27, 41] as const },
    { at: 0.74, rgb: [54, 36, 54] as const },
    { at: 0.9, rgb: [82, 46, 61] as const },
    { at: 1.0, rgb: [116, 59, 68] as const },
  ],
  sunCore: "#f29a82",
  sunHalo: "#9d4f59",
  mountains: [
    { fill: "#733f4d", rim: "#a86066", pointerDepth: -1.4 },
    { fill: "#592f40", rim: "#874957", pointerDepth: -0.4 },
    { fill: "#442437", rim: "#69394d", pointerDepth: 0.8 },
    { fill: "#331d2e", rim: undefined, pointerDepth: 2.1 },
    { fill: "#251826", rim: undefined, pointerDepth: 3.6 },
    { fill: "#1c1520", rim: undefined, pointerDepth: 5.4 },
  ],
  cloudTop: "#4c3648",
  cloudRim: "#8a4c57",
  sweepDark: "#241926",
  sweepMid: "#3a2538",
  sweepLight: "#59364a",
  birdColors: ["#b56e70", "#d4867c"] as const,
  fadeRgb: [25, 22, 28] as const,
};

interface CloudPuff {
  dx: number;
  width: number;
  height: number;
}

interface Cloud {
  x: number;
  y: number;
  speed: number;
  puffs: CloudPuff[];
  width: number;
  depth: number;
}

interface SweepBank {
  y: number;
  side: -1 | 1;
  lumps: { dx: number; r: number; dy: number }[];
  delay: number;
}

interface Bird {
  x: number;
  y: number;
  speed: number;
  phase: number;
  colorIndex: 0 | 1;
}

interface Star {
  x: number;
  y: number;
  phase: number;
  bright: boolean;
}

interface ShootingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  duration: number;
}

interface Scene {
  w: number;
  h: number;
  base: number;
  padX: number;
  skyCanvas: HTMLCanvasElement;
  mountainLayers: { canvas: HTMLCanvasElement; pointerDepth: number }[];
  clouds: Cloud[];
  sweepBanks: SweepBank[];
  birds: Bird[];
  stars: Star[];
}

function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function drawSkyLayer(w: number, h: number, base: number): HTMLCanvasElement {
  const sky = makeCanvas(w, h);
  const sctx = sky.getContext("2d");
  if (!sctx) return sky;
  const img = sctx.createImageData(w, h);
  const data = img.data;
  const horizonY = Math.max(32, base + 12);
  const stops = DARK_PALETTE.skyStops;

  for (let y = 0; y < h; y++) {
    const t = Math.max(0, Math.min(1, y / horizonY));
    let segIdx = 0;
    while (segIdx < stops.length - 2 && t > stops[segIdx + 1]!.at) segIdx++;
    const start = stops[segIdx]!;
    const end = stops[segIdx + 1]!;
    const span = Math.max(0.0001, end.at - start.at);
    const localT = Math.max(0, Math.min(1, (t - start.at) / span));
    const bayerRow = BAYER_4X4[y & 3]!;

    for (let x = 0; x < w; x++) {
      const threshold = (bayerRow[x & 3]! + 0.5) / 16;
      const rgb = localT > threshold ? end.rgb : start.rgb;
      const idx = (y * w + x) * 4;
      data[idx] = rgb[0];
      data[idx + 1] = rgb[1];
      data[idx + 2] = rgb[2];
      data[idx + 3] = 255;
    }
  }
  sctx.putImageData(img, 0, 0);

  const sunX = Math.round(w * 0.5);
  const sunY = Math.round(base - 8);
  const sunR = Math.max(9, Math.min(16, Math.round(w * 0.038)));
  const haloR = Math.round(sunR * 1.6);

  for (let dy = -haloR; dy <= haloR; dy++) {
    const py = sunY + dy;
    if (py < 0 || py >= h) continue;
    const bayerRow = BAYER_4X4[py & 3]!;
    for (let dx = -haloR; dx <= haloR; dx++) {
      const px = sunX + dx;
      if (px < 0 || px >= w) continue;
      const dist = Math.hypot(dx, dy);
      if (dist <= sunR) {
        sctx.fillStyle = DARK_PALETTE.sunCore;
        sctx.fillRect(px, py, 1, 1);
      } else if (dist <= haloR) {
        const fade = 1 - (dist - sunR) / (haloR - sunR);
        if (fade * 0.55 > (bayerRow[px & 3]! + 0.5) / 16) {
          sctx.fillStyle = DARK_PALETTE.sunHalo;
          sctx.fillRect(px, py, 1, 1);
        }
      }
    }
  }

  const moonX = Math.round(w * 0.85);
  const moonY = Math.max(18, Math.round(base - 104));
  const moonR = 6;
  for (let dy = -moonR; dy <= moonR; dy++) {
    for (let dx = -moonR; dx <= moonR; dx++) {
      const dist = Math.hypot(dx, dy);
      const shadowDist = Math.hypot(dx - 3, dy + 1.5);
      if (dist <= moonR && shadowDist > moonR - 0.8) {
        sctx.fillStyle = "#fff1de";
        sctx.fillRect(moonX + dx, moonY + dy, 1, 1);
      }
    }
  }
  return sky;
}

function drawPine(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  rand: () => number,
) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  c.fillStyle = color;
  c.fillRect(rx, ry - size, 1, size + 1);
  for (let j = 2; j < size * 0.94; j++) {
    const tier = 0.62 + (j % 4) * 0.14;
    const radius = Math.round(j * 0.19 * tier + rand() * 0.75);
    c.fillRect(rx - radius, ry - size + j, radius * 2 + 1, 1);
  }
}

function buildScene(w: number, h: number, base: number, mobile: boolean): Scene {
  const padX = 12;
  const fullW = w + padX * 2;
  const rand = createRng(71923);
  const skyCanvas = drawSkyLayer(w, h, base);

  const mountainLayers = DARK_PALETTE.mountains.map((layer, k) => {
    const c = makeCanvas(fullW, h);
    const lctx = c.getContext("2d");
    if (!lctx) return { canvas: c, pointerDepth: layer.pointerDepth };
    let drift = 0;
    const ridgeHeights = new Int32Array(fullW);

    for (let x = 0; x < fullW; x++) {
      const screenX = x - padX;
      const edge = Math.max(0, Math.min(screenX, w - screenX)) / w;
      drift = drift * 0.9 + (rand() * 2 - 1) * 0.95;
      const ridge =
        Math.abs(Math.sin(screenX * 0.025 + k * 3.7)) * 13.5 +
        Math.sin(screenX * 0.089 + k * 1.3) * 3.2 +
        Math.cos(screenX * 0.014 - k * 2.1) * 4.0;
      const valleyDip = Math.min(edge * 175, 76);
      const y = Math.round(base - 45 + k * 15 + valleyDip - ridge + drift + (mobile ? 8 : 0));
      ridgeHeights[x] = y;
      lctx.fillStyle = layer.fill;
      lctx.fillRect(x, y, 1, Math.max(0, h - y));

      if (layer.rim && x > 0 && y < (ridgeHeights[x - 1] ?? 0) + 1 && rand() < 0.75) {
        lctx.fillStyle = layer.rim;
        lctx.fillRect(x, y, 1, 1);
      }
      if (k >= 2 && rand() < 0.31) {
        const treeSize = Math.round((k - 1) * (1.2 + rand() * 2.1));
        drawPine(lctx, x, y, treeSize, layer.fill, rand);
      }
      if (k >= 4 && edge < 0.16 && rand() < 0.11) {
        const tallSize = Math.round((15 + rand() * 36) * (1 - edge * 4.4));
        if (tallSize > 4) drawPine(lctx, x, y, tallSize, layer.fill, rand);
      }
    }
    return { canvas: c, pointerDepth: layer.pointerDepth };
  });

  const cloudSpecs: [number, number, number, number, number][] = [
    [0.04, 96, 1.05, 1.4, -2.6],
    [0.2, 74, 0.62, 1.05, -1.8],
    [0.08, 52, 1.35, 1.9, -3.4],
    [0.68, 86, 0.72, 1.2, -2.0],
    [0.83, 62, 1.25, 1.7, -3.2],
    [0.76, 102, 0.85, 1.3, -2.2],
  ];
  const clouds: Cloud[] = cloudSpecs.map(([nx, yOff, cScale, speed, depth]) => {
    const puffs: CloudPuff[] = [];
    for (let j = 0; j < 8; j++) {
      const height = Math.max(
        2,
        Math.floor((2 + Math.sin(j * 0.48) * (0.45 + rand() * 0.75) * 11) * cScale),
      );
      puffs.push({ dx: Math.round(j * 6 * cScale), width: Math.ceil(10 * cScale), height });
    }
    return {
      x: w * nx,
      y: Math.max(18, base - yOff),
      speed: mobile ? speed * 0.7 : speed,
      puffs,
      width: Math.round(64 * cScale),
      depth,
    };
  });

  const sweepRng = createRng(9917);
  const sweepBanks: SweepBank[] = [];
  const rows = 9;
  for (let i = 0; i < rows; i++) {
    const y = Math.round((h * (i + 0.5)) / rows);
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
    const lumps: SweepBank["lumps"] = [];
    for (let k = 0; k < 10; k++) {
      lumps.push({
        dx: k * Math.round(w * 0.085),
        r: Math.round((h / rows) * (0.72 + sweepRng() * 0.65)),
        dy: Math.round((sweepRng() - 0.5) * 10),
      });
    }
    sweepBanks.push({ y, side, lumps, delay: sweepRng() * 0.16 });
  }

  const birds: Bird[] = [];
  const flocks = [
    { x: w * (mobile ? 0.06 : 0.14), y: base - 66, dir: 1 },
    { x: w * (mobile ? 0.76 : 0.78), y: base - 54, dir: -1 },
  ];
  const offsets: [number, number][] = [
    [0, 0],
    [9, -6],
    [18, -2],
  ];
  for (const flock of flocks) {
    offsets.forEach(([ox, oy], idx) => {
      birds.push({
        x: flock.x + ox * flock.dir,
        y: flock.y + oy,
        speed: (3.0 + idx * 0.3) * flock.dir,
        phase: idx * 2.1 + rand() * 2,
        colorIndex: idx === 1 ? 1 : 0,
      });
    });
  }

  const stars: Star[] = [];
  const starRng = createRng(4093);
  const maxY = Math.max(24, base - 56);
  const count = mobile ? 14 : 30;
  for (let i = 0; i < count; i++) {
    stars.push({
      x: Math.round(w * (0.02 + starRng() * 0.96)),
      y: Math.round(6 + starRng() * Math.max(12, maxY - 12)),
      phase: starRng() * Math.PI * 2,
      bright: starRng() > 0.65,
    });
  }

  return { w, h, base, padX, skyCanvas, mountainLayers, clouds, sweepBanks, birds, stars };
}

function drawSweepClouds(ctx: CanvasRenderingContext2D, scene: Scene, progress: number) {
  const { w, h, sweepBanks } = scene;
  const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  for (const bank of sweepBanks) {
    const local = Math.max(0, Math.min(1, (progress - bank.delay) / (1 - bank.delay)));
    const p = ease(local);
    const travel = w * 1.15;
    const baseX = bank.side < 0 ? -w * 0.95 + travel * p : w * 1.15 - travel * p;
    for (const lump of bank.lumps) {
      const cx = Math.round(baseX + lump.dx);
      const cy = bank.y + lump.dy;
      const r = lump.r;
      ctx.fillStyle = DARK_PALETTE.sweepLight;
      ctx.fillRect(cx - r, cy - Math.round(r * 0.72), r * 2, Math.round(r * 0.35));
      ctx.fillStyle = DARK_PALETTE.sweepMid;
      ctx.fillRect(cx - r - 2, cy - Math.round(r * 0.45), r * 2 + 4, Math.round(r * 0.9));
      ctx.fillStyle = DARK_PALETTE.sweepDark;
      ctx.fillRect(cx - r, cy + Math.round(r * 0.15), r * 2, Math.round(r * 0.7));
    }
  }
  if (progress > 0.72) {
    const veil = Math.min(1, (progress - 0.72) / 0.28);
    ctx.fillStyle = `rgba(25, 22, 28, ${veil.toFixed(2)})`;
    ctx.fillRect(0, 0, w, h);
  }
}

interface TerrainProps {
  zooming: boolean;
}

/** Dark-mode pixel landscape backdrop with parallax and cloud-sweep exit animation. */
export const Terrain = forwardRef<TerrainHandle, TerrainProps>(function Terrain({ zooming }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const exitState = useRef<{
    sweep: number;
    active: boolean;
    crestFired: boolean;
    onCrest?: () => void;
    onDone?: () => void;
  }>({ sweep: 0, active: false, crestFired: false });

  useImperativeHandle(ref, () => ({
    startExit(onCrest, onDone) {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        onCrest();
        onDone();
        return;
      }
      exitState.current = { sweep: 0.01, active: true, crestFired: false, onCrest, onDone };
    },
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let scene: Scene | null = null;
    let elapsed = 0;
    let lastTime = performance.now();
    let lastDraw = 0;
    let targetPointerX = 0;
    let pointerX = 0;
    let shootingStar: ShootingStar | null = null;
    let nextStarAt = 4.2;
    let rafId = 0;

    const render = () => {
      if (!scene) return;
      const { w, h, padX, skyCanvas, mountainLayers, clouds, birds, stars } = scene;
      const px = reducedMotion ? 0 : pointerX;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(skyCanvas, 0, 0);

      const starX = Math.round(px * -1.4);
      for (const star of stars) {
        const pulse = reducedMotion ? 1 : 0.55 + 0.45 * Math.sin(elapsed * 1.4 + star.phase);
        if (pulse < 0.3) continue;
        ctx.fillStyle = star.bright && pulse > 0.75 ? "#fff1de" : "#b89fb0";
        ctx.fillRect(star.x + starX, star.y, 1, 1);
      }

      if (shootingStar && !reducedMotion) {
        const progress = shootingStar.age / shootingStar.duration;
        if (progress >= 0 && progress <= 1) {
          const headX = shootingStar.x + shootingStar.vx * shootingStar.age;
          const headY = shootingStar.y + shootingStar.vy * shootingStar.age;
          const fade = progress < 0.7 ? 1 : (1 - progress) / 0.3;
          const tail = ["#fff1de", "#f0bfb2", "#a86b7a", "#684359"];
          const stepX = shootingStar.vx > 0 ? -1 : 1;
          for (let i = 0; i < tail.length; i++) {
            if (fade < i * 0.25) continue;
            ctx.fillStyle = tail[i]!;
            ctx.fillRect(Math.round(headX + stepX * i * 2), Math.round(headY - i), 1, 1);
          }
        }
      }

      for (const cloud of clouds) {
        const x = Math.round(cloud.x + px * cloud.depth);
        const y = Math.round(cloud.y);
        ctx.fillStyle = DARK_PALETTE.cloudTop;
        for (const puff of cloud.puffs) {
          ctx.fillRect(x + puff.dx, y - puff.height, puff.width, puff.height);
        }
        ctx.fillRect(x - 6, y, cloud.width, 2);
        ctx.fillStyle = DARK_PALETTE.cloudRim;
        ctx.fillRect(x - 4, y + 1, Math.max(8, cloud.width - 4), 1);
      }

      const birdX = px * -2.2;
      for (const bird of birds) {
        const flap = reducedMotion ? 0 : Math.floor((elapsed * 3.6 + bird.phase) % 3);
        const x = Math.round(bird.x + birdX);
        const y = Math.round(bird.y);
        ctx.fillStyle = DARK_PALETTE.birdColors[bird.colorIndex];
        if (flap === 0) {
          ctx.fillRect(x, y, 2, 1);
          ctx.fillRect(x + 2, y + 1, 1, 1);
          ctx.fillRect(x + 3, y, 2, 1);
        } else if (flap === 1) {
          ctx.fillRect(x, y + 1, 5, 1);
        } else {
          ctx.fillRect(x, y + 2, 2, 1);
          ctx.fillRect(x + 2, y + 1, 1, 1);
          ctx.fillRect(x + 3, y + 2, 2, 1);
        }
      }

      for (const layer of mountainLayers) {
        const offsetX = Math.max(-10, Math.min(10, Math.round(px * layer.pointerDepth)));
        ctx.drawImage(layer.canvas, -padX + offsetX, 0);
      }

      const [fr, fg, fb] = DARK_PALETTE.fadeRgb;
      const fadeH = Math.min(28, Math.max(16, Math.round(h * 0.12)));
      const fadeStart = h - fadeH;
      for (let row = 0; row < fadeH; row++) {
        const t = (row + 1) / fadeH;
        const alpha = Math.round(t * t * 10) / 10;
        if (alpha <= 0) continue;
        ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${alpha})`;
        ctx.fillRect(0, fadeStart + row, w, 1);
      }

      if (exitState.current.sweep > 0) {
        drawSweepClouds(ctx, scene, Math.min(1, exitState.current.sweep));
      }
    };

    const rebuild = () => {
      const box = canvas.parentElement;
      const cssW = Math.max(320, box?.clientWidth || window.innerWidth);
      const cssH = Math.max(240, box?.clientHeight || window.innerHeight);
      const mobile = cssW <= 760;
      const scale = mobile ? 2 : 3;
      const w = Math.ceil(cssW / scale);
      const h = Math.ceil(cssH / scale);
      const base = Math.round(h * 0.68);
      canvas.width = w;
      canvas.height = h;
      scene = buildScene(w, h, base, mobile);
      render();
    };

    const tick = (now: number) => {
      if (!document.hidden && !reducedMotion && scene) {
        const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
        lastTime = now;
        elapsed += dt;
        const delta = targetPointerX - pointerX;
        pointerX =
          Math.abs(delta) > 0.001 ? pointerX + delta * Math.min(1, dt * 4.6) : targetPointerX;

        for (const cloud of scene.clouds) {
          cloud.x += cloud.speed * dt;
          if (cloud.x > scene.w + 14) cloud.x = -cloud.width - 10;
        }
        for (const bird of scene.birds) {
          bird.x += bird.speed * dt;
          if (bird.speed > 0 && bird.x > scene.w + 12) bird.x = -12;
          else if (bird.speed < 0 && bird.x < -12) bird.x = scene.w + 12;
        }

        if (shootingStar) {
          shootingStar.age += dt;
          if (shootingStar.age >= shootingStar.duration) shootingStar = null;
        } else if (elapsed >= nextStarAt) {
          const left = Math.floor(elapsed) % 2 === 0;
          shootingStar = {
            x: scene.w * (left ? 0.1 : 0.78),
            y: Math.max(10, Math.round((scene.base - 88) * 0.55)),
            vx: left ? 42 : -42,
            vy: 18,
            age: 0,
            duration: 0.62,
          };
          nextStarAt = elapsed + 8 + (elapsed % 5);
        }

        const exit = exitState.current;
        if (exit.active) {
          exit.sweep += dt / 0.68;
          if (exit.sweep >= 0.88 && !exit.crestFired) {
            exit.crestFired = true;
            exit.onCrest?.();
          }
          if (exit.sweep >= 1.15) {
            exit.active = false;
            exit.onDone?.();
          }
        }

        if (exit.active || Math.abs(delta) > 0.004 || shootingStar || now - lastDraw >= 66) {
          lastDraw = now;
          render();
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    const onMove = (e: PointerEvent) => {
      if (reducedMotion || e.pointerType !== "mouse") return;
      targetPointerX = Math.max(
        -1,
        Math.min(1, (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1),
      );
    };
    const onLeave = () => {
      targetPointerX = 0;
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(rebuild) : undefined;
    if (canvas.parentElement) ro?.observe(canvas.parentElement);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerleave", onLeave);
    window.addEventListener("resize", rebuild);
    rebuild();
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", rebuild);
    };
  }, []);

  return (
    <div className={`marrow-terrain-wrap${zooming ? " zooming" : ""}`} aria-hidden="true">
      <canvas ref={canvasRef} className="marrow-terrain-canvas" />
    </div>
  );
});
