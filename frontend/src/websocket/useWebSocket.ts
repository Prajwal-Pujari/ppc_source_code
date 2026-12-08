import { useEffect, useRef, useCallback, useState } from 'react';
import { Client } from '@stomp/stompjs';
import SockJS from 'sockjs-client';
import { useAuthStore } from '@/store/authStore';
import { useNotificationStore } from '@/store/notificationStore';
import { queryClient } from '@/lib/queryClient';

export function useWebSocket() {
  const clientRef = useRef<Client | null>(null);
  const [connected, setConnected] = useState(false);
  const user = useAuthStore((s) => s.user);
  const addNotification = useNotificationStore((s) => s.addNotification);

  useEffect(() => {
    const wsUrl = import.meta.env.VITE_WS_URL || `${window.location.origin}/ws`;
    let lastEventKey = '';
    let lastEventTs = 0;

    const handleVisionEvent = (data: any) => {
      const key = `${data?.eventType || ''}|${data?.ncCode || ''}|${data?.dataMatrix || ''}`;
      const now = Date.now();
      if (key === lastEventKey && now - lastEventTs < 800) {
        return; // Deduplicate factory + global vision topic delivery
      }
      lastEventKey = key;
      lastEventTs = now;

      // Instant real-time DOM event for Vision Results, Vision Intelligence, Quad Monitor & Live NC Banner
      window.dispatchEvent(new CustomEvent('aqs-vision-live-update', { detail: data }));

      if (!data?.silent) {
        addNotification(data.title || 'Vision NC Alert', data.message || `Event: ${data.eventType}`, data.type || 'error');
      }
      queryClient.invalidateQueries();
    };

    const client = new Client({
      webSocketFactory: () => new SockJS(wsUrl),
      reconnectDelay: 2500,
      heartbeatIncoming: 4000,
      heartbeatOutgoing: 4000,
      onConnect: () => {
        setConnected(true);
        // Factory-agnostic instant Vision topic (works on all LAN PCs, tablets, phones & kiosks)
        client.subscribe('/topic/vision-live', (msg) => {
          try {
            handleVisionEvent(JSON.parse(msg.body));
          } catch {
            // ignore malformed payload
          }
        });

        if (user?.factoryId) {
          client.subscribe(`/topic/factory/${user.factoryId}/po-updates`, (msg) => {
            const data = JSON.parse(msg.body);
            addNotification('WO Update', data.message || `Event: ${data.eventType}`, data.type || 'info');
            queryClient.invalidateQueries();
          });

          client.subscribe(`/topic/factory/${user.factoryId}/gauge-updates`, (msg) => {
            const data = JSON.parse(msg.body);
            addNotification('Gauge Update', data.message || `Event: ${data.eventType}`, data.type || 'info');
            queryClient.invalidateQueries();
          });

          client.subscribe(`/topic/factory/${user.factoryId}/vision-nc-alerts`, (msg) => {
            try {
              handleVisionEvent(JSON.parse(msg.body));
            } catch {
              // ignore
            }
          });
        }

        if (user?.id) {
          client.subscribe(`/queue/user/${user.id}/notifications`, (msg) => {
            const data = JSON.parse(msg.body);
            addNotification(data.title || 'New Assignment', data.message || 'You have a new notification', data.type || 'info');
            queryClient.invalidateQueries();
          });
        }
      },
      onDisconnect: () => setConnected(false),
      onStompError: (frame) => {
        console.error('STOMP error:', frame.headers['message']);
        setConnected(false);
      },
    });

    client.activate();
    clientRef.current = client;

    return () => {
      client.deactivate();
    };
  }, [user?.factoryId, user?.id, addNotification]);

  const subscribe = useCallback((topic: string, callback: (data: any) => void) => {
    if (clientRef.current?.connected) {
      return clientRef.current.subscribe(topic, (msg) => {
        callback(JSON.parse(msg.body));
      });
    }
    return null;
  }, []);

  return { connected, subscribe };
}
