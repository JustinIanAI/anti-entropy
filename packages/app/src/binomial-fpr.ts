const LOG_SQRT_TWO_PI = 0.9189385332046727;
const LANCZOS = [
  0.9999999999998099, 676.5203681218851, -1259.1392167224028,
  771.3234287776531, -176.6150291621406, 12.507343278686905,
  -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7,
];

function logGamma(value: number): number {
  const z = value - 1;
  let x = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return LOG_SQRT_TWO_PI + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

function cumulativeAtMost(n: number, k: number, probability: number): number {
  let maximum = -Infinity;
  let sum = 0;
  for (let i = 0; i <= k; i++) {
    const value = logChoose(n, i) + i * Math.log(probability)
      + (n - i) * Math.log1p(-probability);
    if (value > maximum) {
      sum = sum * Math.exp(maximum - value) + 1;
      maximum = value;
    } else {
      sum += Math.exp(value - maximum);
    }
  }
  return Number.isFinite(maximum) ? Math.exp(maximum) * sum : 0;
}

export function binomialFprUpperBound(events: number, negativeCount: number): number | null {
  if (!Number.isInteger(events) || !Number.isInteger(negativeCount)
    || negativeCount <= 0 || events < 0 || events > negativeCount) return null;
  if (events === 0) return 1 - Math.pow(0.05, 1 / negativeCount);
  if (events === negativeCount) return 1;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 80; iteration++) {
    const middle = (low + high) / 2;
    if (cumulativeAtMost(negativeCount, events, middle) > 0.05) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
