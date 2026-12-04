import { mkdir, readFile, writeFile } from 'node:fs/promises';

const { GITHUB_TOKEN, PROFILE_LOGIN, LIGHTHOUSE_REPORT } = process.env;
if (!GITHUB_TOKEN || !PROFILE_LOGIN) {
  throw new Error('GITHUB_TOKEN and PROFILE_LOGIN are required.');
}

const headers = {
  Authorization: `Bearer ${GITHUB_TOKEN}`,
  'Content-Type': 'application/json',
  'User-Agent': 'github-profile-dashboard',
};

async function github(url, options = {}) {
  const response = await fetch(`https://api.github.com/${url}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 409 && url.includes('/commits?')) return [];
  const data = await response.json();
  if (!response.ok || data.errors?.length) {
    const detail = data.errors?.map(({ message }) => message).join(', ') ?? data.message;
    throw new Error(`GitHub request failed (${response.status}): ${detail}`);
  }
  return data;
}

async function graphql(query, variables = {}) {
  const { data } = await github('graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables: { login: PROFILE_LOGIN, ...variables } }),
  });
  if (!data.user) throw new Error('GitHub profile could not be loaded.');
  return data.user;
}

const profileQuery = `query ($login: String!) {
  user(login: $login) {
    followers { totalCount }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      totalRepositoriesWithContributedCommits
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

async function repositories() {
  const repos = [];
  let cursor = null;
  do {
    const { repositories: page } = await graphql(`query ($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 50, after: $cursor, privacy: PUBLIC, ownerAffiliations: [OWNER]) {
          pageInfo { hasNextPage endCursor }
          nodes { name isFork isEmpty stargazerCount forkCount }
        }
      }
    }`, { cursor });
    repos.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const since = new Date(Date.now() - 90 * day).toISOString();
const [profile, repos] = await Promise.all([graphql(profileQuery), repositories()]);
const originals = repos.filter(({ isFork }) => !isFork);
const languageBytes = new Map();
const publicCommits = new Map();

for (const { name } of originals.filter(({ isEmpty }) => !isEmpty)) {
  const repo = `repos/${encodeURIComponent(PROFILE_LOGIN)}/${encodeURIComponent(name)}`;
  const params = new URLSearchParams({ author: PROFILE_LOGIN, since, per_page: '100' });
  const [languages, firstCommits] = await Promise.all([
    github(`${repo}/languages`),
    github(`${repo}/commits?${params}`),
  ]);
  for (const [language, bytes] of Object.entries(languages)) {
    languageBytes.set(language, (languageBytes.get(language) ?? 0) + bytes);
  }
  let commits = firstCommits;
  let page = 1;
  while (commits.length) {
    for (const { sha, commit } of commits) {
      const date = commit.author.date;
      if (date >= since) publicCommits.set(sha, date);
    }
    if (commits.length < 100) break;
    params.set('page', String(++page));
    commits = await github(`${repo}/commits?${params}`);
  }
}

const hourly = Array(24).fill(0);
for (const date of publicCommits.values()) hourly[new Date(date).getUTCHours()] += 1;

const collection = profile.contributionsCollection;
const calendar = collection.contributionCalendar;
const days = calendar.weeks.flatMap(({ contributionDays }) => contributionDays);
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - day).toISOString().slice(0, 10);
const weekdays = Array(7).fill(0);
let activeDays = 0;
let currentStreak = 0;
let longestStreak = 0;
for (const { date, contributionCount } of days) {
  if (date > today) break;
  weekdays[new Date(date).getUTCDay()] += contributionCount;
  if (contributionCount > 0) {
    activeDays += 1;
    currentStreak += 1;
    longestStreak = Math.max(longestStreak, currentStreak);
  } else if (date !== today) {
    currentStreak = 0;
  }
}
if (!days.some(({ date }) => date === today || date === yesterday)) currentStreak = 0;

const account = [
  ['Public repos', repos.length],
  ['Stars earned', originals.reduce((sum, repo) => sum + repo.stargazerCount, 0)],
  ['Forks earned', originals.reduce((sum, repo) => sum + repo.forkCount, 0)],
  ['Followers', profile.followers.totalCount],
  ['Commits', collection.totalCommitContributions],
  ['Pull requests', collection.totalPullRequestContributions],
  ['Issues opened', collection.totalIssueContributions],
  ['Repos with commits', collection.totalRepositoriesWithContributedCommits],
];
const streak = [
  ['Contributions', calendar.totalContributions],
  ['Active days', activeDays],
  ['Current streak', currentStreak],
  ['Longest streak', longestStreak],
];

const languages = [...languageBytes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const totalBytes = languages.reduce((sum, [, size]) => sum + size, 0);
const topLanguages = languages.slice(0, 5);
if (languages.length > 5) {
  topLanguages.push(['Other', languages.slice(5).reduce((sum, [, size]) => sum + size, 0)]);
}

const colors = ['#46abc6', '#8a8ee7', '#dd8b67', '#4ca691', '#cd9d44', '#9299aa'];
const number = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const light = { background: '#f7f9fc', border: '#d0dae6', text: '#18263b', muted: '#46566e', accent: '#22688f' };
const dark = { background: '#121c2e', border: '#2c3c54', text: '#f3f6fc', muted: '#b7c6dc', accent: '#8bdaee' };
const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function text(x, y, label, { size = 17, weight = 500, color, align = 'start' }) {
  return `<text x="${x}" y="${y}" text-anchor="${align}" font-size="${size}" font-weight="${weight}" fill="${color}">${escape(label)}</text>`;
}

function svg(title, description, height, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 ${height}" font-family="system-ui, sans-serif" role="img" aria-labelledby="title description">
<title id="title">${escape(title)}</title>
<desc id="description">${escape(description)}</desc>
${body}
</svg>\n`;
}

function panel(x, width, height, theme) {
  return `<rect x="${x + 0.5}" y="0.5" width="${width - 1}" height="${height - 1}" rx="14" fill="${theme.background}" stroke="${theme.border}"/>`;
}

function dashboard(theme) {
  const statRows = account.map(([label, value], i) => {
    const y = 69 + i * 25;
    return text(19, y, label, { color: theme.muted }) +
      text(333, y, number.format(value), { color: theme.text, weight: 700, align: 'end' });
  });
  const languageRows = topLanguages.map(([label, bytes], i) => {
    const y = 87 + i * 29;
    const share = bytes / totalBytes;
    return `<circle cx="386" cy="${y - 5}" r="4" fill="${colors[i]}"/>` +
      text(399, y, label, { color: theme.muted }) +
      text(701, y, percent.format(share), { color: theme.text, weight: 650, align: 'end' });
  });
  let left = 380;
  const segments = topLanguages.map(([, bytes], i) => {
    const width = bytes / totalBytes * 321;
    const segment = `<rect x="${left}" y="54" width="${width}" height="8" fill="${colors[i]}"/>`;
    left += width;
    return segment;
  });
  return svg('GitHub stats and most used languages', [
    ...account.map(([label, value]) => `${label}: ${value}`),
    ...topLanguages.map(([label, bytes]) => `${label}: ${percent.format(bytes / totalBytes)}`),
  ].join('. '), 282, [
    panel(0, 352, 282, theme), panel(360, 360, 282, theme),
    text(19, 32, 'GitHub stats', { size: 22, weight: 700, color: theme.text }),
    text(380, 32, 'Most used languages', { size: 22, weight: 700, color: theme.text }),
    ...statRows, ...segments, ...languageRows,
    topLanguages.length ? '' : text(380, 85, 'No language data yet', { color: theme.muted }),
    text(19, 267, 'Contributions measured over the past year', { size: 13, color: theme.muted }),
    text(380, 267, 'By bytes in original public repositories', { size: 13, color: theme.muted }),
  ].join('\n'));
}

function summary(title, caption, metrics, theme) {
  const cardWidth = 720 / metrics.length;
  return svg(title, metrics.map(([label, value]) => `${label}: ${value}`).join('. '), 131, [
    panel(0, 720, 131, theme),
    ...metrics.map(([label, value], index) => {
      const center = (index + 0.5) * cardWidth;
      return text(center, 60, number.format(value), { size: 36, weight: 750, color: theme.accent, align: 'middle' }) +
        text(center, 85, label, { size: 17, weight: 650, color: theme.text, align: 'middle' });
    }),
    text(360, 114, caption, { size: 14, color: theme.muted, align: 'middle' }),
  ].join('\n'));
}

function bars(values, labels, x, width, theme) {
  const step = width / values.length;
  const max = Math.max(1, ...values);
  return values.map((value, i) => {
    const center = x + (i + 0.5) * step;
    const height = value / max * 59;
    return `<rect x="${center - step * 0.29}" y="${104 - height}" width="${step * 0.58}" height="${Math.max(1, height)}" rx="2" fill="${value ? theme.accent : theme.border}"/>` +
      (labels[i] ? text(center, 124, labels[i], { size: 13, color: theme.muted, align: 'middle' }) : '');
  }).join('\n');
}

const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function habits(theme) {
  const hours = Array.from({ length: 24 }, (_, i) => i % 4 === 0 ? String(i).padStart(2, '0') : '');
  return svg('Coding activity', `Public commits by UTC hour: ${hourly.join(', ')}. Contributions Sunday to Saturday: ${weekdays.join(', ')}.`, 165, [
    panel(0, 352, 165, theme), panel(360, 360, 165, theme),
    text(19, 29, 'Commits by hour', { size: 20, weight: 700, color: theme.text }),
    text(380, 29, 'Activity by weekday', { size: 20, weight: 700, color: theme.text }),
    bars(hourly, hours, 17, 318, theme),
    bars(weekdays, weekdayLabels, 378, 324, theme),
    text(19, 149, 'Original public repos · past 90 days · UTC', { size: 13, color: theme.muted }),
    text(380, 149, 'GitHub contributions · past year', { size: 13, color: theme.muted }),
  ].join('\n'));
}

let scores;
let auditDate;
if (LIGHTHOUSE_REPORT) {
  try {
    const report = JSON.parse(await readFile(LIGHTHOUSE_REPORT, 'utf8'));
    const categories = [
      ['Performance', 'performance'], ['Accessibility', 'accessibility'],
      ['Best practices', 'best-practices'], ['SEO', 'seo'],
    ];
    if (!report.runtimeError && categories.every(([, key]) => Number.isFinite(report.categories?.[key]?.score))) {
      scores = categories.map(([label, key]) => [label, Math.round(report.categories[key].score * 100)]);
      auditDate = report.fetchTime?.slice(0, 10);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const cards = [
  ['dashboard', dashboard],
  ['streak', (theme) => summary('GitHub contribution streak', 'Past year · streaks measured in days', streak, theme)],
  ['habits', habits],
];
if (scores) {
  const caption = ['ACMUN', 'Lighthouse mobile audit', 'scores out of 100', auditDate].filter(Boolean).join(' · ');
  cards.push(['pagespeed', (theme) => summary('ACMUN website quality scores', caption, scores, theme)]);
}

await mkdir('dist', { recursive: true });
await Promise.all(cards.flatMap(([name, render]) => [
  writeFile(`dist/${name}.svg`, render(light)),
  writeFile(`dist/${name}-dark.svg`, render(dark)),
]));
