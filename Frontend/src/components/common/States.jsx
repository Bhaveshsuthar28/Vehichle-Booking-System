import { AlertCircle, Clock, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { Button } from './Button.jsx';

export const Loader = ({ label = 'Loading...', fullScreen = false }) => (
  <div
    className={`flex flex-col items-center justify-center gap-3 ${
      fullScreen ? 'min-h-screen bg-[#F5F6F8]' : 'py-10'
    }`}
    role="status"
    aria-live="polite"
  >
    <Loader2 className="h-8 w-8 animate-spin text-[#17243A]" />
    <p className="text-sm font-medium text-[#687386]">{label}</p>
  </div>
);

export const Skeleton = ({ className = 'h-4 w-full' }) => (
  <div className={`animate-pulse rounded-xl bg-[#E2E6ED]/80 ${className}`} aria-hidden="true" />
);

export const EmptyState = ({
  icon = null,
  title = 'Nothing here yet',
  description = '',
  action = null,
}) => (
  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E2E6ED] bg-white px-5 py-8 text-center">
    <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F5F6F8] text-[#687386]">
      {icon || <Inbox className="h-6 w-6" />}
    </div>
    <h3 className="text-base font-bold text-[#17243A]">{title}</h3>
    {description && (
      <p className="mt-1 max-w-xs text-sm text-[#687386]">{description}</p>
    )}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const ErrorState = ({
  title = 'Something went wrong',
  message = '',
  onRetry = null,
  retryLabel = 'Try again',
}) => (
  <div
    role="alert"
    className="flex flex-col items-center justify-center rounded-2xl border border-[#DC4545]/25 bg-[#DC4545]/5 px-5 py-6 text-center"
  >
    <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#DC4545]/10 text-[#DC4545]">
      <AlertCircle className="h-5 w-5" />
    </div>
    <h3 className="text-base font-bold text-[#17243A]">{title}</h3>
    {message && <p className="mt-1 max-w-sm text-sm text-[#687386]">{message}</p>}
    {onRetry && (
      <Button
        variant="outline"
        size="sm"
        className="mt-4"
        onClick={onRetry}
        leftIcon={<RefreshCw className="h-4 w-4" />}
      >
        {retryLabel}
      </Button>
    )}
  </div>
);

export const AwaitingBackendBanner = ({ feature, endpointHint }) => (
  <div className="flex items-start gap-3 rounded-2xl border border-[#E7A522]/40 bg-[#FFC928]/15 p-3.5 text-left">
    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#17243A]" aria-hidden="true" />
    <div>
      <p className="text-sm font-bold text-[#17243A]">
        {feature} — Awaiting Backend Integration
      </p>
      <p className="mt-0.5 text-xs text-[#687386]">
        This screen is ready for live data, but no backend API currently provides{' '}
        <span className="font-semibold text-[#17243A]">{endpointHint}</span>. No fake or mock data is displayed.
      </p>
    </div>
  </div>
);
