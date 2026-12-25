import { watch } from '../steam/watch';
import '../ui/attribute-badges.css';

export default defineContentScript({
  matches: [
    'https://steamcommunity.com/id/*/inventory',
    'https://steamcommunity.com/id/*/inventory?*',
    'https://steamcommunity.com/id/*/inventory/',
    'https://steamcommunity.com/id/*/inventory/?*',
    'https://steamcommunity.com/profiles/*/inventory',
    'https://steamcommunity.com/profiles/*/inventory?*',
    'https://steamcommunity.com/profiles/*/inventory/',
    'https://steamcommunity.com/profiles/*/inventory/?*',
    'https://steamcommunity.com/market/listings/440/*',
    'https://steamcommunity.com/market/',
    'https://steamcommunity.com/market/?*',
    'https://steamcommunity.com/market/activelistings',
    'https://steamcommunity.com/market/activelistings?*',
    'https://steamcommunity.com/market/activelistings/*',
    'https://steamcommunity.com/market/search',
    'https://steamcommunity.com/market/search?*',
    'https://steamcommunity.com/market/search/*',
  ],
  world: 'MAIN',
  runAt: 'document_idle',
  main() {
    const stop = watch();
    window.addEventListener('pagehide', event => {
      if (!event.persisted) stop();
    });
  },
});
