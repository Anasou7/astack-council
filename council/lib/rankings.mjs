const MARKER = 'FINAL RANKING:';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Labels in order of first appearance after the last FINAL RANKING:, deduplicated; null if none.
export function parseRanking(text, labels) {
  const at = String(text).lastIndexOf(MARKER);
  if (at === -1 || labels.length === 0) return null;
  const tail = String(text).slice(at + MARKER.length);
  const alternatives = [...labels].sort((x, y) => y.length - x.length).map(escapeRegExp).join('|');
  const re = new RegExp(`(?<![A-Za-z0-9])(?:${alternatives})(?![A-Za-z0-9])`, 'g');
  const order = [];
  for (const match of tail.matchAll(re)) {
    if (!order.includes(match[0])) order.push(match[0]);
  }
  return order.length > 0 ? order : null;
}

// Average rank per member (1 = best), ascending; ties keep first-seen order.
export function aggregateRankings(rankings, labelToMember) {
  const totals = new Map();
  for (const { order } of rankings) {
    order.forEach((label, index) => {
      const member = labelToMember[label];
      if (member === undefined) return;
      const t = totals.get(member) ?? { sum: 0, votes: 0 };
      t.sum += index + 1;
      t.votes += 1;
      totals.set(member, t);
    });
  }
  return [...totals]
    .map(([member, { sum, votes }]) => ({ member, averageRank: sum / votes, votes }))
    .sort((x, y) => x.averageRank - y.averageRank);
}
