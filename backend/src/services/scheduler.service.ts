import fs from 'fs';
import * as cron from 'node-cron';
import { ExcelImportService } from './excelImport.service';
import logger from '../utils/logger';
import { FinanceMaterializedViewService } from './financeMaterializedView.service';
import { PipelineDailySummaryService } from './pipelineDailySummary.service';
import { runContractEtaReminderJob } from './contractEtaReminder.service';
import { runSapFolderAutoImportJob } from './sapFolderAutoImport.service';
import { runPoCreatorsAutoLoadJob } from './poCreators.service';
import { claimAutoImportCron, isClaimAutoImportEnabled, runClaimAutoImportJob } from './claimDataAutoImport.service';
import { isSchedulerEnabled, leaderOnly, onSchedulerLeaderStartup } from './schedulerLeader.service';

export interface ScheduledImport {
  id: string;
  name: string;
  schedule: string;
  isActive: boolean;
  lastRun?: Date;
  nextRun?: Date;
  config: any;
}

export class SchedulerService {
  private static tasks: Map<string, cron.ScheduledTask> = new Map();
  private static scheduledImports: ScheduledImport[] = [];
  
  /**
   * Initialize the scheduler service
   */
  static initialize(): void {
    if (!isSchedulerEnabled()) {
      logger.info('Scheduler service not started: SCHEDULER_ENABLED=false on this node');
      return;
    }
    logger.info('Initializing scheduler service...');

    // Create default scheduled imports for Logistics Overview
    this.createDefaultSchedules();
    
    // Start all active schedules
    this.startAllSchedules();

    // Independent cron (not part of the Excel-import ScheduledImport framework/admin UI).
    this.startContractEtaReminderCron();
    this.startSapFolderAutoImportCron();
    this.startDhmVesselSyncCron();
    this.startJpsSyncCron();
    this.startPoCreatorsAutoLoadCron();
    this.startClaimAutoImportCron();

    logger.info('Scheduler service initialized successfully');
  }

  /**
   * Claim Data from the folder SAP writes into (IT's share, read-only): the newest OSCLAIM file, imported as the outstanding snapshot when KLIP does
   * not have it yet. Off unless CLAIM_AUTO_IMPORT_ENABLED=true; CLAIM_AUTO_IMPORT_CRON overrides the 07:00 default. The refresh at 07:30 follows it.
   */
  private static startClaimAutoImportCron(): void {
    if (!isClaimAutoImportEnabled()) {
      logger.info('Claim Data auto-import cron is disabled (CLAIM_AUTO_IMPORT_ENABLED is not true)');
      return;
    }
    const schedule = claimAutoImportCron();
    cron.schedule(
      schedule,
      leaderOnly('claim data auto-import', async () => {
        await runClaimAutoImportJob();
      }),
      { timezone: 'Asia/Jakarta' },
    );
    logger.info(`Claim Data auto-import cron scheduled: ${schedule} (Asia/Jakarta)`);
  }

  /**
   * COD dashboard: PO -> SAP creator from the ME2N report that IT drops in the share's Original folder, next to the daily export.
   * Off unless PO_CREATORS_AUTO_LOAD_ENABLED=true. PO_CREATORS_AUTO_LOAD_CRON overrides the schedule; the default runs half an hour after
   * each tick of the SAP import (06:30 to 10:30), because the ME2N file is written right after the export. A file already loaded is
   * skipped by its hash, so the extra ticks cost one read.
   */
  private static startPoCreatorsAutoLoadCron(): void {
    if (String(process.env.PO_CREATORS_AUTO_LOAD_ENABLED || 'false').toLowerCase() !== 'true') {
      logger.info('PO creators auto-load cron is disabled (PO_CREATORS_AUTO_LOAD_ENABLED is not true)');
      return;
    }
    const schedule = process.env.PO_CREATORS_AUTO_LOAD_CRON || '30 6-10 * * *';
    cron.schedule(
      schedule,
      leaderOnly('po creators auto-load', async () => {
        await runPoCreatorsAutoLoadJob();
      }),
      { timezone: 'Asia/Jakarta' },
    );
    logger.info(`PO creators auto-load cron scheduled: ${schedule} (Asia/Jakarta)`);
  }

