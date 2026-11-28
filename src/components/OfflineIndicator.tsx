import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-3 left-3 z-40 flex items-center gap-2 rounded-lg bg-amber-500/20 border border-amber-400/35 px-3 py-1.5 text-xs font-medium text-amber-200 backdrop-blur-md"
    >
      <WifiOff className="w-3.5 h-3.5" />
      Mode hors-ligne · Bibliothèque locale active
    </div>
  );
};
