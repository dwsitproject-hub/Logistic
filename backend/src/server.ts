// First thing: ensure Docker logs show we started (before any logger that might fail)
if (typeof process !== 'undefined' && process.stdout && process.stdout.write) {
  process.stdout.write('[klip-backend] Node process starting...\n');
}
import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import { slowRequestLog } from './middleware/slowRequestLog';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFoundHandler';
import logger from './utils/logger';
import { runWarmupJobsSequentially } from './utils/startupWarmupQueue';
import {
  startShipmentListShellCacheWarmer,
  startShipmentRowSetScopeWarmer,
  startShipmentOutstandingQtyCacheWarmer,
  startShipmentScopedToolbarCacheWarmer,
  startShipmentSummaryCacheWarmer,
} from './services/shipmentSummaryWarmer.service';
import { SchedulerService } from './services/scheduler.service';
import { onSchedulerLeaderStartup, startSchedulerLeaderElection, stopSchedulerLeaderElection } from './services/schedulerLeader.service';
import { beginShutdown, checkReadiness, isShuttingDown } from './utils/healthState';
import { applyHttpKeepAlive } from './utils/httpKeepAlive';
import { isBackendApiOnly } from './utils/backendApiOnly';
import { startCacheSyncListener, stopCacheSyncListener } from './services/cacheSync.service';
import { wireCacheSync } from './services/cacheSyncWiring';
import pool from './database/connection';
import { PipelineDailySummaryService, isPipelineDailySummaryFresh } from './services/pipelineDailySummary.service';
import { ContractQtyMoveSnapshotService, isContractQtyMoveSnapshotFresh } from './services/contractQtyMoveSnapshot.service';
import { ContractStoAggSnapshotService, isContractStoAggSnapshotFresh } from './services/contractStoAggSnapshot.service';
import { ContractLatestSpdSnapshotService, isContractLatestSpdSnapshotFresh } from './services/contractLatestSpdSnapshot.service';
import { B2bEndingChildSnapshotService, isB2bEndingChildSnapshotFresh } from './services/b2bEndingChildSnapshot.service';
import { ensureUserStoContractAssignmentsTable } from './database/ensureUserStoContractAssignments';
import {
  startShippingPerformanceCacheWarmer,
  stopShippingPerformanceCacheWarmer,
} from './services/shippingPerformance.service';
import { startOilLossCacheWarmer } from './services/oilLoss.service';
import { startTruckingListCacheWarmer } from './services/truckingList.service';

// Import routes
import authRoutes from './routes/auth.routes';
import contractRoutes from './routes/contract.routes';
import shipmentRoutes from './routes/shipment.routes';
import truckingRoutes from './routes/trucking.routes';
import financeRoutes from './routes/finance.routes';
import documentRoutes from './routes/document.routes';
import dashboardRoutes from './routes/dashboard.routes';
import userRoutes from './routes/user.routes';
import roleRoutes from './routes/role.routes';
import masterVesselRoutes from './routes/masterVessel.routes';
import masterLoadingPortRoutes from './routes/masterLoadingPort.routes';
import masterPlantRoutes from './routes/masterPlant.routes';
import masterSiteRoutes from './routes/masterSite.routes';
import masterCompanyRoutes from './routes/masterCompany.routes';
import masterReferenceRoutes from './routes/masterReference.routes';
import auditRoutes from './routes/audit.routes';
import sapRoutes from './routes/sap.routes';
import excelImportRoutes from './routes/excelImport.routes';
import sapMasterV2Routes from './routes/sapMasterV2.routes';
import supplierRoutes from './routes/supplier.routes';
import supplierGroupsRoutes from './routes/supplier-groups.routes';
import productRoutes from './routes/product.routes';
import companyRoutes from './routes/company.routes';
import claimMutuRoutes from './routes/claimMutu.routes';
import claimSusutRoutes from './routes/claimSusut.routes';
import claimDataRoutes from './routes/claimData.routes';
import wbDataRoutes from './routes/wbData.routes';
import userPreferencesRoutes from './routes/userPreferences.routes';
import activityRoutes from './routes/activity.routes';
import alertRoutes from './routes/alert.routes';
import agentAiRoutes from './routes/agentAi.routes';
import oilLossRoutes from './routes/oilLoss.routes';
import qualitySurveyRoutes from './routes/qualitySurvey.routes';
import commercialDocumentsRoutes from './routes/commercialDocuments.routes';
import aiKlipAgentActivityRoutes from './routes/aiKlipAgentActivity.routes';
import userActivityLogRoutes from './routes/userActivityLog.routes';
import prePlannedRoutes from './routes/prePlanned.routes';
import integrationRoutes from './routes/integration.routes';
import dhmRoutes from './routes/dhm.routes';
import { createPartnerRouter } from './partner/routes';
import { startPartnerRefreshLoop } from './partner/loop';
import { loadIntegrationSettings } from './integrations/settingsStore';
import { ssoHubHandler } from './controllers/sso.controller';
import { oidcLoginHandler, oidcCallbackHandler } from './controllers/oidc.controller';
import { configureTrustProxy, createSessionMiddleware } from './middleware/session';
import { frontendUrl } from './services/sessionAuth.service';
import { logUploadsRootStatusAtStart, uploadsMarkerRequired, uploadsRootProblem } from './utils/uploadsGuard';

