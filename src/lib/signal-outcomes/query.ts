import {
  useGetWorkspaceSignalOutcomeStats,
  useListLatestWorkspaceSignalOutcomes,
  useListWorkspaceSignalOutcomeEvents,
  type SignalOutcomeEventsParams,
} from "@workspace/api-client-react";

export const signalOutcomeMemberKey = (memberId: string | null) =>
  ["/api/workspace/signal-outcomes", memberId] as const;

export function useSignalOutcomeLatest(
  memberId: string | null,
  accessToken: string | undefined,
  signalIds: string[],
  enabled: boolean,
) {
  return useListLatestWorkspaceSignalOutcomes(
    memberId,
    accessToken,
    signalIds,
    enabled,
  );
}

export function useSignalOutcomeStats(
  memberId: string | null,
  accessToken: string | undefined,
  enabled: boolean,
) {
  return useGetWorkspaceSignalOutcomeStats(memberId, accessToken, enabled);
}

export function useSignalOutcomeEvents(
  memberId: string | null,
  accessToken: string | undefined,
  params: SignalOutcomeEventsParams,
  enabled: boolean,
) {
  return useListWorkspaceSignalOutcomeEvents(params, {
    request: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
    query: {
      enabled: Boolean(enabled && memberId && accessToken),
      queryKey: [...signalOutcomeMemberKey(memberId), "events", params],
      retry: false,
      staleTime: 15_000,
    },
  });
}
