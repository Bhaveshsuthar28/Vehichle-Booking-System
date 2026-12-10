import { Link } from 'react-router-dom';
import { BrandLogo } from '../common/BrandLogo.jsx';

export const AppHeader = ({
  badgeText = '',
  navItems = [],
  currentPath = '',
  rightSlot = null,
  homeTo = '/',
}) => {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E6ED] bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to={homeTo} className="rounded-lg focus-visible:outline-none">
          <BrandLogo size="sm" showBadge={Boolean(badgeText)} badgeText={badgeText} />
        </Link>

        {navItems.length > 0 && (
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1">
            {navItems.map((item) => {
              const active = currentPath === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
                    active
                      ? 'bg-[#FFC928] text-[#17243A]'
                      : 'text-[#687386] hover:bg-[#F5F6F8] hover:text-[#17243A]'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        )}

        <div className="flex items-center gap-2">{rightSlot}</div>
      </div>
    </header>
  );
};
