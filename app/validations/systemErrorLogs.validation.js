import Joi from 'joi';

export const listSystemErrorLogsSchema = Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    search: Joi.string().trim().max(200).allow('').optional(),
    error_type: Joi.string().trim().max(100).allow('').optional(),
    module: Joi.string().trim().max(100).allow('').optional(),
    status_code: Joi.number().integer().min(100).max(599).optional(),
    user_id: Joi.number().integer().min(1).optional(),
    start_date: Joi.string().trim().max(32).optional(),
    end_date: Joi.string().trim().max(32).optional()
});

export const systemErrorLogIdParamSchema = Joi.object({
    id: Joi.number().integer().positive().required().messages({
        'number.base': 'Error log ID must be numeric',
        'number.integer': 'Error log ID must be an integer',
        'number.positive': 'Error log ID must be a positive number',
        'any.required': 'Error log ID is required'
    })
});
