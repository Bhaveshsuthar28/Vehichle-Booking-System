import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Input } from './Input.jsx';

export const PasswordInput = ({ label = 'Password', ...props }) => {
  const [visible, setVisible] = useState(false);

  return (
    <Input
      label={label}
      type={visible ? 'text' : 'password'}
      rightElement={
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[#687386] hover:bg-[#E2E6ED]/60 hover:text-[#17243A] transition"
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      }
      {...props}
    />
  );
};
