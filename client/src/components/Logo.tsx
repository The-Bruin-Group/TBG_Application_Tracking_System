/**
 * The bear with the club's name under it. The artwork is white, so it always
 * sits on its own dark tile. `className` sets the tile's width.
 */
export default function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`block shrink-0 rounded-xl bg-bruin-800 px-[8%] py-[6%] ${className}`}>
      <img src="/tbg-logo.svg" alt="The Bruin Group" width="464" height="306" className="h-auto w-full" />
    </span>
  )
}
