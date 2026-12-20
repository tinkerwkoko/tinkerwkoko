import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "tinkerwkoko";
const TOKEN = process.env.GITHUB_TOKEN || "";
const OUT_FILE = path.resolve("assets/top-langs-pink.svg");

// Dark coquette pink & rose palette
const PINK_PALETTE = [
  "#F2B8CE", // Blush pink
  "#DE7EA4", // Dusty rose
  "#C15B88", // Berry rose
  "#9A436C", // Soft plum
  "#E3C2B4", // Champagne rose
  "#733152", // Velvet mauve
];

const headers = {
  "User-Agent": "tinkerwkoko-profile-updater",
  Accept: "application/vnd.github+json",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

async function fetchJson(url) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} for ${url}`);
  }
  return res.json();
}

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function main() {
  // Fetch all public non-fork repositories owned by USERNAME
  const repos = [];
  let page = 1;
  while (true) {
    const batch = await fetchJson(
      `https://api.github.com/users/${USERNAME}/repos?type=owner&per_page=100&page=${page}`
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    repos.push(...batch.filter((r) => !r.fork && r.name.toLowerCase() !== USERNAME.toLowerCase()));
    if (batch.length < 100) break;
    page += 1;
  }

  // Aggregate language bytes across all repos
  const totals = new Map();
  for (const repo of repos) {
    if (!repo.languages_url) continue;
    const langs = await fetchJson(repo.languages_url);
    for (const [lang, bytes] of Object.entries(langs)) {
      if (typeof bytes === "number" && bytes > 0) {
        totals.set(lang, (totals.get(lang) || 0) + bytes);
      }
    }
  }

  const grandTotal = [...totals.values()].reduce((a, b) => a + b, 0);
  if (grandTotal === 0) {
    throw new Error("No language byte data found.");
  }

  const top = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, bytes], i) => ({
      name,
      pct: (bytes / grandTotal) * 100,
      color: PINK_PALETTE[i % PINK_PALETTE.length],
    }));

  // Normalize bar widths across top 6 so the bar fills all 410px cleanly
  const topPctSum = top.reduce((s, item) => s + item.pct, 0);
  const barX = 25;
  const barWidth = 410;
  let cursor = barX;
  const barRects = top
    .map((item, idx) => {
      const w =
        idx === top.length - 1
          ? Math.max(2, barX + barWidth - cursor)
          : Math.max(2, Number(((item.pct / topPctSum) * barWidth).toFixed(2)));
      const rect = `    <rect x="${cursor.toFixed(2)}" y="50" width="${w.toFixed(2)}" height="10" fill="${item.color}" />`;
      cursor += w;
      return rect;
    })
    .join("\n");

  // Two-column legend (3 rows x 2 columns)
  const legendItems = top
    .map((item, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = col === 0 ? 31 : 245;
      const tx = cx + 13;
      const cy = 84 + row * 26;
      const ty = cy + 4;
      return `    <circle cx="${cx}" cy="${cy}" r="5" fill="${item.color}" />
    <text x="${tx}" y="${ty}">${escapeXml(item.name)} <tspan fill="#B99AAA">${item.pct.toFixed(2)}%</tspan></text>`;
    })
    .join("\n");

  const svg = `<svg width="460" height="165" viewBox="0 0 460 165" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Most Used Languages">
  <rect x="0.5" y="0.5" width="459" height="164" rx="8" fill="#17121A" stroke="#2D2233" stroke-opacity="0.7" />
  <text x="25" y="34" fill="#E8AFC5" font-family="'Segoe UI', Ubuntu, -apple-system, BlinkMacSystemFont, sans-serif" font-size="16" font-weight="600">Most Used Languages</text>

  <defs>
    <clipPath id="barClip">
      <rect x="25" y="50" width="410" height="10" rx="5" />
    </clipPath>
  </defs>
  <g clip-path="url(#barClip)">
${barRects}
  </g>

  <g font-family="'Segoe UI', Ubuntu, -apple-system, BlinkMacSystemFont, sans-serif" font-size="12.5" fill="#F5E8EF">
${legendItems}
  </g>
</svg>
`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, svg, "utf8");
  console.log(
    `Updated ${OUT_FILE} from ${repos.length} repos: ` +
      top.map((t) => `${t.name} ${t.pct.toFixed(2)}%`).join(", ")
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
