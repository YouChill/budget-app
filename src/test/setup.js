import '@testing-library/jest-dom';

// jsdom nie implementuje przewijania okna. Test buildu działa w Node, bez okna.
if (typeof window !== 'undefined') window.scrollTo = () => {};
