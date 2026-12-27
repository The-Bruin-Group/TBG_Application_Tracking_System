/** CSV writing for the admin exports (RFC 4180). */

/**
 * Escape one value for a CSV cell. Values come straight from applicant form
 * answers, so this is both an RFC 4180 concern (delimiters, quotes, newlines)
 * and a spreadsheet one: Excel and Sheets run a cell that looks like a formula.
 */
export function escapeCsvCell(value: string): string {
  // Formula guard first, so the quoting below sees the final cell text. The
  // leading apostrophe tells the spreadsheet "this is text" and isn't shown.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value

  // RFC 4180: quote only when needed, doubling any quotes inside.
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/**
 * Serialise rows (header row first) as CSV. CRLF row endings per RFC 4180, and
 * a UTF-8 BOM so Excel reads accented names as UTF-8 rather than Latin-1.
 */
export function toCsv(rows: string[][]): string {
  return '\ufeff' + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')
}

/** Hand the browser a CSV file to save. */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  // Revoking in the same tick can cancel the download in Safari.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
