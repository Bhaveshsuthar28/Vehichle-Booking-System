export const Card = ({ children, className = '', padding = 'p-4', ...props }) => {
  return (
    <div
      className={`rounded-2xl border border-[#E2E6ED] bg-white shadow-rm-sm ${padding} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
};
