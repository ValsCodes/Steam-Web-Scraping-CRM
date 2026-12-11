export function getListingUrl(
  internalGameId: number | null | undefined,
  marketHashName: string | null | undefined,
): string {
  if (internalGameId === null || internalGameId === undefined || internalGameId <= 0) {
    return '';
  }

  if (!marketHashName?.trim()) {
    return '';
  }

  const segment = encodeURIComponent(marketHashName).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `https://steamcommunity.com/market/listings/${internalGameId}/${segment}`;
}
