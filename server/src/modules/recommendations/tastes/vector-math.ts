/** Numbers kept of each embedding. Models that give more are made to be cut. */
export const VECTOR_SIZE = 1024;
const INT8_MAX = 127;

export function dot(a: Float32Array, b: Float32Array): number {
  let first = 0;
  let second = 0;
  let third = 0;
  let fourth = 0;
  const whole = a.length - (a.length % 4);
  // Four sums at once: about twice as fast, and commonness needs hundreds of millions of these.
  for (let i = 0; i < whole; i += 4) {
    first += a[i] * b[i];
    second += a[i + 1] * b[i + 1];
    third += a[i + 2] * b[i + 2];
    fourth += a[i + 3] * b[i + 3];
  }
  for (let i = whole; i < a.length; i++) first += a[i] * b[i];
  return first + second + third + fourth;
}

/** The vector at length 1, or null when it has no direction. */
export function unit(vector: Float32Array): Float32Array | null {
  const length = Math.sqrt(dot(vector, vector));
  return length > 0 && Number.isFinite(length) ? vector.map((value) => value / length) : null;
}

/** What sets a vector apart from the usual one, at length 1. */
export function apartFrom(vector: Float32Array, usual: Float32Array): Float32Array | null {
  return unit(vector.map((value, i) => value - usual[i]));
}

export function meanOf(vectors: readonly Float32Array[], size: number): Float32Array {
  const sum = new Float64Array(size);
  for (const vector of vectors) for (let i = 0; i < size; i++) sum[i] += vector[i];
  return Float32Array.from(sum, (value) => (vectors.length ? value / vectors.length : 0));
}

/** One byte a number, each vector scaled to its own largest number, joined in order. */
export function packVectors(vectors: readonly Float32Array[]): string {
  const bytes = vectors.map((vector) => {
    const largest = vector.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    const scaled = Int8Array.from(vector, (value) => (largest ? Math.round((value / largest) * INT8_MAX) : 0));
    return Buffer.from(scaled.buffer);
  });
  return Buffer.concat(bytes).toString('base64');
}

/** The packed vectors at length 1, or null when the text does not hold `count` of them. */
export function unpackVectors(packed: string, count: number): Float32Array[] | null {
  const bytes = Buffer.from(packed, 'base64');
  if (count === 0) return bytes.length === 0 ? [] : null;
  if (bytes.length === 0 || bytes.length % count !== 0) return null;
  const size = bytes.length / count;
  const values = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  const vectors: Float32Array[] = [];
  for (let start = 0; start < values.length; start += size) {
    const vector = unit(Float32Array.from(values.subarray(start, start + size)));
    if (!vector) return null;
    vectors.push(vector);
  }
  return vectors;
}

export function packFloats(vector: Float32Array): string {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');
}

export function unpackFloats(packed: unknown): Float32Array | null {
  if (typeof packed !== 'string') return null;
  const bytes = Buffer.from(packed, 'base64');
  if (bytes.length === 0 || bytes.length % 4 !== 0) return null;
  // Copied, as a pooled buffer may not start where a Float32Array can.
  const vector = new Float32Array(new Uint8Array(bytes).buffer);
  return vector.every(Number.isFinite) ? vector : null;
}
