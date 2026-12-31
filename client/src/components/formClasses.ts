/** The labelled fields on the interview and session forms. */
export const inputClass =
  'mt-1.5 block w-full min-h-11 rounded-lg border border-slate-400 bg-field px-3.5 py-2 text-base text-slate-900 outline-none transition focus:border-bruin-600 focus:ring-1 focus:ring-bruin-600 disabled:bg-slate-100 disabled:text-slate-500'
export const labelClass = 'text-sm font-medium text-slate-800'

/** A notes box that grows with its text; red once it is too long to save. */
export const noteBoxClass = (tooLong: boolean) =>
  `mt-1.5 block max-h-80 min-h-16 w-full resize-y rounded-lg border bg-field px-3.5 py-2 text-base text-slate-900 outline-none [field-sizing:content] placeholder:text-slate-500 focus:ring-1 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${
    tooLong ? 'border-danger focus:border-danger focus:ring-danger' : 'border-slate-400 focus:border-bruin-600 focus:ring-bruin-600'
  }`
