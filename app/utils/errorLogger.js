import pool from '../config/dbConfig.js';

const SENSITIVE_KEY_PATTERN = /(password|passwd|pwd|pin|otp|token|access_token|refresh_token|authorization|secret|signature|card_number|cardnumber|card_pin|cardpin|cvv|cvc|cookie|api_key|apikey|pan|aadhaar)/i;

/**
 * Recursively sanitize objects/arrays to strip sensitive credentials, tokens, PINs, OTPs, and card data.
 */
export const sanitizeForLog = (value, depth = 0) => {
    if (value === null || value === undefined) return value;
    if (depth > 6) return '[TRUNCATED]';

    if (typeof value === 'string') {
        let sanitized = value
            .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
            .replace(/("(?:password|pin|otp|token|access_token|refresh_token|secret|signature|card_number|card_pin|cvv)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
        if (sanitized.length > 4000) {
            sanitized = `${sanitized.slice(0, 4000)}...[TRUNCATED]`;
        }
        return sanitized;
    }

    if (typeof value !== 'object') return value;

    if (Array.isArray(value)) {
        return value.slice(0, 50).map((item) => sanitizeForLog(item, depth + 1));
    }

    const out = {};
    for (const [key, val] of Object.entries(value)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
            out[key] = '[REDACTED]';
        } else {
            out[key] = sanitizeForLog(val, depth + 1);
        }
    }
    return out;
};

/**
 * Infer module name from API URL path
 */
export const inferModuleFromUrl = (url = '') => {
    const clean = String(url).split('?')[0].toLowerCase();
    if (clean.includes('/woohoo2') || clean.includes('/woohoo')) return 'woohoo';
    if (clean.includes('/auth')) return 'auth';
    if (clean.includes('/orders')) return 'orders';
    if (clean.includes('/wallets')) return 'wallet';
    if (clean.includes('/gift-cards')) return 'gift_cards';
    if (clean.includes('/sell-gift-card')) return 'sell_gift_card';
    if (clean.includes('/products')) return 'products';
    if (clean.includes('/categories') || clean.includes('/store-categories')) return 'categories';
    if (clean.includes('/stores')) return 'stores';
    if (clean.includes('/disputes')) return 'disputes';
    if (clean.includes('/offers')) return 'offers';
    if (clean.includes('/banners')) return 'banners';
    if (clean.includes('/user')) return 'users';
    if (clean.includes('/sub-admin')) return 'sub_admin';
    if (clean.includes('/admin')) return 'admin';
    if (clean.includes('/dashboard')) return 'dashboard';
    return 'system';
};

/**
 * Infer normalized error_type from statusCode or error object
 */
export const inferErrorType = ({ errorType, statusCode, error, message = '' }) => {
    if (errorType) return String(errorType).slice(0, 100);

    const code = error?.code || '';
    const msg = String(error?.message || message || '').toLowerCase();

    if (code.startsWith('ER_') || code === 'ECONNREFUSED' || code === 'PROTOCOL_CONNECTION_LOST' || msg.includes('mysql') || msg.includes('sql')) {
        return 'DATABASE_ERROR';
    }
    if (msg.includes('cors') || msg.includes('origin')) return 'CORS_ERROR';
    if (error?.name === 'MulterError' || msg.includes('only image') || msg.includes('file')) return 'UPLOAD_ERROR';
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || msg.includes('timeout')) return 'TIMEOUT_ERROR';
    if (msg.includes('woohoo')) return 'WOOHOO_API_ERROR';
    if (statusCode === 401 || statusCode === 403) return 'AUTH_ERROR';
    if (statusCode === 400 || statusCode === 422) return 'VALIDATION_ERROR';
    if (statusCode === 404) return 'NOT_FOUND_ERROR';
    if (statusCode === 429) return 'RATE_LIMIT_ERROR';
    if (statusCode >= 500) return 'SERVER_ERROR';
    return 'APPLICATION_ERROR';
};

/**
 * Extract client IP address safely
 */
export const getClientIp = (req) => {
    if (!req) return null;
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
        return forwarded.split(',')[0].trim().slice(0, 45);
    }
    return (req.ip || req.socket?.remoteAddress || null)?.toString().slice(0, 45) || null;
};

