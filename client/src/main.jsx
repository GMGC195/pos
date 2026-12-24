import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { initAutomaticCacheCleanup } from './utils/cacheManager'
import { reloadForNewBuild } from './utils/reloadOnStaleBuild'

// A JS file of an older/newer build failed to load (see utils/reloadOnStaleBuild.js)
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForNewBuild()) event.preventDefault()
})

// Initialize safe automatic cache cleanup (runs daily / every 24-48h, preserves pending offline orders)
initAutomaticCacheCleanup();

// Force all local date/time formatting to use Saudi Arabia time (Asia/Riyadh)
const tz = 'Asia/Riyadh';

const originalToLocaleString = Date.prototype.toLocaleString;
Date.prototype.toLocaleString = function (locales, options) {
  return originalToLocaleString.call(this, locales, { ...options, timeZone: tz });
};

const originalToLocaleDateString = Date.prototype.toLocaleDateString;
Date.prototype.toLocaleDateString = function (locales, options) {
  return originalToLocaleDateString.call(this, locales, { ...options, timeZone: tz });
};

const originalToLocaleTimeString = Date.prototype.toLocaleTimeString;
Date.prototype.toLocaleTimeString = function (locales, options) {
  return originalToLocaleTimeString.call(this, locales, { ...options, timeZone: tz });
};

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Service Worker handling
if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then(reg => {
          console.log('SW Registered:', reg.scope);
          reg.update();
        })
        .catch(err => console.log('SW Error:', err));
    });

    // Auto-reload when new SW takes over so user gets latest bundle immediately
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  } else {
    // In dev mode, unregister any active service worker to prevent stale dev bundle caching
    navigator.serviceWorker.getRegistrations().then(registrations => {
      for (let reg of registrations) {
        reg.unregister();
        console.log('Unregistered SW in DEV mode:', reg.scope);
      }
    });
  }
}
