/**
 * What each node does when another node says a list changed (see cacheSync.service.ts). Kept apart from the services so none of them imports another's internals; server.ts calls
 * wireCacheSync() once at start.
 */
import { onCacheSyncSignal } from './cacheSync.service';
import { invalidateShipmentsListCachesFromPeer } from './shipmentList.service';
import { invalidateTruckingListCachesFromPeer } from './truckingList.service';
import { invalidateShippingPerformanceRowCache } from './shippingPerformance.service';

let wired = false;

export function wireCacheSync(): void {
  if (wired) return;
  wired = true;
  onCacheSyncSignal('shipments', invalidateShipmentsListCachesFromPeer);
  // Shipping Performance keeps its own row cache, cleared beside the Shipments one on every shipment edit.
  onCacheSyncSignal('shipments', invalidateShippingPerformanceRowCache);
  onCacheSyncSignal('trucking', invalidateTruckingListCachesFromPeer);
}
