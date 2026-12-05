// SPDX-License-Identifier: Apache-2.0
const providerNames = {
  codex: 'Codex',
  chatgpt: 'ChatGPT',
  'grok-bot': 'Grok Bot',
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
};
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });
function time(value) {
  const milliseconds = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(milliseconds) ? clock.format(milliseconds) : '';
}
export function refreshLabel(lastRefreshAt) {
  const stamp = time(lastRefreshAt);
  return stamp ? `Last successful refresh · ${stamp}` : 'Awaiting first successful refresh';
}
export function sourceLabel(observations, item) {
  const provider = item.sourceKind === 'codex-thread' ? 'codex' : item.inventorySource;
  if (!Object.hasOwn(providerNames, provider)) return '';
  const observation = observations?.[provider];
  const status = ['available', 'stale'].includes(observation?.status) ? observation.status : 'unavailable';
  const when = time(observation?.observedAt);
  return `${providerNames[provider]} activity ${status}${when ? ` · Source observed ${when}` : ''}`;
}
