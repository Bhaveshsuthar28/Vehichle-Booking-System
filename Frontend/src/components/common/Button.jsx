import { Loader2 } from 'lucide-react';

const VARIANTS = {
  primary: 'bg-[#FFC928] text-[#17243A] hover:bg-[#F0B815] active:scale-[0.99] shadow-rm-sm',
  secondary: 'bg-[#17243A] text-white hover:bg-[#223352] active:scale-[0.99] shadow-rm-sm',
  outline: 'bg-white text-[#17243A] border border-[#E2E6ED] hover:bg-[#F5F6F8]',
  ghost: 'bg-transparent text-[#17243A] hover:bg-[#F5F6F8]',
  success: 'bg-[#16A36A] text-white hover:bg-[#138A59] active:scale-[0.99] shadow-rm-sm',
  danger: 'bg-[#DC4545] text-white hover:bg-[#C43838] active:scale-[0.99] shadow-rm-sm',
};

const SIZES = {
  sm: 'min-h-[40px] px-3.5 py-2 text-sm rounded-xl',
  md: 'min-h-[44px] px-4 py-2.5 text-base rounded-xl',
  lg: 'min-h-[50px] px-5 py-3 text-base rounded-2xl',
};

export const Button = ({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  fullWidth = false,
  leftIcon = null,
  rightIcon = null,
  type = 'button',
  className = '',
  ...props
}) => {
  const isDisabled = disabled || loading;

  return (
    <button
      type={type}
      disabled={isDisabled}
      className={`inline-flex items-center justify-center gap-2 font-semibold transition-all duration-150 ${VARIANTS[variant] || VARIANTS.primary} ${SIZES[size] || SIZES.md} ${fullWidth ? 'w-full' : ''} ${isDisabled ? 'opacity-55 cursor-not-allowed pointer-events-none' : 'cursor-pointer'} ${className}`}
      {...props}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        leftIcon
      )}
      <span>{children}</span>
      {!loading && rightIcon}
    </button>
  );
};
