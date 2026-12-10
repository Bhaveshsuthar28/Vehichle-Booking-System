import { useContext } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { UserDataContext } from './UserDataContext.jsx';
import { USER_TOKEN_KEY } from '../services/api.js';
import { Loader } from '../components/common/States.jsx';

export const UserProtectedWrapper = ({ children }) => {
  const token = localStorage.getItem(USER_TOKEN_KEY);
  const location = useLocation();
  const { user, isLoading } = useContext(UserDataContext);

  if (!token) {
    return (
      <Navigate
        to="/user-login"
        replace
        state={{ from: location }}
      />
    );
  }

  if (isLoading && !user) {
    return <Loader fullScreen label="Loading your RideMesh session..." />;
  }

  if (!isLoading && !user) {
    return (
      <Navigate
        to="/user-login"
        replace
        state={{ from: location }}
      />
    );
  }

  return children;
};
