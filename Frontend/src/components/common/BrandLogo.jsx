export const BrandLogo = ({ size = 'md', variant = 'dark', showBadge = false, badgeText = '' }) => {
  const sizes = {
    sm: { box: 'h-8 w-8 rounded-lg', text: 'text-lg', icon: 'h-4 w-4' },
    md: { box: 'h-9 w-9 rounded-xl', text: 'text-xl', icon: 'h-5 w-5' },
    lg: { box: 'h-11 w-11 rounded-2xl', text: 'text-2xl', icon: 'h-6 w-6' },
  };
  const s = sizes[size] || sizes.md;
  const textColor = variant === 'light' ? 'text-white' : 'text-[#17243A]';

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <div
        className={`${s.box} bg-[#FFC928] flex items-center justify-center shadow-rm-sm shrink-0`}
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" className={`${s.icon} text-[#17243A]`} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 17L9 7l5 7 6-9" />
          <circle cx="4" cy="17" r="1.5" fill="currentColor" />
          <circle cx="20" cy="5" r="1.5" fill="currentColor" />
        </svg>
      </div>
      <div className="flex items-center gap-2">
        <span className={`${s.text} font-extrabold tracking-tight ${textColor}`}>
          Ride<span className="text-[#FFC928]">Mesh</span>
        </span>
        {showBadge && badgeText && (
          <span className="rounded-full bg-[#17243A] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#FFC928]">
            {badgeText}
          </span>
        )}
      </div>
    </div>
  );
};
