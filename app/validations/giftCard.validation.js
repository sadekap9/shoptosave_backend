import Joi from 'joi';

const categoryIdsSchema = Joi.alternatives().try(
    Joi.array().items(Joi.number().integer().positive()).min(1),
    Joi.string().trim().min(1)
);

export const createGiftCardSchema = Joi.object({
    store_id: Joi.number().integer().positive().required().messages({
        'number.base': 'Store ID must be a number',
        'number.integer': 'Store ID must be an integer',
        'number.positive': 'Store ID must be positive',
        'any.required': 'Store ID is required'
    }),
    sku: Joi.string().trim().max(100).required().messages({
        'string.empty': 'SKU is required',
        'any.required': 'SKU is required',
        'string.max': 'SKU cannot exceed 100 characters'
    }),
    category_id: Joi.number().integer().positive().optional().messages({
        'number.base': 'Category ID must be a number',
        'number.integer': 'Category ID must be an integer',
        'number.positive': 'Category ID must be positive'
    }),
    category_ids: categoryIdsSchema.optional(),
    status: Joi.alternatives().try(
        Joi.number().integer().valid(0, 1),
        Joi.boolean()
    ).default(1).optional().messages({
        'any.only': 'Status must be 0, 1, true or false'
    })
}).or('category_id', 'category_ids').messages({
    'object.missing': 'At least one Category ID is required'
});

export const updateGiftCardSchema = Joi.object({
    store_id: Joi.number().integer().positive().optional().messages({
        'number.base': 'Store ID must be a number'
    }),
    sku: Joi.string().trim().max(100).optional().messages({
        'string.max': 'SKU cannot exceed 100 characters'
    }),
    gift_card_name: Joi.string().trim().min(1).max(255).optional().messages({
        'string.empty': 'Gift card name cannot be empty',
        'string.max': 'Gift card name cannot exceed 255 characters'
    }),
    category_id: Joi.number().integer().positive().optional().messages({
        'number.base': 'Category ID must be a number'
    }),
    category_ids: categoryIdsSchema.optional(),
    status: Joi.alternatives().try(
        Joi.number().integer().valid(0, 1),
        Joi.boolean()
    ).optional().messages({
        'any.only': 'Status must be 0, 1, true or false'
    })
});

export const giftCardIdParamSchema = Joi.object({
    id: Joi.number().integer().positive().required().messages({
        'number.base': 'Gift Card ID must be numeric',
        'number.integer': 'Gift Card ID must be an integer',
        'number.positive': 'Gift Card ID must be a positive number',
        'any.required': 'Gift Card ID is required'
    })
});


