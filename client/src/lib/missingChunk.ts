/**
 * Whether an error is a page's code failing to download. Each page is its own
 * file, and a deploy replaces them, so a tab from before it asks for one that is
 * gone. Every browser words it differently.
 */
export const isMissingChunk = (error: unknown): boolean =>
  error instanceof Error &&
  /dynamically imported module|Importing a module script failed|Unable to preload CSS|not a valid JavaScript MIME type/i.test(
    error.message,
  )
