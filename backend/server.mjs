import Fastify from 'fastify'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import axios from 'axios'
import { fileURLToPath } from 'url'
import path from 'path'

// Configuración para resolver rutas de archivos estáticos en ES Modules
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const fastify = Fastify({
  logger: true
})

// Habilitar CORS para evitar bloqueos del navegador
await fastify.register(cors, {
  origin: true
})

// Servir archivos estáticos del Frontend (index.html, style.css, script.js)
await fastify.register(fastifyStatic, {
  root: __dirname,
  prefix: '/',
})

/*
|--------------------------------------------------------------------------
| CONFIGURACIÓN
|--------------------------------------------------------------------------
*/
const PORT = process.env.PORT || 3000
const CACHE_DURATION = 60 * 1000 // Cache de bonos por 1 minuto

/*
|--------------------------------------------------------------------------
| CACHE EN MEMORIA (Para Rava)
|--------------------------------------------------------------------------
*/
let cache = {
  data: null,
  updatedAt: 0
}

/*
|--------------------------------------------------------------------------
| HELPERS / NORMALIZACIÓN
|--------------------------------------------------------------------------
*/
function normalizeBond(bond) {
  return {
    symbol: bond.especie,
    name: bond.nombre,
    type: bond.tipo,
    law: bond.ley,
    price: Number(bond.precio) / 1000,
    tir: Number(bond.tir),
    duration: Number(bond.duration),
    dm: Number(bond.dm),
    paridad: Number(bond.paridad),
    currentYield: Number(bond.current_yield),
    technicalValue: Number(bond.valor_tecnico),
    convexity: Number(bond.convexity),
    maturityDate: bond.vencimiento,
    lastUpdateDate: bond.fecha,
    updatedAt: new Date().toISOString()
  }
}

async function fetchBondsFromRava() {
  const response = await axios.get(
    'https://mercado.rava.com/api/prices/bonos',
    {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 10000
    }
  )
  return response.data?.datos || []
}

async function getBonds() {
  const now = Date.now()
  if (cache.data && now - cache.updatedAt < CACHE_DURATION) {
    return cache.data
  }

  console.log('Fetching bonds from Rava...')
  const rawBonds = await fetchBondsFromRava()
  const normalized = rawBonds.map(normalizeBond)

  cache = {
    data: normalized,
    updatedAt: now
  }
  return normalized
}

/*
|--------------------------------------------------------------------------
| RUTAS DEL FRONTEND Y ENDPOINTS DE LA API
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| RUTA: GET /api/bonds — Devuelve todos los bonos normalizados
|--------------------------------------------------------------------------
*/
fastify.get('/api/bonds', async (request, reply) => {
  try {
    const bonds = await getBonds()
    return { success: true, data: bonds }
  } catch (error) {
    request.log.error('Error en /api/bonds:', error.message)
    reply.status(502)
    return { success: false, error: error.message, data: [] }
  }
})

/*
|--------------------------------------------------------------------------
| RUTA: GET /api/top/tir — Devuelve los top bonos por TIR descendente
|--------------------------------------------------------------------------
*/
fastify.get('/api/top/tir', async (request, reply) => {
  try {
    const limit = Math.min(parseInt(request.query.limit) || 10, 50)
    const bonds = await getBonds()
    const sorted = [...bonds]
      .filter(b => b.tir > 0)
      .sort((a, b) => b.tir - a.tir)
      .slice(0, limit)
    return { success: true, data: sorted }
  } catch (error) {
    request.log.error('Error en /api/top/tir:', error.message)
    reply.status(502)
    return { success: false, error: error.message, data: [] }
  }
})

/*
|--------------------------------------------------------------------------
| RUTA: GET /api/proxy — Proxy CORS para APIs externas (Yahoo, CoinGecko, DolarAPI)
|--------------------------------------------------------------------------
*/
/* ───── Caché + dedupe para /api/proxy ───── */
const PROXY_CACHE_TTL = 5 * 60 * 1000; // 5 min
const proxyCache = new Map();          // url -> { ts, data }
const proxyInflight = new Map();       // url -> Promise

const ALLOWED_HOSTS = [
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'api.coingecko.com',
  'dolarapi.com',
  'api.argentinadatos.com',   // necesario para history-backfill.js
];

