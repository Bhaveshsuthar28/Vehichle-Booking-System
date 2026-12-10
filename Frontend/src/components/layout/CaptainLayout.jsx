import { Car, LayoutDashboard, User, Wallet } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { AppHeader } from './AppHeader.jsx';
import { MobileBottomNav } from './MobileBottomNav.jsx';

const CAPTAIN_NAV_ITEMS = [
  { to: '/captain-home', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
  { to: '/captain-earnings', label: 'Earnings', icon: <Wallet className="h-4 w-4" /> },
  { to: '/captain-vehicle', label: 'Vehicle', icon: <Car className="h-4 w-4" /> },
  { to: '/captain-profile', label: 'Profile', icon: <User className="h-4 w-4" /> },
];

export const CaptainLayout = ({
  children,
  title = '',
  subtitle = '',
  rightSlot = null,
  hideBottomNav = false,
  fullBleed = false,
}) => {
  const { pathname } = useLocation();

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#17243A] flex flex-col">
      <AppHeader
        homeTo="/captain-home"
        badgeText="Captain"
        navItems={CAPTAIN_NAV_ITEMS}
        currentPath={pathname}
        rightSlot={rightSlot}
      />

      <main
        className={`flex-1 ${
          fullBleed
            ? ''
            : 'mx-auto w-full max-w-3xl px-4 py-5 sm:px-6'
        } ${hideBottomNav ? '' : 'pb-24 md:pb-8'}`}
      >
        {!fullBleed && title && (
          <div className="mb-5">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243A]">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-[#687386]">{subtitle}</p>}
          </div>
        )}
        {children}
      </main>

      {!hideBottomNav && (
        <MobileBottomNav items={CAPTAIN_NAV_ITEMS} currentPath={pathname} />
      )}
    </div>
  );
};