  /**
   * Daily email to Admins and to the Section Heads / Dept Heads of Logistics (see isEtaReminderRecipient) listing open contracts missing ETA
   * near their Cargo Readiness Date. Configurable via CONTRACT_ETA_REMINDER_ENABLED /
   * CONTRACT_ETA_REMINDER_CRON; defaults to 07:00 Asia/Jakarta.
   */
  private static startContractEtaReminderCron(): void {
    if (String(process.env.CONTRACT_ETA_REMINDER_ENABLED ?? 'true').toLowerCase() === 'false') {
      logger.info('Contract ETA reminder cron is disabled (CONTRACT_ETA_REMINDER_ENABLED=false)');
      return;
    }
    const schedule = process.env.CONTRACT_ETA_REMINDER_CRON || '0 7 * * *';
    cron.schedule(
      schedule,
      leaderOnly('contract ETA reminder', async () => {
        await runContractEtaReminderJob();
      }),
      { timezone: 'Asia/Jakarta' },
    );
    logger.info(`Contract ETA reminder cron scheduled: ${schedule} (Asia/Jakarta)`);
  }

  /**
   * Daily MASTER v2 import from the Synology SAP folder (independent of logistics_overview Excel
   * jobs). Defaults to 06:00 Asia/Jakarta; disabled unless SAP_AUTO_IMPORT_ENABLED=true. Safe to
   * overlap the Contract ETA reminder cron.
   *
   * The folder is IT's, not ours, and it moves: it is `SAP_AUTO_IMPORT_ROOT` plus an Original /
   * Success / Failed subfolder, resolved case-insensitively (see sapAutoImportPaths).
   */
  private static startSapFolderAutoImportCron(): void {
    /*
     * An import still 'processing' when this process starts cannot be running: imports run inside this process, and it has just
     * started. Mark it failed now instead of leaving it to block the daily run and the Daily Planning / WB uploads. Runs whether
     * or not the cron is enabled - manual uploads are blocked by the same row.
     */
    // 1 minute, not 10: on 2026-10-08 the backend was killed (container memory cap) and restarted within minutes of an import
    // starting, so a 10-minute limit left the dead import 'processing' - and the page counting elapsed time - until it was cancelled.
    //
    // With TWO backends that reasoning breaks: an upload can be running on the OTHER node when this one restarts or takes the lead, and it would be failed as "interrupted".
    // So it runs on the leader only, and SAP_STARTUP_STALE_MINUTES raises the limit (default 1, the single-backend behaviour; set it above the longest import, e.g. 30, when
    // two backends run). The folder-run bookkeeping that follows it is not about one process, so it moves with it.
    onSchedulerLeaderStartup('SAP import recovery', async () => {
      const minutes = Math.max(1, parseInt(process.env.SAP_STARTUP_STALE_MINUTES || '1', 10) || 1);
      const { failStaleSapImports } = await import('./sapImportRecovery.service');
      await failStaleSapImports({ olderThanMinutes: minutes, reason: 'Import interrupted by a backend restart. Upload the file again.' });
      const { closeRunsInterruptedByRestart } = await import('./sapFolderAutoImport.service');
      await closeRunsInterruptedByRestart();
    });

    if (String(process.env.SAP_AUTO_IMPORT_ENABLED || 'false').toLowerCase() !== 'true') {
      logger.info('SAP folder auto-import cron is disabled (SAP_AUTO_IMPORT_ENABLED is not true)');
      return;
    }
    const schedule = process.env.SAP_AUTO_IMPORT_CRON || '0 6 * * *';
    cron.schedule(
      schedule,
      leaderOnly('SAP folder auto-import', async () => {
        await runSapFolderAutoImportJob();
      }),
      { timezone: 'Asia/Jakarta' },
    );
    logger.info(`SAP folder auto-import cron scheduled: ${schedule} (Asia/Jakarta)`);

    /*
     * Prove the share is actually reachable NOW, not at 06:00 tomorrow.
     *
     * On 2026-09-24 production ran for hours with no daily import because the backend had been
     * recreated without `-f docker-compose.backend.sap-share.yml`, so /mnt/sap-import did not
     * exist - and separately because .env still pointed at a host path that had been renamed.
     * Neither produced any output at all: the only signal was a log line the next morning, long
     * after anyone was looking. A deploy that drops the mount now says so within seconds.
     *
     * Deliberately a read, not ensureSapAutoImportFolders(): the share is mounted read-only, and
     * a scheduler must not try to create anything on someone else's folder at boot.
     */
    void import('../utils/sapAutoImportPaths').then(({ sapAutoImportOriginalDir }) => {
      const original = sapAutoImportOriginalDir();
      if (fs.existsSync(original)) {
        logger.info('SAP folder auto-import source folder is reachable', { original });
        return;
      }
      logger.error('SAP folder auto-import source folder is NOT reachable - nothing will import', {
        original,
        root: process.env.SAP_AUTO_IMPORT_ROOT || '(default)',
        hint: 'Is the backend running with -f docker-compose.backend.sap-share.yml, and does KLIP_SAP_IMPORT_MOUNT point at a path that exists on the host?',
      });
    }).catch(() => {
      // A failed check must never stop the scheduler; the cron still runs and logs its own scan.
    });
  }

