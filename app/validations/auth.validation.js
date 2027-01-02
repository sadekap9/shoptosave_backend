import Joi from 'joi';

export const requestOTPSchema = Joi.object({
    phone: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Phone number must be at least 10 digits long',
            'string.max': 'Phone number must be at most 15 digits long'
        }),
    mobile: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Mobile number must be at least 10 digits long',
            'string.max': 'Mobile number must be at most 15 digits long'
        })
}).or('phone', 'mobile').messages({
    'object.missing': 'Either phone or mobile number is required'
});

export const verifyOTPSchema = Joi.object({
    phone: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Phone number must be at least 10 digits long'
        }),
    mobile: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Mobile number must be at least 10 digits long'
        }),
    otp: Joi.string()
        .length(4)
        .required()
        .messages({
            'string.empty': 'OTP is required',
            'any.required': 'OTP is required',
            'string.length': 'OTP must be exactly 4 digits'
        }),
    platform: Joi.string().valid('w', 'a', 'i').optional(),
    device_token: Joi.string().optional()
}).or('phone', 'mobile').messages({
    'object.missing': 'Either phone or mobile number is required'
});

export const resendOTPSchema = Joi.object({
    phone: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Phone number must be at least 10 digits long',
            'string.max': 'Phone number must be at most 15 digits long'
        }),
    mobile: Joi.string()
        .min(10)
        .max(15)
        .optional()
        .messages({
            'string.min': 'Mobile number must be at least 10 digits long',
            'string.max': 'Mobile number must be at most 15 digits long'
        })
}).or('phone', 'mobile').messages({
    'object.missing': 'Either phone or mobile number is required'
});

export const startAuthSchema = Joi.object({
    mobile: Joi.string()
        .min(10)
        .max(15)
        .required()
        .messages({
            'string.empty': 'Mobile number is required',
            'any.required': 'Mobile number is required',
            'string.min': 'Mobile number must be at least 10 digits long',
            'string.max': 'Mobile number must be at most 15 digits long'
        })
});

export const verifyGeneratedPinSchema = Joi.object({
    mobile: Joi.string()
        .min(10)
        .max(15)
        .required()
        .messages({
            'string.empty': 'Mobile number is required',
            'any.required': 'Mobile number is required',
            'string.min': 'Mobile number must be at least 10 digits long'
        }),
    pin: Joi.string()
        .min(4)
        .max(10)
        .required()
        .messages({
            'string.empty': 'PIN is required',
            'any.required': 'PIN is required',
            'string.min': 'PIN must be at least 4 digits long',
            'string.max': 'PIN must be at most 10 digits long'
        })
});

export const createPinSchema = Joi.object({
    mobile: Joi.string()
        .min(10)
        .max(15)
        .required()
        .messages({
            'string.empty': 'Mobile number is required',
            'any.required': 'Mobile number is required',
            'string.min': 'Mobile number must be at least 10 digits long'
        }),
    pin: Joi.string()
        .length(4)
        .pattern(/^\d+$/)
        .required()
        .messages({
            'string.empty': 'PIN is required',
            'any.required': 'PIN is required',
            'string.length': 'PIN must be exactly 4 digits long',
            'string.pattern.base': 'PIN must contain only digits'
        }),
    confirmPin: Joi.string()
        .length(4)
        .pattern(/^\d+$/)
        .required()
        .messages({
            'string.empty': 'Confirm PIN is required',
            'any.required': 'Confirm PIN is required',
            'string.length': 'Confirm PIN must be exactly 4 digits long',
            'string.pattern.base': 'Confirm PIN must contain only digits'
        })
});

export const loginPinSchema = Joi.object({
    mobile: Joi.string()
        .min(10)
        .max(15)
        .required()
        .messages({
            'string.empty': 'Mobile number is required',
            'any.required': 'Mobile number is required',
            'string.min': 'Mobile number must be at least 10 digits long'
        }),
    pin: Joi.string()
        .min(4)
        .max(10)
        .required()
        .messages({
            'string.empty': 'PIN is required',
            'any.required': 'PIN is required',
            'string.min': 'PIN must be at least 4 digits long',
            'string.max': 'PIN must be at most 10 digits long'
        })
});

export const adminRegisterSchema = Joi.object({
    name: Joi.string().max(20).optional(),
    email: Joi.string().email().max(50).required().messages({
        'string.empty': 'Email is required',
        'any.required': 'Email is required',
        'string.email': 'Please enter a valid email address',
        'string.max': 'Email must be at most 50 characters long'
    }),
    password: Joi.string().min(6).max(255).required().messages({
        'string.empty': 'Password is required',
        'any.required': 'Password is required',
        'string.min': 'Password must be at least 6 characters long',
        'string.max': 'Password must be at most 255 characters long'
    }),
    phone: Joi.string().max(15).min(10).optional(),
    role: Joi.number().valid(1, 2).optional()
});

export const adminLoginSchema = Joi.object({
    email: Joi.string().email().required().messages({
        'string.empty': 'Email is required',
        'any.required': 'Email is required',
        'string.email': 'Please enter a valid email address'
    }),
    password: Joi.string().required().messages({
        'string.empty': 'Password is required',
        'any.required': 'Password is required'
    })
});

export const adminVerifyOtpSchema = Joi.object({
    email: Joi.string().email().required().messages({
        'string.empty': 'Email is required',
        'any.required': 'Email is required',
        'string.email': 'Please enter a valid email address'
    }),
    otp: Joi.string().trim().pattern(/^\d{4,6}$/).required().messages({
        'string.empty': 'OTP is required',
        'any.required': 'OTP is required',
        'string.pattern.base': 'OTP must be 4 to 6 digits'
    })
});

export const adminResendOtpSchema = Joi.object({
    email: Joi.string().email().required().messages({
        'string.empty': 'Email is required',
        'any.required': 'Email is required',
        'string.email': 'Please enter a valid email address'
    })
});

export const forgotPinSchema = Joi.object({
    identifier: Joi.string()
        .required()
        .messages({
            'string.empty': 'Identifier is required',
            'any.required': 'Identifier is required'
        })
});

export const forgotPinVerifyOTPSchema = Joi.object({
    identifier: Joi.string()
        .required()
        .messages({
            'string.empty': 'Identifier is required',
            'any.required': 'Identifier is required'
        }),
    otp: Joi.string()
        .length(6)
        .pattern(/^\d+$/)
        .required()
        .messages({
            'string.empty': 'OTP is required',
            'any.required': 'OTP is required',
            'string.length': 'OTP must be exactly 6 digits long',
            'string.pattern.base': 'OTP must contain only digits'
        })
});

export const forgotPinResetSchema = Joi.object({
    identifier: Joi.string()
        .required()
        .messages({
            'string.empty': 'Identifier is required',
            'any.required': 'Identifier is required'
        }),
    pin: Joi.string()
        .length(4)
        .pattern(/^\d+$/)
        .required()
        .messages({
            'string.empty': 'PIN is required',
            'any.required': 'PIN is required',
            'string.length': 'PIN must be exactly 4 digits long',
            'string.pattern.base': 'PIN must contain only digits'
        }),
    confirmPin: Joi.string()
        .length(4)
        .pattern(/^\d+$/)
        .required()
        .messages({
            'string.empty': 'Confirm PIN is required',
            'any.required': 'Confirm PIN is required',
            'string.length': 'Confirm PIN must be exactly 4 digits long',
            'string.pattern.base': 'Confirm PIN must contain only digits'
        })
});
