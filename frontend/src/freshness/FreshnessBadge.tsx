import { formatAge, type FreshnessResult } from './freshness';
import { freshnessTestId } from '../testids';

/** One live source's state, visible to everyone looking at it (PRD §8.1). Non-live states always show their age. */
export function FreshnessBadge({ source, label, result, sourceTs }: { source: string; label: string; result: FreshnessResult; sourceTs: number | null }) {
  return (
    <span
      className={`fresh fresh-${result.state}`}
      data-testid={freshnessTestId(source)}
      data-freshness={result.state}
      data-age-ms={result.ageMs ?? ''}
      data-source-ts={sourceTs ?? ''}
      title={`${label}: ${result.state}${result.ageMs !== null ? `, last update ${formatAge(result.ageMs)}` : ''}`}
    >
      {label} {result.state}
      {result.state !== 'live' && result.ageMs !== null ? ` · ${formatAge(result.ageMs)}` : ''}
    </span>
  );
}
