import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "tinkerwkoko";
const TOKEN = process.env.PROFILE_STATS_TOKEN || process.env.GITHUB_TOKEN || "";
const ASSETS_DIR = path.resolve("assets");

// Unified Dark Coquette Palette
const PALETTE = {
  bg: "#17121A",
  border: "#2D2233",
  title: "#E8AFC5",
  accent: "#D69AB4",
  text: "#F5E8EF",
  bright: "#FFF0F5",
  muted: "#B99AAA",
  pinks: ["#F2B8CE", "#DE7EA4", "#C15B88", "#9A436C", "#E3C2B4", "#733152"],
};

const apiHeaders = {
  "User-Agent": "tinkerwkoko-live-stats-bot",
  Accept: "application/vnd.github+json",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function fmtDateShort(isoDate, includeYear = false) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const opts = { month: "short", day: "numeric", timeZone: "UTC" };
  if (includeYear) opts.year = "numeric";
  return dt.toLocaleDateString("en-US", opts);
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString("en-US");
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: apiHeaders });
  if (!res.ok) throw new Error(`GitHub REST ${res.status} for ${url}`);
  return res.json();
}

async function fetchGraphQL(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...apiHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}`);
  const json = await res.json();
  if (json.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

// Parse GitHub's official public contribution calendar HTML for a given year (used when no token is set locally)
async function fetchYearCalendarHtml(year) {
  const url = `https://github.com/users/${USERNAME}/contributions?from=${year}-01-01&to=${year}-12-31`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) return [];
  const html = await res.text();
  // Map cell id -> data-date
  const dateById = new Map();
  for (const m of html.matchAll(/id="(contribution-day-component-\d+-\d+)"[^>]*data-date="(\d{4}-\d{2}-\d{2})"/g)) {
    dateById.set(m[1], m[2]);
  }
  for (const m of html.matchAll(/data-date="(\d{4}-\d{2}-\d{2})"[^>]*id="(contribution-day-component-\d+-\d+)"/g)) {
    dateById.set(m[2], m[1]);
  }
  const days = [];
  for (const m of html.matchAll(/for="(contribution-day-component-\d+-\d+)"[^>]*>([^<]+)</g)) {
    const date = dateById.get(m[1]);
    if (!date) continue;
    const text = m[2].trim();
    const countMatch = text.match(/^(\d+)\s+contribution/i);
    const count = countMatch ? Number(countMatch[1]) : 0;
    days.push({ date, count });
  }
  return days;
}

