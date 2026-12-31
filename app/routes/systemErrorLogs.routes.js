import express from 'express';
import * as systemErrorLogsController from '../controller/admin/systemErrorLogs.controller.js';
import authMiddleware, { authorizeRole } from '../middlewares/verifyMiddleware.js';
import { validateQuery, validateParams } from '../middlewares/validate.middleware.js';
import { listSystemErrorLogsSchema, systemErrorLogIdParamSchema } from '../validations/systemErrorLogs.validation.js';

const router = express.Router();

// Stats route must come before /:id
router.get(
    '/stats',
    authMiddleware,
    authorizeRole([1, 2]),
    systemErrorLogsController.getSystemErrorLogsStats
);

router.get(
    '/',
    authMiddleware,
    authorizeRole([1, 2]),
    validateQuery(listSystemErrorLogsSchema),
    systemErrorLogsController.getSystemErrorLogs
);

router.get(
    '/:id',
    authMiddleware,
    authorizeRole([1, 2]),
    validateParams(systemErrorLogIdParamSchema),
    systemErrorLogsController.getSystemErrorLogById
);

export default router;