dotenv.config();

const app: Application = express();
const PORT = process.env.PORT || 5001;
const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || '50mb';

configureTrustProxy(app);

// Middleware — disable COOP on HTTP (browser ignores it anyway; noisy on SSO redirects)
app.use(
  helmet({
    crossOriginOpenerPolicy: process.env.SESSION_COOKIE_SECURE === 'true',
  }),
);
const corsOrigin = frontendUrl();
const extraCorsOrigins = String(process.env.CORS_EXTRA_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.replace(/\/$/, '');
      const allowed = new Set(
        [
          corsOrigin,
          process.env.APP_PUBLIC_ORIGIN?.replace(/\/$/, ''),
          'http://localhost:3001',
          'http://127.0.0.1:3001',
          ...extraCorsOrigins,
        ].filter(Boolean) as string[],
      );
      callback(null, allowed.has(normalized));
    },
    credentials: true,
  }),
);
app.use(compression());
app.use(morgan('combined', { stream: { write: (message) => logger.info(message.trim()) } }));
// One warning line per request slower than SLOW_REQUEST_LOG_MS (default 20 s): the evidence for "is any real request longer than the ALB's 120 s timeout?" (the nginx log has no request time).
app.use(slowRequestLog());
app.use(cookieParser());
app.use(createSessionMiddleware());
app.post(
  '/api/dhm/webhooks',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req, res) => {
    const { handleDhmWebhook } = await import('./dhm');
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
    const signature = String(req.header('X-DHM-Signature') || '');
    const result = await handleDhmWebhook(raw, signature);
    if (!result.accepted) {
      res.status(401).json({ success: false, error: { message: result.error || 'Rejected' } });
      return;
    }
    res.status(200).json({ success: true, duplicate: Boolean(result.duplicate) });
  },
);
// JPS pushes approval and milestone changes here. Like the DHM route above it needs the RAW body, because the signature
// covers the exact bytes, so it sits before express.json. The URL is what gets registered at JPS (POST /webhooks).
app.post(
  '/api/jps/webhooks',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req, res) => {
    const { handleJpsWebhook } = await import('./jps');
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
    const result = await handleJpsWebhook(raw, {
      timestamp: req.header('X-JPS-Timestamp'),
      signature: req.header('X-JPS-Signature'),
      event: req.header('X-JPS-Event'),
      deliveryId: req.header('X-JPS-Delivery-Id'),
    });
    if (!result.accepted) {
      res.status(result.status).json({ success: false, error: { message: result.error || 'Rejected' } });
      return;
    }
    res.status(200).json({ success: true, duplicate: Boolean(result.duplicate), ignored: result.ignored ?? null });
  },
);
// KMAPS partner API (read-only, its own token, its own error shape). Mounted before the app-wide express.json so a malformed body is answered in the
// contract's JSON error shape; the router parses its own small JSON bodies.
app.use('/api/partner/v1', createPartnerRouter());
app.use(express.json({ limit: JSON_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: JSON_BODY_LIMIT }));
// API Documentation. BACKEND_API_ONLY=true (HA) leaves it out: the backend then serves /api, /auth/oidc/* and the health checks only.
if (isBackendApiOnly()) {
  logger.info('BACKEND_API_ONLY: /api-docs is not served');
} else {
  const swaggerOptions = {
    definition: {
      openapi: '3.0.0',
      info: {
        title: 'KLIP API Documentation',
        version: '1.0.0',
        description: 'KPN Logistics Intelligence Platform API',
      },
      servers: [
        {
          url: `http://localhost:${PORT}`,
          description: 'Development server',
        },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
      security: [
        {
          bearerAuth: [],
        },
      ],
    },
    apis: ['./src/routes/*.ts'],
  };

  const swaggerSpec = swaggerJsdoc(swaggerOptions);

  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

// Health check (also under /api for Nginx proxy: /api/health → backend /api/health)
// `uploads` is only reported when the marker check is on (production): 'ok', or 'NOT_ON_SHARE' when the container runs without the Synology mount.
const healthBody = () => ({
  status: 'OK',
  message: 'KLIP Backend is running',
  ...(uploadsMarkerRequired() ? { uploads: uploadsRootProblem() ? 'NOT_ON_SHARE' : 'ok' } : {}),
});
app.get('/health', (_req, res) => {
  res.json(healthBody());
});
app.get('/api/health', (_req, res) => {
  res.json(healthBody());
});
// Load balancer checks (HA). Live: the process answers, static, never touches the database. Ready: this node can serve (database, uploads on the share, not shutting down); 503 pulls it
// out of rotation without restarting it. See utils/healthState.ts.
const liveHandler = (_req: express.Request, res: express.Response) => {
  res.json({ status: 'OK' });
};
const readyHandler = async (_req: express.Request, res: express.Response) => {
  const result = await checkReadiness({
    pingDatabase: () => pool.query('SELECT 1'),
    uploadsRequired: uploadsMarkerRequired,
    uploadsProblem: uploadsRootProblem,
  });
  res.status(result.status).json(result.body);
};
app.get('/health/live', liveHandler);
app.get('/api/health/live', liveHandler);
app.get('/health/ready', readyHandler);
app.get('/api/health/ready', readyHandler);

// Downstream Hub SSO — legacy HS256 bridge (opt-in via SSO_LEGACY_BRIDGE=true).
if (process.env.SSO_LEGACY_BRIDGE === 'true') {
  app.post('/auth/hub', ssoHubHandler);
}

// OIDC SSO (Authorization Code + PKCE) — primary integration path.
// Always registered: KLIP and Commercial Documents each have their own client and redirect URI, and the handlers answer 503 themselves when the
// app the request came from (by host) is not configured - so one app being set up no longer depends on the other.
app.get('/auth/oidc/login', oidcLoginHandler);
app.get('/auth/oidc/callback', oidcCallbackHandler);

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/contracts', contractRoutes);
app.use('/api/shipments', shipmentRoutes);
app.use('/api/trucking', truckingRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/agent-ai', agentAiRoutes);
app.use('/api/users', userRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/master-vessels', masterVesselRoutes);
app.use('/api/master-loading-ports', masterLoadingPortRoutes);
app.use('/api/master-plants', masterPlantRoutes);
app.use('/api/master-sites', masterSiteRoutes);
app.use('/api/master-companies', masterCompanyRoutes);
app.use('/api/master-references', masterReferenceRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/sap', sapRoutes);
app.use('/api/excel-import', excelImportRoutes);
app.use('/api/sap-master-v2', sapMasterV2Routes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/supplier-groups', supplierGroupsRoutes);
app.use('/api/products', productRoutes);
app.use('/api/companies', companyRoutes);
app.use('/api/claim-mutu', claimMutuRoutes);
app.use('/api/claim-susut', claimSusutRoutes);
app.use('/api/claim-data', claimDataRoutes);
app.use('/api/wb-data', wbDataRoutes);
app.use('/api/user-preferences', userPreferencesRoutes);
app.use('/api/oil-loss', oilLossRoutes);
app.use('/api/quality-surveys', qualitySurveyRoutes);
app.use('/api/commercial-documents', commercialDocumentsRoutes);
app.use('/api/ai-klip-agent-activity', aiKlipAgentActivityRoutes);
app.use('/api/user-activity', userActivityLogRoutes);
app.use('/api/pre-planned', prePlannedRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/dhm', dhmRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server (skipped in automated tests so Vitest can import `app` without binding a port)
let httpServer: import('http').Server | null = null;

if (process.env.NODE_ENV !== 'test') {
  httpServer = app.listen(PORT, async () => {
    logger.info(`🚀 Server is running on port ${PORT}`);
    const keepAliveMs = applyHttpKeepAlive(httpServer as import('http').Server);
    if (keepAliveMs !== null) logger.info(`HTTP idle connections are kept ${keepAliveMs} ms (HTTP_KEEPALIVE_TIMEOUT_MS)`);
    if (!isBackendApiOnly()) logger.info(`📚 API Documentation available at http://localhost:${PORT}/api-docs`);
    logUploadsRootStatusAtStart();

    try {
      await ensureUserStoContractAssignmentsTable();
    } catch (error) {
      logger.error('Failed to ensure user_sto_contract_assignments table:', error);
    }

    /*
     * Saved integration settings must be in place BEFORE the scheduler runs: it decides from
     * DHM_ENABLED / JPS_ENABLED and the cron expressions which jobs to register at all. On failure
     * every integration simply keeps its .env configuration - the state before this feature.
     */
    try {
      await loadIntegrationSettings();
    } catch (error) {
      logger.error('Failed to load integration settings; using .env values', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      SchedulerService.initialize();
      logger.info('📅 Scheduler service initialized successfully');
    } catch (error) {
      logger.error('Failed to initialize scheduler service:', error);
    }

    // KMAPS partner records: rebuilt in the background while the integration is on (partner/loop.ts). Safe on every node: its rebuild and sends are locked in the database.
    startPartnerRefreshLoop();

    /*
     * HA: work that touches SHARED state (the database snapshots, pre-planned groups) runs on the scheduler leader only, once, when this node first leads. With two backends the
     * other node does not repeat it, and a node that takes over from a dead leader still does. The in-memory page-cache warmers further down stay on every node: each has its own memory.
     */
    // SAP discharge texts that end with a Master Port ("PLANT EUP BONTANG") are filed under it once at start, as after each import (utils/masterPortAutoMap.ts); never throws.
    onSchedulerLeaderStartup('master port auto-map', async () => {
      await (await import('./utils/masterPortAutoMap')).autoMapSapPortTexts();
    });

    onSchedulerLeaderStartup('pre-planned startup rebuild', async () => {
      try {
        const { schedulePrePlannedRebuildIfEnabled } = await import('./services/prePlannedGroup.service');
        void schedulePrePlannedRebuildIfEnabled('startup').catch((error) => logger.warn('Pre-planned startup rebuild skipped', { error }));
      } catch (error) {
        logger.warn('Pre-planned startup rebuild skipped', { error });
      }
    });

    onSchedulerLeaderStartup('startup snapshot refresh', async () => {
      try {
        const [truckingFresh, shipmentFresh, qtySnapshotFresh, stoAggSnapshotFresh, latestSpdSnapshotFresh] =
          await Promise.all([
          isPipelineDailySummaryFresh('trucking'),
          isPipelineDailySummaryFresh('shipment'),
          isContractQtyMoveSnapshotFresh(),
          isContractStoAggSnapshotFresh(),
          isContractLatestSpdSnapshotFresh(),
        ]);
        if (!truckingFresh || !shipmentFresh) {
          logger.info('Pipeline daily summaries stale — refreshing in background');
          await PipelineDailySummaryService.refreshAll();
        }
        if (!qtySnapshotFresh) {
          logger.info('Contract qty_move snapshot stale — refreshing in background');
          await ContractQtyMoveSnapshotService.refreshAll();
        }
        if (!stoAggSnapshotFresh) {
          logger.info('Contract sto_agg snapshot stale — refreshing in background');
          await ContractStoAggSnapshotService.refreshAll();
        }
        if (!latestSpdSnapshotFresh) {
          logger.info('Contract latest_spd snapshot stale — refreshing in background');
          await ContractLatestSpdSnapshotService.refreshAll();
        }
        if (!(await isB2bEndingChildSnapshotFresh())) {
          logger.info('B2B ending-child snapshot stale — refreshing in background');
          await B2bEndingChildSnapshotService.refreshAll();
        }
      } catch (error) {
        logger.warn('Pipeline daily summary startup refresh skipped', { error });
      }
      try {
        const { refreshOilLossSnapshotIfNeeded } = await import('./services/oilLossSnapshot.service');
        await refreshOilLossSnapshotIfNeeded();
      } catch (error) {
        logger.warn('Oil loss snapshot startup refresh skipped', { error });
      }
    });

    // HA: clear the local list caches when another node reports an edit (services/cacheSync.service.ts).
    wireCacheSync();
    void startCacheSyncListener();

    // Every startup task above is registered; now the node competes for the scheduler lock (see services/schedulerLeader.service.ts). Resolves after the first attempt.
    await startSchedulerLeaderElection();

    /*
     * Warm the page caches ONE AT A TIME.
     *
     * These used to be scheduled at fixed 0s / 20s / 40s offsets, which guesses at how long each
     * job takes. When the guess is wrong they overlap, and each one is a heavy
     * sap_processed_data scan. On staging (2026-08-06) that produced load average 16.77 on
     * 2 vCPUs with five concurrent queries of 87-130s, two deadlocked on LWLock, and an 80s cold
     * Trucking page.
     *
     * The queue starts each job only after the previous finishes, so at most one heavy query is
     * in flight however slow any single one turns out to be. Wall-clock warm-up is longer, which
     * is the right trade: nothing waits on the warmers, but the requests they were competing
     * with do have a user waiting.
     *
     * That only holds for a job that returns its promise. Shipping Performance, Trucking and Oil
     * Loss used to return void, so the queue could only space them 5s apart and all three ran on
     * into the jobs after them - on the dev host 2026-09-09 they were still running throughout
     * the heaviest job in the queue. All eight now return a promise, so every job here is
     * sequenced exactly and none overlap.
     *
     * Shipments (the most-opened page) is warmed first so a visitor after restart is
     * not competing with Shipping Performance. Shell (created_at + vessel_name) runs
     * before summary/OS. Shipping Performance follows the Shipments warmers.
     *
     * Ordering is by how likely a page is to be opened first, so the earliest visitor benefits
     * most. Nothing about what any warmer computes or returns changes.
     */
    void runWarmupJobsSequentially(
      [
        { name: 'Shipments list shell', run: () => startShipmentListShellCacheWarmer() },
        { name: 'Shipments summary', run: () => startShipmentSummaryCacheWarmer() },
        { name: 'Shipments outstanding qty', run: () => startShipmentOutstandingQtyCacheWarmer() },
        /**
         * Fourth, not last.
         *
         * It loads the *unfiltered* Shipments row sets and costs more than any single page, so it
         * used to sit at the end of the queue. Measured on the dev host 2026-09-09 that put it
         * 135s after the first job, and the three warmers ahead of it were fire-and-forget, so it
         * ran against all three at once: 25s for the shell scope, 206s for the hydrate scope.
         *
         * Moving it here starts it around 76s in and leaves it alone with the database. It stays
         * *behind* the summary and outstanding-qty warmers deliberately - those feed Section 1,
         * the first thing a visitor sees, whereas this one only decides whether a later
         * status-card click is answered from memory (single-digit ms) or from SQL (about 12s).
         * What moves back is the scoped toolbar warm (CPO / Bontang), which is a secondary
         * convenience.
         */
        {
          name: 'Shipments scope row sets',
          run: () => startShipmentRowSetScopeWarmer(),
          /**
           * The two scope loads took 206s and 25s on an idle dev host, and about 19 minutes when
           * the machine was also building. Anything short of that and the queue declares it
           * wedged and starts the next job on top of the heaviest query in the system.
           */
          timeoutMs: 30 * 60_000,
        },
        {
          name: 'Shipments scoped toolbar (plant×product)',
          run: () => startShipmentScopedToolbarCacheWarmer(),
        },
        { name: 'Shipping Performance', run: () => startShippingPerformanceCacheWarmer() },
        { name: 'Trucking summary', run: () => startTruckingListCacheWarmer() },
        // Reads the snapshot table into memory only. The SAP scan is refreshOilLossSnapshotIfNeeded
        // above, after qty_move, so this job does not compete with the warmers ahead of it.
        { name: 'Oil Loss', run: () => startOilLossCacheWarmer() },
      ],
      {
        // Let the app finish booting and serve any waiting request before we add DB load.
        initialDelayMs: 5_000,
        gapMs: 5_000,
      },
    );
  });
}

/*
 * Graceful shutdown (HA). In order: /health/ready turns 503 so the load balancer stops sending traffic; the scheduler lock is handed back so the other node leads at its next
 * attempt; after SHUTDOWN_DRAIN_MS (default 0) the listener closes and in-flight requests finish; the process exits when they are done or after SHUTDOWN_FORCE_MS (default 5000,
 * which must stay under `docker stop`'s 10 s). With ONE backend this is the old behaviour plus a short wait for requests already running.
 */
async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown()) return;
  beginShutdown();
  logger.info(`${signal} received, shutting down gracefully...`);
  SchedulerService.shutdown();
  stopShippingPerformanceCacheWarmer();
  await stopSchedulerLeaderElection();
  await stopCacheSyncListener();
  const drainMs = Math.max(0, parseInt(process.env.SHUTDOWN_DRAIN_MS || '0', 10) || 0);
  const forceMs = Math.max(1000, parseInt(process.env.SHUTDOWN_FORCE_MS || '5000', 10) || 5000);
  const force = setTimeout(() => process.exit(0), drainMs + forceMs);
  force.unref();
  setTimeout(() => {
    if (!httpServer) {
      process.exit(0);
      return;
    }
    httpServer.close(() => process.exit(0));
    httpServer.closeIdleConnections?.();
  }, drainMs);
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));

export default app;

