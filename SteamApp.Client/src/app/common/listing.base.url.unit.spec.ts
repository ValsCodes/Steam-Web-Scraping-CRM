import { getListingUrl } from './listing.base.url';

describe('getListingUrl', () => {
  it('encodes the exact Steam market hash name once', () => {
    expect(getListingUrl(440, "Strange Specialized Killstreak L'Étranger")).toBe(
      'https://steamcommunity.com/market/listings/440/Strange%20Specialized%20Killstreak%20L%27%C3%89tranger',
    );
  });
});
