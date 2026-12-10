import { useEffect } from 'react';
import { X } from 'lucide-react';

export const Modal = ({
  open,
  onClose,
  title,
  children,
  variant = 'sheet',
  showClose = true,
  className = '',
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#17243A]/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Dialog'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className={`w-full bg-white shadow-rm-sheet max-h-[90vh] overflow-y-auto pb-safe ${
          variant === 'sheet'
            ? 'rounded-t-3xl sm:max-w-md sm:rounded-3xl p-5'
            : 'mx-4 max-w-md rounded-3xl p-5 self-center'
        } ${className}`}
      >
        {(title || showClose) && (
          <div className="mb-4 flex items-center justify-between gap-3">
            {title ? (
              <h2 className="text-lg font-bold text-[#17243A]">{title}</h2>
            ) : (
              <span />
            )}
            {showClose && onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F5F6F8] text-[#17243A] hover:bg-[#E2E6ED] transition"
              >
                <X className="h-5 w-5" />
              </button>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
};
