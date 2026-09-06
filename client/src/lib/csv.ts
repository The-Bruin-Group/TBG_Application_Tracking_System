/**
 * RFC 4180-compliant CSV and TSV parser for recruitment applicant spreadsheets.
 * Handles quoted fields, escaped quotes (""), newlines within cells, auto delimiter detection,
 * and UTF-8 BOM headers.
 */

export interface ParsedCsv {
  headers: string[]
  rows: Record<string, string>[]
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
    return { headers: [], rows: [], rawRows: [], errors: [] }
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

      // Skip completely empty lines
      const hasContent = currentRow.some((val) => val.length > 0)
      if (hasContent) {
        rawRows.push(currentRow)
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
    if (currentRow.some((val) => val.length > 0)) {
      rawRows.push(currentRow)
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [], rawRows: [], errors }
  }

  const rawHeaders = rawRows[0]
  const headers = rawHeaders.map((h) => (trimHeaders ? h.trim() : h))

  const rows: Record<string, string>[] = []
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
    }
  }

  return { headers, rows, rawRows, errors }
}
