# KLIP HA pilot: test report, 8 December 2026

Pilot on a copy of production data (database `klip_pilot`), reached through the Alibaba ALB. Nothing here touches production.

## Setup tested

```
browser -> ALB listener (Host klip-pilot.kpndomain.com -> klip-web)
        -> FE nginx, Zone A 172.28.85.50 or Zone B 172.28.96.50 (port 8083)
        -> ALB internal listener 13200 (Host klip-api-internal -> klip-api)
        -> backend, Zone A 172.28.85.51:15051 or Zone B 172.28.96.51:15051
        -> PostgreSQL (shared sessions, scheduler leader by advisory lock)
```

ALB: idle timeout 75 s, request timeout 120 s, draining 30 s, X-Forwarded-For on, health check 2 s x 2 (HEAD /health/ready for backends, /health for frontends). Backend: keep-alive 90 s, TRUST_PROXY=2, graceful stop (6 s drain, 20 s force).

## Results

Evidence is stated per row: **server** = nginx and backend logs, **browser** = what the tester saw, **script** = `docs/scripts/ha-*.cjs`.

| # | Test | Result | Evidence |
|---|------|--------|----------|
| 1 | Check suite through the ALB (14 checks) | 14 of 14 pass | script |
| 2 | Session valid on both backends (login on one, request on the other) | pass | script |
| 3 | Real client IP in the audit log | pass (client address recorded, not the ALB's) | script, audit table |
| 4 | Load split with both backends up | 44 and 44 requests in 3 minutes | server |
| 5 | Backend Zone A stopped, 08:21:39 to 08:28:14 UTC | no 5xx at either frontend | server only |
| 6 | Backend Zone B stopped, about 08:31 to 08:37:22 UTC | no 5xx at either frontend | server only |
| 7 | Frontend nginx Zone A stopped, 08:38:36 to 08:40:22 UTC | frontend Zone B took 1,360 requests, all 200; in the browser, repeated reloads and page changes: 1 of 165 requests failed (one document reload, 3.3 s, no status, the reload that hit the frontend being stopped), every API call was 200, the next reload succeeded, still logged in | server, browser (Network filter `-status-code:200` on All) |
| 8 | Graceful stop and hard kill of a backend under a 90 s request loop (GET) | 900 of 900 | script |
| 9 | Scheduler leader handover (both backends of one zone stopped) | leader moved to the other zone within 37 s, did not move back | script |
| 10 | HTTP keep-alive, Node vs ALB idle | Node closes at 90.0 s, ALB at 75.0 s (the ALB closes first) | script |
| 11 | Upload through the ALB | 30 MB accepted, 70 MB refused by nginx with 413 (limit 64 MB) | script |
| 12 | Name without a port (`http://klip-pilot.kpndomain.com/contracts`) | works, logged in, data loads | browser |
| 13 | ALL backends stopped (not planned; both were down 08:10:38 to 08:18:19 UTC) | every API call answers 502 within about 0.7 s, on both ALB nodes; nginx logs "no live upstreams"; recovery within seconds of the first node healthy | server, browser |
| 14 | ALL backends stopped again, after the sign-out fix (A 09:26:42, B 09:26:48, both healthy again 09:28:11 and 09:28:16 UTC) | stayed signed in on `/contracts`; a yellow notice "Can't reach the server right now. Retrying automatically; you stay signed in." showed; `my-permissions` was retried; after recovery the sidebar filled in by itself and the user was never sent to the login page. The Contracts list did not reload by itself (see finding 2): it showed "No contracts found" until one manual refresh (F5), after which all 10,050 contracts returned | browser (Network and screenshots) |

## Findings

1. **KLIP logged the user out on a transient 502 (our application). FIXED in commit 3fb98a7e, verified in the browser (test 14).** When no backend answered, the call to `my-permissions` failed, the permissions were emptied and marked loaded, and the frontend showed "Your account has no accessible pages" and returned to the login page. A short outage must not read as "no access". Now the failed call keeps the permissions "not loaded", retries every 2 to 10 s, keeps cached permissions in force and shows a notice; a real sign-out (401) is unchanged.
2. **After an outage the data pages do not reload by themselves (our application, open).** The permissions recover, but the Contracts list, loaded while the API was down, shows "No contracts found" with empty cards until the user presses F5. The message is misleading: a short outage looks like "there are no contracts". Not yet checked on the other list pages. Owner: KLIP. Proposed: an error state with a retry on a failed list load instead of the empty message.
3. **Hostname rule and the internal listener.** The rule "Host = public name -> klip-web" sat on the same listener (13200) the frontend nginx uses to reach the backends. Passing the client's Host on made the ALB send the call back to a frontend: a loop. KLIP works around it (nginx sends a fixed Host `klip-api-internal` to the internal listener and the real name in X-Forwarded-Host). For production, keep the public rule on the public listener (80/443) and the internal listener separate. Owner: infra, to confirm.
4. **A node stopped without drain costs a few seconds.** Stopping the frontend nginx at once (no drain) failed one reload before the ALB removed it (about 4 s). Stopping a backend gracefully lost nothing. Planned restarts should use the graceful path.
5. **ALB request timeout 120 s vs nginx 300 s.** A request that takes 120 s to 300 s would be cut by the ALB (504). Not measured: how long the longest real KLIP request takes in production. Owner: KLIP to measure from production nginx logs, then decide (raise the ALB timeout or shorten the work).
6. **Large response.** `GET /api/oil-loss` is bigger than nginx's proxy buffer and is written to a temporary file. No failure; tunable with `proxy_buffers`.

## Not proven

- A **write** (POST/PUT) during a hard backend crash. Only GET was tested under a hard kill; a graceful stop was confirmed from the browser only for reads.
- Browser notes for tests 5 and 6 (still logged in, red requests, saving a record) were not recorded; only server logs exist.
- Shared uploads across zones: the pilot uses a Docker volume per host. Production needs the shared NAS folder.
- HTTPS at the ALB (`X-Forwarded-Proto: https`, secure cookie): the pilot is http only.
- The longest real request (finding 4).

## Mistakes during the run (kept for honesty)

- The first browser failover run stopped both backends by accident (A stopped, never restarted, then B stopped). The result (502 and logout) is real but is the "all down" case, not a failover failure. Two early conclusions ("the ALB splits unevenly", "Zone A is not in the server group") were wrong and are withdrawn: the ALB split evenly, and the ALB health check reached Zone A.
