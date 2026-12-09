/**
 * Amygdalé — Cargador de fichas .md
 * Lee assets-md/*.md, extrae frontmatter + cuerpo y alimenta:
 *   - AmygdaleFichas (override de precio, SOLO si el .md lo trae)
 *   - AmygdalePositions (sincroniza cantidad/PPC/moneda)
 *   - Panel #assetsList (render visual de las fichas)
 *   - Banner #assetsBanner (avisos de validación)
 *
 * Requiere: script.js (AmygdaleUtils, AmygdaleFichas, AmygdalePositions)
 * Version: 4.0 — Graham widget integrado
 */
'use strict';

(function () {

  /* ═══════════════════════════════════════════════
     CONFIG
  ═══════════════════════════════════════════════ */
  const MD_BASE = './assets-md/';
  const MANIFEST_URL = `${MD_BASE}index.json`;
  // Fallback si no existe index.json
  const FALLBACK_TICKERS = ['LOMA'];

  /* ═══════════════════════════════════════════════
     UTILIDADES INTERNAS
  ═══════════════════════════════════════════════ */
  function fetchText(url) {
    return fetch(url, { cache: 'no-store' })
      .then(res => res.ok ? res.text() : null)
      .catch(() => null);
  }

  async function listMdFiles() {
    // 1) Intentar manifest index.json
    const raw = await fetchText(MANIFEST_URL);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed)
          ? parsed
          : (parsed.files || parsed.tickers);
        if (Array.isArray(list) && list.length > 0) {
          return list.map(x => String(x).replace(/\.md$/i, ''));
        }
      } catch (e) {
        console.warn('[Assets] index.json inválido, usando fallback:', e.message);
      }
    }
    // 2) Fallback hardcodeado
    return FALLBACK_TICKERS.slice();
  }

  /* ═══════════════════════════════════════════════
     MARKDOWN RENDER (simple, sin dependencias)
  ═══════════════════════════════════════════════ */
  function renderMarkdown(md) {
    if (!md) return '';
    let html = md
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Bloques de código ``` ... ```
    html = html.replace(/```([\s\S]*?)```/g, (_m, code) =>
      `<pre><code>${code.replace(/^\n+|\n+$/g, '')}</code></pre>`);

    // Código inline
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Headers (de más específico a más general)
    html = html.replace(/^######\s+(.*)$/gm, '<h6>$1</h6>');
    html = html.replace(/^#####\s+(.*)$/gm, '<h5>$1</h5>');
    html = html.replace(/^####\s+(.*)$/gm, '<h4>$1</h4>');
    html = html.replace(/^###\s+(.*)$/gm, '<h3>$1</h3>');
    html = html.replace(/^##\s+(.*)$/gm, '<h2>$1</h2>');
    html = html.replace(/^#\s+(.*)$/gm, '<h1>$1</h1>');

    // Separadores horizontales
    html = html.replace(/^---\s*$/gm, '<hr>');

    // Negrita e itálica
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Links [texto](url)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    // Blockquote (ya escapado a &gt;)
    html = html.replace(/^&gt;\s+(.*)$/gm, '<blockquote>$1</blockquote>');

    // Listas no ordenadas (bloques de líneas con - o *)
    html = html.replace(/(?:^[-*]\s+(.*)$\n?)+/gm, (match) => {
      const items = match.trim().split('\n')
        .map(l => l.replace(/^[-*]\s+/, '').trim())
        .map(l => `<li>${l}</li>`)
        .join('');
      return `<ul>${items}</ul>`;
    });

    // Listas ordenadas (1. 2. 3.)
    html = html.replace(/(?:^\d+\.\s+(.*)$\n?)+/gm, (match) => {
      const items = match.trim().split('\n')
        .map(l => l.replace(/^\d+\.\s+/, '').trim())
        .map(l => `<li>${l}</li>`)
        .join('');
      return `<ol>${items}</ol>`;
    });

    // Párrafos: agrupar líneas sueltas
    html = html.split(/\n{2,}/).map(block => {
      const trimmed = block.trim();
      if (!trimmed) return '';
      if (/^<(h\d|ul|ol|pre|blockquote|hr)/.test(trimmed)) return trimmed;
      return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
    }).join('\n');

    return html;
  }

  /* ═══════════════════════════════════════════════
     CARGA DE UNA FICHA
  ═══════════════════════════════════════════════ */
  async function loadFicha(ticker) {
    const url = `${MD_BASE}${ticker}.md`;
    const raw = await fetchText(url);
    if (!raw) return null;

    const parsed = window.AmygdaleUtils.parseFrontmatter(raw);
    const fm = parsed.data || {};
    const body = parsed.body || '';

    const realTicker = String(fm.ticker || ticker).toUpperCase().trim();
    if (!realTicker) return null;

    const firstPurchaseDate = window.AmygdaleUtils.extractFirstPurchaseDate(body);

    return {
      ticker: realTicker,
      file: url,
      frontmatter: fm,
      body,
      firstPurchaseDate
    };
  }

  /* ═══════════════════════════════════════════════
     RENDER: PANEL DE FICHAS
  ═══════════════════════════════════════════════ */
  function renderFichaCard(ficha, index) {
    const fm = ficha.frontmatter || {};
    const ticker = ficha.ticker;
    const categoria = fm.categoria || fm.mercado || '—';
    const tesis = fm.tesis_corta || '';
    const moneda = String(fm.moneda_base || 'ARS').toUpperCase();

    const grahamHtml = (typeof window.AmygdaleUtils.renderGrahamWidget === 'function')
      ? window.AmygdaleUtils.renderGrahamWidget(fm)
      : '';

    const mdHtml = renderMarkdown(ficha.body);

    return `
      <article class="asset-note" data-ticker="${ticker}" data-index="${index}">
        <div class="asset-note-head">
          <h3>${ticker}</h3>
          <span class="asset-tag">${categoria} · ${moneda}</span>
        </div>
        ${tesis ? `<p class="asset-thesis">${tesis}</p>` : ''}
        ${grahamHtml}
        <details>
          <summary>Leer análisis completo</summary>
          <div class="md-body">${mdHtml}</div>
        </details>
      </article>
    `;
  }

  function renderFichasPanel(fichas) {
    const list = document.getElementById('assetsList');
    if (!list) return;

    if (!fichas || fichas.length === 0) {
      list.innerHTML = `<p class="empty-row">No hay fichas en <code>assets-md/</code>.</p>`;
      return;
    }
    list.innerHTML = fichas.map((f, i) => renderFichaCard(f, i)).join('');
  }

  /* ═══════════════════════════════════════════════
     BANNER DE VALIDACIÓN
  ═══════════════════════════════════════════════ */
  function renderBanner(problemas) {
    const banner = document.getElementById('assetsBanner');
    if (!banner) return;
    if (!problemas || problemas.length === 0) {
      banner.hidden = true;
      banner.innerHTML = '';
      return;
    }
    banner.hidden = false;
    banner.innerHTML = `
      <strong>⚠️ ${problemas.length} ficha(s) con problemas:</strong>
      <ul>${problemas.map(p => `<li>${p}</li>`).join('')}</ul>
    `;
  }

  /* ═══════════════════════════════════════════════
     FUNCIÓN PRINCIPAL EXPORTADA
  ═══════════════════════════════════════════════ */
  async function loadAssetsFromMd() {
    console.log('[Assets] Buscando fichas en', MD_BASE);
    const tickers = await listMdFiles();
    console.log('[Assets] Archivos a cargar:', tickers);

    const fichas = [];
    const problemas = [];

    for (const tk of tickers) {
      try {
        const ficha = await loadFicha(tk);
        if (!ficha) {
          problemas.push(`${tk}.md — no se pudo leer`);
          continue;
        }
        const fm = ficha.frontmatter;

        // Validaciones mínimas
        const qty = Number(fm.cantidad ?? fm.qty);
        const ppc = Number(fm.precio_compra ?? fm.ppc);
        if (!Number.isFinite(qty) || qty <= 0) {
          problemas.push(`${tk}.md — cantidad inválida (${fm.cantidad})`);
        }
        if (!Number.isFinite(ppc) || ppc <= 0) {
          problemas.push(`${tk}.md — precio_compra inválido (${fm.precio_compra})`);
        }

        fichas.push(ficha);
      } catch (err) {
        console.error(`[Assets] Error en ${tk}:`, err);
        problemas.push(`${tk}.md — ${err.message}`);
      }
    }

    // 1) Registrar en AmygdaleFichas SOLO si el .md trae precio explícito
    //    (LOMA no lo trae → su precio viene de yfinance)
    fichas.forEach(f => {
      const fm = f.frontmatter;
      const price = Number(fm.price ?? fm.precio_actual);
      if (Number.isFinite(price) && price > 0) {
        window.AmygdaleFichas.register(f.ticker, {
          price,
          change: Number(fm.change) || 0,
          name: fm.tesis_corta || f.ticker
        });
      }
    });

    // 2) Sincronizar posiciones (cantidad, ppc, moneda, fecha compra)
    window.AmygdalePositions.syncFromMd(
      fichas.map(f => ({
        ticker: f.ticker,
        cantidad: f.frontmatter.cantidad ?? f.frontmatter.qty,
        precio_compra: f.frontmatter.precio_compra ?? f.frontmatter.ppc,
        moneda_base: f.frontmatter.moneda_base,
        mercado: f.frontmatter.mercado,
        categoria: f.frontmatter.categoria,
        dias: f.frontmatter.dias,
        firstPurchaseDate: f.firstPurchaseDate,
        body: f.body
      }))
    );

    // 3) Render del panel
    renderFichasPanel(fichas);

    // 4) Banner
    renderBanner(problemas);

    console.log(`[Assets] ${fichas.length} fichas cargadas, ${problemas.length} problemas`);
    return fichas;
  }

  /* ═══════════════════════════════════════════════
     EXPORT + AUTO-CARGA
  ═══════════════════════════════════════════════ */
  window.loadAssetsFromMd = loadAssetsFromMd;

  document.addEventListener('DOMContentLoaded', () => {
    loadAssetsFromMd().catch(err => {
      console.error('[Assets] Error en auto-carga:', err);
    });
  });

})();