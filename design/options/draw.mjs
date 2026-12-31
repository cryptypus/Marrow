/** Draws the logo and banner options. Run with `node design/options/draw.mjs`. */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const app = join(here, "../../app");
const { chromium } = createRequire(join(app, "package.json"))("playwright-core");

// ---- shapes -------------------------------------------------------------------------------
const n = (value) => Math.round(value * 100) / 100;
const circle = (x, y, r, fill) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}"/>`;
const pill = (x, y, w, h, fill, r = Math.min(w, h) / 2) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(r)}" fill="${fill}"/>`;
const at = (x, y, turn, inner, scale = 1) =>
  `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${scale})">${inner}</g>`;
/** A bone along x around 0, L from knuckle to knuckle. */
const bone = (L, w, r, off, fill) =>
  `<g fill="${fill}"><rect x="${-L / 2}" y="${-w / 2}" width="${L}" height="${w}"/>${[-1, 1]
    .flatMap((a) => [-1, 1].map((b) => `<circle cx="${(a * L) / 2}" cy="${b * off}" r="${r}"/>`))
    .join("")}</g>`;
const inBone = (x, y, L, w, r, off) =>
  (Math.abs(x) <= L / 2 && Math.abs(y) <= w / 2) ||
  [-1, 1].some((a) => [-1, 1].some((b) => Math.hypot(x - (a * L) / 2, y - b * off) <= r));
/** A closed, softly uneven round. */
const round = (cx, cy, R, waves, turn = 0) =>
  `${Array.from({ length: 120 }, (_, i) => {
    const t = (i / 120) * Math.PI * 2;
    const r = R * (1 + waves.reduce((sum, [k, a, p]) => sum + a * Math.cos(k * t + p), 0));
    return `${i ? "L" : "M"}${n(cx + r * Math.cos(t + turn))} ${n(cy + r * Math.sin(t + turn))}`;
  }).join("")}Z`;
const slice = (x, y, R, outer, core, shine, turn = 0) =>
  `<path d="${round(x, y, R, [[3, 0.035, 0.4], [2, 0.045, 1]], turn)}" fill="${outer}"/>` +
  `<path d="${round(x, y, R * 0.56, [[3, 0.05, 0.9], [2, 0.05, 0.6]], turn)}" fill="${core}"/>` +
  `<path d="${round(x - R * 0.17, y - R * 0.2, R * 0.13, [[2, 0.2, 0.5]], turn)}" fill="${shine}"/>`;
/** A bent bone, as in < and >. */
const angle = (x, y, w, h, s, fill, side = 1) => {
  const a = [x + side * w, y - h];
  const b = [x + side * w, y + h];
  const len = Math.hypot(w, h);
  const knobs = [a, b].flatMap(([px, py], i) => {
    const [ux, uy] = [(side * w) / len, ((i ? 1 : -1) * h) / len];
    return [-1, 1].map((k) => circle(px - uy * k * s * 0.5, py + ux * k * s * 0.5, s * 0.62, fill));
  });
  return `<path d="M${a}L${x} ${y}L${b}" fill="none" stroke="${fill}" stroke-width="${s}" stroke-linejoin="round"/>${knobs.join("")}`;
};
const letterM = (ink, core) =>
  `<path d="M128 366L156 146L256 304L356 146L384 366" fill="none" stroke="${ink}" stroke-width="68" stroke-linejoin="round"/>` +
  [128, 384].map((x) => circle(x - 31, 376, 37, ink) + circle(x + 31, 376, 37, ink)).join("") +
  `<path d="M131 344L156 146L256 304L356 146L381 344" fill="none" stroke="${core}" stroke-width="15" stroke-linejoin="round" stroke-linecap="round"/>`;
const cutBone = (bright, shade, core, dark) =>
  `<path d="M126 164C126 226 178 236 178 278S122 330 122 372C122 410 182 436 256 436S390 410 390 372C390 330 334 320 334 278S386 226 386 164Z" fill="${shade}"/>` +
  `<ellipse cx="256" cy="156" rx="130" ry="68" fill="${bright}"/><ellipse cx="256" cy="156" rx="82" ry="40" fill="${dark}"/>` +
  `<path d="M176 165a82 40 0 0 0 160 0c-14 -16 -44 -25 -80 -25s-66 9 -80 25Z" fill="${core}"/>`;
