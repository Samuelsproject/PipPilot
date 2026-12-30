import {
  useListWorkspaceSignals,
  type SignalListParams,
} from "@workspace/api-client-react";

export const signalHistoryMemberKey = (memberId: string | null) =>
  ["/api/workspace/signals", memberId] as const;

export function useSignalHistory(
  memberId: string | null,
  accessToken: string | undefined,
  params: SignalListParams,
  enabled: boolean,
) {
  return useListWorkspaceSignals(params, {
    request: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
    query: {
      enabled: Boolean(enabled && memberId && accessToken),
      queryKey: [...signalHistoryMemberKey(memberId), params],
      retry: false,
      staleTime: 15_000,
    },
  });
}
