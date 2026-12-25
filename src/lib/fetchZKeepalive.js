// Zawiadomienie serwera o wylogowaniu idzie w tle, po wyczyszczeniu urządzenia
// (#200). `keepalive` pozwala mu wyjść także wtedy, gdy ktoś zaraz zamknie kartę.
export const fetchZKeepalive = (adres, opcje) =>
  fetch(adres, String(adres).includes('/auth/v1/logout') ? { ...opcje, keepalive: true } : opcje);
