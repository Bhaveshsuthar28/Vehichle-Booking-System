import { Link } from 'react-router-dom';

export const MobileBottomNav = ({ items = [], currentPath = '' }) => {
  if (!items.length) return null;

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E2E6ED] bg-white/95 backdrop-blur-md md:hidden pb-safe"
    >
      <div className="grid grid-cols-4">
        {items.map((item) => {
          const active = currentPath === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-semibold transition ${
                active ? 'text-[#17243A]' : 'text-[#687386] hover:text-[#17243A]'
              }`}
            >
              <span
                className={`flex h-7 w-12 items-center justify-center rounded-full transition ${
                  active ? 'bg-[#FFC928] text-[#17243A]' : ''
                }`}
              >
                {item.icon}
              </span>
              <span className="truncate max-w-full">{item.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
};
