import { error } from './responses.js';
import { setCoreEnv } from './core/env.js';
import { handleCron } from './cron.js';
import { handleCommodities } from './commodities.js';
import { handlePetIndex } from './pet-index.js';
import { handleStatus } from './routes/status.js';
import { handleRealms } from './routes/realms.js';
import { handleIcon } from './routes/icon.js';
import { handleSearchIndex } from './routes/search-index.js';
import { handleCategories } from './routes/asset-json.js';
import { handleSuggest } from './routes/suggest.js';
import { handleSearch } from './routes/search.js';
import { handleCategoryItems } from './routes/category-items.js';
import { handleItem } from './routes/item.js';
import { handleCrossLookup } from './routes/cross.js';
import { handleLocalize } from './routes/localize.js';
import { handleItemTooltip } from './routes/tooltip.js';
import { edgeCached, isEdgeCacheable } from './routes/edge-cache.js';

// El orden importa: las rutas más específicas van primero.
const routes = [
  [/^\/api\/status$/, handleStatus],
  [/^\/api\/realms$/, handleRealms],
  [/^\/api\/categories$/, handleCategories],
  [/^\/api\/search\/index$/, handleSearchIndex],
  [/^\/api\/search\/suggest$/, handleSuggest],
  [/^\/api\/search$/, handleSearch],
  [/^\/api\/category\/items$/, handleCategoryItems],
  [/^\/api\/item\/(\d+)\/tooltip$/, handleItemTooltip],
  [/^\/api\/item\/(\d+)$/, handleItem],
  [/^\/api\/(?:cross|variants|pet)\/lookup$/, handleCrossLookup],
  [/^\/api\/localize$/, handleLocalize],
  [/^\/api\/icon\/(\d+)(?:\.jpg)?$/, handleIcon],
];

export default {
  async fetch(request, env, ctx) {
    setCoreEnv(env);
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    for (const [pattern, handler] of routes) {
      const match = url.pathname.match(pattern);
      if (match) {
        const run = async () => {
          try {
            return await handler(request, env, ctx, match);
          } catch (caught) {
            return error(caught?.message || 'Error inesperado', 500);
          }
        };
        return isEdgeCacheable(url.pathname) ? edgeCached(request, ctx, run) : run();
      }
    }
    return error('Ruta no encontrada.', 404, 'error.endpointNotFound');
  },

  async scheduled(event, env, ctx) {
    setCoreEnv(env);
    // Un solo trigger: dos crons simultáneos se alternan y dejan el ciclo de
    // 83 reinos por debajo del 95 % mientras se refrescan commodities.
    ctx.waitUntil(Promise.allSettled([
      handleCron(env),
      handleCommodities(env),
      handlePetIndex(env),
    ]));
  },
};
