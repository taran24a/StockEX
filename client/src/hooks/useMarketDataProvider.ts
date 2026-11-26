import { MarketDataProviderResponseSchema, type MarketDataProviderResponse } from "@tradewise/shared";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "../api";

export function useMarketDataProvider(): MarketDataProviderResponse | undefined {
  const query = useQuery({
    queryKey: ["market", "data-source"],
    queryFn: () => apiRequest("/api/market/data-source", MarketDataProviderResponseSchema),
    refetchInterval: 15_000
  });
  return query.data;
}
