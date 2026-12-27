/**
 * Why a chosen file can't be a resume, or null. Reads the start of it rather
 * than trusting the name: a renamed Word file would upload and then open blank
 * for reviewers. Readers allow a little before the marker, so this does too.
 */
export async function pdfProblem(file: File): Promise<string | null> {
  if (file.size === 0) return 'This file is empty. Choose another one.'
  const start = await file.slice(0, 1024).text()
  return start.includes('%PDF-') ? null : 'This file is not a PDF. Export or save it as a PDF, then try again.'
}
