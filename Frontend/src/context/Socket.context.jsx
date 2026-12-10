import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { SocketContext } from './SocketDataContext.js';
import { BASE_URL, CAPTAIN_TOKEN_KEY, USER_TOKEN_KEY } from '../services/api.js';

const socket = io(BASE_URL, {
  autoConnect: false,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
});

const getTokenForRole = (role) => {
  if (role === 'captain') return localStorage.getItem(CAPTAIN_TOKEN_KEY);
  if (role === 'user') return localStorage.getItem(USER_TOKEN_KEY);
  return localStorage.getItem(USER_TOKEN_KEY) || localStorage.getItem(CAPTAIN_TOKEN_KEY);
};

const SocketProvider = ({ children }) => {
  const [isConnected, setIsConnected] = useState(socket.connected);
  const activeAuthRef = useRef({ token: null, role: null });

  const connectWithRole = useCallback((role) => {
    const token = getTokenForRole(role);
    if (!token) {
      if (socket.connected) socket.disconnect();
      activeAuthRef.current = { token: null, role: null };
      setIsConnected(false);
      return;
    }

    const sameAuth =
      activeAuthRef.current.token === token && activeAuthRef.current.role === role;
    if (sameAuth && socket.connected) {
      return;
    }

    activeAuthRef.current = { token, role };
    socket.auth = { token, role };

    if (socket.connected) {
      socket.disconnect();
    }
    socket.connect();
  }, []);

  const disconnectSocket = useCallback(() => {
    activeAuthRef.current = { token: null, role: null };
    if (socket.connected) {
      socket.disconnect();
    }
    setIsConnected(false);
  }, []);

  useEffect(() => {
    const onConnect = () => setIsConnected(true);
    const onDisconnect = () => setIsConnected(false);
    const onConnectError = () => setIsConnected(false);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
    };
  }, []);

  return (
    <SocketContext.Provider
      value={{ socket, isConnected, connectWithRole, disconnectSocket }}
    >
      {children}
    </SocketContext.Provider>
  );
};

export default SocketProvider;
