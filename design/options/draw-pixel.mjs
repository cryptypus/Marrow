/** Draws the pixel logos and banners. Run with `node design/options/draw-pixel.mjs`. */
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const here = join(import.meta.dirname, "pixel");
const app = join(import.meta.dirname, "../../app");
const { chromium } = createRequire(join(app, "package.json"))("playwright-core");

// Pictures are rows of signs: # bone, o marrow, + shade, * shine, x outline.
const M = `
..###......###..
..####....####..
..#o##....##o#..
..#o###..###o#..
..#oo######oo#..
..#o#oo##oo#o#..
..#o##oooo##o#..
..#o#.####.#o#..
..#o#..##..#o#..
..#o#......#o#..
..#o#......#o#..
.#####....#####.
.#####....#####.
.##.##....##.##.`;
const CURSOR = `
.###.###.
#########
#########
.###o###.
...#o#...
...#o#...
...#o#...
...#o#...
...#o#...
...#o#...
...#o#...
.###o###.
#########
#########
.###.###.`;
const LEFT = `
....##.
...####
...####
..####.
.###...
###....
.###...
..####.
...####
...####
....##.`;
const UPRIGHT = `
.###..###.
##########
##########
.########.
...####...
...####...
...####...
...####...
...####...
...####...
.########.
##########
##########
.###..###.`;
const ARCHES = [".####..####.", "############", ...Array(9).fill("##ooo##ooo##")];
const PROMPT = `
.##...........
####..........
#####.........
.#####........
...####.......
....####......
...####.......
.#####........
#####.........
####...ooooooo
.##....ooooooo`;
const SLICE = `
....######....
..##########..
.####oooo####.
.###oooooo###.
###o**ooooo###
###o*oooooo###
###oooooooo###
###oooooooo###
.###oooooo###.
.####oooo####.
..##########..
....######....`;
const CUT = `
..########..
.##xxxxxx##.
##xooooooo##
##oooooooo##
.##oooooo##.
.+########+.
..++++++++..
...++++++...
...++++++...
..++++++++..
.++++++++++.
.++++++++++.
.++++++++++.
..++++++++..`;
const SKULL = `
...#######...
.###########.
.###########.
#############
##ooo###ooo##
##ooo###ooo##
##ooo###ooo##
######.######
.####...####.
.###########.
...#######...
...#.#.#.#...`;
const LETTERS = {
  m: ["#########.", "##########", ...Array(8).fill("##oo##oo##")],
  a: [".#######", "########", ...Array(6).fill("##oooo##"), "########", ".#######"],
  r: ["##.###", "######", "####..", ...Array(7).fill("##....")],
  o: [".######.", "########", ...Array(6).fill("##oooo##"), "########", ".######."],
  w: [...Array(8).fill("##..##..##"), "##########", ".###..###."],
};
const rows = (art) => (Array.isArray(art) ? art : art.trim().split("\n"));
const at = (art, x, y) => rows(art)[y]?.[x] ?? ".";
const map = (art, change) => rows(art).map((row, y) => [...row].map((sign, x) => change(sign, x, y)).join(""));
const beside = (...arts) => {
  const all = arts.map(rows);
  const height = Math.max(...all.map((art) => art.length));
  // Letters and pictures stand on the same line.
  return Array.from({ length: height }, (_, y) =>
    all.map((art) => art[y - height + art.length] ?? ".".repeat(art[0].length)).join(""),
  );
};
const gap = (width) => [".".repeat(width)];
const word = (letters = "marrow", full = true) => {
  const art = beside(...[...letters].flatMap((letter, i) => (i ? [gap(2), LETTERS[letter]] : [LETTERS[letter]])));
  return full ? art : map(art, (sign) => (sign === "o" ? "." : sign));
};
const flip = (art) => rows(art).map((row) => [...row].reverse().join(""));
/** A bone L long, turned, without pixels that stick out alone. */
const bone = (L, w, r, off, degrees, core = w * 0.2) => {
  const t = (degrees * Math.PI) / 180;
  const half = Math.ceil(L / 2 + r + 1);
  const turned = (x, y) => [x * Math.cos(t) + y * Math.sin(t), -x * Math.sin(t) + y * Math.cos(t)];
  const isIn = (x, y) => {
    const [u, v] = turned(x, y);
    return (Math.abs(u) <= L / 2 && Math.abs(v) <= w / 2) || [-1, 1].some((a) => [-1, 1].some((b) => Math.hypot(u - (a * L) / 2, v - b * off) <= r));
  };
  const span = Array.from({ length: half * 2 + 1 }, (_, i) => i - half);
  const art = span.map((y) => span.map((x) => {
    const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => isIn(x + a, y + b));
    if (!isIn(x, y) || near.length < 2) return ".";
    const [u, v] = turned(x, y);
    return Math.abs(v) <= core && Math.abs(u) < L / 2 ? "o" : "#";
  }).join(""));
  return trim(art);
};
const trim = (art) => {
  const kept = art.filter((row) => /[^.]/.test(row));
  const left = Math.min(...kept.map((row) => row.search(/[^.]/)));
  const right = Math.max(...kept.map((row) => row.length - [...row].reverse().join("").search(/[^.]/)));
  return kept.map((row) => row.slice(left, right));
};
/** Shade where the light from the top left does not reach. */
const shaded = (art) => map(art, (sign, x, y) => (sign === "#" && (at(art, x + 1, y) === "." || at(art, x, y + 1) === ".") ? "+" : sign));
const outlined = (art) => {
  const wide = [".".repeat(rows(art)[0].length + 2), ...rows(art).map((row) => `.${row}.`), ".".repeat(rows(art)[0].length + 2)];
  return map(wide, (sign, x, y) => (sign === "." && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => at(wide, x + a, y + b) !== ".") ? "x" : sign));
};
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
const faded = (art) => {
  const size = rows(art).length + rows(art)[0].length;
  return map(art, (sign, x, y) => {
    if (sign === ".") return sign;
    const part = (x + (rows(art).length - y)) / size;
    return part * 1.5 - 0.25 > (BAYER[y % 4][x % 4] + 0.5) / 16 ? "o" : "#";
  });
};
const crossed = (() => {
  const one = bone(18, 3, 2.4, 2.1, -45, 0);
  const other = flip(one);
  return map(one, (sign, x, y) => {
    const middle = Math.hypot(x - (one[0].length - 1) / 2, y - (one.length - 1) / 2);
    if (middle < 1.6) return "o";
    return sign !== "." || at(other, x, y) !== "." ? "#" : ".";
  });
})();
const DIAGONAL = bone(11.5, 4, 2.7, 2.5, -45, 0.6);