function computeStreaks(dayMap, createdDateIso) {
  // Sort all unique dates ascending
  const todayIso = new Date().toISOString().slice(0, 10);
  const dates = [...dayMap.keys()].filter((d) => d <= todayIso).sort();
  if (dates.length === 0) {
    return {
      totalContributions: 0,
      firstDate: createdDateIso,
      currentStreak: 0,
      currentStart: todayIso,
      currentEnd: todayIso,
      longestStreak: 0,
      longestStart: todayIso,
      longestEnd: todayIso,
    };
  }

  let totalContributions = 0;
  let longestStreak = 0;
  let longestStart = dates[0];
  let longestEnd = dates[0];

  let run = 0;
  let runStart = dates[0];
  let prevDate = null;

  for (const d of dates) {
    const c = dayMap.get(d) || 0;
    totalContributions += c;
    if (c > 0) {
      if (prevDate) {
        const diffDays = Math.round(
          (Date.parse(d + "T00:00:00Z") - Date.parse(prevDate + "T00:00:00Z")) / 86400000
        );
        if (diffDays === 1 && run > 0) {
          run += 1;
        } else {
          run = 1;
          runStart = d;
        }
      } else {
        run = 1;
        runStart = d;
      }
      if (run > longestStreak) {
        longestStreak = run;
        longestStart = runStart;
        longestEnd = d;
      }
      prevDate = d;
    } else {
      run = 0;
      prevDate = d;
    }
  }

  // Current streak: walk backwards from today (if today is 0, allow yesterday as active streak end)
  const yesterdayIso = new Date(Date.parse(todayIso + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  let anchor = (dayMap.get(todayIso) || 0) > 0 ? todayIso : (dayMap.get(yesterdayIso) || 0) > 0 ? yesterdayIso : null;
  let currentStreak = 0;
  let currentStart = todayIso;
  let currentEnd = todayIso;

  if (anchor) {
    currentEnd = anchor;
    let cur = anchor;
    while ((dayMap.get(cur) || 0) > 0) {
      currentStreak += 1;
      currentStart = cur;
      cur = new Date(Date.parse(cur + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
    }
  }

  return {
    totalContributions,
    firstDate: createdDateIso,
    currentStreak,
    currentStart,
    currentEnd,
    longestStreak,
    longestStart,
    longestEnd,
  };
}

function computeRank({ commits, prs, issues, stars, followers }) {
  // Lightweight percentile-inspired rank similar to github-readme-stats
  const score = commits * 0.45 + prs * 4 + issues * 2 + stars * 8 + followers * 2;
  if (score >= 900) return { label: "S", progress: 0.96 };
  if (score >= 600) return { label: "A+", progress: 0.88 };
  if (score >= 400) return { label: "A", progress: 0.80 };
  if (score >= 280) return { label: "B+", progress: 0.72 };
  if (score >= 180) return { label: "B", progress: 0.62 };
  if (score >= 100) return { label: "C+", progress: 0.52 };
  return { label: "C", progress: 0.40 };
}

async function collectStatsWithGraphQL() {
  const now = new Date();
  const oneYearAgo = new Date(now);
  oneYearAgo.setUTCFullYear(now.getUTCFullYear() - 1);

  const baseQuery = `
    query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        name
        login
        createdAt
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        repositoriesContributedTo(contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]) { totalCount }
        repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100) {
          totalCount
          nodes {
            name
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name } }
            }
          }
        }
        allPublicRepos: repositories(ownerAffiliations: OWNER, privacy: PUBLIC, first: 100) {
          totalCount
          nodes { stargazerCount }
        }
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          restrictedContributionsCount
          contributionYears
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays { date contributionCount }
            }
          }
        }
      }
    }
  `;

  const data = await fetchGraphQL(baseQuery, {
    login: USERNAME,
    from: oneYearAgo.toISOString(),
    to: now.toISOString(),
  });
  const u = data.user;

  const dayMap = new Map();
  // Seed last 12 months
  for (const w of u.contributionsCollection.contributionCalendar.weeks) {
    for (const d of w.contributionDays) {
      dayMap.set(d.date, d.contributionCount);
    }
  }

  // Fetch every contribution year so lifetime contributions & longest streak are 100% exact
  const yearQuery = `
    query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar {
            weeks { contributionDays { date contributionCount } }
          }
        }
      }
    }
  `;
  for (const yr of u.contributionsCollection.contributionYears) {
    const yd = await fetchGraphQL(yearQuery, {
      login: USERNAME,
      from: `${yr}-01-01T00:00:00Z`,
      to: `${yr}-12-31T23:59:59Z`,
    });
    for (const w of yd.user.contributionsCollection.contributionCalendar.weeks) {
      for (const d of w.contributionDays) {
        dayMap.set(d.date, d.contributionCount);
      }
    }
  }

  // Stars across all public repos & language bytes across owned non-fork public repos
  const totalStars = u.allPublicRepos.nodes.reduce((s, r) => s + (r.stargazerCount || 0), 0);
  const langTotals = new Map();
  for (const repo of u.repositories.nodes) {
    if (repo.name.toLowerCase() === USERNAME.toLowerCase()) continue;
    for (const edge of repo.languages.edges) {
      langTotals.set(edge.node.name, (langTotals.get(edge.node.name) || 0) + edge.size);
    }
  }

  return {
    displayName: u.name || u.login,
    login: u.login,
    createdAt: u.createdAt,
    publicRepos: u.repositories.totalCount, // owned non-fork public repos
    allPublicRepos: u.allPublicRepos.totalCount,
    followers: u.followers.totalCount,
    totalStars,
    commitsLastYear:
      (u.contributionsCollection.totalCommitContributions || 0) +
      (u.contributionsCollection.restrictedContributionsCount || 0),
    totalPRs: u.pullRequests.totalCount,
    totalIssues: u.issues.totalCount,
    contributedTo: u.repositoriesContributedTo.totalCount,
    dayMap,
    langTotals,
  };
}

async function collectStatsWithoutToken() {
  const user = await fetchJson(`https://api.github.com/users/${USERNAME}`);
  const repos = await fetchJson(`https://api.github.com/users/${USERNAME}/repos?type=owner&per_page=100`);
  const ownedNonFork = repos.filter((r) => !r.fork);
  const totalStars = repos.reduce((s, r) => s + (r.stargazers_count || 0), 0);

  // Pull language bytes (or fallback to existing top-langs-pink.svg if rate-limited)
  const langTotals = new Map();
  for (const repo of ownedNonFork) {
    if (repo.name.toLowerCase() === USERNAME.toLowerCase()) continue;
    try {
      const langs = await fetchJson(repo.languages_url);
      for (const [k, v] of Object.entries(langs)) {
        if (typeof v === "number" && v > 0) langTotals.set(k, (langTotals.get(k) || 0) + v);
      }
    } catch {
      break;
    }
  }

  // Pull full multi-year contribution calendar directly from GitHub's public calendar HTML
  const startYear = new Date(user.created_at).getUTCFullYear();
  const endYear = new Date().getUTCFullYear();
  const dayMap = new Map();
  for (let yr = startYear; yr <= endYear; yr++) {
    const days = await fetchYearCalendarHtml(yr);
    for (const { date, count } of days) {
      dayMap.set(date, count);
    }
  }

  // Count last 12 months contributions from dayMap
  const oneYearAgoIso = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  let lastYearContribs = 0;
  for (const [d, c] of dayMap.entries()) {
    if (d >= oneYearAgoIso) lastYearContribs += c;
  }

  // Search PRs & issues via public search API
  let totalPRs = 0;
  let totalIssues = 0;
  try {
    const prRes = await fetchJson(`https://api.github.com/search/issues?q=author:${USERNAME}+type:pr&per_page=1`);
    totalPRs = prRes.total_count || 0;
    const issRes = await fetchJson(`https://api.github.com/search/issues?q=author:${USERNAME}+type:issue&per_page=1`);
    totalIssues = issRes.total_count || 0;
  } catch {}

  return {
    displayName: user.name || user.login,
    login: user.login,
    createdAt: user.created_at,
    publicRepos: ownedNonFork.length,
    allPublicRepos: user.public_repos,
    followers: user.followers || 0,
    totalStars,
    commitsLastYear: lastYearContribs,
    totalPRs,
    totalIssues,
    contributedTo: ownedNonFork.filter((r) => r.pushed_at >= oneYearAgoIso).length,
    dayMap,
    langTotals,
  };
}

function renderStatsCardSvg(stats) {
  const rank = computeRank({
    commits: stats.commitsLastYear,
    prs: stats.totalPRs,
    issues: stats.totalIssues,
    stars: stats.totalStars,
    followers: stats.followers,
  });

  const radius = 36;
  const circ = 2 * Math.PI * radius;
  const dashOffset = circ * (1 - rank.progress);

  const rows = [
    { label: "Total Stars Earned:", value: fmtNum(stats.totalStars), icon: "M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z" },
    { label: "Total Commits (last year):", value: fmtNum(stats.commitsLastYear), icon: "M1.643 3.143.427 1.927A.25.25 0 0 0 0 2.104V5.75c0 .138.112.25.25.25h3.646a.25.25 0 0 0 .177-.427L2.715 4.215a6.5 6.5 0 1 1-1.18 4.458.75.75 0 1 0-1.493.154 8.001 8.001 0 1 0 1.6-5.684ZM7.75 4a.75.75 0 0 1 .75.75v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5A.75.75 0 0 1 7.75 4Z" },
    { label: "Total PRs:", value: fmtNum(stats.totalPRs), icon: "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354Z" },
    { label: "Total Issues:", value: fmtNum(stats.totalIssues), icon: "M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" },
    { label: "Contributed to (last year):", value: fmtNum(stats.contributedTo), icon: "M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8Z" },
  ];

  const rowsXml = rows
    .map((r, i) => {
      const y = 66 + i * 25;
      return `  <g transform="translate(25, ${y - 12})">
    <svg width="15" height="15" viewBox="0 0 16 16"><path fill="${PALETTE.accent}" d="${r.icon}" /></svg>
    <text x="24" y="12" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5" font-weight="600">${escapeXml(r.label)}</text>
    <text x="220" y="12" fill="${PALETTE.bright}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5" font-weight="700">${escapeXml(r.value)}</text>
  </g>`;
    })
    .join("\n");

  return `<svg width="467" height="195" viewBox="0 0 467 195" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(stats.displayName)}'s GitHub Stats">
  <rect x="0.5" y="0.5" width="466" height="194" rx="8" fill="${PALETTE.bg}" stroke="${PALETTE.border}" stroke-opacity="0.7" />
  <text x="25" y="36" fill="${PALETTE.title}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="18" font-weight="600">${escapeXml(stats.displayName)}'s GitHub Stats</text>
${rowsXml}
  <g transform="translate(382, 108)">
    <circle cx="0" cy="0" r="${radius}" stroke="${PALETTE.title}" stroke-opacity="0.2" stroke-width="6" fill="none" />
    <circle cx="0" cy="0" r="${radius}" stroke="${PALETTE.title}" stroke-width="6" stroke-linecap="round" fill="none" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" transform="rotate(-90)" />
    <text x="0" y="8" text-anchor="middle" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="24" font-weight="700">${rank.label}</text>
  </g>
</svg>
`;
}

function renderStreakCardSvg(streak) {
  const firstLabel = fmtDateShort(streak.firstDate, true);
  const currDateLabel =
    streak.currentStreak <= 1
      ? fmtDateShort(streak.currentEnd)
      : `${fmtDateShort(streak.currentStart)} - ${fmtDateShort(streak.currentEnd)}`;
  const longestDateLabel =
    streak.longestStreak <= 1
      ? fmtDateShort(streak.longestEnd)
      : `${fmtDateShort(streak.longestStart)} - ${fmtDateShort(streak.longestEnd)}`;

  return `<svg width="467" height="195" viewBox="0 0 467 195" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="GitHub Contribution Streak">
  <rect x="0.5" y="0.5" width="466" height="194" rx="8" fill="${PALETTE.bg}" stroke="${PALETTE.border}" stroke-opacity="0.7" />
  <line x1="156" y1="28" x2="156" y2="168" stroke="#36283B" stroke-width="1" />
  <line x1="311" y1="28" x2="311" y2="168" stroke="#36283B" stroke-width="1" />

  <!-- Total Contributions -->
  <text x="78" y="82" text-anchor="middle" fill="${PALETTE.bright}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="28" font-weight="700">${fmtNum(streak.totalContributions)}</text>
  <text x="78" y="114" text-anchor="middle" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5" font-weight="500">Total Contributions</text>
  <text x="78" y="138" text-anchor="middle" fill="${PALETTE.muted}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="11.5">${escapeXml(firstLabel)} - Present</text>

  <!-- Current Streak -->
  <circle cx="233.5" cy="71" r="37" stroke="${PALETTE.title}" stroke-width="4.5" fill="none" />
  <rect x="222" y="24" width="23" height="18" fill="${PALETTE.bg}" />
  <path d="M233.5 23c2.5 3.8 5.2 6.2 5.2 10.2a5.2 5.2 0 1 1-10.4 0c0-2.1 1-4.1 2.2-5.7-.2 1.8.8 2.9 1.7 2.9 1 0 1.3-1.4 1.3-7.4Z" fill="${PALETTE.accent}" />
  <text x="233.5" y="80" text-anchor="middle" fill="${PALETTE.bright}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="28" font-weight="700">${fmtNum(streak.currentStreak)}</text>
  <text x="233.5" y="136" text-anchor="middle" fill="${PALETTE.title}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5" font-weight="700">Current Streak</text>
  <text x="233.5" y="158" text-anchor="middle" fill="${PALETTE.muted}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="11.5">${escapeXml(currDateLabel)}</text>

  <!-- Longest Streak -->
  <text x="389" y="82" text-anchor="middle" fill="${PALETTE.bright}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="28" font-weight="700">${fmtNum(streak.longestStreak)}</text>
  <text x="389" y="114" text-anchor="middle" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5" font-weight="500">Longest Streak</text>
  <text x="389" y="138" text-anchor="middle" fill="${PALETTE.muted}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="11.5">${escapeXml(longestDateLabel)}</text>
</svg>
`;
}

function renderActivityCardSvg(stats, streak) {
  // Aggregate last 12 months into monthly buckets
  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    const label = `${String(dt.getUTCFullYear()).slice(2)}/${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    months.push({ key, label, count: 0 });
  }
  const byMonth = new Map(months.map((m) => [m.key, m]));
  for (const [date, count] of stats.dayMap.entries()) {
    const k = date.slice(0, 7);
    if (byMonth.has(k)) byMonth.get(k).count += count;
  }

  const maxRaw = Math.max(10, ...months.map((m) => m.count));
  const yMax = Math.ceil(maxRaw / 10) * 10;

  // Chart geometry (right side of wide 760x200 card)
  const plotL = 335;
  const plotR = 710;
  const plotT = 46;
  const plotB = 166;
  const plotW = plotR - plotL;
  const plotH = plotB - plotT;

  const pts = months.map((m, i) => ({
    x: plotL + (i / (months.length - 1)) * plotW,
    y: plotB - (m.count / yMax) * plotH,
    label: m.label,
    count: m.count,
  }));

  // Smooth monotone cubic path
  let linePath = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = (p0.x + p1.x) / 2;
    linePath += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${plotB} L ${pts[0].x.toFixed(1)} ${plotB} Z`;

  // Y ticks (5 steps)
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const val = Math.round(yMax * frac);
    const y = plotB - frac * plotH;
    return `  <line x1="${plotL}" y1="${y.toFixed(1)}" x2="${plotR}" y2="${y.toFixed(1)}" stroke="#2E2235" stroke-width="1" />
  <text x="${plotR + 8}" y="${(y + 3.5).toFixed(1)}" fill="${PALETTE.muted}" font-family="'Segoe UI', sans-serif" font-size="10">${val}</text>`;
  });

  // X labels (every 2 months)
  const xLabels = pts
    .filter((_, i) => i % 2 === 0 || i === pts.length - 1)
    .map(
      (p) =>
        `  <text x="${p.x.toFixed(1)}" y="${plotB + 16}" text-anchor="middle" fill="${PALETTE.muted}" font-family="'Segoe UI', sans-serif" font-size="10">${p.label}</text>`
    );

  const yearsAgo = Math.max(
    1,
    Math.floor((Date.now() - Date.parse(stats.createdAt)) / (365.25 * 86400000))
  );

  return `<svg width="760" height="200" viewBox="0 0 760 200" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(stats.login)} Contribution Activity">
  <defs>
    <linearGradient id="pinkAreaGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#E8AFC5" stop-opacity="0.72" />
      <stop offset="65%" stop-color="#C15B88" stop-opacity="0.32" />
      <stop offset="100%" stop-color="#17121A" stop-opacity="0.04" />
    </linearGradient>
  </defs>
  <rect x="0.5" y="0.5" width="759" height="199" rx="8" fill="${PALETTE.bg}" stroke="${PALETTE.border}" stroke-opacity="0.7" />

  <!-- Left Profile Summary -->
  <text x="28" y="46" fill="${PALETTE.title}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="20" font-weight="700">${escapeXml(stats.login)} (${escapeXml(stats.displayName)})</text>

  <g transform="translate(28, 72)" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5">
    <svg width="16" height="16" viewBox="0 0 16 16"><path fill="${PALETTE.accent}" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" /></svg>
    <text x="26" y="13">${fmtNum(streak.totalContributions)} Contributions on GitHub</text>
  </g>

  <g transform="translate(28, 106)" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5">
    <svg width="16" height="16" viewBox="0 0 16 16"><path fill="${PALETTE.accent}" d="M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8Z" /></svg>
    <text x="26" y="13">${fmtNum(stats.allPublicRepos)} Public Repos</text>
  </g>

  <g transform="translate(28, 140)" fill="${PALETTE.text}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="13.5">
    <svg width="16" height="16" viewBox="0 0 16 16"><path fill="${PALETTE.accent}" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z" /></svg>
    <text x="26" y="13">Joined GitHub ${yearsAgo} ${yearsAgo === 1 ? "year" : "years"} ago</text>
  </g>

  <!-- Right Pink Contribution Curve -->
  <text x="${plotR}" y="30" text-anchor="end" fill="${PALETTE.muted}" font-family="'Segoe UI', sans-serif" font-size="11.5">contributions in the last year</text>
${yTicks.join("\n")}
  <path d="${areaPath}" fill="url(#pinkAreaGrad)" />
  <path d="${linePath}" fill="none" stroke="${PALETTE.title}" stroke-width="2.5" stroke-linecap="round" />
  <line x1="${plotL}" y1="${plotB}" x2="${plotR}" y2="${plotB}" stroke="#4E3854" stroke-width="1" />
  <line x1="${plotR}" y1="${plotT}" x2="${plotR}" y2="${plotB}" stroke="#4E3854" stroke-width="1" />
${xLabels.join("\n")}
</svg>
`;
}

function renderTopLangsSvg(langTotals) {
  const grandTotal = [...langTotals.values()].reduce((a, b) => a + b, 0);
  if (grandTotal === 0) return null;

  const top = [...langTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, bytes], i) => ({
      name,
      pct: (bytes / grandTotal) * 100,
      color: PALETTE.pinks[i % PALETTE.pinks.length],
    }));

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

  const legendItems = top
    .map((item, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = col === 0 ? 31 : 245;
      const tx = cx + 13;
      const cy = 84 + row * 26;
      const ty = cy + 4;
      return `    <circle cx="${cx}" cy="${cy}" r="5" fill="${item.color}" />
    <text x="${tx}" y="${ty}">${escapeXml(item.name)} <tspan fill="${PALETTE.muted}">${item.pct.toFixed(2)}%</tspan></text>`;
    })
    .join("\n");

  return `<svg width="460" height="165" viewBox="0 0 460 165" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Most Used Languages">
  <rect x="0.5" y="0.5" width="459" height="164" rx="8" fill="${PALETTE.bg}" stroke="${PALETTE.border}" stroke-opacity="0.7" />
  <text x="25" y="34" fill="${PALETTE.title}" font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="16" font-weight="600">Most Used Languages</text>
  <defs>
    <clipPath id="barClip"><rect x="25" y="50" width="410" height="10" rx="5" /></clipPath>
  </defs>
  <g clip-path="url(#barClip)">
${barRects}
  </g>
  <g font-family="'Segoe UI', Ubuntu, -apple-system, sans-serif" font-size="12.5" fill="${PALETTE.text}">
${legendItems}
  </g>
</svg>
`;
}

async function main() {
  const stats = TOKEN ? await collectStatsWithGraphQL() : await collectStatsWithoutToken();
  const streak = computeStreaks(stats.dayMap, stats.createdAt.slice(0, 10));

  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  fs.writeFileSync(path.join(ASSETS_DIR, "stats-card.svg"), renderStatsCardSvg(stats), "utf8");
  fs.writeFileSync(path.join(ASSETS_DIR, "streak-card.svg"), renderStreakCardSvg(streak), "utf8");
  fs.writeFileSync(path.join(ASSETS_DIR, "activity-card.svg"), renderActivityCardSvg(stats, streak), "utf8");

  const langsSvg = renderTopLangsSvg(stats.langTotals);
  if (langsSvg) {
    fs.writeFileSync(path.join(ASSETS_DIR, "top-langs-pink.svg"), langsSvg, "utf8");
  }

  console.log(
    `Updated all 4 stats SVGs for ${stats.login}: ` +
      `totalContribs=${streak.totalContributions}, currStreak=${streak.currentStreak}, longestStreak=${streak.longestStreak}, ` +
      `commitsLastYr=${stats.commitsLastYear}, PRs=${stats.totalPRs}, stars=${stats.totalStars}, publicRepos=${stats.allPublicRepos}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