  /**
   * Incremental DHM replica pull. Off unless DHM_ENABLED=true and keys are set.
   */
  private static startDhmVesselSyncCron(): void {
    void import('../dhm').then(({ isDhmEnabled, dhmSyncCron, pushUnlinkedSapVessels, retryDhmPushes, syncDhmMasters, syncDhmVessels }) => {
      if (!isDhmEnabled()) {
        logger.info('DHM sync cron is disabled (DHM_ENABLED is not true)');
        return;
      }
      const schedule = dhmSyncCron();
      cron.schedule(
        schedule,
        leaderOnly('DHM sync', async () => {
          await syncDhmVessels();
          await syncDhmMasters();
          // After the pull, so a master DHM changed meanwhile is already here when KLIP pushes its own copy again.
          // A failed retry is recorded on the row; it must never stop the cron.
          await retryDhmPushes({ onlyDue: true }).catch((error) =>
            logger.warn('DHM push retry failed', { error: error instanceof Error ? error.message : String(error) }),
          );
          // The vessels KLIP registered from SAP names since the last tick (DHM answers "same name" with the record it holds, and KLIP links it).
          await pushUnlinkedSapVessels().catch((error) =>
            logger.warn('DHM push of SAP-registered vessels failed', { error: error instanceof Error ? error.message : String(error) }),
          );
        }),
        { timezone: 'Asia/Jakarta' },
      );
      logger.info(`DHM sync cron scheduled: ${schedule} (Asia/Jakarta)`);
    }).catch((error) => {
      logger.warn('DHM sync cron not started', { error });
    });
  }
  
  /**
   * Outbound Jetty Planning System sync: submit newly eligible STOs, then poll for the operator's
   * decision. Off unless JPS_ENABLED=true and the base URL and API key are set.
   *
   * The sweep also runs right after a SAP import and after a shipment is saved, so this cron is the
   * safety net rather than the main path - a user who has just filled in ATC Loading or the
   * discharge ETA should not wait for the next tick to see a jetty status.
   */
  private static startJpsSyncCron(): void {
    void import('../jps').then(({ isJpsEnabled, jpsRetryFailed, jpsSweepCron, runJpsSync }) => {
      if (!isJpsEnabled()) {
        logger.info('JPS sync cron is disabled (JPS_ENABLED is not true)');
        return;
      }
      const schedule = jpsSweepCron();
      cron.schedule(
        schedule,
        leaderOnly('JPS sync', async () => {
          await runJpsSync('cron');
        }),
        { timezone: 'Asia/Jakarta' },
      );
      logger.info(`JPS sync cron scheduled: ${schedule} (Asia/Jakarta)`);
      // Loud on purpose: retrying rejected submissions is a temporary testing mode, and the one
      // way it goes wrong is being left on and forgotten.
      if (jpsRetryFailed()) {
        logger.warn('JPS retry of REJECTED submissions is ON (JPS_RETRY_FAILED=true) - testing only');
      }
    }).catch((error) => {
      logger.warn('JPS sync cron not started', { error });
    });
  }