const paint = (art, x, y, cell, colours, line = 0) =>
  `<g shape-rendering="crispEdges">${rows(art).flatMap((row, j) => {
    // Neighbours of one colour become one rectangle, unless lines should show between them.
    const out = [];
    for (let i = 0; i < row.length; ) {
      const sign = row[i];
      let end = i + 1;
      while (!line && row[end] === sign) end += 1;
      if (colours[sign]) out.push(`<rect x="${x + i * cell}" y="${y + j * cell}" width="${(end - i) * cell - line}" height="${cell - line}" fill="${colours[sign]}"/>`);
      i = end;
    }
    return out;
  }).join("")}</g>`;
const middle = (art, cx, cy, cell, colours, line) =>
  paint(art, Math.round(cx - (rows(art)[0].length * cell) / 2), Math.round(cy - (rows(art).length * cell) / 2), cell, colours, line);
const text = (x, y, fill, words, anchor = "start") =>
  `<text x="${x}" y="${y}" font-family="JB" font-size="23" fill="${fill}" text-anchor="${anchor}">${words}</text>`;
const MEANING = "The soft core inside a bone.";
/** Name and meaning on the left. */
const title = (c, soft, full = true) => paint(word("marrow", full), 76, 142, 8, c) + text(76, 268, soft, MEANING);

