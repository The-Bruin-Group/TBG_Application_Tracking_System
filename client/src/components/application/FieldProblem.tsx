const problemId = (name: string) => `problem-${name}`

/** Marks a control as wrong and ties it to its <FieldProblem>, when it has a message. */
export const markInvalid = (name: string, message: string | undefined) =>
  message ? { 'aria-invalid': true, 'aria-describedby': problemId(name) } : undefined

/** What is wrong with one field, under it. */
export function FieldProblem({ name, message, alert }: { name: string; message?: string; alert?: boolean }) {
  if (!message) return null
  return (
    <p id={problemId(name)} role={alert ? 'alert' : undefined} className="text-sm font-medium text-danger-fg">
      {message}
    </p>
  )
}
