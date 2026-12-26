// Dołączane do service workera (pwa.config.js). Gdy kartę odświeżono w trakcie
// instalacji, Chrome potrafi zostawić nową wersję jako „waiting" mimo skipWaiting
// przy starcie (#196). Ponowne wywołanie, o które prosi karta, ją odblokowuje.
self.addEventListener('message', (e) => {
  if (e.data === 'przejmij') e.waitUntil(self.skipWaiting());
});
