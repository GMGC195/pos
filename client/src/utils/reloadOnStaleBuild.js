import { lazy } from 'react'

// After a new deploy the old JS files are gone. A tab (or cached page) that still points to
// them gets the HTML page back instead of JS and the screen breaks. Reloading once fetches the
// new index.html with the new file names. The time guard stops a reload loop if the files are
// really missing on the server.
const KEY = 'staleBuildReloadAt'

export function reloadForNewBuild() {
  const last = Number(sessionStorage.getItem(KEY) || 0)
  if (Date.now() - last < 30000) return false
  sessionStorage.setItem(KEY, String(Date.now()))
  window.location.reload()
  return true
}

// React.lazy that reloads the page once when a page chunk cannot be loaded
export function lazyPage(load) {
  return lazy(() => load().catch((err) => {
    if (reloadForNewBuild()) return new Promise(() => {}) // page is reloading
    throw err
  }))
}