  /**
   * Create default scheduled imports
   */
  private static createDefaultSchedules(): void {
    const defaultSchedules: Omit<ScheduledImport, 'id'>[] = [
      {
        name: 'Logistics Overview - Morning Import',
        schedule: '0 8 * * *', // 8:00 AM JKT time (UTC+7)
        isActive: true,
        config: {
          type: 'logistics_overview',
          description: 'Daily morning import of Logistics Overview data'
        }
      },
      {
        name: 'Logistics Overview - Afternoon Import',
        schedule: '0 13 * * *', // 1:00 PM JKT time (UTC+7)
        isActive: true,
        config: {
          type: 'logistics_overview',
          description: 'Daily afternoon import of Logistics Overview data'
        }
      },
      {
        name: 'Logistics Overview - Evening Import',
        schedule: '0 17 * * *', // 5:00 PM JKT time (UTC+7)
        isActive: true,
        config: {
          type: 'logistics_overview',
          description: 'Daily evening import of Logistics Overview data'
        }
      },
      {
        name: 'Pipeline Daily Summary Refresh',
        schedule: '0 6 * * *', // 6:00 AM JKT — pre-aggregate Trucking + Shipments pipeline cards
        isActive: true,
        config: {
          type: 'pipeline_daily_summary',
          description: 'Refresh trucking/shipment pipeline daily summary tables'
        }
      },
      {
        name: 'Pre-Planned Groups Nightly Rebuild',
        schedule: '30 6 * * *', // 6:30 AM JKT — after pipeline snapshots
        isActive: true,
        config: {
          type: 'pre_planned_rebuild',
          description: 'Recompute suggested vessel groups for Unplanned contracts'
        }
      }
    ];
    
    defaultSchedules.forEach(schedule => {
      const id = this.generateId();
      this.scheduledImports.push({
        id,
        ...schedule
      });
    });
  }
  
  /**
   * Start all active schedules
   */
  private static startAllSchedules(): void {
    this.scheduledImports.forEach(importSchedule => {
      if (importSchedule.isActive) {
        this.startSchedule(importSchedule);
      }
    });
  }
  
  /**
   * Start a specific schedule
   */
  static startSchedule(importSchedule: ScheduledImport): void {
    try {
      // Stop existing task if it exists
      this.stopSchedule(importSchedule.id);
      
      // Create new cron task
      const task = cron.schedule(importSchedule.schedule, leaderOnly(importSchedule.name, async () => {
        await this.executeScheduledImport(importSchedule);
      }), {
        scheduled: false,
        timezone: 'Asia/Jakarta' // JKT timezone
      });
      
      // Store the task
      this.tasks.set(importSchedule.id, task);
      
      // Calculate next run time
      const nextRun = this.calculateNextRun(importSchedule.schedule);
      importSchedule.nextRun = nextRun;
      
      // Start the task
      task.start();
      
      logger.info(`Started schedule: ${importSchedule.name}`, {
        scheduleId: importSchedule.id,
        schedule: importSchedule.schedule,
        nextRun: nextRun?.toISOString()
      });
      
    } catch (error) {
      logger.error(`Failed to start schedule: ${importSchedule.name}`, error);
    }
  }
  
  /**
   * Stop a specific schedule
   */
  static stopSchedule(scheduleId: string): void {
    const task = this.tasks.get(scheduleId);
    if (task) {
      task.stop();
      this.tasks.delete(scheduleId);
      
      const importSchedule = this.scheduledImports.find(s => s.id === scheduleId);
      if (importSchedule) {
        importSchedule.nextRun = undefined;
        logger.info(`Stopped schedule: ${importSchedule.name}`);
      }
    }
  }
  
