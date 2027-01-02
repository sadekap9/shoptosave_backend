import express from 'express';
import Joi from 'joi';
import * as settingsController from '../controller/settings/settings.controller.js';
import authMiddleware, { authorizeRole } from '../middlewares/verifyMiddleware.js';
import { validate } from '../middlewares/validate.middleware.js';

const router = express.Router();

const optionalUrl = Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500).allow('', null).optional();

export const updateSocialLinksSchema = Joi.object({
    facebook: optionalUrl,
    twitter: optionalUrl,
    instagram: optionalUrl,
    youtube: optionalUrl,
    linkedin: optionalUrl,
    telegram: optionalUrl,
    phone: Joi.string().trim().max(30).allow('', null).optional(),
    email: Joi.string().trim().email().max(150).allow('', null).optional(),
    website: optionalUrl
});

// Public endpoint for website footer
router.get('/social-links', settingsController.getSocialLinks);

// Admin endpoints
router.get('/admin/social-links', authMiddleware, authorizeRole([1, 2]), settingsController.getSocialLinks);
router.put('/admin/social-links', authMiddleware, authorizeRole([1, 2]), validate(updateSocialLinksSchema), settingsController.updateSocialLinks);

export default router;