/**
 * Centralized, non-throwing error logger writing to existing `system_error_logs` table.
 */
export const logSystemError = async ({
    userId = null,
    errorType = null,
    module = null,
    errorMessage = 'Unknown error',
    errorDetails = null,
    apiUrl = null,
    requestMethod = null,
    statusCode = null,
    ipAddress = null,
    error = null,
    req = null,
    res = null
} = {}) => {
    try {
        // Prevent duplicate logging of the same Error object or HTTP response
        if (error && typeof error === 'object') {
            if (error._loggedToSystemErrorLogs) return;
            Object.defineProperty(error, '_loggedToSystemErrorLogs', {
                value: true,
                enumerable: false,
                configurable: true
            });
        }
        if (res && res.locals) {
            if (res.locals._errorLogged) return;
            res.locals._errorLogged = true;
        }

        const resolvedUserId = userId ?? req?.user?.id ?? null;
        const resolvedUrl = apiUrl ?? (req?.originalUrl || req?.url || null);
        const resolvedMethod = requestMethod ?? (req?.method || null);
        const resolvedIp = ipAddress ?? getClientIp(req);
        const resolvedStatus = statusCode ?? (error?.statusCode || error?.status || null);
        const resolvedModule = (module || inferModuleFromUrl(resolvedUrl || '')).slice(0, 100);
        const resolvedMessage = sanitizeForLog(
            String(errorMessage || error?.message || 'Unknown error').slice(0, 1000)
        );
        const resolvedType = inferErrorType({
            errorType,
            statusCode: resolvedStatus,
            error,
            message: resolvedMessage
        });

        let detailsPayload = errorDetails;
        if (!detailsPayload && error) {
            detailsPayload = {
                name: error.name,
                code: error.code,
                message: error.message,
                stack: error.stack ? String(error.stack).split('\n').slice(0, 8).join('\n') : undefined
            };
        }
        if (req) {
            detailsPayload = {
                ...(typeof detailsPayload === 'object' && detailsPayload !== null ? detailsPayload : { detail: detailsPayload }),
                query: sanitizeForLog(req.query),
                body: sanitizeForLog(req.body)
            };
        }

        const sanitizedDetails = detailsPayload
            ? JSON.stringify(sanitizeForLog(detailsPayload))
            : null;

        await pool.query(
            `INSERT INTO system_error_logs
             (user_id, error_type, module, error_message, error_details, api_url, request_method, status_code, ip_address)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                resolvedUserId ? Number(resolvedUserId) : null,
                resolvedType,
                resolvedModule,
                resolvedMessage,
                sanitizedDetails,
                resolvedUrl ? String(resolvedUrl).slice(0, 500) : null,
                resolvedMethod ? String(resolvedMethod).slice(0, 16) : null,
                resolvedStatus ? Number(resolvedStatus) : null,
                resolvedIp
            ]
        );
    } catch (loggingErr) {
        // Never allow logging failure to crash the app
        console.error('[SystemErrorLogger] Failed to write error log:', loggingErr.message);
    }
};

/**
 * Helper for logging sanitized Woohoo external API errors
 */
export const logWoohooError = ({
    action = 'Woohoo API Request',
    url = null,
    method = 'POST',
    requestData = null,
    responseData = null,
    statusCode = 502,
    error = null,
    userId = null,
    req = null
} = {}) => {
    const msg = error?.message
        || responseData?.message
        || (typeof responseData === 'string' ? responseData.slice(0, 200) : null)
        || `${action} failed`;

    void logSystemError({
        userId,
        errorType: 'WOOHOO_API_ERROR',
        module: 'woohoo',
        errorMessage: `[${action}] ${msg}`,
        errorDetails: {
            action,
            externalUrl: url,
            externalMethod: method,
            request: sanitizeForLog(requestData),
            response: sanitizeForLog(responseData),
            stack: error?.stack ? String(error.stack).split('\n').slice(0, 6).join('\n') : undefined
        },
        apiUrl: req?.originalUrl || url,
        requestMethod: req?.method || method,
        statusCode: error?.response?.status || statusCode,
        req
    });
};
