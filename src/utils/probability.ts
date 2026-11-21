// Keep rounded model scores from implying absolute certainty.
export function formatProbability(probability: number): string {
  const percent = probability * 100
  if (percent < 0.1) return '<0.1'
  if (percent.toFixed(1) === '100.0') return '>99.9'
  return percent.toFixed(1)
}
