/**
 * RFC 4180-compliant CSV and TSV parser for recruitment applicant spreadsheets.
 * Handles quoted fields, escaped quotes (""), newlines within cells, auto delimiter detection,
 * and UTF-8 BOM headers.
 */

export interface ParsedCsv {
  headers: string[]
  rows: Record<string, string>[]
  /**
   * The spreadsheet row each entry of `rows` came from, 1-based with the header
   * as row 1 — the number Sheets or Excel shows beside it. Blank rows are
   * dropped from `rows` but still counted here, so row 7 is always row 7.
   */
  rowNumbers: number[]
  rawRows: string[][]
  errors: string[]
}

export interface ParseCsvOptions {
  delimiter?: string
  trimHeaders?: boolean
  trimValues?: boolean
}

/**
 * Detect delimiter by counting unquoted commas and tabs in the first line.
 */
function detectDelimiter(text: string): string {
  let inQuotes = false
  let commaCount = 0
  let tabCount = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (!inQuotes) {
      if (ch === '\n' || ch === '\r') {
        break
      }
      if (ch === ',') commaCount++
      if (ch === '\t') tabCount++
    }
  }

  return tabCount > commaCount ? '\t' : ','
}

/**
 * Parse CSV or TSV string into structured headers and rows.
 */
export function parseCsv(text: string, options: ParseCsvOptions = {}): ParsedCsv {
  const errors: string[] = []
  if (!text || typeof text !== 'string') {
    return { headers: [], rows: [], rowNumbers: [], rawRows: [], errors: [] }
  }

  // Strip BOM if present
  let cleanText = text
  if (cleanText.charCodeAt(0) === 0xfeff) {
    cleanText = cleanText.slice(1)
  }

  const delimiter = options.delimiter || detectDelimiter(cleanText)
  const trimHeaders = options.trimHeaders !== false
  const trimValues = options.trimValues !== false

  const rawRows: string[][] = []
  // Parallel to rawRows: each record's 1-based position counting blank ones.
  const rawRowNumbers: number[] = []
  let recordCount = 0
  let currentRow: string[] = []
  let currentCell = ''
  let inQuotes = false

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i]

    if (ch === '"') {
      if (inQuotes) {
        if (i + 1 < cleanText.length && cleanText[i + 1] === '"') {
          // Escaped quote: "" -> "
          currentCell += '"'
          i++
        } else {
          // End of quoted cell
          inQuotes = false
        }
      } else {
        if (currentCell.length === 0) {
          inQuotes = true
        } else {
          // Unescaped quote inside unquoted content
          currentCell += '"'
        }
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(trimValues ? currentCell.trim() : currentCell)
      currentCell = ''
    } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
      // Handle CRLF or LF
      if (ch === '\r' && i + 1 < cleanText.length && cleanText[i + 1] === '\n') {
        i++
      }
      currentRow.push(trimValues ? currentCell.trim() : currentCell)
      currentCell = ''
      recordCount++

      // Skip completely empty lines
      const hasContent = currentRow.some((val) => val.length > 0)
      if (hasContent) {
        rawRows.push(currentRow)
        rawRowNumbers.push(recordCount)
      }
      currentRow = []
    } else {
      currentCell += ch
    }
  }

  // Handle trailing cell/row after EOF
  if (inQuotes) {
    errors.push('Unclosed quote detected at end of file.')
  }
  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(trimValues ? currentCell.trim() : currentCell)
    recordCount++
    if (currentRow.some((val) => val.length > 0)) {
      rawRows.push(currentRow)
      rawRowNumbers.push(recordCount)
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [], rowNumbers: [], rawRows: [], errors }
  }

  const rawHeaders = rawRows[0]
  const headers = rawHeaders.map((h) => (trimHeaders ? h.trim() : h))

  const rows: Record<string, string>[] = []
  const rowNumbers: number[] = []
  // Numbered from the header's own position, so leading blank lines don't
  // shift every row.
  const headerRecord = rawRowNumbers[0]
  for (let r = 1; r < rawRows.length; r++) {
    const rawRow = rawRows[r]
    const rowObj: Record<string, string> = {}
    let hasData = false

    for (let c = 0; c < headers.length; c++) {
      const header = headers[c]
      if (!header) continue
      const val = rawRow[c] ?? ''
      rowObj[header] = val
      if (val.length > 0) hasData = true
    }

    if (hasData) {
      rows.push(rowObj)
      rowNumbers.push(rawRowNumbers[r] - headerRecord + 1)
    }
  }

  return { headers, rows, rowNumbers, rawRows, errors }
}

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
