// Renders docs/charts/memory-sources.svg: node docs/charts/memory-sources.mjs
// Data: audit of one long agent session, 47 compactions, 2026-10-14 to 2026-10-26.
// Every fact the agent acted on after a compaction was traced to where it came from.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Compactions 1-24: about 250 facts, reported as shares. The 4% preserved tail
// is what the compaction keeps verbatim, so it counts with the summary.
const early = { total: 250, summary: 57, both: 12, memory: 13, repo: 12, lost: 9 };
// Compactions 25-47: 217 facts, reported as counts.
const late = { summary: 114, both: 40, memory: 33, repo: 12, lost: 18 };
// Facts only the memory had, per window of compactions.
const windows = [
  { label: "1-24", share: 13 },
  { label: "25-32", share: Math.round((7 / 70) * 100) },
  { label: "33-40", share: Math.round((10 / 78) * 100) },
  { label: "41-47", share: Math.round((16 / 69) * 100) },
];

const keys = ["summary", "both", "memory", "repo", "lost"];
const earlySum = keys.reduce((s, k) => s + early[k], 0);
const counts = Object.fromEntries(
  keys.map((k) => [k, (early[k] / earlySum) * early.total + late[k]]),
);
const totalFacts = keys.reduce((s, k) => s + counts[k], 0);

// Largest remainder rounding, so the shares add up to 100.
const raw = keys.map((k) => ({ k, v: (counts[k] / totalFacts) * 100 }));
const floors = raw.map((r) => ({ ...r, f: Math.floor(r.v), rem: r.v - Math.floor(r.v) }));
let left = 100 - floors.reduce((s, r) => s + r.f, 0);
for (const r of [...floors].sort((a, b) => b.rem - a.rem)) {
  if (left-- > 0) r.f += 1;
}
const share = Object.fromEntries(floors.map((r) => [r.k, r.f]));

const segments = [
  { k: "summary", color: "#2a78d6", ink: "#ffffff", name: "Compaction summary only" },
  { k: "both", color: "#9cc3ef", ink: "#0b0b0b", name: "Summary and memory both" },
  { k: "memory", color: "#eb6834", ink: "#ffffff", name: "Memory only" },
  { k: "repo", color: "#1baf7a", ink: "#ffffff", name: "Repo files" },
  { k: "lost", color: "#b5b3ab", ink: "#0b0b0b", name: "Lost, re-derived" },
];

const W = 760;
const pad = 32;
const barW = W - pad * 2;
const barY = 92;
const barH = 44;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const parts = [];

parts.push(
  `<rect x="0.5" y="0.5" width="${W - 1}" height="455" rx="14" fill="#fcfcfb" stroke="#e4e3df"/>`,
  `<text x="${pad}" y="44" font-size="20" font-weight="600" fill="#0b0b0b">Where an agent's facts came from after its context was compacted</text>`,
  `<text x="${pad}" y="68" font-size="13" fill="#52514e">${Math.round(totalFacts)} facts the agent acted on, traced to their source. Share of facts.</text>`,
);

let x = pad;
for (const s of segments) {
  const w = (share[s.k] / 100) * barW;
  parts.push(`<rect x="${x.toFixed(1)}" y="${barY}" width="${(w - 2).toFixed(1)}" height="${barH}" rx="4" fill="${s.color}"/>`);
  parts.push(
    `<text x="${(x + (w - 2) / 2).toFixed(1)}" y="${barY + barH / 2 + 5}" font-size="14" font-weight="600" text-anchor="middle" fill="${s.ink}">${share[s.k]}%</text>`,
  );
  s.x = x;
  s.w = w;
  x += w;
}

// Bracket over what the memory held: both + memory only.
const memStart = segments[1].x;
const memEnd = segments[2].x + segments[2].w - 2;
parts.push(
  `<path d="M${memStart} ${barY + barH + 10} v8 H${memEnd} v-8" fill="none" stroke="#eb6834" stroke-width="2"/>`,
  `<text x="${(memStart + memEnd) / 2}" y="${barY + barH + 36}" font-size="13" font-weight="600" text-anchor="middle" fill="#0b0b0b">memory had ${share.both + share.memory}%</text>`,
);

// Legend, two columns.
const legendY = 206;
segments.forEach((s, i) => {
  const col = i < 3 ? 0 : 1;
  const row = i < 3 ? i : i - 3;
  const lx = pad + col * 360;
  const ly = legendY + row * 24;
  parts.push(`<rect x="${lx}" y="${ly - 11}" width="14" height="14" rx="3" fill="${s.color}"/>`);
  parts.push(`<text x="${lx + 22}" y="${ly + 1}" font-size="13" fill="#0b0b0b">${esc(s.name)}</text>`);
});

// Small panel: memory-only share per window of compactions.
const pY = 300;
parts.push(
  `<line x1="${pad}" y1="${pY - 14}" x2="${W - pad}" y2="${pY - 14}" stroke="#e4e3df"/>`,
  `<text x="${pad}" y="${pY + 10}" font-size="14" font-weight="600" fill="#0b0b0b">Memory only, by compaction window</text>`,
  `<text x="${pad}" y="${pY + 30}" font-size="12" fill="#52514e">Compactions 1-24, 25-32, 33-40 and 41-47. Highest in the last one.</text>`,
);
const base = pY + 118;
const colX = 400;
const colW = 56;
const scale = 3;
windows.forEach((w, i) => {
  const cx = colX + i * 84;
  const h = w.share * scale;
  parts.push(`<rect x="${cx}" y="${base - h}" width="${colW}" height="${h}" rx="4" fill="#eb6834"/>`);
  parts.push(`<text x="${cx + colW / 2}" y="${base - h - 6}" font-size="13" font-weight="600" text-anchor="middle" fill="#0b0b0b">${w.share}%</text>`);
  parts.push(`<text x="${cx + colW / 2}" y="${base + 16}" font-size="12" text-anchor="middle" fill="#52514e">${w.label}</text>`);
});
parts.push(`<line x1="${colX - 8}" y1="${base}" x2="${colX + 3 * 84 + colW + 8}" y2="${base}" stroke="#c3c2b7"/>`);

const H = 456;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" role="img" aria-labelledby="t d">
<title id="t">Where an agent's facts came from after compaction</title>
<desc id="d">${segments.map((s) => `${s.name} ${share[s.k]}%`).join(", ")}. Memory only by window: ${windows.map((w) => `${w.label} ${w.share}%`).join(", ")}.</desc>
${parts.join("\n")}
</svg>
`;

const out = join(dirname(fileURLToPath(import.meta.url)), "memory-sources.svg");
writeFileSync(out, svg);
console.log(`facts ${totalFacts.toFixed(1)}`, share, windows);
