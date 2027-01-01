// Keep fixture data and diagnostic styles out of the game.
if (location.pathname.startsWith('/preview/')) {
  void import('./previews')
} else {
  void import('./play/main')
}
