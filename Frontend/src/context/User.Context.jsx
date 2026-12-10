import { useState, useEffect, useCallback } from 'react';
import { UserDataContext } from './UserDataContext.jsx';
import {
  USER_ACTIVE_RIDE_KEY,
  USER_TOKEN_KEY,
  authService,
} from '../services/api.js';

const UserContext = ({ children }) => {
  const [user, setuser] = useState(null);
  const [isLoading, setIsLoading] = useState(() => Boolean(localStorage.getItem(USER_TOKEN_KEY)));

  const loadProfile = useCallback(async () => {
    const token = localStorage.getItem(USER_TOKEN_KEY);
    if (!token) {
      setuser(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      const { data } = await authService.userProfile();
      setuser(data || null);
      if (!data) {
        localStorage.removeItem(USER_TOKEN_KEY);
      }
    } catch {
      localStorage.removeItem(USER_TOKEN_KEY);
      setuser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const logoutUser = useCallback(async () => {
    try {
      await authService.userLogout();
    } catch {
      // Clear local session even if token was already expired or server unreachable
    } finally {
      localStorage.removeItem(USER_TOKEN_KEY);
      sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
      setuser(null);
    }
  }, []);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const value = { user, setuser, isLoading, loadProfile, logoutUser };

  return (
    <UserDataContext.Provider value={value}>
      {children}
    </UserDataContext.Provider>
  );
};

export default UserContext;
