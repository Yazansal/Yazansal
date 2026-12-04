import { mkdir, writeFile } from 'node:fs/promises';

const { GITHUB_TOKEN, PROFILE_LOGIN } = process.env;
if (!GITHUB_TOKEN || !PROFILE_LOGIN) {
  throw new Error('GITHUB_TOKEN and PROFILE_LOGIN are required.');
}

const response = await fetch('https://api.github.com/graphql', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    'Content-Type': 'application/json',
    'User-Agent': 'github-profile-dashboard',
  },
  body: JSON.stringify({
    query: `query ($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks { contributionDays { contributionCount } }
          }
        }
      }
    }`,
    variables: { login: PROFILE_LOGIN },
  }),
});

const result = await response.json();
const calendar = result.data?.user?.contributionsCollection?.contributionCalendar;
if (!response.ok || result.errors?.length || !calendar) {
  const detail = result.errors?.map(({ message }) => message).join(', ') ?? response.status;
  throw new Error(`Could not load the GitHub contribution calendar (${detail}).`);
}

let activeDays = 0;
let currentStreak = 0;
let longestStreak = 0;
for (const { contributionDays } of calendar.weeks) {
  for (const { contributionCount } of contributionDays) {
    if (contributionCount > 0) {
      activeDays += 1;
      currentStreak += 1;
      longestStreak = Math.max(longestStreak, currentStreak);
    } else {
      currentStreak = 0;
    }
  }
}

const metrics = [
  { label: 'Contributions', value: calendar.totalContributions },
  { label: 'Active days', value: activeDays },
  { label: 'Longest streak', value: longestStreak },
];
const number = new Intl.NumberFormat('en');

function dashboard({ background, border, primary, secondary, accent }) {
  const cards = metrics.map(({ label, value }, index) => `  <g transform="translate(${index * 208} 0)">
    <rect x="0.5" y="0.5" width="195" height="117" rx="12" fill="${background}" stroke="${border}"/>
    <path d="M16 21h20" stroke="${accent}" stroke-width="3" stroke-linecap="round"/>
    <text x="15" y="63" font-size="37" font-weight="700" fill="${primary}">${number.format(value)}</text>
    <text x="16" y="94" font-size="18" font-weight="600" fill="${secondary}">${label}</text>
  </g>`).join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="145" viewBox="0 0 612 145" font-family="system-ui, sans-serif" role="img" aria-labelledby="title description">
  <title id="title">GitHub activity over the past year</title>
  <desc id="description">${calendar.totalContributions} contributions, ${activeDays} active days, ${longestStreak} days in the longest streak.</desc>
${cards}
  <text x="1" y="140" font-size="14" fill="${secondary}">Past year · GitHub contribution calendar</text>
</svg>\n`;
}

const light = { background: '#f6f8fa', border: '#d0d7de', primary: '#1f2328', secondary: '#424a53', accent: '#0969da' };
const dark = { background: '#161b22', border: '#30363d', primary: '#f0f6fc', secondary: '#b1bac4', accent: '#79c0ff' };

await mkdir('dist', { recursive: true });
await Promise.all([
  writeFile('dist/dashboard.svg', dashboard(light)),
  writeFile('dist/dashboard-dark.svg', dashboard(dark)),
]);
