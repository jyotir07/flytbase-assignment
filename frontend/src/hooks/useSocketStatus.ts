import { useEffect, useState } from 'react';
import { socketClient, type SocketStatus } from '../socket/socket-client';

export function useSocketStatus(): SocketStatus {
  const [status, setStatus] = useState<SocketStatus>(socketClient.status);
  useEffect(() => socketClient.onStatus(setStatus), []);
  return status;
}
