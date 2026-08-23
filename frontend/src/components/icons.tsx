/**
 * Nav icons. Hand-rolled 20px strokes rather than an icon package — there are
 * seven of them and none need to be configurable.
 */

type IconProps = { className?: string }

function Svg({ className = 'h-[18px] w-[18px]', children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  )
}

export function HomeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20h14V9.5" />
      <path d="M9.5 20v-6h5v6" />
    </Svg>
  )
}

export function DocIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z" />
      <path d="M14 3v4h4" />
      <path d="M9 12h6M9 16h4" />
    </Svg>
  )
}

export function BoardIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M9 9v11" />
    </Svg>
  )
}

export function ChartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3a9 9 0 1 0 9 9h-9z" />
      <path d="M14.5 2.5A8 8 0 0 1 21.5 9.5h-7z" />
    </Svg>
  )
}

export function UsersIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.5a3.2 3.2 0 0 1 0 6.2" />
      <path d="M17.5 14.6A5.5 5.5 0 0 1 20.5 20" />
    </Svg>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.3l3.2 2" />
    </Svg>
  )
}

export function PersonIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="8" r="3.4" />
      <path d="M5.5 20a6.5 6.5 0 0 1 13 0" />
    </Svg>
  )
}

export function RankingsIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 20h18" />
      <path d="M6 20v-7a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v7" />
      <path d="M11 20V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v15" />
      <path d="M16 20v-10a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v10" />
    </Svg>
  )
}

export function DeliberationIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3v18" />
      <path d="M4 7h16" />
      <path d="m7 7-3.5 6a3.5 3.5 0 0 0 7 0L7 7Z" />
      <path d="m17 7-3.5 6a3.5 3.5 0 0 0 7 0L17 7Z" />
      <path d="M9 21h6" />
    </Svg>
  )
}

export function CompareIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="7.5" height="16" rx="1.5" />
      <rect x="13.5" y="4" width="7.5" height="16" rx="1.5" />
      <path d="M5.5 8.5h2.5M5.5 12h2.5M16 8.5h2.5M16 12h2.5" />
    </Svg>
  )
}


