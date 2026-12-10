import { Link } from 'react-router-dom';
import { BrandLogo } from '../common/BrandLogo.jsx';

export const AuthShell = ({
  title,
  subtitle = '',
  badgeText = '',
  children,
  footerSlot = null,
}) => {
  return (
    <div className="min-h-screen bg-[#F5F6F8] flex flex-col justify-between px-4 py-6 sm:px-6">
      <div className="mx-auto w-full max-w-md flex-1 flex flex-col justify-center">
        <div className="mb-6 flex items-center justify-between">
          <Link to="/" aria-label="RideMesh home">
            <BrandLogo size="md" showBadge={Boolean(badgeText)} badgeText={badgeText} />
          </Link>
        </div>

        <div className="rounded-3xl border border-[#E2E6ED] bg-white p-5 sm:p-7 shadow-rm-md">
          <div className="mb-5">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243A]">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-1 text-sm text-[#687386]">{subtitle}</p>
            )}
          </div>

          {children}
        </div>
      </div>

      {footerSlot && (
        <div className="mx-auto mt-6 w-full max-w-md pb-safe">
          {footerSlot}
        </div>
      )}
    </div>
  );
};
