/**
 * The club's mark. The artwork is white, so in light mode it sits on a navy
 * tile; in dark mode it goes straight on the page. `className` sets the size.
 */
export default function LogoMark({ className }: { className: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-xl bg-primary dark:bg-transparent ${className}`}>
      <img src="/tbg-logo.svg" alt="" width="464" height="306" className="h-auto w-[84%] dark:w-full" />
    </span>
  )
}
