import cron from 'node-cron';
import { syncCategoriesWithWoohoo, syncProductsWithWoohoo } from '../services/categories/categories.service.js';
import { refreshWoohooToken } from '../services/categories/woohooAuth.service.js';
import { logSystemError } from '../utils/errorLogger.js';
import logger from '../utils/logger.js';

/**
 * Scheduled Tasks (Cron Jobs)
 */
export const initCronJobs = () => {
    // 1. Sync Categories with Woohoo every day at 3:00 AM
    // Schedule: '0 3 * * *'
    // For testing/development, you can use '0 0 * * *' (Every midnight) or '*/10 * * * *' (Every 10 mins)
    cron.schedule('0 3 * * *', async () => {
        logger.info('Starting Scheduled Category Sync');
        try {
            const result = await syncCategoriesWithWoohoo();
            logger.info('Scheduled Sync Completed Successfully', result);
        } catch (error) {
            logger.error('Scheduled Sync Failed', { error: error.message });
            void logSystemError({ errorType: 'CRON_ERROR', module: 'cron', errorMessage: `Scheduled Category Sync Failed: ${error.message}`, error, statusCode: 500 });
        }
    });

    // 2. Sync Products with Woohoo every 1st of the month at 4:00 AM
    // Schedule: '0 4 1 * *'
    cron.schedule('0 4 1 * *', async () => {
        logger.info('Starting Scheduled Monthly Product Sync');
        try {
            const result = await syncProductsWithWoohoo();
            logger.info('Scheduled Product Sync Completed', result);
        } catch (error) {
            logger.error('Scheduled Product Sync Failed', { error: error.message });
            void logSystemError({ errorType: 'CRON_ERROR', module: 'cron', errorMessage: `Scheduled Product Sync Failed: ${error.message}`, error, statusCode: 500 });
        }
    });

    // 3. Force-refresh Woohoo Bearer Token every hour
    cron.schedule('0 * * * *', async () => {
        logger.info('Starting Scheduled Woohoo Token Refresh');
        try {
            await refreshWoohooToken();
            logger.info('Scheduled Woohoo Token Refresh Completed Successfully');
        } catch (error) {
            logger.error('Scheduled Woohoo Token Refresh Failed', { error: error.message });
            void logSystemError({ errorType: 'CRON_ERROR', module: 'cron', errorMessage: `Scheduled Woohoo Token Refresh Failed: ${error.message}`, error, statusCode: 500 });
        }
    });

    // 4. Background Pending Order Resolver (Runs every 30 seconds)
    cron.schedule('*/30 * * * * *', async () => {
        try {
            const { resolvePendingOrdersService } = await import('../services/orders/orders.service.js');
            await resolvePendingOrdersService();
        } catch (error) {
            logger.error('[Cron Resolver] Background Pending Order Resolution Failed', { error: error.message });
            void logSystemError({ errorType: 'CRON_ERROR', module: 'cron', errorMessage: `Background Pending Order Resolution Failed: ${error.message}`, error, statusCode: 500 });
        }
    });

    logger.info('Cron Jobs initialized.');
};
