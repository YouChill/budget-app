// Osobny moduł, bo jsdom nie pozwala podmienić location.reload w testach.
export const przeladujStrone = () => window.location.reload();
