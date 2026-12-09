/* Everest — démarrage : routeur, rappel des posts à publier, synchro avec le serveur au retour sur l'appli. */
(function () {
  window.addEventListener('hashchange', UI.route);
  UI.route();
  Reseaux.majPoint();
  const synchro = async () => { if (await Social.synchro() && UI.courante() === 'reseaux') Reseaux.page(); };
  synchro();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { synchro(); Reseaux.majPoint(); } });
})();
