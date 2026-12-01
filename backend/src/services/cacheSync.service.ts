/**
 * Tells the OTHER backend nodes to clear their in-memory list caches (HA).
 *
 * The list pages (Shipments, Trucking, Contracts, ...) are cached in each process's memory and cleared when someone edits. With two nodes behind a load balancer an edit
 * clears only the node that took it, and the other keeps serving pre-edit rows for as long as its cache lives (up to an hour). The edit's own invalidation now also sends a
 * Postgres NOTIFY; every node LISTENs on a connection of its own and clears the same caches when a signal from ANOTHER node arrives. No new infrastructure: it is the database
 * every node already uses. A node ignores its own signals (it has cleared already) and the receiving side never re-broadcasts, so signals cannot ping-pong.
 *
 * Signals are lost while a node's listen connection is down. A reconnect therefore clears everything once, which costs a cold cache but can never serve stale rows.
 *
 * CACHE_SYNC_ENABLED=false turns both sending and listening off (single backend, or a rollback).
 */
import { randomUUID } from 'crypto';
import type { Client } from 'pg';
import pool, { createDedicatedClient } from '../database/connection';
import logger from '../utils/logger';

export const CACHE_SYNC_CHANNEL = 'klip_cache_sync';

/** What changed: the Shipments caches or the Trucking caches. Each also clears every list a module registered in listCacheRegistry (contracts, late performance, ...). */
export type CacheSyncScope = 'shipments' | 'trucking';

const ALL_SCOPES: CacheSyncScope[] = ['shipments', 'trucking'];
const RECONNECT_MS = 5000;

/** This process, so a node can tell its own signals from a peer's. */
export const CACHE_SYNC_NODE_ID = randomUUID();

const handlers = new Map<CacheSyncScope, Array<() => void>>();
let listener: Client | null = null;
let stopped = true;
let everConnected = false;
let reconnectTimer: NodeJS.Timeout | null = null;

export function isCacheSyncEnabled(): boolean {
  const raw = String(process.env.CACHE_SYNC_ENABLED ?? '').trim().toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'off' || raw === 'no');
}

/** Registers what a node does when a PEER says this scope changed: clear the local caches only (no database write, no broadcast). */
export function onCacheSyncSignal(scope: CacheSyncScope, handler: () => void): void {
  const list = handlers.get(scope) ?? [];
  list.push(handler);
  handlers.set(scope, list);
}

function runHandlers(scope: CacheSyncScope): void {
  for (const handler of handlers.get(scope) ?? []) {
    try {
      handler();
    } catch (error) {
      logger.warn('Cache sync handler failed', { scope, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

/** Fire and forget: a failed signal must never fail the edit that caused it. */
export function broadcastCacheInvalidation(scope: CacheSyncScope): void {
  if (!isCacheSyncEnabled() || process.env.NODE_ENV === 'test') return;
  void pool.query('SELECT pg_notify($1, $2)', [CACHE_SYNC_CHANNEL, JSON.stringify({ node: CACHE_SYNC_NODE_ID, scope })]).catch(() => undefined);
}

/** One notification. Own signals and unknown scopes are ignored. Returns whether a peer's signal was acted on. Pure apart from the handlers. */
export function handleCacheSyncPayload(raw: string | undefined, ownNodeId: string = CACHE_SYNC_NODE_ID): boolean {
  let message: { node?: unknown; scope?: unknown };
  try {
    message = JSON.parse(String(raw ?? ''));
  } catch {
    return false;
  }
  if (message.node === ownNodeId) return false;
  const scope = message.scope as CacheSyncScope;
  if (!ALL_SCOPES.includes(scope)) return false;
  runHandlers(scope);
  return true;
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, RECONNECT_MS);
  reconnectTimer.unref?.();
}

async function connect(): Promise<void> {
  if (stopped) return;
  const client = createDedicatedClient('klip-cache-sync');
  try {
    client.on('error', (error) => {
      logger.warn('Cache sync connection lost, reconnecting', { error: error.message });
      if (listener === client) listener = null;
      void client.end().catch(() => undefined);
      scheduleReconnect();
    });
    client.on('end', () => {
      if (listener === client) {
        listener = null;
        scheduleReconnect();
      }
    });
    client.on('notification', (message) => {
      if (message.channel === CACHE_SYNC_CHANNEL) handleCacheSyncPayload(message.payload);
    });
    await client.connect();
    await client.query(`LISTEN ${CACHE_SYNC_CHANNEL}`);
    listener = client;
    // Signals sent while this node was not listening are gone: start from empty caches.
    if (everConnected) for (const scope of ALL_SCOPES) runHandlers(scope);
    everConnected = true;
    logger.info('Cache sync listening for other nodes');
  } catch (error) {
    void client.end().catch(() => undefined);
    logger.warn('Cache sync could not listen, will retry', { error: error instanceof Error ? error.message : String(error) });
    scheduleReconnect();
  }
}

/** Starts listening. Never throws. */
export async function startCacheSyncListener(): Promise<void> {
  if (!isCacheSyncEnabled()) {
    logger.info('Cache sync is off (CACHE_SYNC_ENABLED=false): list caches are cleared on the node that took the edit only');
    return;
  }
  if (!stopped) return;
  stopped = false;
  await connect();
}

export async function stopCacheSyncListener(): Promise<void> {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const closing = listener;
  listener = null;
  if (closing) {
    closing.removeAllListeners('error');
    closing.on('error', () => undefined);
    await closing.end().catch(() => undefined);
  }
}

/** For tests. */
export function resetCacheSyncForTests(): void {
  handlers.clear();
  stopped = true;
  everConnected = false;
  listener = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}
