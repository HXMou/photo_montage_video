// Developer stats view: fetches /api/stats with the token typed into the form.
(() => {
  const $ = id => document.getElementById(id);
  const KEYS = ['generation', 'download', 'share', 'copy'];
  const cell = (tag, text) => { const c = document.createElement(tag); c.textContent = text; return c; };
  const row = (label, obj) => {
    const tr = document.createElement('tr');
    tr.append(cell('th', label), ...KEYS.map(k => cell('td', (obj[k] ?? 0).toLocaleString())));
    return tr;
  };
  $('auth').addEventListener('submit', async e => {
    e.preventDefault();
    $('msg').textContent = 'Loading…';
    try {
      const res = await fetch(`/api/stats?days=${encodeURIComponent($('days').value)}`, {
        headers: { authorization: 'Bearer ' + $('token').value }, cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 401 ? 'Wrong token.' : (data.error || `HTTP ${res.status}`));
      $('totals').replaceChildren(row('All time', data.totals));
      $('daily').replaceChildren(...(data.daily.length ? data.daily.map(d => row(d.day, d))
        : [Object.assign(document.createElement('tr'), { innerHTML: '<td colspan="5" class="muted">No events in this period.</td>' })]));
      $('since').textContent = data.counting_since ? `Counting since ${data.counting_since} (UTC).` : 'No events recorded yet.';
      $('out').hidden = false;
      $('msg').textContent = `Updated ${new Date().toLocaleTimeString()}.`;
    } catch (err) {
      $('out').hidden = true;
      $('msg').textContent = 'Couldn’t load stats: ' + err.message;
    }
  });
})();
