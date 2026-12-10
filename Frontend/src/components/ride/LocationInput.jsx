import { LocateFixed, X } from 'lucide-react';

export const LocationInput = ({
  id,
  label,
  value,
  placeholder,
  dotColor = 'bg-[#16A36A]',
  active = false,
  onFocus,
  onChange,
  onClear,
  rightAction = null,
}) => {
  return (
    <div
      className={`flex min-h-[48px] items-center gap-2.5 rounded-xl border px-3 transition ${
        active
          ? 'border-[#17243A] bg-white ring-2 ring-[#FFC928]/40'
          : 'border-[#E2E6ED] bg-[#F5F6F8]'
      }`}
    >
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        onFocus={onFocus}
        onClick={onFocus}
        onChange={onChange}
        autoComplete="off"
        className="w-full bg-transparent py-2.5 text-sm sm:text-base font-medium text-[#17243A] placeholder:text-[#687386] focus:outline-none"
      />
      {value && onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label={`Clear ${label}`}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#687386] hover:bg-[#E2E6ED]/60 hover:text-[#17243A]"
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {rightAction}
    </div>
  );
};

export const CurrentLocationIconButton = ({ loading = false, disabled = false, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled || loading}
    aria-label="Use current GPS location for pickup"
    title="Use current GPS location"
    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FFC928]/25 text-[#17243A] hover:bg-[#FFC928] disabled:opacity-45 transition"
  >
    <LocateFixed className={`h-4 w-4 ${loading ? 'animate-pulse' : ''}`} />
  </button>
);
