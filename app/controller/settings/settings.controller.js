import * as settingsService from '../../services/settings/settings.service.js';
import logger from '../../utils/logger.js';

export const getSocialLinks = async (req, res) => {
    try {
        const response = await settingsService.getSocialLinksService();
        return res.status(response.statusCode).json({
            success: true,
            errors: [],
            result: {
                message: response.message,
                data: response.data
            }
        });
    } catch (error) {
        logger.error('GetSocialLinks Error', { error: error.message });
        return res.status(500).json({
            success: false,
            errors: [{ message: 'Internal server error' }],
            result: {}
        });
    }
};

export const updateSocialLinks = async (req, res) => {
    try {
        const response = await settingsService.updateSocialLinksService(req.validatedData || req.body);
        return res.status(response.statusCode).json({
            success: true,
            errors: [],
            result: {
                message: 'Social media links updated successfully',
                data: response.data
            }
        });
    } catch (error) {
        logger.error('UpdateSocialLinks Error', { error: error.message });
        return res.status(500).json({
            success: false,
            errors: [{ message: 'Internal server error' }],
            result: {}
        });
    }
};