const WINE = { "#": "#f8e7d3", o: "#ff5148", "+": "#d9b9a0", "*": "#ffa294", x: "#2c0615" };
const icon = (art) => (c) => middle(art, 256, 256, Math.floor(368 / Math.max(rows(art).length, rows(art)[0].length)), c);
const OPTIONS = [
  { name: "Bone", bg: "#521029", c: WINE, icon: icon(shaded(DIAGONAL)),
    banner: (c) => { const long = bone(58, 15, 6.4, 5.6, 0, 4); return middle(long, 640, 200, 16, { "#": c["#"] }, 2) + middle(long, 640, 200, 16, { o: c.o }) + middle(word("marrow", false), 640, 200, 10, { "#": "#521029" }); } },
  { name: "Bone M", bg: "#17131c", c: { ...WINE, "#": "#f3ede2" }, icon: icon(M),
    banner: (c) => middle(beside(M, gap(1), word("arrow")), 640, 176, 13, c) + text(640, 338, "#9c93a3", MEANING, "middle") },
  { name: "Cursor", bg: "#0d1017", c: { "#": "#ece7db", o: "#e6b450" }, icon: icon(CURSOR),
    banner: (c) => middle(beside(word("marrow", false), gap(3), CURSOR), 640, 176, 13, c) + text(640, 338, "#6c7486", "// the soft core inside a bone", "middle") },
  { name: "Brackets", bg: "#f3ead9", c: { "#": "#2a1420", o: "#e23f36" }, icon: icon(beside(LEFT, ["ooo", "ooo", "ooo", "...", "...", "...", "..."], flip(LEFT))),
    banner: (c) => middle(LEFT, 170, 200, 22, c) + middle(flip(LEFT), 1110, 200, 22, c) + middle(word("marrow", false), 640, 200, 12, { "#": "#e23f36" }) },
  { name: "Prompt", bg: "#1b1d24", c: { "#": "#f0ebe0", o: "#ff7352" }, icon: icon(PROMPT),
    banner: (c) => middle(beside(rows(PROMPT).map((row) => row.slice(0, 8).replaceAll("o", ".")), gap(3), word("marrow", false), gap(2), ["oooooo", "oooooo"]), 640, 200, 13, c) },
  { name: "Close-up", bg: "#272a72", c: { "#": "#f7ecdb", o: "#ff6a55", "+": "#cfc3c9" },
    icon: (c) => paint(shaded(bone(26, 5.4, 3.5, 3.1, -45, 1.1)), -262, 58, 26, c),
    banner: (c) => paint(bone(44, 8, 5.2, 4.7, -45, 1.7), 470, 14, 16, c, 2) + title({ "#": "#f7ecdb", o: "#ff6a55" }, "#b4b5ea") },
  { name: "Slice", bg: "#8c1f2d", c: { "#": "#f8e7d3", o: "#ff5b45", "*": "#ffb7a3", "+": "#e0bfa5" }, icon: icon(shaded(SLICE)),
    banner: (c) => middle(SLICE, 990, 210, 34, c, 3) + title({ "#": "#f8e7d3", o: "#ff5b45" }, "#eeb3a3") },
  { name: "Cut bone", bg: "#f4b59d", c: { "#": "#fffaf0", o: "#d0342d", "+": "#f3dcc3", x: "#7d191f" }, icon: icon(CUT),
    banner: (c) => paint(CUT, 772, 34, 32, c, 3) + title({ "#": "#4d1319", o: "#d0342d" }, "#873b38") },
  { name: "Skull", bg: "#521029", c: WINE, icon: icon(shaded(SKULL)),
    banner: (c) => middle(SKULL, 1000, 200, 24, c, 2) + title(c, "#d79a9d") },
  { name: "Halves", bg: "#e2453a", c: { "#": "#f8eddd" },
    icon: () => `<rect x="256" width="256" height="512" fill="#f8eddd"/>` + paint(rows(UPRIGHT).map((r) => r.slice(0, 5)), 126, 74, 26, { "#": "#f8eddd" }) + paint(rows(UPRIGHT).map((r) => r.slice(5)), 256, 74, 26, { "#": "#e2453a" }),
    banner: () => { const long = bone(58, 11, 6.4, 5.6, 0, 0).map((r) => r.replaceAll("o", "#")); const w = long[0].length; const half = Math.floor(w / 2); const x = 640 - half * 16; const y = Math.round(200 - long.length * 8); const name = word("marrow", false); const nx = 640 - 26 * 9;
      return `<rect x="640" width="640" height="400" fill="#f8eddd"/>` + paint(long.map((r) => r.slice(0, half)), x, y, 16, { "#": "#f8eddd" }) + paint(long.map((r) => r.slice(half)), 640, y, 16, { "#": "#e2453a" }) + paint(name.map((r) => r.slice(0, 26)), nx, 155, 9, { "#": "#e2453a" }) + paint(name.map((r) => r.slice(26)), 640, 155, 9, { "#": "#f8eddd" }); } },
  { name: "Item", bg: "#c9b8f2", c: { "#": "#fff6e6", o: "#f0524d", "+": "#dcc8c4", "*": "#ffb7a3", x: "#251542" }, icon: icon(outlined(shaded(DIAGONAL))),
    banner: (c) => { const things = [DIAGONAL, SLICE, SKULL, crossed].map((art) => outlined(shaded(art)));
      return things.map((art, i) => { const [x, y] = [724 + (i % 2) * 176, 32 + Math.floor(i / 2) * 176]; return `<rect x="${x}" y="${y}" width="160" height="160" fill="${i ? "#b6a2e8" : "#fff6e6"}"/>` + middle(art, x + 80, y + 80, Math.floor(136 / art.length), c); }).join("") + `<rect x="1076" y="32" width="160" height="336" fill="#b6a2e8"/>` + middle(outlined(shaded(CURSOR)), 1156, 200, 14, c) + title({ "#": "#251542", o: "#f0524d" }, "#5a4690"); } },
  { name: "Fade", bg: "#10322d", c: { "#": "#f3ecd8", o: "#f59b45" }, icon: icon(faded(bone(17, 5.6, 4, 3.6, -45))),
    banner: (c) => middle(faded(bone(44, 13, 8.4, 7.6, -30)), 960, 200, 10, c, 1) + title(c, "#8fb5a8") },
  { name: "Crossed", bg: "#f2bd43", c: { "#": "#2c1610", o: "#e23f36" }, icon: icon(crossed),
    banner: (c) => Array.from({ length: 10 }, (_, i) => middle(crossed, 720 + (i % 5) * 140, i > 4 ? 288 : 112, 5, i === 2 ? { "#": "#e23f36", o: "#f2bd43" } : c)).join("") + title(c, "#7c5320") },
  { name: "Full m", bg: "#521029", c: WINE, icon: (c) => middle(ARCHES, 256, 256, 26, c), banner: (c) => middle(word(), 640, 200, 20, c, 2) },
].map((option, i) => ({ ...option, number: i + 1, id: `${String(i + 1).padStart(2, "0")}-${option.name.toLowerCase().replaceAll(" ", "-")}` }));

