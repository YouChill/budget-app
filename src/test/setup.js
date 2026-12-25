import '@testing-library/jest-dom';

// jsdom nie implementuje przewijania okna.
window.scrollTo = () => {};
