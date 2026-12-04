// How it works / FAQ page.
//
// Two ways in:
// - Embedded (?embed): the home page shows this page in a sheet over the editor,
//   so the montage in progress is never unloaded. "Go back", Home and
//   "Make your montage" just close the sheet.
// - On its own: "Go back" returns to the previous page when that was this site
//   (the browser can then restore it as it was), otherwise it opens the home page.
(() => {
  const embedded = new URLSearchParams(location.search).has('embed') && window.parent !== window;
  if (embedded) document.documentElement.classList.add('embedded');

  const cameFromSite = () => {
    try { return document.referrer && new URL(document.referrer).origin === location.origin && history.length > 1; }
    catch { return false; }
  };

  document.addEventListener('click', e => {
    const link = e.target.closest('[data-back]');
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (embedded) {
      e.preventDefault();
      window.parent.postMessage({ type: 'zm-guide-close' }, location.origin);
    } else if (link.classList.contains('back-link') && cameFromSite()) {
      e.preventDefault();
      history.back();
    }
  });

  if (embedded) {
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') window.parent.postMessage({ type: 'zm-guide-close' }, location.origin);
    });
  }
})();
