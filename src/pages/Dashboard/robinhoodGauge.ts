import { VERSION } from 'lib/sdk/constants/addresses'
import { graphqlFetcher } from 'utils/graphql'

export type RobinhoodGaugeHistory = {
  startedAt: number
  previousSplit: number
  timeline: Array<{ timestamp: number; split: number }>
}

// Curated boundaries for the first gauges: the first swap observed after each was
// switched to feeSplit = 1. Kept so their historical Dashboard numbers stay as
// published. Any other gauge is discovered from the indexer's fee-split events
// (fetchRobinhoodGaugeHistory), so new gauges need no entry here.
export const ROBINHOOD_GAUGE_HISTORY: Record<string, RobinhoodGaugeHistory> = {
  '0x4533d55b88bb957cfd682cf4265e20e8a64f4479': {
    startedAt: 1789608881,
    previousSplit: 0.3,
    timeline: [
      { timestamp: 1788446865, split: 0 },
      { timestamp: 1788513377, split: 0.1 },
      { timestamp: 1789099444, split: 0.2 },
      { timestamp: 1789142719, split: 0.3 },
      { timestamp: 1789608881, split: 1 },
    ],
  },
  '0x8825edff851f6fc8f0d91d3942c946910d38771b': {
    startedAt: 1789499164,
    previousSplit: 0.2,
    timeline: [
      { timestamp: 1785471835, split: 0 },
      { timestamp: 1786611879, split: 0.2 },
      { timestamp: 1789499164, split: 1 },
    ],
  },
  '0x9fae770e44e64f22b4fd5c2974a78f067640c90b': {
    startedAt: 1788970345,
    previousSplit: 0.2,
    timeline: [
      { timestamp: 1785471876, split: 0 },
      { timestamp: 1786612041, split: 0.2 },
      { timestamp: 1788970345, split: 1 },
    ],
  },
}

const FEE_SPLIT_EVENTS_QUERY = `
  query RobinhoodFeeSplitEvents {
    updatedEvents(first: 1000, orderBy: updatedAt, orderDirection: asc, where: { type: "FeeSplitOfPairUpdated" }) {
      pair
      prevValue
      newValue
      updatedAt
    }
  }
`

type FeeSplitEvent = { pair: string; prevValue: string; newValue: string; updatedAt: string }

const toNumber = (value: unknown) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Gauge history for every Robinhood pair whose current feeSplit is 1, built from
 * the indexer's FeeSplitOfPairUpdated events (the contract's own config changes).
 * Curated entries above win for the pairs they cover. If the events query fails,
 * only the curated entries are returned, so the Dashboard still renders.
 */
export async function fetchRobinhoodGaugeHistory(): Promise<Record<string, RobinhoodGaugeHistory>> {
  const events: FeeSplitEvent[] = await graphqlFetcher({
    operationName: 'RobinhoodFeeSplitEvents',
    query: FEE_SPLIT_EVENTS_QUERY,
    variables: { chainId: 4663, version: VERSION.V3_OFFICIAL },
  })
    .then((data) => ((data as any)?.updatedEvents ?? []) as FeeSplitEvent[])
    .catch(() => [])

  const timelines = new Map<string, RobinhoodGaugeHistory['timeline']>()
  for (const event of events) {
    const pair = String(event.pair).toLowerCase()
    const timeline = timelines.get(pair) ?? [{ timestamp: 0, split: toNumber(event.prevValue) }]
    timeline.push({ timestamp: toNumber(event.updatedAt), split: toNumber(event.newValue) })
    timelines.set(pair, timeline)
  }

  const discovered: Record<string, RobinhoodGaugeHistory> = {}
  for (const [pair, timeline] of timelines) {
    const last = timeline[timeline.length - 1]
    if (last.split !== 1) continue
    discovered[pair] = {
      startedAt: last.timestamp,
      previousSplit: timeline[timeline.length - 2]?.split ?? 0,
      timeline,
    }
  }
  return { ...discovered, ...ROBINHOOD_GAUGE_HISTORY }
}
