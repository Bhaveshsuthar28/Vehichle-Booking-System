import { useContext, useState } from 'react';
import {
  Car,
  ChevronRight,
  HelpCircle,
  LogOut,
  Mail,
  Settings,
  UserPen,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { CaptainLayout } from '../../components/layout/CaptainLayout.jsx';
import {
  Button,
  Card,
  ConfirmationDialog,
  Loader,
  useToast,
} from '../../components/common/index.js';
import { CaptainDataContext } from '../../context/UserDataContext.jsx';
import { SocketContext } from '../../context/SocketDataContext.js';
import { getFullName } from '../../utils/ride.utils.js';

export const CaptainProfile = () => {
  const { captain, isloading, logoutCaptain } = useContext(CaptainDataContext);
  const { disconnectSocket } = useContext(SocketContext);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const navigate = useNavigate();
  const toast = useToast();

  if (isloading && !captain) {
    return (
      <CaptainLayout title="Captain Profile">
        <Loader label="Loading captain profile..." />
      </CaptainLayout>
    );
  }

  const fullName = getFullName(captain, 'Captain');
  const initials = fullName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleLogout = async () => {
    setLoggingOut(true);
    await logoutCaptain();
    disconnectSocket?.();
    setLoggingOut(false);
    setLogoutOpen(false);
    toast.info('Signed out from Captain Portal.');
    navigate('/captain-login', { replace: true });
  };

  const links = [
    {
      to: '/captain-edit-profile',
      label: 'Edit Profile',
      desc: 'Personal details & preferences',
      icon: <UserPen className="h-5 w-5 text-[#17243A]" />,
    },
    {
      to: '/captain-vehicle',
      label: 'Vehicle & Documents',
      desc: 'Plate, capacity & compliance status',
      icon: <Car className="h-5 w-5 text-[#17243A]" />,
    },
    {
      to: '/captain-settings',
      label: 'Settings',
      desc: 'GPS permissions & dispatch settings',
      icon: <Settings className="h-5 w-5 text-[#17243A]" />,
    },
    {
      to: '/captain-support',
      label: 'Help & Support',
      desc: 'Captain support & FAQs',
      icon: <HelpCircle className="h-5 w-5 text-[#17243A]" />,
    },
  ];

  return (
    <CaptainLayout title="Captain Profile" subtitle="Manage your driver account.">
      <div className="space-y-4">
        <Card padding="p-5">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#17243A] text-lg font-extrabold text-[#FFC928]">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-lg font-extrabold text-[#17243A]">
                {fullName}
              </h2>
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-[#687386]">
                <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{captain?.email || 'No email'}</span>
              </p>
            </div>
          </div>
        </Card>

        <Card padding="p-0" className="divide-y divide-[#F5F6F8]">
          {links.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="flex min-h-[60px] items-center justify-between gap-3 px-4 py-3 hover:bg-[#F5F6F8] first:rounded-t-2xl last:rounded-b-2xl transition"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F5F6F8]">
                  {item.icon}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#17243A]">{item.label}</p>
                  <p className="truncate text-xs text-[#687386]">{item.desc}</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[#687386]" />
            </Link>
          ))}
        </Card>

        <Button
          variant="outline"
          fullWidth
          size="lg"
          leftIcon={<LogOut className="h-4 w-4 text-[#DC4545]" />}
          className="border-[#DC4545]/30 text-[#DC4545] hover:bg-[#DC4545]/5"
          onClick={() => setLogoutOpen(true)}
        >
          Sign Out
        </Button>
      </div>

      <ConfirmationDialog
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        onConfirm={handleLogout}
        loading={loggingOut}
        title="Sign out of Captain Portal?"
        description="Your captain session token will be cleared from this device."
        confirmLabel="Sign Out"
        cancelLabel="Cancel"
        confirmVariant="danger"
      />
    </CaptainLayout>
  );
};
