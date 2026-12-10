import { useId } from 'react';

export const Input = ({
  label,
  error = '',
  hint = '',
  leftIcon = null,
  rightElement = null,
  id,
  className = '',
  containerClassName = '',
  ...props
}) => {
  const generatedId = useId();
  const inputId = id || generatedId;
  const errorId = `${inputId}-error`;

  return (
    <div className={`w-full ${containerClassName}`}>
      {label && (
        <label
          htmlFor={inputId}
          className="mb-1.5 block text-sm font-semibold text-[#17243A]"
        >
          {label}
          {props.required && <span className="ml-0.5 text-[#DC4545]" aria-hidden="true">*</span>}
        </label>
      )}
      <div className="relative flex items-center">
        {leftIcon && (
          <span className="pointer-events-none absolute left-3.5 text-[#687386]">
            {leftIcon}
          </span>
        )}
        <input
          id={inputId}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className={`min-h-[46px] w-full rounded-xl border bg-[#F5F6F8] py-2.5 text-base text-[#17243A] placeholder:text-[#687386]/80 transition focus:bg-white focus:outline-none focus:ring-2 ${
            error
              ? 'border-[#DC4545] focus:border-[#DC4545] focus:ring-[#DC4545]/25'
              : 'border-[#E2E6ED] focus:border-[#17243A] focus:ring-[#FFC928]/40'
          } ${leftIcon ? 'pl-10' : 'px-3.5'} ${rightElement ? 'pr-11' : 'pr-3.5'} ${className}`}
          {...props}
        />
        {rightElement && (
          <div className="absolute right-2 flex items-center">
            {rightElement}
          </div>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-xs font-medium text-[#DC4545]">
          {error}
        </p>
      )}
      {!error && hint && (
        <p className="mt-1 text-xs text-[#687386]">{hint}</p>
      )}
    </div>
  );
};