const cells = (L, w, r, off, step, fill, seed = 7) => {
  let s = seed;
  const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const out = [];
  const placed = [];
  for (let i = 0; i < 9000; i += 1) {
    const x = (random() - 0.5) * (L + 2 * r);
    const y = (random() - 0.5) * 2 * (off + r);
    const size = step * (0.28 + random() * 0.75) * (i > 3000 ? 0.45 : 1);
    const edge = [...Array(12)].every((_, k) => {
      const t = (k / 12) * Math.PI * 2;
      return inBone(x + Math.cos(t) * (size + step * 0.34), y + Math.sin(t) * (size + step * 0.34), L, w, r, off);
    });
    if (!edge || placed.some(([a, b, c]) => Math.hypot(a - x, b - y) < c + size + step * 0.2)) continue;
    placed.push([x, y, size]);
    out.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(size)}"/>`);
  }
  return `<g fill="${fill}">${out.join("")}</g>`;
};
const pixels = (cx, cy, cell, L, w, r, off, turn, ink, core, gap = 0) => {
  const t = (turn * Math.PI) / 180;
  const out = [];
  const half = Math.ceil((L / 2 + r + off) / cell);
  for (let i = -half; i <= half; i += 1)
    for (let j = -half; j <= half; j += 1) {
      const [x, y] = [i * cell, j * cell];
      const turned = (px, py) => [px * Math.cos(t) + py * Math.sin(t), -px * Math.sin(t) + py * Math.cos(t)];
      const isIn = (px, py) => inBone(...turned(px, py), L, w, r, off);
      const [u, v] = turned(x, y);
      // A pixel that sticks out alone looks like a mistake.
      const near = [[cell, 0], [-cell, 0], [0, cell], [0, -cell]].filter(([a, b]) => isIn(x + a, y + b));
      if (!isIn(x, y) || near.length < 2) continue;
      const inner = Math.abs(v) < w * 0.2 && Math.abs(u) < L / 2 - cell * 0.6;
      out.push(`<rect x="${n(cx + x - cell / 2)}" y="${n(cy + y - cell / 2)}" width="${cell - gap}" height="${cell - gap}" fill="${inner ? core : ink}"/>`);
    }
  return `<g shape-rendering="crispEdges">${out.join("")}</g>`;
};
/** Lines of code as vertebrae. */
const spine = (x, y, rows, h, gap, ink, core) =>
  `<rect x="${x - h * 0.13}" y="${y}" width="${h * 0.26}" height="${rows.length * (h + gap) - gap}" fill="${core}"/>` +
  rows
    .map(([left, right], i) => {
      const top = y + i * (h + gap);
      return (
        pill(x - left, top + h * 0.24, left + right, h * 0.52, ink) +
        pill(x - h * 0.85, top, h * 1.7, h, ink, h * 0.34) +
        circle(x - left + h * 0.2, top + h / 2, h * 0.38, ink) + circle(x + right - h * 0.2, top + h / 2, h * 0.38, ink)
      );
    })
    .join("");
/** Round letters whose insides are full. Baseline at 0, x-height 192. */
const full = {
  m: (i, c) => `<path d="M0 0V-128a64 64 0 0 1 128 0V0ZM128 0V-128a64 64 0 0 1 128 0V0Z" fill="${c}"/><path d="M0 0V-128a64 64 0 0 1 128 0V0M128 -128a64 64 0 0 1 128 0V0" fill="none" stroke="${i}" stroke-width="52"/>`,
  a: (i, c) => `<circle cx="78" cy="-88" r="78" fill="${c}"/><path d="M156 -88a78 78 0 1 1-156 0a78 78 0 1 1 156 0M156 -192V0" transform="translate(0 0)" fill="none" stroke="${i}" stroke-width="52"/>`,
  r: (i) => `<path d="M0 0V-192M0 -100a72 72 0 0 1 84 -66" fill="none" stroke="${i}" stroke-width="52"/>`,
  o: (i, c) => `<circle cx="82" cy="-84" r="82" fill="${c}" stroke="${i}" stroke-width="52"/>`,
  w: (i) => `<path d="M0 -192L58 -14L116 -178L174 -14L232 -192" fill="none" stroke="${i}" stroke-width="50" stroke-linejoin="round"/>`,
};
const fullWord = (i, c) =>
  [["m", 0], ["a", 330], ["r", 560], ["r", 704], ["o", 846], ["w", 1066]]
    .map(([k, x]) => `<g transform="translate(${x} 0)">${full[k](i, c)}</g>`)
    .join("");