async function fetchProxyOnce(url, hostToTry) {
  const target = new URL(url);
  if (hostToTry) target.hostname = hostToTry;
  return axios.get(target.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json, text/plain, */*',
    },
    timeout: 12000,
    validateStatus: s => s < 500,
  });
}

fastify.get('/api/proxy', async (request, reply) => {
  const { url } = request.query;
  if (!url) {
    reply.status(400);
    return { success: false, error: 'Parámetro url requerido' };
  }

  let parsed;
  try { parsed = new URL(url); }
  catch {
    reply.status(400);
    return { success: false, error: 'URL inválida' };
  }
  if (!ALLOWED_HOSTS.includes(parsed.hostname)) {
    reply.status(403);
    return { success: false, error: `Host no permitido: ${parsed.hostname}` };
  }

  // 1) Cache hit
  const hit = proxyCache.get(url);
  if (hit && Date.now() - hit.ts < PROXY_CACHE_TTL) return hit.data;

  // 2) Dedupe: si ya hay una petición en vuelo para esta URL, reutilizala
  if (proxyInflight.has(url)) return proxyInflight.get(url);

  const task = (async () => {
    try {
      let res = await fetchProxyOnce(url);

      // Fallback: si query1 da 429, probar query2
      if (res.status === 429 && parsed.hostname === 'query1.finance.yahoo.com') {
        res = await fetchProxyOnce(url, 'query2.finance.yahoo.com');
      }

      if (res.status >= 400) {
        const err = new Error(`Upstream ${res.status}`);
        err.status = res.status;
        throw err;
      }

      proxyCache.set(url, { ts: Date.now(), data: res.data });
      // Limpieza básica de caché
      if (proxyCache.size > 400) {
        const now = Date.now();
        for (const [k, v] of proxyCache) {
          if (now - v.ts > PROXY_CACHE_TTL * 4) proxyCache.delete(k);
        }
      }
      return res.data;
    } finally {
      proxyInflight.delete(url);
    }
  })();

  proxyInflight.set(url, task);

  try {
    return await task;
  } catch (err) {
    // Si tenemos caché vieja, servirla como stale-while-error
    if (hit) {
      request.log.warn(`Proxy ${url}: sirviendo caché vieja (${err.message})`);
      return hit.data;
    }
    const status = err.status || 502;
    request.log.error(`Proxy error [${url}]: ${err.message}`);
    reply.status(status);
    return { success: false, error: err.message };
  }
});
/*
|--------------------------------------------------------------------------
| BUSCADOR UNIVERSAL (Acciones, Bonos, Criptos)
|--------------------------------------------------------------------------
*/
fastify.get('/api/search', async (request, reply) => {
  const { q, type } = request.query; // Ejemplo: /api/search?q=AAPL&type=STOCK

  if (!q || q.length < 2) {
    return { success: false, data: [] };
  }

  try {
    let results = [];

    if (type === 'CRYPTO') {
      // Búsqueda en CoinGecko
      const res = await axios.get(`https://api.coingecko.com/api/v3/search?query=${q}`);
      results = res.data.coins.map(c => ({
        ticker: c.symbol.toUpperCase(),
        name: c.name
      }));
    } else {
      // Búsqueda en Yahoo Finance (Cubre Acciones y Bonos locales/internacionales)
      const res = await axios.get(`https://query2.finance.yahoo.com/v1/finance/search?q=${q}`);
      results = res.data.quotes.map(item => ({
        ticker: item.symbol,
        name: item.shortname || item.longname
      }));
    }

    return { success: true, data: results.slice(0, 6) };
  } catch (error) {
    request.log.error('Error en Buscador Universal:', error.message);
    return { success: false, data: [] };
  }
});

/*
|--------------------------------------------------------------------------
| INICIO DEL SERVIDOR
|--------------------------------------------------------------------------
*/
const start = async () => {
  try {
    await fastify.listen({
      port: Number(PORT),
      host: '0.0.0.0' // Clave para que Render pueda ruteat el tráfico externo
    })
    console.log(`🚀 Amygdalé Dashboard unificado corriendo en puerto ${PORT}`)
  } catch (err) {
    fastify.log.error(err)
    process.exit(1)
  }
}

start()
