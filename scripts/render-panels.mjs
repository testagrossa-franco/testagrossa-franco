#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SURFACE = '#1a1b27'
const TEXT = '#c0caf5'
const MUTED = '#8089b3'
const GRID = '#2a2e42'
const SERIES = '#70a5fd'
const FONT = "-apple-system, 'Segoe UI', Ubuntu, Helvetica, Arial, sans-serif"
const WIDTH = 840
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const count = (n) => n.toLocaleString('en-US')
const px = (n) => Number(n.toFixed(1))

const monthDay = (date) => {
  const [, month, day] = date.split('-').map(Number)
  return `${MONTHS[month - 1]} ${day}`
}

const longDate = (date) => `${monthDay(date)}, ${date.slice(0, 4)}`

const card = ({ height, title, description, body }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" role="img" font-family="${FONT}">
<title>${title}</title>
<desc>${description}</desc>
<rect width="${WIDTH}" height="${height}" rx="8" fill="${SURFACE}"/>
<text x="24" y="34" font-size="16" font-weight="600" fill="${TEXT}">${title}</text>
${body}
</svg>
`

export const daysSinceFirstContribution = (weeks) => {
  const days = weeks.flatMap((week) => week.contributionDays)
  const first = days.findIndex((day) => day.contributionCount > 0)
  return first < 0 ? days : days.slice(first)
}

const tickStep = (max) => {
  const raw = max / 4
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  return Math.max(1, [1, 2, 5, 10].find((m) => m * magnitude >= raw) * magnitude)
}

export const renderContributionGraph = (days) => {
  const height = 280
  const plot = { left: 52, right: WIDTH - 24, top: 88, bottom: height - 40 }
  const total = days.reduce((sum, day) => sum + day.contributionCount, 0)
  const max = Math.max(1, ...days.map((day) => day.contributionCount))
  const step = tickStep(max)
  const ceiling = Math.ceil(max / step) * step

  const x = (i) => plot.left + ((plot.right - plot.left) * i) / Math.max(days.length - 1, 1)
  const y = (value) => plot.bottom - ((plot.bottom - plot.top) * value) / ceiling

  const grid = Array.from({ length: ceiling / step + 1 }, (_, i) => i * step)
    .map(
      (value) =>
        `<line x1="${plot.left}" x2="${plot.right}" y1="${px(y(value))}" y2="${px(y(value))}" stroke="${GRID}" stroke-width="1"/>` +
        `<text x="${plot.left - 10}" y="${px(y(value) + 4)}" font-size="12" text-anchor="end" fill="${MUTED}" style="font-variant-numeric: tabular-nums">${count(value)}</text>`,
    )
    .join('\n')

  const months = days
    .map((day, i) => ({ day, i }))
    .filter(({ day, i }) => day.date.endsWith('-01') && x(i) < plot.right - 28)
    .map(
      ({ day, i }) =>
        `<text x="${px(x(i))}" y="${plot.bottom + 22}" font-size="12" fill="${MUTED}">${MONTHS[Number(day.date.slice(5, 7)) - 1]}</text>`,
    )
    .join('\n')

  const points = days.map((day, i) => `${px(x(i))} ${px(y(day.contributionCount))}`)
  const line = `M ${points.join(' L ')}`
  const area = `${line} L ${px(x(days.length - 1))} ${plot.bottom} L ${plot.left} ${plot.bottom} Z`

  const peakIndex = days.findIndex((day) => day.contributionCount === max)
  const peak = { x: x(peakIndex), y: y(max), day: days[peakIndex] }
  const anchor = peak.x > plot.right - 70 ? 'end' : peak.x < plot.left + 70 ? 'start' : 'middle'
  const peakLabel =
    total === 0
      ? ''
      : `<circle cx="${px(peak.x)}" cy="${px(peak.y)}" r="5" fill="${SERIES}" stroke="${SURFACE}" stroke-width="2"/>
<text x="${px(peak.x)}" y="${px(peak.y - 12)}" font-size="12" text-anchor="${anchor}" fill="${TEXT}">${count(max)} on ${monthDay(peak.day.date)}</text>`

  const range = `${longDate(days[0].date)} to ${longDate(days[days.length - 1].date)}`
  const subtitle = `${count(total)} in private and public repositories, ${range}`

  return card({
    height,
    title: 'Contributions per day',
    description: subtitle,
    body: `<text x="24" y="56" font-size="13" fill="${MUTED}">${subtitle}</text>
${grid}
${months}
<path d="${area}" fill="${SERIES}" fill-opacity="0.1"/>
<path d="${line}" fill="none" stroke="${SERIES}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
${peakLabel}`,
  })
}

// GitHub answers 200 with public contributions only when a classic token lacks
// read:user, so the calendar looks valid and is short by every private commit.
// Fine-grained tokens send no x-oauth-scopes header.
export const readsPrivateContributions = (scopes) =>
  scopes === null || scopes.split(',').some((scope) => ['read:user', 'user'].includes(scope.trim()))

const graphql = async (token, query) => {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'user-agent': 'profile-panels' },
    body: JSON.stringify({ query }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || body.errors) {
    const reason = (body.errors ?? []).map((error) => error.message).join('; ') || body.message || 'no body'
    throw new Error(`GitHub GraphQL answered ${response.status}: ${reason}`)
  }
  return { data: body.data, scopes: response.headers.get('x-oauth-scopes') }
}

const fetchCalendarWeeks = async (token) => {
  const { data, scopes } = await graphql(
    token,
    '{ viewer { contributionsCollection { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }',
  )
  if (!readsPrivateContributions(scopes)) {
    throw new Error(`CONTRIBUTIONS_TOKEN needs the read:user scope to count private contributions; it has: ${scopes}`)
  }
  return data.viewer.contributionsCollection.contributionCalendar.weeks
}

const requireEnv = (name) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const main = async () => {
  const outDir = process.argv[2] ?? 'dist'
  const weeks = await fetchCalendarWeeks(requireEnv('CONTRIBUTIONS_TOKEN'))
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, 'contribution-graph.svg'), renderContributionGraph(daysSinceFirstContribution(weeks)))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`)
    process.exit(1)
  })
}
