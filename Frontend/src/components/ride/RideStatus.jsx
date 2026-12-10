const STATUS_MAP = {
  pending: {
    label: 'Finding Captain',
    bg: 'bg-[#FFC928]/20 text-[#17243A] border-[#FFC928]',
    dot: 'bg-[#E7A522]',
  },
  accepted: {
    label: 'Captain Assigned',
    bg: 'bg-[#17243A]/10 text-[#17243A] border-[#17243A]/20',
    dot: 'bg-[#17243A]',
  },
  ongoing: {
    label: 'Ride in Progress',
    bg: 'bg-[#16A36A]/15 text-[#16A36A] border-[#16A36A]/30',
    dot: 'bg-[#16A36A]',
  },
  completed: {
    label: 'Completed',
    bg: 'bg-[#16A36A]/15 text-[#16A36A] border-[#16A36A]/30',
    dot: 'bg-[#16A36A]',
  },
  cancelled: {
    label: 'Cancelled',
    bg: 'bg-[#DC4545]/10 text-[#DC4545] border-[#DC4545]/25',
    dot: 'bg-[#DC4545]',
  },
};

export const RideStatus = ({ status = 'pending', className = '' }) => {
  const cfg = STATUS_MAP[status] || {
    label: status || 'Unknown',
    bg: 'bg-[#F5F6F8] text-[#687386] border-[#E2E6ED]',
    dot: 'bg-[#687386]',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${cfg.bg} ${className}`}
    >
      <span className={`h-2 w-2 rounded-full ${cfg.dot}`} aria-hidden="true" />
      <span>{cfg.label}</span>
    </span>
  );
};
