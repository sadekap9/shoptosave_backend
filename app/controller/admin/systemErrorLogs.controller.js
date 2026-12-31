import * as systemErrorLogsService from '../../services/admin/systemErrorLogs.service.js';
import logger from '../../utils/logger.js';

export const getSystemErrorLogs = async (req, res) => {
    try {
        const result = await systemErrorLogsService.getSystemErrorLogsService(req.validatedQuery || req.query);
        return res.status(result.statusCode).json({
            success: result.success,
            errors: [],
            result: {
                message: result.message,
                data: result.data,
                pagination: result.pagination
            }
        });
    } catch (error) {
        logger.error('[SystemErrorLogs Controller] Error in getSystemErrorLogs', { error: error.message });
        return res.status(500).json({
            success: false,
            errors: [{ message: error.message || 'Internal server error' }],
            result: {}
        });
    }
};

export const getSystemErrorLogById = async (req, res) => {
    try {
        const { id } = req.validatedParams || req.params;
        const result = await systemErrorLogsService.getSystemErrorLogByIdService(id);

        if (!result.success) {
            return res.status(result.statusCode).json({
                success: false,
                errors: [{ message: result.message }],
                result: {}
            });
        }

        return res.status(result.statusCode).json({
            success: true,
            errors: [],
            result: {
                message: result.message,
                data: result.data
            }
        });
    } catch (error) {
        logger.error('[SystemErrorLogs Controller] Error in getSystemErrorLogById', { error: error.message });
        return res.status(500).json({
            success: false,
            errors: [{ message: error.message || 'Internal server error' }],
            result: {}
        });
    }
};

export const getSystemErrorLogsStats = async (req, res) => {
    try {
        const result = await systemErrorLogsService.getSystemErrorLogsStatsService();
        return res.status(result.statusCode).json({
            success: true,
            errors: [],
            result: {
                message: result.message,
                data: result.data
            }
        });
    } catch (error) {
        logger.error('[SystemErrorLogs Controller] Error in getSystemErrorLogsStats', { error: error.message });
        return res.status(500).json({
            success: false,
            errors: [{ message: error.message || 'Internal server error' }],
            result: {}
        });
    }
};