const svg = (size, inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size}">${inner}</svg>`;
const logo = ({ id, bg, c, icon: draw }) =>
  svg("512 512", `<clipPath id="p-${id}"><rect width="512" height="512" rx="104"/></clipPath><g clip-path="url(#p-${id})"><rect width="512" height="512" fill="${bg}"/>${draw(c)}</g>`);
const banner = ({ bg, c, banner: draw }) => svg("1280 400", `<rect width="1280" height="400" fill="${bg}"/>${draw(c)}`);
const font = (name, file) => `@font-face{font-family:${name};font-weight:100 900;src:url(${pathToFileURL(join(app, "node_modules/@fontsource-variable", file))})}`;
const style = `<meta charset="utf-8"><style>${font("Hyper", "atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2")}${font("JB", "jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2")}*{margin:0}body{font-family:Hyper;background:#44444b;color:#eee}svg{display:block}</style>`;
const browser = await chromium.launch({ channel: "msedge" });
const shoot = async (html, width, height, file, scale) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  const source = join(here, `.${file}.html`);
  writeFileSync(source, style + html);
  await page.goto(pathToFileURL(source).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(here, file) });
  await page.close();
  rmSync(source);
};
const sized = (option, size) => `<div style="width:${size}px;height:${size}px">${logo(option)}</div>`;
const label = ({ number, name }) => `<b>P${number}</b>&ensp;${name}`;
for (const option of OPTIONS) writeFileSync(join(here, `${option.id}.svg`), `${logo(option)}\n`);
const logos = OPTIONS.map((option) => `<div><div style="display:flex;gap:16px;align-items:flex-end">${sized(option, 176)}<div style="display:flex;flex-direction:column;gap:10px">${sized(option, 48)}${sized(option, 32)}${sized(option, 16)}</div></div><p style="font-size:18px;margin-top:10px">${label(option)}</p></div>`);
const banners = OPTIONS.map((option) => `<div><p style="font-size:18px;margin-bottom:8px">${label(option)}</p>${banner(option)}</div>`);
await Promise.all([
  ...OPTIONS.map((option) => shoot(banner(option), 1280, 400, `${option.id}-banner.png`, 2)),
  shoot(`<div style="display:grid;grid-template-columns:repeat(5,250px);gap:34px 26px;padding:36px">${logos.join("")}</div>`, 1430, 790, "logos.png", 1.4),
  shoot(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:26px;padding:32px">${banners.join("")}</div>`, 1400, 1860, "banners.png", 1.3),
]);
await browser.close();