// ---- words --------------------------------------------------------------------------------
const text = (x, y, size, fill, words, { font = "Hyper", weight = 700, space = 0, more = "" } = {}) =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" letter-spacing="${space}" fill="${fill}" ${more}>${words}</text>`;
const MEANING = "The soft core inside a bone.";
const noun = (x, y, strong, soft, font = "Hyper") =>
  text(x, y, 22, strong, "[mar-oh]", { font, weight: 500 }) +
  text(x, y + 28, 20, soft, "noun", { font, weight: 400, more: 'font-style="italic"' }) +
  `<path d="M${x + 116} ${y - 18}V${y + 32}" stroke="${soft}" stroke-width="1.5"/>` +
  text(x + 134, y, 22, strong, "The soft core", { font, weight: 400 }) +
  text(x + 134, y + 28, 22, strong, "inside a bone.", { font, weight: 400 });

// ---- options ------------------------------------------------------------------------------
const L45 = [212, 74, 46, 40];
const OPTIONS = [
  {
    id: "01-slice", name: "Slice", bg: "#6b1724",
    icon: slice(256, 256, 172, "#f4ead9", "#e5533d", "#f59a7f", 0.3),
    banner: slice(1010, 190, 250, "#f4ead9", "#e5533d", "#f59a7f", 0.3) + slice(706, 330, 92, "#f4ead9", "#e5533d", "#f59a7f", 2.2) + slice(1240, 430, 84, "#8a2433", "#6b1724", "#8a2433", 1) +
      text(72, 220, 128, "#f4ead9", "Marrow", { font: "Sitka Banner, Sitka", weight: 700, space: -2 }) + text(78, 272, 25, "#e8b9a6", MEANING, { font: "Sitka Text, Sitka", weight: 400 }),
  },
  {
    id: "02-bone-m", name: "Bone M", bg: "#141318",
    icon: letterM("#f1ece2", "#e8443a"),
    banner: at(196, 6, 0, letterM("#f1ece2", "#e8443a"), 0.6) + text(480, 252, 208, "#f1ece2", "arrow", { weight: 800, space: -7 }) + text(640, 330, 27, "#96918a", MEANING, { weight: 400, more: 'text-anchor="middle"' }),
  },
  {
    id: "03-cut", name: "Cut bone", bg: "#f3b49b",
    icon: cutBone("#fffaf0", "#f6e7d3", "#c4302b", "#7a1a1c"),
    banner: at(700, -84, 0, cutBone("#fffaf0", "#f6e7d3", "#c4302b", "#7a1a1c"), 1.3) + text(72, 214, 136, "#4a1416", "Marrow", { weight: 800, space: -5 }) + noun(78, 274, "#4a1416", "#8f4038"),
  },
  {
    id: "04-cursor", name: "Cursor", bg: "#0d1017",
    icon: at(256, 256, 90, bone(250, 58, 45, 46, "#ece7db") + pill(-92, -10, 184, 20, "#e6b450")),
    banner: text(86, 262, 170, "#ece7db", "marrow", { font: "JB", weight: 700, space: -8 }) + at(748, 200, 90, bone(190, 40, 31, 32, "#ece7db") + pill(-70, -7, 140, 14, "#e6b450")) + text(850, 210, 24, "#6c7486", "// the soft core", { font: "JB", weight: 400 }) + text(850, 244, 24, "#6c7486", "// inside a bone", { font: "JB", weight: 400 }),
  },
  {
    id: "05-brackets", name: "Brackets", bg: "#f3eee3",
    icon: angle(96, 256, 96, 112, 46, "#1d1a18") + angle(416, 256, 96, 112, 46, "#1d1a18", -1) + circle(256, 256, 40, "#d93a2b"),
    banner: angle(150, 200, 88, 104, 42, "#1d1a18") + angle(1130, 200, 88, 104, 42, "#1d1a18", -1) + text(640, 240, 150, "#d93a2b", "marrow", { weight: 800, space: -5, more: 'text-anchor="middle"' }),
  },
  {
    id: "06-halves", name: "Halves", bg: "#d8402f",
    icon: `<clipPath id="h1"><rect x="256" y="0" width="256" height="512"/></clipPath><clipPath id="h2"><rect x="0" y="0" width="256" height="512"/></clipPath><rect x="256" width="256" height="512" fill="#f7efe1"/><g clip-path="url(#h2)">${at(256, 256, -45, bone(...L45, "#f7efe1"), 1.18)}</g><g clip-path="url(#h1)">${at(256, 256, -45, bone(...L45, "#d8402f"), 1.18)}</g>`,
    banner: `<clipPath id="b1"><rect x="640" width="640" height="400"/></clipPath><clipPath id="b2"><rect width="640" height="400"/></clipPath><rect x="640" width="640" height="400" fill="#f7efe1"/>${["#f7efe1", "#d8402f"].map((ink, i) => `<g clip-path="url(#b${2 - i})">${at(640, 200, 0, bone(900, 172, 92, 86, ink))}</g>`).join("")}${["#d8402f", "#f7efe1"].map((ink, i) => `<g clip-path="url(#b${2 - i})">${text(640, 243, 132, ink, "Marrow", { weight: 800, space: -2, more: 'text-anchor="middle"' })}</g>`).join("")}`,
  },
  {
    id: "07-split", name: "Split", bg: "#1d3b34",
    icon: at(256, 256, -45, bone(...L45, "#f5ecd9") + pill(-112, -17, 224, 34, "#f0a24a"), 1.18),
    banner: at(640, 200, 0, bone(940, 196, 98, 90, "#f5ecd9") + pill(-470, -62, 940, 124, "#f0a24a")) + text(640, 240, 118, "#1d3b34", "marrow", { weight: 800, space: 14, more: 'text-anchor="middle"' }),
  },
  {
    id: "08-cells", name: "Cells", bg: "#f5c04a",
    icon: at(256, 256, -45, bone(204, 104, 62, 54, "#2b1912") + cells(204, 104, 62, 54, 22, "#f5c04a", 11), 1.08),
    banner: at(1010, 214, -32, bone(470, 190, 118, 104, "#2b1912") + cells(470, 190, 118, 104, 26, "#f5c04a", 23)) + text(72, 214, 136, "#2b1912", "Marrow", { weight: 800, space: -5 }) + noun(78, 274, "#2b1912", "#7d5522"),
  },
  {
    id: "09-full-m", name: "Full m", bg: "#efe6d8",
    icon: at(128, 352, 0, full.m("#2a1a17", "#e0452f")),
    banner: at(196, 268, 0, fullWord("#2a1a17", "#e0452f"), 0.7),
  },
  {
    id: "10-close-up", name: "Close-up", bg: "#26276b",
    icon: at(196, 316, -45, `<g fill="#f6ecdc"><rect x="-400" y="-88" width="488" height="176"/><circle cx="96" cy="-82" r="104"/><circle cx="96" cy="82" r="104"/></g>${pill(-400, -30, 474, 60, "#ff6a55")}`),
    banner: at(1000, 262, -45, `<g fill="#f6ecdc"><rect x="-600" y="-104" width="700" height="208"/><circle cx="110" cy="-96" r="122"/><circle cx="110" cy="96" r="122"/></g>${pill(-600, -36, 690, 72, "#ff6a55")}`) + text(72, 214, 136, "#f6ecdc", "Marrow", { weight: 800, space: -5 }) + text(80, 266, 26, "#b7b6e4", MEANING, { weight: 400 }),
  },
  {
    id: "11-prompt", name: "Prompt", bg: "#1c1e24",
    icon: angle(246, 236, 118, 104, 50, "#f0ebe0", -1) + pill(278, 338, 146, 46, "#ff7352"),
    banner: angle(356, 200, 88, 80, 38, "#f0ebe0", -1) + text(420, 246, 140, "#f0ebe0", "marrow", { font: "JB", weight: 700, space: -6 }) + pill(912, 214, 104, 34, "#ff7352"),
  },
  {
    id: "12-x-ray", name: "X-ray", bg: "#08202b",
    icon: [[-46, 236, 0.92], [46, 236, 0.92]].map(([o, L]) => at(256 + o * 0.71, 256 + o * 0.71, -45, `<g opacity=".42">${bone(L, 42, 30, 25, "#8fd6ea")}</g>${pill(-L / 2 + 6, -7, L - 12, 14, "#e9fbff")}`, 1.08)).join(""),
    banner: [-68, 68].map((o) => at(1090, 200 + o, -8, `<g opacity=".4">${bone(800, 66, 46, 38, "#8fd6ea")}</g>${pill(-376, -10, 752, 20, "#e9fbff")}`)).join("") + text(72, 216, 128, "#e9fbff", "Marrow", { font: "Bahnschrift", weight: 600, space: -2 }) + text(78, 266, 25, "#7fb9ca", MEANING, { font: "Bahnschrift", weight: 300 }),
  },
  {
    id: "13-spine", name: "Spine", bg: "#cdc2f4",
    icon: spine(256, 100, [[120, 104], [150, 142], [126, 160], [104, 112]], 63, 20, "#1e1735", "#e43f45"),
    banner: spine(930, -26, [[120, 210], [230, 130], [170, 260], [250, 180], [140, 230], [210, 120], [180, 200]], 50, 16, "#1e1735", "#e43f45") + text(72, 214, 136, "#1e1735", "Marrow", { weight: 800, space: -5 }) + noun(78, 274, "#1e1735", "#5d5190"),
  },
  {
    id: "14-pixel", name: "Pixel", bg: "#521029",
    icon: pixels(256, 256, 21, 236, 74, 52, 48, -45, "#f8e7d3", "#ff5148"),
    banner: pixels(1000, 200, 18, 330, 100, 70, 64, -45, "#f8e7d3", "#ff5148", 2) + text(72, 222, 118, "#f8e7d3", "marrow", { font: "JB", weight: 800, space: -6 }) + text(78, 272, 23, "#d79a9d", MEANING, { font: "JB", weight: 400 }),
  },
];

