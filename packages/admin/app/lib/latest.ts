export function latestOf<Key, Value>(
  load: (key: Key) => Promise<Value>,
  apply: (key: Key, value: Value) => void,
): (key: Key) => Promise<void> {
  let last = 0
  return async (key) => {
    last += 1
    const turn = last
    const value = await load(key)
    if (turn === last) apply(key, value)
  }
}
