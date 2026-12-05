/**
 * Amygdalé — Evolución histórica reconstruida desde los boletos de /assets-md/
 * Se carga DESPUÉS de script.js y assets-loader.js. Reemplaza renderLineChart.
 *
 * v1.1 — Anti-429:
 *   - Pausa de 300 ms entre tickers en rebuild() (evita ráfagas a Yahoo).
 *   - closes() alinea period2 a medianoche UTC, así la URL es estable
 *     durante todo el día y el proxy del backend (/api/proxy) puede cachearla.
 */
'use strict';
(() => {
  const LS_KEY = 'amygdale_history_rebuilt_v1';
  const TTL = 6 * 60 * 60 * 1000;
  const DAY = 86400000;
  const THROTTLE_MS = 300;
  const MEP_HIST = 'https://api.argentinadatos.com/v1/cotizaciones/dolares/bolsa';
  const OP_RE = /^-\s*(\d{2})\/(\d{2})\/(\d{4})\s*:\s*(Compra|Venta)\s+de\s+([\d.,]+)\s+\S+\s+a\s+([\d.,]+)\s+(ARS|USD)/i;
  const RANGE_DAYS = { '1m': 30, '6m': 182, '1y': 365 };

  let rebuilt = [];

  const iso = d => d.toISOString().slice(0, 10);
  const num = s => Number(s.replace(/\./g, '').replace(',', '.')); // 1.234,56 -> 1234.56
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ── Boletos del .md ── */
  function parseOps(body) {
    const ops = [];
    body.split(/\r?\n/).forEach(line => {
      const m = line.trim().match(OP_RE);
      if (!m) return;
      ops.push({
        date: `${m[3]}-${m[2]}-${m[1]}`,
        qty: (m[4].toLowerCase() === 'venta' ? -1 : 1) * num(m[5]),
        price: num(m[6])
      });
    });
    return ops.sort((a, b) => a.date.localeCompare(b.date));
  }

  function yahooSymbol(a) {
    const cat = String(a.meta.categoria).toUpperCase();
    if (cat === 'CRYPTO') return `${a.ticker}-USD`;
    if (cat === 'BONO' || cat === 'LETRA') return null; // sin histórico: a costo
    return `${a.ticker}.BA`;
  }

  /* ── Datos históricos ── */
  async function closes(symbol, startMs) {
    // period2 alineado a medianoche UTC → URL estable durante el día → cachea el proxy
    const dayStartUTC = Math.floor(Date.now() / DAY) * DAY / 1000; // segundos, 00:00 UTC
    const data = await fetchWithProxy(`${API.YAHOO}${symbol}`, {
      interval: '1d',
      period1: Math.floor(startMs / 1000) - 7 * 86400,
      period2: dayStartUTC
    });
    const r = data?.chart?.result?.[0];
    const map = new Map();
    if (!r) return map;
    const cl = r.indicators?.quote?.[0]?.close || [];
    (r.timestamp || []).forEach((t, i) => {
      if (cl[i] !== null && cl[i] !== undefined) map.set(iso(new Date(t * 1000)), cl[i]);
    });
    return map;
  }

  async function mepSeries() {
    try {
      const arr = await fetchWithProxy(MEP_HIST);
      const map = new Map();
      arr.forEach(x => { if (x.fecha && x.venta) map.set(x.fecha, Number(x.venta)); });
      return map;
    } catch (e) {
      console.warn('[History] MEP histórico no disponible, uso MEP actual.', e.message);
      return new Map();
    }
  }

  // Arrastra el último valor conocido a cada día (incluye valores previos al inicio)
  function ffill(map, days) {
    let last = null;
    for (const [k, v] of map) if (k < days[0]) last = v;
    return days.map(d => { if (map.has(d)) last = map.get(d); return last; });
  }

  /* ── Reconstrucción ── */
  async function rebuild(assets) {
    const list = assets.map(a => ({ a, ops: parseOps(a.body) })).filter(x => x.ops.length);
    if (!list.length) return [];

    const start = list.reduce((m, x) => (x.ops[0].date < m ? x.ops[0].date : m), '9999-12-31');
    const startMs = Date.parse(`${start}T00:00:00Z`);
    const days = [];
    for (let t = startMs; t <= Date.now(); t += DAY) days.push(iso(new Date(t)));

    const mepMap = await mepSeries();
    const priceArrs = [];
    for (const x of list) {
      const sym = yahooSymbol(x.a);
      let map = new Map();
      if (sym) {
        try { map = await closes(sym, startMs); }
        catch (e) { console.warn('[History]', sym, e.message); }
        await sleep(THROTTLE_MS); // ← pausa anti-429 entre símbolos
      }
      priceArrs.push(ffill(map, days));
    }

    let mepArr = ffill(mepMap, days);
    const firstMep = mepArr.find(v => v !== null);
    mepArr = mepArr.map(v => v ?? firstMep ?? State.mepPrice);

    return days.map((d, i) => {
      let usd = 0;
      list.forEach((x, k) => {
        let qty = 0, lastPx = null;
        for (const o of x.ops) { if (o.date > d) break; qty += o.qty; lastPx = o.price; }
        if (qty <= 1e-12) return;
        const px = priceArrs[k][i] ?? lastPx;
        const cur = String(x.a.meta.moneda_base).toUpperCase();
        usd += cur === 'ARS' ? (qty * px) / mepArr[i] : qty * px;
      });
      return { date: d, value: usd };
    });
  }

  /* ── Gráfico ── */
  function windowed(range) {
    const now = new Date();
    const from = range === 'ytd'
      ? `${now.getUTCFullYear()}-01-01`
      : iso(new Date(Date.now() - (RANGE_DAYS[range] || 30) * DAY));
    return rebuilt.filter(p => p.date >= from);
  }

  const fmtLabel = (d, long) => new Date(`${d}T00:00:00Z`).toLocaleDateString('es-AR',
    long ? { month: 'short', year: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
  window.renderLineChart = function (currentTotalUSD) {
    const ctx = $('lineChart');
    if (!ctx) return;
    if (typeof currentTotalUSD === 'number') State.lastTotal = currentTotalUSD; // evita el bug del "0"
    if (State.charts.line) State.charts.line.destroy();

    const range = String(State.activeRange).toLowerCase();
    let pts = windowed(range).map(p => ({ ...p }));
    const today = iso(new Date());
    const live = State.lastTotal || 0;

    if (live > 0) {
      if (pts.length && pts[pts.length - 1].date === today) pts[pts.length - 1].value = live;
      else pts.push({ date: today, value: live });
    }
    if (!pts.length) pts = [{ date: today, value: 0 }];

    const long = pts.length > 200;
    State.charts.line = new Chart(ctx, {
      type: 'line',
      data: {
        labels: pts.map(p => fmtLabel(p.date, long)),
        datasets: [{
          label: `Valor Total (${currencyLabel()})`,
          data: pts.map(p => toDisplay(p.value)),
          borderColor: '#2962FF', backgroundColor: 'rgba(41,98,255,0.1)',
          borderWidth: 2, fill: true, tension: 0.15,
          pointRadius: pts.length < 40 ? 2 : 0, pointHoverRadius: 4
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => formatDisplay(c.raw) } } },
        scales: {
          x: { ticks: { maxTicksLimit: 6, autoSkipPadding: 24, maxRotation: 0, color: '#6E7683', font: { family: 'monospace' } }, grid: { display: false } },
          y: { ticks: { color: '#6E7683', font: { family: 'monospace' }, callback: v => formatDisplay(v) }, grid: { color: 'rgba(255,255,255,0.05)' } }
        }
      }
    });
  };

  /* ── Init ── */
  async function init() {
    // Alinear el estado con el botón activo del HTML
    const active = document.querySelector('.range-btn.active');
    if (active) State.activeRange = active.dataset.range;

    // Esperar a que assets-loader termine de leer los .md (máx. ~20 s)
    for (let i = 0; i < 40 && !AssetsMD.state.assets.length; i++) await new Promise(r => setTimeout(r, 500));
    const assets = AssetsMD.state.assets;
    if (!assets.length) return;

    const sig = assets.map(a => `${a.ticker}:${a.body.length}`).join('|');
    try {
      const c = JSON.parse(localStorage.getItem(LS_KEY));
      if (c && c.sig === sig && Date.now() - c.ts < TTL) { rebuilt = c.series; renderLineChart(); return; }
    } catch { /* sin caché */ }

    rebuilt = await rebuild(assets);
    try { localStorage.setItem(LS_KEY, JSON.stringify({ ts: Date.now(), sig, series: rebuilt })); } catch { /* cuota */ }
    renderLineChart();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
