self.addEventListener('push',event=>{
  // Never put payload details or URLs from a push message on the lock screen.
  event.waitUntil(self.registration.showNotification('Captain Agent',{
    body:'이상 징후가 감지됐어요. 자세한 내용을 확인하세요.',
    icon:'/icon.png',tag:'captain-agent-alerts',
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#alerts'));
});
