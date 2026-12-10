import { useState, useCallback, useEffect } from 'react';
import { CaptainDataContext } from './UserDataContext.jsx';
import {
  CAPTAIN_ACTIVE_RIDE_KEY,
  CAPTAIN_TOKEN_KEY,
  authService,
  getApiErrorMessage,
} from '../services/api.js';

const CaptainContext = ({ children }) => {
  const [captain, setCaptain] = useState(null);
  const [isloading, setisloading] = useState(() => Boolean(localStorage.getItem(CAPTAIN_TOKEN_KEY)));
  const [error, seterror] = useState(null);

  const updateCaptain = useCallback(async () => {
    const token = localStorage.getItem(CAPTAIN_TOKEN_KEY);
    if (!token) {
      setCaptain(null);
      setisloading(false);
      return;
    }
    setisloading(true);
    seterror(null);
    try {
      const response = await authService.captainProfile();
      setCaptain(response.data || null);
      if (!response.data) {
        localStorage.removeItem(CAPTAIN_TOKEN_KEY);
      }
    } catch (err) {
      seterror(getApiErrorMessage(err, 'Session expired. Please sign in again.'));
      localStorage.removeItem(CAPTAIN_TOKEN_KEY);
      setCaptain(null);
    } finally {
      setisloading(false);
    }
  }, []);

  const logoutCaptain = useCallback(async () => {
    try {
      await authService.captainLogout();
    } catch {
      // Backend /api/captains/logout currently fails due to missing blackListToken import;
      // always clear local session cleanly so captain is logged out on client.
    } finally {
      localStorage.removeItem(CAPTAIN_TOKEN_KEY);
      sessionStorage.removeItem(CAPTAIN_ACTIVE_RIDE_KEY);
      setCaptain(null);
    }
  }, []);

  useEffect(() => {
    updateCaptain();
  }, [updateCaptain]);

  const value = {
    captain,
    setCaptain,
    isloading,
    setisloading,
    error,
    seterror,
    updateCaptain,
    logoutCaptain,
  };

  return (
    <CaptainDataContext.Provider value={value}>
      {children}
    </CaptainDataContext.Provider>
  );
};

export default CaptainContext;
