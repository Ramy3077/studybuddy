import '@fontsource/alegreya/latin-400-italic.css';
import '@fontsource/alegreya/latin-ext-400-italic.css';
import '@fontsource/alegreya-sans/latin-500.css';
import '@fontsource/alegreya-sans/latin-700.css';
import '@fontsource/alegreya-sans/latin-ext-500.css';
import '@fontsource/alegreya-sans/latin-ext-700.css';
import './ui/style.css';
import { App } from './ui/app.js';

const box = () => {
  try {
    return window.localStorage;
  } catch {
    return null; // storage is switched off: everything works until the page is closed, and the screen says so
  }
};
new App(document.getElementById('app')!, box());
