import { useCallback, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { ToastContext } from './toastHook.js';

const TONE_STYLES = {
  success: {
    wrap: 'border-[#16A36A]/30 bg-white text-[#17243A]',
    icon: <CheckCircle2 className="h-5 w-5 text-[#16A36A] shrink-0" />,
  },
  error: {
    wrap: 'border-[#DC4545]/30 bg-white text-[#17243A]',
    icon: <AlertCircle className="h-5 w-5 text-[#DC4545] shrink-0" />,
  },
  warning: {
    wrap: 'border-[#E7A522]/40 bg-white text-[#17243A]',
    icon: <AlertCircle className="h-5 w-5 text-[#E7A522] shrink-0" />,
  },
  info: {
    wrap: 'border-[#17243A]/20 bg-white text-[#17243A]',
    icon: <Info className="h-5 w-5 text-[#17243A] shrink-0" />,
  },
};

export const ToastProvider = ({ children }) => {
  const [toasts, setToasts] = useState([]);

  const dismiss = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback((message, { type = 'info', duration = 4000 } = {}) => {
    if (!message) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    if (duration > 0) {
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, duration);
    }
  }, []);

  const value = useMemo(
    () => ({
      showToast,
      success: (msg, opts) => showToast(msg, { ...opts, type: 'success' }),
      error: (msg, opts) => showToast(msg, { ...opts, type: 'error' }),
      warning: (msg, opts) => showToast(msg, { ...opts, type: 'warning' }),
      info: (msg, opts) => showToast(msg, { ...opts, type: 'info' }),
    }),
    [showToast]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-3 z-[100] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((toast) => {
          const style = TONE_STYLES[toast.type] || TONE_STYLES.info;
          return (
            <div
              key={toast.id}
              role="status"
              className={`pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-2xl border px-4 py-3 shadow-rm-md ${style.wrap}`}
            >
              {style.icon}
              <p className="flex-1 text-sm font-medium leading-snug">{toast.message}</p>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#687386] hover:bg-[#F5F6F8]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};
