interface Load {
  data: unknown
  isError: boolean
  refetch: () => unknown
}

/**
 * The loads that failed with nothing to show for it. A failed refetch keeps the
 * data from before, so the screen can carry on with that; these can't, and
 * their missing data must not be mistaken for an empty answer.
 */
export function failedLoads<T extends Load>(loads: T[]): T[] {
  return loads.filter((load) => load.isError && load.data === undefined)
}
