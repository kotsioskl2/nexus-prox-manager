/** Mean of the known values; null when there are none, so missing data never counts as zero. */
export function mean(values) {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

/** Average a time-sorted series into at most `max` equal time buckets, so a long history still covers its whole period. */
export function averageBuckets(samples, max) {
  if (samples.length <= max) return samples;
  const start = samples[0].time;
  const width = (samples.at(-1).time - start + 1) / max;
  const buckets = Map.groupBy(samples, sample => Math.floor((sample.time - start) / width));
  return [...buckets.values()].map(bucket => Object.fromEntries(Object.keys(bucket[0]).map(key => {
    const average = mean(bucket.map(sample => sample[key]));
    return [key, key === 'time' ? Math.round(average) : average];
  })));
}
