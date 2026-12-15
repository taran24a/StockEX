import {
  CreateLeagueChallengeRequestSchema,
  ChallengeJoinResponseSchema,
  LeagueChallengeLeaderboardResponseSchema,
  LeagueChallengesResponseSchema,
  LeagueResponseSchema
} from "@tradewise/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiRequest } from "./api";
import { useAuth } from "./auth";
import { formatPaise } from "./format";

const pageSize = 20;

function localDateTime(minutesFromNow: number): string {
  const value = new Date(Date.now() + minutesFromNow * 60_000);
  value.setMinutes(value.getMinutes() - value.getTimezoneOffset());
  return value.toISOString().slice(0, 16);
}

export function LeaguePage() {
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [selectedChallengeId, setSelectedChallengeId] = useState<string | null>(null);
  const [challengeName, setChallengeName] = useState("");
  const [challengeDescription, setChallengeDescription] = useState("");
  const [startsAt, setStartsAt] = useState(() => localDateTime(60));
  const [endsAt, setEndsAt] = useState(() => localDateTime(24 * 60));
  const leaderboard = useQuery({
    queryKey: ["league", offset],
    queryFn: () => apiRequest(`/api/league?limit=${pageSize}&offset=${offset}`, LeagueResponseSchema, token ?? undefined),
    enabled: token !== null,
    refetchInterval: 60_000
  });
  const data = leaderboard.data;
  const challenges = useQuery({
    queryKey: ["league", "challenges"],
    queryFn: () => apiRequest("/api/league/challenges", LeagueChallengesResponseSchema, token ?? undefined),
    enabled: token !== null,
    refetchInterval: 30_000
  });
  useEffect(() => {
    if (selectedChallengeId === null && challenges.data?.challenges[0] !== undefined) {
      setSelectedChallengeId(challenges.data.challenges[0].id);
    }
  }, [challenges.data?.challenges, selectedChallengeId]);
  const challengeLeaderboard = useQuery({
    queryKey: ["league", "challenge", selectedChallengeId],
    queryFn: () => apiRequest(`/api/league/challenges/${selectedChallengeId}/leaderboard?limit=50&offset=0`, LeagueChallengeLeaderboardResponseSchema, token ?? undefined),
    enabled: token !== null && selectedChallengeId !== null,
    refetchInterval: 30_000
  });
  const refreshChallenges = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["league", "challenges"] }),
      queryClient.invalidateQueries({ queryKey: ["league", "challenge"] })
    ]);
  };
  const createChallenge = useMutation({
    mutationFn: async () => {
      const request = CreateLeagueChallengeRequestSchema.parse({
        name: challengeName,
        description: challengeDescription,
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString()
      });
      return apiRequest("/api/league/challenges", LeagueChallengesResponseSchema.shape.challenges.element, token ?? undefined, {
        method: "POST", body: JSON.stringify(request)
      });
    },
    onSuccess: async (challenge) => {
      setChallengeName("");
      setChallengeDescription("");
      await refreshChallenges();
      setSelectedChallengeId(challenge.id);
    }
  });
  const joinChallenge = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/league/challenges/${id}/join`, ChallengeJoinResponseSchema, token ?? undefined, { method: "POST" }),
    onSuccess: refreshChallenges
  });
  const leaveChallenge = useMutation({
    mutationFn: async (id: string) => {
      const response = await fetch(`/api/league/challenges/${id}/join`, { method: "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
    },
    onSuccess: refreshChallenges
  });

  return (
    <div className="workspace-league">
      <header className="workspace-page-heading">
        <p className="workspace-eyebrow">Paper trading community</p>
        <h2>League leaderboard</h2>
        <p>Rankings refresh every minute. Risk-adjusted score is return divided by the greater of maximum drawdown or 1%.</p>
      </header>
      <section aria-labelledby="challenge-heading" className="workspace-panel league-challenges">
        <div className="workspace-panel-heading"><div><p className="workspace-eyebrow">Fixed-window competitions</p><h3 id="challenge-heading">Trading challenges</h3></div></div>
        <p>Join before the scheduled start. Equity is sampled by the server; risk-adjusted score is return divided by the greater of maximum drawdown or 1%. A virtual account reset during a challenge disqualifies its entry.</p>
        {user?.role === "admin" && <form className="league-challenge-form" onSubmit={(event) => { event.preventDefault(); createChallenge.mutate(); }}>
          <h4>Create a challenge</h4>
          <label>Challenge name<input aria-label="Challenge name" maxLength={80} minLength={3} onChange={(event) => setChallengeName(event.target.value)} required value={challengeName} /></label>
          <label>Description<input aria-label="Challenge description" maxLength={500} onChange={(event) => setChallengeDescription(event.target.value)} value={challengeDescription} /></label>
          <label>Starts at<input aria-label="Challenge starts at" onChange={(event) => setStartsAt(event.target.value)} required type="datetime-local" value={startsAt} /></label>
          <label>Ends at<input aria-label="Challenge ends at" onChange={(event) => setEndsAt(event.target.value)} required type="datetime-local" value={endsAt} /></label>
          <button disabled={createChallenge.isPending || !challengeName.trim()} type="submit">{createChallenge.isPending ? "Creating…" : "Create challenge"}</button>
        </form>}
        {createChallenge.error instanceof Error && <p role="alert">Challenge could not be created: {createChallenge.error.message}</p>}
        {(joinChallenge.error instanceof Error || leaveChallenge.error instanceof Error) && <p role="alert">{(joinChallenge.error ?? leaveChallenge.error)?.message}</p>}
        {challenges.isPending ? <p role="status">Loading challenges…</p> : challenges.error instanceof Error ? <p role="alert">Challenges could not be loaded: {challenges.error.message}</p> :
          (challenges.data?.challenges?.length ?? 0) === 0 ? <p role="status">No trading challenges are scheduled yet.</p> : <ul className="league-challenge-list">
            {challenges.data?.challenges.map((challenge) => <li key={challenge.id}>
              <div><strong>{challenge.name}</strong><span>{challenge.description || "No description provided."}</span>
                <span>{challenge.status} · {challenge.participantCount.toLocaleString()} participants · {new Date(challenge.startsAt).toLocaleString()} to {new Date(challenge.endsAt).toLocaleString()}</span>
                <span>{challenge.entryStatus === "joined" ? "You are entered" : challenge.entryStatus === "disqualified" ? "Your entry was disqualified" : "You have not joined"}</span></div>
              <div><button type="button" onClick={() => setSelectedChallengeId(challenge.id)}>View leaderboard</button>
                {challenge.canJoin && <button disabled={joinChallenge.isPending} onClick={() => joinChallenge.mutate(challenge.id)} type="button">{joinChallenge.isPending && joinChallenge.variables === challenge.id ? "Joining…" : "Join"}</button>}
                {challenge.canLeave && <button disabled={leaveChallenge.isPending} onClick={() => leaveChallenge.mutate(challenge.id)} type="button">{leaveChallenge.isPending && leaveChallenge.variables === challenge.id ? "Leaving…" : "Leave"}</button>}</div>
            </li>)}
          </ul>}
        {selectedChallengeId !== null && <section aria-label="Selected challenge leaderboard" className="league-challenge-board">
          <h4>{challengeLeaderboard.data?.challenge.name ?? "Challenge leaderboard"}</h4>
          {challengeLeaderboard.isPending ? <p role="status">Loading challenge standings…</p> : challengeLeaderboard.error instanceof Error ? <p role="alert">Challenge standings could not be loaded: {challengeLeaderboard.error.message}</p> :
            challengeLeaderboard.data === undefined || challengeLeaderboard.data.entries.length === 0 ? <p role="status">Standings appear after the server records the challenge start snapshot.</p> : <div className="workspace-table-wrap">
              <table className="workspace-table"><caption className="sr-only">Challenge standings ordered by risk-adjusted performance</caption>
                <thead><tr><th scope="col">Rank</th><th scope="col">Trader</th><th scope="col">Equity</th><th scope="col">Return</th><th scope="col">Max drawdown</th><th scope="col">Score</th></tr></thead>
                <tbody>{challengeLeaderboard.data.entries.map((entry) => <tr key={`${entry.rank}-${entry.displayName}`}>
                  <td>#{entry.rank}</td><th scope="row">{entry.displayName}</th>
                  <td>{entry.currentEquityPaise === null ? "Waiting" : formatPaise(entry.currentEquityPaise)}</td>
                  <td>{entry.returnPct === null ? "—" : `${entry.returnPct >= 0 ? "+" : ""}${entry.returnPct.toFixed(2)}%`}</td>
                  <td>{entry.maxDrawdownPct === null ? "—" : `${entry.maxDrawdownPct.toFixed(2)}%`}</td>
                  <td>{entry.riskAdjustedScore === null ? "—" : entry.riskAdjustedScore.toFixed(2)}</td>
                </tr>)}</tbody>
              </table>
            </div>}
        </section>}
      </section>
      <section aria-labelledby="league-table-heading" className="workspace-panel">
        <div className="workspace-panel-heading">
          <div><p className="workspace-eyebrow">Performance</p><h3 id="league-table-heading">Current standings</h3></div>
          {data !== undefined && <span className="workspace-subtle-link">{data.pagination.total.toLocaleString()} traders</span>}
        </div>
        {leaderboard.isPending ? <p className="workspace-panel-state" role="status">Loading leaderboard…</p> :
          leaderboard.error instanceof Error ? <p className="workspace-error" role="alert">Leaderboard could not be loaded: {leaderboard.error.message}</p> :
            data === undefined || data.entries.length === 0 ? (
              <p className="workspace-panel-state">Leaderboard standings are being calculated. Please check again shortly.</p>
            ) : (
              <div className="workspace-table-wrap">
                <table className="workspace-table">
                  <caption className="sr-only">Paginated paper-trading leaderboard ranked by risk-adjusted score</caption>
                  <thead>
                    <tr>
                      <th scope="col">Rank</th>
                      <th scope="col">Trader</th>
                      <th scope="col">Equity</th>
                      <th scope="col">Return</th>
                      <th scope="col">Max drawdown</th>
                      <th scope="col">Risk-adjusted score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.entries.map((entry) => (
                      <tr key={`${entry.rank}-${entry.displayName}`}>
                        <td>#{entry.rank}</td>
                        <th scope="row">{entry.displayName}</th>
                        <td>{formatPaise(entry.currentEquityPaise)}</td>
                        <td className={entry.returnPct >= 0 ? "is-gain" : "is-loss"}>{entry.returnPct >= 0 ? "+" : ""}{entry.returnPct.toFixed(2)}%</td>
                        <td>{entry.maxDrawdownPct.toFixed(2)}%</td>
                        <td>{entry.riskAdjustedScore.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        {leaderboard.data !== undefined && (
          <div className="workspace-pagination">
            <span>Showing {offset + 1}–{Math.min(offset + pageSize, data?.pagination.total ?? 0)} of {data?.pagination.total ?? 0}</span>
            <div>
              <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))} type="button">Previous</button>
              <button disabled={offset + pageSize >= leaderboard.data.pagination.total} onClick={() => setOffset(offset + pageSize)} type="button">Next</button>
            </div>
          </div>
        )}
        {data !== undefined && <p className="workspace-ai-generated">Snapshot refreshed {new Date(data.entries[0]?.updatedAt ?? Date.now()).toLocaleString()}</p>}
      </section>
    </div>
  );
}
