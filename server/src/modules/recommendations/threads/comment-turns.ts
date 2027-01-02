export function* commentTurns<T>(groups: readonly (readonly T[])[]): Generator<T> {
  const rounds = Math.max(0, ...groups.map(({ length }) => length));
  for (let round = 0; round < rounds; round++) {
    for (const group of groups) {
      if (round < group.length) yield group[round];
    }
  }
}