// ---- files --------------------------------------------------------------------------------
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const icon = ({ id, bg, icon: inner }) =>
  `<svg ${NS} viewBox="0 0 512 512"><clipPath id="r-${id}"><rect width="512" height="512" rx="104"/></clipPath><g clip-path="url(#r-${id})"><rect width="512" height="512" fill="${bg}"/>${inner}</g></svg>`;
const banner = ({ bg, banner: inner }) =>
  `<svg ${NS} viewBox="0 0 1280 400"><rect width="1280" height="400" fill="${bg}"/>${inner}</svg>`;
const font = (name, file) => `@font-face{font-family:${name};font-weight:100 900;src:url(${pathToFileURL(join(app, "node_modules/@fontsource-variable", file))})}`;
const style = `<style>${font("Hyper", "atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2")}${font("JB", "jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2")}*{margin:0;box-sizing:border-box}body{font-family:Hyper;background:#44444b;color:#eee}svg{display:block}</style>`;

const browser = await chromium.launch({ channel: "msedge" });
const shoot = async (html, width, height, file, scale) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  const source = join(here, ".page.html");
  writeFileSync(source, `<meta charset="utf-8">${style}${html}`);
  await page.goto(pathToFileURL(source).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(here, file), fullPage: height === 0 || undefined });
  await page.close();
};
for (const option of OPTIONS) {
  writeFileSync(join(here, `${option.id}.svg`), `${icon(option)}\n`);
  await shoot(banner(option), 1280, 400, `${option.id}-banner.png`, 2);
}
const sized = (option, size) => `<div style="width:${size}px;height:${size}px;flex:none">${icon(option)}</div>`;
const label = (option) => `<b>${Number(option.id.slice(0, 2))}</b>&ensp;${option.name}`;
const icons = OPTIONS.map((option) => `<div><div style="display:flex;gap:16px;align-items:flex-end">${sized(option, 176)}<div style="display:flex;flex-direction:column;gap:10px;align-items:flex-start">${sized(option, 48)}${sized(option, 28)}${sized(option, 16)}</div></div><p style="font-size:18px;margin-top:10px">${label(option)}</p></div>`);
await shoot(`<div style="display:grid;grid-template-columns:repeat(5,250px);gap:34px 26px;padding:36px">${icons.join("")}</div>`, 1430, 790, "logos.png", 1.4);
const banners = OPTIONS.map((option) => `<div><p style="font-size:18px;margin-bottom:8px">${label(option)}</p>${banner(option)}</div>`);
await shoot(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:26px;padding:32px">${banners.join("")}</div>`, 1400, 1860, "banners.png", 1.3);
await browser.close();
