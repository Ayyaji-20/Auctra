/** Geometric skyline used as a decorative layer on teal brand surfaces. */
export function BrandSkyline({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 640 720"
      preserveAspectRatio="xMidYMax meet"
      className={className}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        opacity="0.22"
      >
        <path d="M70 720 V260 h90 v460" />
        <path d="M160 720 V180 h120 v540" />
        <path d="M280 720 V90 l140 80 V720" />
        <path d="M420 720 V210 h150 v510" />
        <path d="M70 260 h90" />
        <path d="M160 180 h120" />
        <path d="M280 90 l140 80" />
        <path d="M420 210 h150" />
        <path d="M200 180 V720" />
        <path d="M230 180 V720" />
        <path d="M350 170 V720" />
        <path d="M470 210 V720" />
        <path d="M520 210 V720" />
        <path d="M160 300 H280" />
        <path d="M160 380 H280" />
        <path d="M160 460 H280" />
        <path d="M280 250 H420" />
        <path d="M280 340 H420" />
        <path d="M280 430 H420" />
        <path d="M420 300 H570" />
        <path d="M420 390 H570" />
        <path d="M420 480 H570" />
      </g>
    </svg>
  );
}
