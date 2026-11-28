/**
 * Amygdalé — Tema editorial (tinta y papel)
 * 1) Cabecera de diario: fecha + estado BYMA.
 * 2) Plugin de Chart.js que re-tematiza dona y línea sin tocar script.js.
 */
'use strict';

(() => {
  const INK = '#121212';
  const INK_2 = '#555555';
  const HAIR = '#DCDCDC';
  const PALETTE = ['#121212', '#3D3D3D', '#6B6B6B', '#8E8E8E', '#B5B5B5', '#1E5B3A', '#8C2F2F'];
  const MONO = "'IBM Plex Mono', 'SF Mono', monospace";

  function bymaOpen() {
    const ba = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
    const d = ba.getDay();
    const mins = ba.getHours() * 60 + ba.getMinutes();
    return d >= 1 && d <= 5 && mins >= 11 * 60 && mins <= 17 * 60;
  }

  function updateMasthead() {
    const dateEl = document.getElementById('mastDate');
    const statusEl = document.getElementById('mastBYMA');
    if (dateEl) {
      dateEl.textContent = new Date().toLocaleDateString('es-AR', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        timeZone: 'America/Argentina/Buenos_Aires'
      });
    }
    if (statusEl) {
      const open = bymaOpen();
      statusEl.textContent = open ? 'BYMA: abierto' : 'BYMA: cerrado';
      statusEl.className = open ? 'up' : 'down';
    }
  }

  const editorialPlugin = {
    id: 'editorialTheme',
    beforeInit(chart) {
      const cfg = chart.config;
      const opts = cfg.options = cfg.options || {};
      const ds = cfg.data.datasets[0];

      if (cfg.type === 'doughnut') {
        ds.backgroundColor = cfg.data.labels.map((l, i) =>
          l === 'BTC' ? '#8C6D1F' : PALETTE[i % PALETTE.length]);
        ds.borderColor = '#FAF9F6';
        ds.borderWidth = 2;
        const leg = (((opts.plugins = opts.plugins || {}).legend = opts.plugins.legend || {}).labels = opts.plugins.legend.labels || {});
        leg.color = INK;
        leg.font = { family: MONO, size: 11 };
      }

      if (cfg.type === 'line') {
        ds.borderColor = INK;
        ds.backgroundColor = 'rgba(18, 18, 18, 0.06)';
        ds.borderWidth = 1.5;
        ds.tension = 0;
        const sc = opts.scales || {};
        ['x', 'y'].forEach(ax => {
          if (!sc[ax]) return;
          sc[ax].ticks = { ...(sc[ax].ticks || {}), color: INK_2, font: { family: MONO, size: 10 } };
          sc[ax].grid = { color: ax === 'y' ? HAIR : 'transparent' };
          sc[ax].border = { color: INK };
        });
      }
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    if (window.Chart) {
      Chart.register(editorialPlugin);
      Chart.defaults.font.family = MONO;
      Chart.defaults.color = INK_2;
    }
    updateMasthead();
    setInterval(updateMasthead, 60 * 1000);
  });
})();
