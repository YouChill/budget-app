import App from '../App';
import BladWidoku from './BladWidoku';

// Jedna trasa dla całego adresu: App decyduje najpierw o logowaniu (adres
// zostaje nietknięty — także fragment z tokenem resetu hasła), a dopiero
// Aplikacja rozdziela widoki.
export const trasy = [{ path: '*', element: <App />, errorElement: <BladWidoku /> }];