  /**
   * Execute a scheduled import
   */
  private static async executeScheduledImport(importSchedule: ScheduledImport): Promise<void> {
    const startTime = new Date();
    
    try {
      logger.info(`Executing scheduled import: ${importSchedule.name}`, {
        scheduleId: importSchedule.id,
        startTime: startTime.toISOString()
      });
      
      let result;
      
      switch (importSchedule.config.type) {
        case 'logistics_overview':
          result = await ExcelImportService.importLogisticsOverview();
          break;
        case 'pipeline_daily_summary':
          await PipelineDailySummaryService.refreshAll();
          await import('./contractQtyMoveSnapshot.service').then(({ ContractQtyMoveSnapshotService }) =>
            ContractQtyMoveSnapshotService.refreshAll(),
          );
          await import('./contractStoAggSnapshot.service').then(({ ContractStoAggSnapshotService }) =>
            ContractStoAggSnapshotService.refreshAll(),
          );
          await import('./contractLatestSpdSnapshot.service').then(({ ContractLatestSpdSnapshotService }) =>
            ContractLatestSpdSnapshotService.refreshAll(),
          );
          await import('./b2bEndingChildSnapshot.service').then(({ B2bEndingChildSnapshotService }) =>
            B2bEndingChildSnapshotService.refreshAll(),
          );
          result = { success: true, totalRecords: 0, processedRecords: 0, failedRecords: 0 };
          break;
        case 'pre_planned_rebuild':
          await import('./prePlannedGroup.service').then(({ rebuildPrePlannedGroups }) =>
            rebuildPrePlannedGroups('nightly-cron'),
          );
          result = { success: true, totalRecords: 0, processedRecords: 0, failedRecords: 0 };
          break;
        default:
          throw new Error(`Unknown import type: ${importSchedule.config.type}`);
      }
      
      const endTime = new Date();
      const duration = endTime.getTime() - startTime.getTime();
      
      // Update last run time
      importSchedule.lastRun = startTime;
      
      // Calculate next run time
      importSchedule.nextRun = this.calculateNextRun(importSchedule.schedule);
      
      logger.info(`Scheduled import completed: ${importSchedule.name}`, {
        scheduleId: importSchedule.id,
        duration: `${duration}ms`,
        result: {
          success: result.success,
          totalRecords: result.totalRecords,
          processedRecords: result.processedRecords,
          failedRecords: result.failedRecords
        }
      });

      // Keep finance MV in sync with new SAP rows without blocking the scheduler.
      setImmediate(() => {
        FinanceMaterializedViewService.refreshContractPaymentDates().catch(() => {});
        PipelineDailySummaryService.refreshAll().catch(() => {});
        import('./contractQtyMoveSnapshot.service')
          .then(({ ContractQtyMoveSnapshotService }) => ContractQtyMoveSnapshotService.refreshAll())
          .catch(() => {});
        import('./contractStoAggSnapshot.service')
          .then(({ ContractStoAggSnapshotService }) => ContractStoAggSnapshotService.refreshAll())
          .catch(() => {});
        import('./contractLatestSpdSnapshot.service')
          .then(({ ContractLatestSpdSnapshotService }) => ContractLatestSpdSnapshotService.refreshAll())
          .catch(() => {});
        import('./b2bEndingChildSnapshot.service')
          .then(({ B2bEndingChildSnapshotService }) => B2bEndingChildSnapshotService.refreshAll())
          .catch(() => {});
      });
      
    } catch (error) {
      const endTime = new Date();
      const duration = endTime.getTime() - startTime.getTime();
      
      logger.error(`Scheduled import failed: ${importSchedule.name}`, {
        scheduleId: importSchedule.id,
        duration: `${duration}ms`,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      
      // Update last run time even on failure
      importSchedule.lastRun = startTime;
    }
  }
  
  /**
   * Get all scheduled imports
   */
  static getScheduledImports(): ScheduledImport[] {
    return this.scheduledImports.map(importSchedule => ({
      ...importSchedule,
      nextRun: this.calculateNextRun(importSchedule.schedule)
    }));
  }
  
  /**
   * Get a specific scheduled import
   */
  static getScheduledImport(scheduleId: string): ScheduledImport | undefined {
    const importSchedule = this.scheduledImports.find(s => s.id === scheduleId);
    if (importSchedule) {
      return {
        ...importSchedule,
        nextRun: this.calculateNextRun(importSchedule.schedule)
      };
    }
    return undefined;
  }
  
  /**
   * Update a scheduled import
   */
  static updateScheduledImport(scheduleId: string, updates: Partial<ScheduledImport>): boolean {
    const index = this.scheduledImports.findIndex(s => s.id === scheduleId);
    if (index === -1) {
      return false;
    }
    
    const importSchedule = this.scheduledImports[index];
    const updatedSchedule = { ...importSchedule, ...updates };
    
    // Stop existing task
    this.stopSchedule(scheduleId);
    
    // Update the schedule
    this.scheduledImports[index] = updatedSchedule;
    
    // Start new task if active
    if (updatedSchedule.isActive) {
      this.startSchedule(updatedSchedule);
    }
    
    logger.info(`Updated scheduled import: ${updatedSchedule.name}`, {
      scheduleId,
      updates
    });
    
    return true;
  }
  
  /**
   * Delete a scheduled import
   */
  static deleteScheduledImport(scheduleId: string): boolean {
    const index = this.scheduledImports.findIndex(s => s.id === scheduleId);
    if (index === -1) {
      return false;
    }
    
    const importSchedule = this.scheduledImports[index];
    
    // Stop the task
    this.stopSchedule(scheduleId);
    
    // Remove from array
    this.scheduledImports.splice(index, 1);
    
    logger.info(`Deleted scheduled import: ${importSchedule.name}`, {
      scheduleId
    });
    
    return true;
  }
  
  /**
   * Execute a scheduled import manually
   */
  static async executeScheduledImportManually(scheduleId: string): Promise<any> {
    const importSchedule = this.scheduledImports.find(s => s.id === scheduleId);
    if (!importSchedule) {
      throw new Error(`Scheduled import not found: ${scheduleId}`);
    }
    
    logger.info(`Manually executing scheduled import: ${importSchedule.name}`, {
      scheduleId
    });
    
    await this.executeScheduledImport(importSchedule);
    
    return {
      success: true,
      message: `Scheduled import executed successfully: ${importSchedule.name}`
    };
  }
  
  /**
   * Calculate next run time for a cron expression
   */
  private static calculateNextRun(cronExpression: string): Date | undefined {
    try {
      // This is a simplified calculation - in production, you might want to use a more robust library
      const now = new Date();
      const nextRun = new Date(now.getTime() + 24 * 60 * 60 * 1000); // Default to next day
      
      // For daily schedules, calculate the next occurrence
      if (cronExpression.includes('* * *')) {
        const parts = cronExpression.split(' ');
        if (parts.length >= 2) {
          const hour = parseInt(parts[1]);
          const minute = parseInt(parts[0]);
          
          if (!isNaN(hour) && !isNaN(minute)) {
            const nextRun = new Date();
            nextRun.setHours(hour, minute, 0, 0);
            
            // If the time has passed today, schedule for tomorrow
            if (nextRun <= now) {
              nextRun.setDate(nextRun.getDate() + 1);
            }
            
            return nextRun;
          }
        }
      }
      
      return nextRun;
    } catch (error) {
      logger.warn('Failed to calculate next run time:', error);
      return undefined;
    }
  }
  
  /**
   * Generate a unique ID
   */
  private static generateId(): string {
    return `schedule_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
  
  /**
   * Shutdown the scheduler service
   */
  static shutdown(): void {
    logger.info('Shutting down scheduler service...');
    
    // Stop all tasks
    this.tasks.forEach((task, scheduleId) => {
      task.stop();
      logger.info(`Stopped schedule: ${scheduleId}`);
    });
    
    this.tasks.clear();
    logger.info('Scheduler service shutdown complete');
  }
}
